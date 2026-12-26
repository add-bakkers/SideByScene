import assert from 'node:assert/strict';
import test from 'node:test';
import { openRelayPool } from '../network/nostr-relays.js';
import { createRooms } from '../room.js';
import { createInvitation } from '../session/invitation.js';
import { localNetwork, sample, videoId } from './room-fixture.mjs';

// Drive the real room manager directly to exercise precise orderings of
// asynchronous tab messages, relay callbacks and local storage writes.
function testRoom(t, overrides = {}) {
  const messages = [], links = [];
  const rooms = createRooms({
    async sendTab(id, message) {
      messages.push(message);
      return { ok: true };
    },
    async openLink(options) {
      const link = {
        ...options, publish: t.mock.fn(), configure: t.mock.fn(), close: t.mock.fn()
      };
      links.push(link);
      return link;
    },
    loadSettings: async () => undefined,
    ...overrides
  });
  const run = (type, fields) => rooms.dispatch({ type, videoId, tabId: 1, ...fields });
  const join = () => run('join', { invite: createInvitation(videoId).invite });
  t.after(() => run('leave'));
  return { messages, links, run, join };
}

test('a reconnected guest recovers the previous playback status without a new player event', async t => {
  const { run, links, join } = testRoom(t);
  const { sessionId } = await join();
  const [link] = links;
  link.onCount(2);
  await run('localStatus', { sessionId, status: 'ホストが一時停止中' });
  link.onCount(0);
  assert.equal((await run('status')).guestPhase, 'reconnecting');
  link.onStatus('接続先を再試行中');
  link.onCount(2);
  const restored = await run('status');
  assert.equal(restored.guestPhase, 'connected');
  assert.equal(restored.status, 'ホストが一時停止中');
  await run('detach', { sessionId });
  link.onCount(0);
  link.onCount(2);
  const detached = await run('status');
  assert.equal(detached.guestPhase, 'independent');
  assert.equal(detached.status, '個別視聴中');
  assert.equal(detached.following, false);
});

test('a failed invitation in the current host tab cannot replace its badge or player', async t => {
  const { messages, run, links, join } = testRoom(t);
  const host = await run('invite');
  links[0].onCount(2);
  await join();
  const candidate = links[1];
  candidate.onStatus('接続先を再試行中');
  candidate.onEnd('ホストに接続できません。個別視聴中');
  candidate.onCount(2); // Late admission after timeout.
  assert.equal((await run('status')).sessionId, host.sessionId);
  assert.equal(messages.filter(m => m.type === 'update').at(-1).role, 'host');
  assert.deepEqual(messages.filter(m => m.scope === 'player').map(m => m.type), ['start']);
  assert.equal(links[0].close.mock.callCount(), 0);
  assert.equal(candidate.close.mock.callCount(), 1);
});

test('a new invitation takes over only after admission and ignores the previous session', async t => {
  const { messages, run, links, join } = testRoom(t);
  const host = await run('invite');
  await join();
  assert.equal((await run('status')).sessionId, host.sessionId);
  links[1].onCount(2);
  const guest = await run('status');
  assert.equal(guest.role, 'guest');
  assert.notEqual(guest.sessionId, host.sessionId);
  assert.equal(links[0].close.mock.callCount(), 1);
  const commands = messages.filter(m => m.scope === 'player').map(m => [m.sessionId, m.type]);
  assert.deepEqual(commands, [
    [host.sessionId, 'start'], [host.sessionId, 'stop'], [guest.sessionId, 'start']
  ]);
  links[0].onEnd('stale callback');
  const stale = await run('ended', { sessionId: host.sessionId });
  assert.equal(stale.ok, false);
  assert.equal((await run('status')).sessionId, guest.sessionId);
});

test('storage failure leaves host, player and relay settings untouched and a retry commits once', async t => {
  let attempts = 0;
  const { messages, links, run } = testRoom(t, {
    async saveSettings() {
      if (++attempts === 1) throw new Error('Storage unavailable');
    }
  });
  const { sessionId, settings: previous } = await run('invite');
  const settings = { bufferSeconds: 30, seekThreshold: 0.3, adjustSpeed: false };
  const save = () => run('settings', { sessionId, settings });
  await assert.rejects(save(), /Storage unavailable/);
  assert.deepEqual((await run('status')).settings, previous);
  assert.equal(links[0].configure.mock.callCount(), 0);
  assert(!messages.some(m => m.type === 'configure'));
  assert.deepEqual((await save()).settings, settings);
  assert.equal(links[0].configure.mock.callCount(), 1);
  assert.deepEqual(messages.filter(m => m.type === 'configure').map(m => m.settings), [settings]);
});

