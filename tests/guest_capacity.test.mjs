import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localNetwork, readInvite, sample, waitFor } from './room-fixture.mjs';
import '../shared/room-capacity.js';

const { maxGuests, guestCount } = globalThis.SideBySceneRoomCapacity;

test('room capacity excludes the host and preserves unknown guest counts', () => {
  assert.equal(maxGuests, 8);
  for (let count = 0; count <= maxGuests; count++) assert.equal(guestCount(count + 1), count);
  for (const total of [0, -1, 10, 2.4, undefined, null, '4']) assert.equal(guestCount(total), null);
});

test('eight guests sync, ninth is refused until one leaves, detached guest can follow again', async t => {
  const { profile } = localNetwork(t);
  const host = profile(), guests = Array.from({ length: 9 }, profile);
  const { link, sessionId } = await host.command('invite');
  const join = guest => guest.command('join', { invite: readInvite(link) });
  const publish = position => host.command('sample', { sessionId, sample: sample(position) });
  await publish(60);
  await Promise.all(guests.map(join));
  const full = guest => guest.notices.some(m => m.role === 'idle' && m.status.includes('満員'));
  await waitFor(() => guests.some(full), 'full room');
  const waiting = guests.find(full);
  const admitted = guests.filter(g => g !== waiting);
  const received = (guest, position) => guest.updates().some(m => m.sample.position === position);
  await waitFor(() => admitted.every(g => received(g, 60)), 'initial state');
  await waitFor(() => admitted.every(g => g.notices.some(m => m.count === 9)), 'all members');
  assert.equal((await host.command('status')).count, 9);
  assert.equal(waiting.updates().length, 0);
  const leaving = admitted.pop();
  assert.equal((await leaving.command('detach')).guestPhase, 'independent');
  await publish(90);
  await waitFor(() => admitted.every(g => received(g, 90)), 'continued playback');
  assert(!received(leaving, 90));
  assert.equal((await leaving.command('follow')).guestPhase, 'connected');
  await waitFor(() => received(leaving, 90), 'resynced');
  const from = host.notices.length;
  await leaving.command('leave');
  await waitFor(() => host.notices.slice(from).some(m => m.count === 8), 'place released');
  await join(waiting);
  await waitFor(() => received(waiting, 90), 'admission after leave');
  await publish(120);
  await waitFor(() => [...admitted, waiting].every(g => received(g, 120)), 'all eight following');
  assert(!received(leaving, 120));
});
