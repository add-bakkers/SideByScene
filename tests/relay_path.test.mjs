import test from 'node:test';
import assert from 'node:assert/strict';
import { createInvitation, hostAuthor } from '../session/invitation.js';
import { createIdentity } from '../network/room-events.js';
import { openRelayPool } from '../network/nostr-relays.js';
import { localNetwork, readInvite, sample, videoId, waitFor } from './room-fixture.mjs';

test('first hello is lost, a retry on a shared relay delivers the cached sample without reopening', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let time = 10000;
  t.mock.method(performance, 'now', () => time);
  const { profile, sockets, events } = localNetwork(t, { autoOpen: false });
  const host = profile(), guest = profile();
  const { link, sessionId } = await host.command('invite');
  await host.command('sample', { sessionId, sample: sample(60) });
  await guest.command('join', { invite: readInvite(link) });
  const [hostA, , hostC, , , guestC] = sockets;
  hostA.open();
  guestC.open();
  await waitFor(() => events.size === 1, 'lost hello');
  assert.equal(guest.updates().length, 0);
  hostC.open();
  time += 3000;
  t.mock.timers.tick(3000);
  await waitFor(() => guest.updates().length, 'recovered guest');
  assert.equal(guest.updates()[0].sample.position, 60);
  assert.equal(guest.updates()[0].elapsedSeconds, 3);
  assert.equal(guestC.filter.authors[0], hostAuthor(readInvite(link)));
  assert.equal(guestC.filter.limit, 0);
  assert.equal((await host.command('status')).count, 2);
  for (const event of events.values()) {
    assert(!JSON.stringify(event).includes(videoId));
    assert(!JSON.stringify(event).includes(readInvite(link).secret));
  }
});

test('an unreachable host releases the waiting player and closes every socket', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const { profile, sockets } = localNetwork(t, { autoOpen: false });
  const guest = profile();
  await guest.command('join', { invite: createInvitation(videoId).invite });
  now = 45000;
  t.mock.timers.tick(45000);
  await waitFor(() => sockets.every(socket => socket.readyState === 3), 'close');
  assert(guest.notices.some(m => m.type === 'stop'));
  assert.equal((await guest.command('status')).role, 'idle');
});

test('an event must have the right room, video, signature and clock window', async t => {
  const clock = 1800000000000;
  t.mock.timers.enable({ apis: ['Date'], now: clock });
  const { invite, keys } = createInvitation(videoId);
  const sender = await createIdentity(invite, keys);
  const receiver = await createIdentity(invite);
  assert.equal(sender.author, hostAuthor(invite));
  const event = await sender.seal({ t: 'state' });
  assert.equal(await sender.open(event), null);
  const other = await createIdentity({ ...invite, video: 'b0123456789' });
  assert.equal(await other.open(event), null);
  assert.equal(await receiver.open({ ...event, sig: '0'.repeat(128) }), null);
  assert.equal(await receiver.open({ ...event, content: 'invalid' }), null);
  for (const shift of [-121, -120, 0, 120, 121]) {
    t.mock.timers.setTime(clock + shift * 1000);
    const result = await receiver.open(event);
    assert.deepEqual(result, Math.abs(shift) <= 120 ? { t: 'state' } : null);
  }
});

test('a rate-limited relay backs off while independent relays still send', async t => {
  const { sockets } = localNetwork(t, { autoOpen: false });
  const { invite } = createInvitation(videoId);
  const identity = await createIdentity(invite);
  const failures = [];
  const pool = openRelayPool({ identity, onReady() {}, onFrame() {}, onFailure: text => failures.push(text) });
  t.after(() => pool.close());
  sockets[0].open();
  await pool.publish({ t: 'hello' });
  sockets[0].onmessage({ data: JSON.stringify(['OK', sockets[0].sent[0].id, false, 'rate-limited:', 20000]) });
  assert.equal(failures.length, 1);
  sockets[1].open();
  await pool.publish({ t: 'hello' });
  assert.equal(sockets[0].sent.length, 1);
  assert.equal(sockets[1].sent.length, 1);
});
