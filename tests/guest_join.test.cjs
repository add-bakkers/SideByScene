const {test} = require('node:test');
const assert = require('node:assert/strict');
const {playerFixture, ranges} = require('./player-fixture.cjs');

function guestAtStart() {
  return playerFixture({role: 'guest', live: false, position: 0, video: {paused: true}});
}

function userPressesPlay(guest) {
  guest.pressPlayerKey('k');
  guest.video.paused = false;
  guest.video.dispatchEvent(new Event('play'));
}

test('playing from zero during discovery still follows the first paused host position', () => {
  const guest = guestAtStart();
  userPressesPlay(guest);
  guest.tick(0.4);
  guest.hostUpdate(60);
  assert.deepEqual(guest.writes, [60]);
  assert.equal(guest.video.paused, true);
  assert.deepEqual(guest.detachments, []);
});

test('an unverified sample cannot turn a startup seek into a request to stop following', () => {
  const guest = guestAtStart();
  guest.hostUpdate(0, 'waiting', 'unverified');
  guest.pressPlayerKey('ArrowRight');
  guest.userSeeksTo(15);
  guest.hostUpdate(5);
  assert.deepEqual(guest.writes, [5]);
  assert.deepEqual(guest.detachments, []);
});

test('an out-of-range first VOD target still follows once it becomes seekable', () => {
  const guest = guestAtStart();
  guest.video.seekable = ranges([0, 10]);
  guest.hostUpdate(60);
  userPressesPlay(guest);
  assert.deepEqual(guest.writes, []);
  guest.video.seekable = ranges([0, 100]);
  guest.tick(0.5);
  assert.deepEqual(guest.writes, [60]);
  assert.deepEqual(guest.detachments, []);
});

test('manually playing after synchronization still leaves follow mode', () => {
  const guest = guestAtStart();
  guest.hostUpdate(60);
  userPressesPlay(guest);
  guest.hostUpdate(75);
  assert.deepEqual(guest.writes, [60]);
  assert.equal(guest.detachments.length, 1);
  assert.equal(guest.video.paused, false);
});
