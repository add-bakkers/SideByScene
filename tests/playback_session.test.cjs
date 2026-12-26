const {test} = require('node:test');
const assert = require('node:assert/strict');
const {playerFixture} = require('./player-fixture.cjs');

function guest(options = {}) {
  return playerFixture({role: 'guest', live: false, position: 0, ...options});
}

test('an ordinary tab never reads the player, schedules work or changes the media', () => {
  const page = playerFixture({role: 'idle', video: {playbackRate: 1.5}});
  page.configure({bufferSeconds: 9});
  page.hostUpdate(60);
  page.video.dispatchEvent(new Event('waiting'));
  page.video.dispatchEvent(new Event('play'));
  page.tick(60);
  assert.equal(page.reads, 0);
  assert.equal(page.timerCount, 0);
  assert.equal(page.video.paused, false);
  assert.equal(page.video.playbackRate, 1.5);
  assert.deepEqual(page.writes, []);
});

test('the host sends the initial position and then one periodic state every three seconds', () => {
  const host = playerFixture({live: false, position: 10});
  host.tick(2.999);
  assert.equal(host.reads, 1);
  host.advanceVideo(13);
  host.tick(3);
  host.tick(5.999);
  assert.equal(host.reads, 2);
  host.advanceVideo(16);
  host.tick(6);
  assert.deepEqual(host.samples.map(sample => sample.position), [10, 13, 16]);
});

test('host pause, play, seek and buffering are sent before the periodic tick', () => {
  const host = playerFixture({live: false, position: 10});
  host.video.paused = true;
  host.video.dispatchEvent(new Event('pause'));
  host.tick(0.1);
  host.video.paused = false;
  host.video.dispatchEvent(new Event('play'));
  host.video.dispatchEvent(new Event('playing'));
  host.tick(0.2);
  host.userSeeksTo(30);
  host.video.dispatchEvent(new Event('seeked'));
  host.tick(0.3);
  assert.equal(host.samples.at(-1).position, 30);
  host.video.readyState = 2;
  host.video.dispatchEvent(new Event('waiting'));
  host.tick(0.4);
  host.video.readyState = 4;
  host.video.dispatchEvent(new Event('playing'));
  host.tick(0.5);
  assert.deepEqual(host.samples.map(sample => sample.state),
    ['playing', 'paused', 'playing', 'playing', 'waiting', 'playing']);
});

test('a joining guest holds autoplay, then seeks and starts on the first playing sample', () => {
  const page = guest();
  assert.equal(page.video.paused, true);
  page.tick(2);
  page.hostUpdate(20, 'playing', 'media', {}, 0.2);
  assert.deepEqual(page.writes, [20.2]);
  assert.equal(page.video.paused, false);
  const reads = page.reads;
  page.tick(4.9);
  assert.equal(page.reads, reads);
  assert.deepEqual(page.writes, [20.2]);
});

test('a cold-start hold passes to the worker without a play from zero and times out safely', () => {
  let plays = 0;
  const page = playerFixture({role: 'idle', live: false, position: 0,
    video: {play() { plays++; this.paused = false; }}});
  const cancel = page.prepareGuest();
  assert.equal(page.video.paused, true);
  page.tick(1);
  page.start('guest');
  cancel();
  page.tick(11);
  assert.equal(plays, 0);
  page.hostUpdate(42, 'playing');
  assert.equal(plays, 1);
  assert.equal(page.video.currentTime, 42);
  page.stop();
  page.prepareGuest();
  page.tick(22);
  assert.equal(plays, 2);
  assert.equal(page.timerCount, 0);
});

test('a host update received before the video element works without a second invitation', () => {
  const page = guest({attached: false});
  page.hostUpdate(25, 'playing');
  page.tick(0.9);
  assert.deepEqual(page.writes, []);
  page.attach();
  page.tick(1);
  assert.deepEqual(page.writes, [26]);
  assert.equal(page.video.paused, false);
});

test('a confirmed main video cannot start while the guest is waiting for metadata', () => {
  const page = guest({video: {readyState: 0}});
  assert.equal(page.video.paused, true);
  page.hostUpdate(35, 'playing');
  assert.deepEqual(page.writes, []);
  page.video.readyState = 4;
  page.tick(0.2);
  assert.equal(page.video.paused, false);
  assert.deepEqual(page.writes, [35.2]);
});