test('simultaneous invite clicks and a tab reload reuse one room and prime the live buffer only once', async t => {
  const { messages, run, links } = testRoom(t);
  const [first, second] = await Promise.all([run('invite'), run('invite')]);
  assert.equal(first.link, second.link);
  assert.equal(links.length, 1);
  await run('sample', { sessionId: first.sessionId, sample: sample(42, 'playing') });
  await run('loading');
  const hold = links[0].publish.mock.calls.at(-1).arguments[0];
  assert.equal(hold.state, 'waiting');
  assert.equal(hold.position, 42);
  assert.equal((await run('restore')).sessionId, first.sessionId);
  assert.deepEqual(messages.filter(m => m.type === 'start').map(m => m.allowHostBuffer), [true, false]);
  await run('tabClosed');
  assert.equal((await run('status')).role, 'idle');
  assert.equal(links[0].close.mock.callCount(), 1);
});

test('a silent host player is probed, recovers on a sample, then expires and stops all probes', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const { run, links, messages } = testRoom(t);
  const advance = ms => { now += ms; t.mock.timers.tick(ms); };
  const probes = () => messages.filter(m => m.type === 'probe').length;
  const { sessionId } = await run('invite');
  advance(3000);
  assert.equal(probes(), 0);
  advance(3000);
  assert.equal(probes(), 1);
  await run('sample', { sessionId, sample: sample(12) });
  advance(3000);
  assert.equal(probes(), 1);
  advance(15000);
  assert.equal((await run('status')).role, 'idle');
  assert.equal(links[0].close.mock.callCount(), 1);
  assert.equal(messages.filter(m => m.type === 'stop').length, 1);
  const before = probes();
  advance(60000);
  assert.equal(probes(), before);
});

function testPool(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { sockets } = localNetwork(t, { autoOpen: false });
  const identity = {
    topic: 'test-topic',
    seal: async frame => ({ id: 'test-event', tags: [['t', 'test-topic']], frame }),
    signRelayChallenge: t.mock.fn(async () => ({ id: 'test-auth' }))
  };
  const pool = openRelayPool({
    identity, onReady() {}, onFailure() {}, onFrame() {}
  });
  t.after(() => pool.close());
  return { pool, sockets, identity };
}

test('relay reconnects after a closed subscription, preserves its filter and stops retrying on exit', t => {
  const { pool, sockets } = testPool(t);
  const [first] = sockets;
  first.open();
  first.onmessage({ data: JSON.stringify(['CLOSED', first.subscription, 'unavailable']) });
  assert.equal(first.readyState, 3);
  t.mock.timers.tick(2300);
  assert.equal(sockets.length, 4);
  const replacement = sockets.at(-1);
  replacement.open();
  assert.equal(replacement.url, first.url);
  assert.deepEqual(replacement.filter, first.filter);
  replacement.close();
  pool.close();
  t.mock.timers.tick(60000);
  assert.equal(sockets.length, 4);
  assert(sockets.every(s => s.readyState === 3));
});

test('relay authentication deduplicates challenges and resubscribes only after the matching acknowledgement', async t => {
  const { identity, sockets } = testPool(t);
  const [relay] = sockets;
  const send = t.mock.method(relay, 'send');
  relay.open();
  const incoming = frame => relay.onmessage({ data: JSON.stringify(frame) });
  incoming(['AUTH', 'relay-challenge']);
  incoming(['AUTH', 'relay-challenge']);
  await Promise.resolve();
  assert.equal(identity.signRelayChallenge.mock.callCount(), 1);
  assert.deepEqual(identity.signRelayChallenge.mock.calls[0].arguments, [relay.url, 'relay-challenge']);
  const commands = () => send.mock.calls.map(call => JSON.parse(call.arguments[0])[0]);
  incoming(['OK', 'unrelated-event', true]);
  assert.deepEqual(commands(), ['REQ', 'AUTH']);
  incoming(['OK', 'test-auth', true]);
  assert.deepEqual(commands(), ['REQ', 'AUTH', 'REQ']);
});

test('one congested socket cannot block healthy relays and participates again after draining', async t => {
  const { pool, sockets } = testPool(t);
  for (const socket of sockets) socket.open();
  sockets[0].bufferedAmount = 100000;
  await pool.publish({ t: 'hello' });
  assert.deepEqual(sockets.map(s => s.sent.length), [0, 1, 1]);
  sockets[0].bufferedAmount = 0;
  await pool.publish({ t: 'hello' });
  assert.deepEqual(sockets.map(s => s.sent.length), [1, 2, 2]);
});
