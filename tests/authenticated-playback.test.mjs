import test from 'node:test';
import assert from 'node:assert/strict';
import { localNetwork, readInvite, sample, waitFor, videoId } from './room-fixture.mjs';
import { createPlaybackClock } from '../session/playback-protocol.js';
import { createIdentity } from '../network/room-events.js';
import fixture from './player-fixture.cjs';

test('first open applies a paused host immediately and ignores duplicates and a guest posing as host', async t => {
  const network = localNetwork(t);
  const host = network.profile(), guest = network.profile();
  const session = await host.command('invite');
  const invite = readInvite(session.link);
  const publish = position => host.command('sample', { sessionId: session.sessionId, sample: sample(position) });
  await publish(60);
  await guest.command('join', { invite });
  await waitFor(() => guest.updates().length, 'first sync');
  const player = fixture.playerFixture({ role: 'guest', live: false, position: 0 });
  const update = guest.updates()[0];
  player.applyUpdate(update.sample, update.elapsedSeconds);
  assert.equal(player.video.currentTime, 60);
  assert.equal(player.video.paused, true);
  assert.equal((await guest.command('status')).guestPhase, 'connected');
  const first = [...network.events.values()].at(-1);
  const impostor = await createIdentity(invite);
  const fakeEnd = await impostor.seal({ t: 'end', seq: 9999 });
  for (const socket of network.sockets) {
    socket.deliver(first);
    socket.deliver(fakeEnd);
  }
  await publish(78);
  await waitFor(() => guest.updates().length === 2, 'valid follow-up');
  assert.deepEqual(guest.updates().map(m => m.sample.position), [60, 78]);
  await guest.command('restore');
  assert.equal(guest.updates().at(-1).sample.position, 78);
  await host.command('leave');
  await waitFor(() => guest.notices.some(m => m.type === 'stop'), 'host end');
  assert.equal((await guest.command('status')).role, 'idle');
});

test('room clock handles latency, independent clock origins and stale or out-of-order samples', () => {
  let time = 4080;
  const clock = createPlaybackClock(videoId, () => time);
  clock.measure(4000, 900040);
  const frame = { rev: 2, sample: sample(72, 'playing'), at: 900040, sent: 900040 };
  assert(clock.record(frame));
  assert.equal(clock.current().elapsedSeconds, 0.04);
  time += 500;
  assert.equal(clock.current().elapsedSeconds, 0.54);
  assert(!clock.record(frame));
  assert(!clock.record({ ...frame, rev: 1 }));
  assert(!clock.record({ ...frame, rev: 3, at: 890000 }));
  time += 6000;
  assert.equal(clock.current(), null);
});

test('a clock reply piggybacked on the next regular update excludes time waiting at the host', () => {
  const clock = createPlaybackClock(videoId, () => 7080);
  clock.measure(4000, 903040, 900040);
  assert(clock.record({ rev: 1, sample: sample(10, 'playing'), at: 903040, sent: 903040 }));
  assert.equal(clock.current().elapsedSeconds, 0.04);
});

test('host settings persist on this profile only and propagate without repeating a seek', async t => {
  const { profile } = localNetwork(t);
  const host = profile(), guest = profile();
  const { sessionId, link } = await host.command('invite');
  const settings = { bufferSeconds: 0, adjustSpeed: false, seekThreshold: 1.3 };
  await host.command('sample', { sessionId, sample: sample(10) });
  const joined = await guest.command('join', { invite: readInvite(link) });
  await waitFor(() => guest.updates().length, 'joined guest');
  for (const bad of [{ bufferSeconds: -1 }, { bufferSeconds: 31 }, { adjustSpeed: 'no' }, { seekThreshold: 0.33 }]) {
    assert.equal((await host.command('settings', { sessionId, settings: { ...settings, ...bad } })).ok, false);
  }
  assert.equal((await host.command('settings', { sessionId: 'old', settings })).ok, false);
  assert.equal((await guest.command('settings', { sessionId: joined.sessionId, settings })).ok, false);
  const saved = await host.command('settings', { sessionId, settings });
  assert.deepEqual(saved.settings, settings);
  await waitFor(() => guest.notices.some(m => m.type === 'configure'), 'guest settings');
  assert.deepEqual((await guest.command('status')).settings, settings);
  assert.equal(guest.updates().length, 1);
  await host.command('leave');
  await guest.command('leave');
  assert.deepEqual((await host.command('invite')).settings, settings);
  assert.deepEqual((await guest.command('invite')).settings, globalThis.SideBySceneSettings.defaults);
});

test('only the originating tab owns a room and navigating away closes it', async t => {
  const { profile } = localNetwork(t);
  const host = profile();
  const { link } = await host.command('invite');
  assert.equal((await host.command('restore', { tabId: 2 })).role, 'idle');
  assert.equal((await host.command('join', { invite: readInvite(link), tabId: 2 })).joinIssue, 'other-tab');
  assert.equal(host.notices.filter(m => m.type === 'start').length, 1);
  await host.command('navigated', { videoId: 'b0123456789' });
  assert.equal((await host.command('status')).role, 'idle');
  assert(host.notices.some(m => m.type === 'stop'));
});