test('a failed join resumes only the playback the room paused', () => {
  for (const paused of [true, false]) {
    const page = guest({video: {paused}});
    assert.equal(page.video.paused, true);
    page.stop();
    assert.equal(page.video.paused, paused);
    assert.equal(page.timerCount, 0);
  }
});

test('a guest never pauses or seeks a preroll ad or an unrelated video', () => {
  for (const youtube of [{ad: true}, {id: 'b0123456789'}]) {
    const page = guest({youtube});
    page.hostUpdate(60);
    page.tick(1);
    assert.equal(page.video.paused, false);
    assert.deepEqual(page.writes, []);
    page.stop();
    assert.equal(page.timerCount, 0);
  }
});

test('the watch DOM guards SPA transitions when player metadata is unavailable', () => {
  const stale = guest({youtube: {id: null}, domId: 'b0123456789'});
  stale.hostUpdate(50);
  assert.equal(stale.video.paused, false);
  assert.deepEqual(stale.writes, []);
  const current = guest({youtube: {id: null}, domId: 'a0123456789'});
  current.hostUpdate(50);
  assert.deepEqual(current.writes, [50]);
});

test('navigation cancels pending host buffering and prevents late commands from affecting another video', () => {
  const host = playerFixture();
  host.navigateTo('b0123456789');
  host.tick(3);
  assert.deepEqual(host.writes, []);
  const page = guest();
  page.navigateTo('b0123456789');
  page.video.paused = false;
  page.hostUpdate(50);
  page.tick(2);
  page.stop();
  assert.deepEqual(page.writes, []);
  assert.equal(page.video.paused, false);
});

test('independent guest restore stays hands-off until explicit follow', () => {
  const page = guest({following: false});
  page.hostUpdate(50);
  assert.equal(page.video.paused, false);
  assert.deepEqual(page.writes, []);
  assert.equal(page.reads, 0);
  page.follow();
  assert.deepEqual(page.writes, [50]);
  assert.equal(page.video.paused, true);
});

test('speed adjustment and the seek threshold take effect in the current room', () => {
  const page = guest({video: {playbackRate: 1.5}});
  page.hostUpdate(0.5, 'playing');
  assert.equal(page.video.playbackRate, 1.05);
  page.configure({seekThreshold: 1, adjustSpeed: false});
  assert.equal(page.video.playbackRate, 1);
  assert.deepEqual(page.writes, []);
  page.configure({seekThreshold: 0.3, adjustSpeed: false});
  assert.deepEqual(page.writes, [0.5]);
  page.hostUpdate(0.7, 'playing', 'media', {rate: 1.25});
  assert.equal(page.video.playbackRate, 1.25);
  page.stop();
  assert.equal(page.video.playbackRate, 1.5);
  assert.equal(page.timerCount, 0);
});

test('one missed host update does not expire a sample, two do', () => {
  const page = guest();
  page.hostUpdate(0.5, 'playing');
  page.tick(5.9);
  assert.equal(page.video.playbackRate, 1.05);
  page.tick(6);
  assert.equal(page.video.playbackRate, 1);
  assert.equal(page.statuses.at(-1), 'ホストの最新状態を待機中');
});

test('a pending stop cannot start a replacement ad or another video', () => {
  for (const update of [{ad: true}, {id: 'b0123456789'}]) {
    const page = guest();
    assert.equal(page.video.paused, true);
    Object.assign(page.youtube, update);
    page.stop();
    assert.equal(page.video.paused, true);
  }
});

test('a host does not adjust the buffer after the player has already moved to another video', () => {
  const host = playerFixture();
  host.youtube.id = 'b0123456789';
  host.tick(2);
  assert.deepEqual(host.writes, []);
  assert.equal(host.samples.at(-1).state, 'waiting');
});

test('leaving clears delayed host and guest callbacks, including buffer preparation', () => {
  for (const role of ['host', 'guest']) {
    const page = playerFixture({role});
    page.video.dispatchEvent(new Event('loadedmetadata'));
    page.stop();
    page.video.dispatchEvent(new Event('play'));
    page.hostUpdate(0);
    const reads = page.reads;
    page.tick(20);
    assert.equal(page.timerCount, 0);
    assert.equal(page.reads, reads);
    assert.deepEqual(page.writes, []);
  }
});
