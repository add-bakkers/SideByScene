const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const {playerFixture, ranges} = require('./player-fixture.cjs');

function guest(options = {}) {
  return playerFixture({role: 'guest', live: false, position: 0, ...options});
}

test('resync after a manual seek waits for the current room sample before moving', () => {
  const page = guest();
  page.hostUpdate(20);
  page.pressPlayerKey('ArrowRight');
  page.userSeeksTo(50);
  assert.equal(page.detachments.length, 1);
  page.tick(1);
  // The room withholds host samples during individual playback and sends
  // follow immediately before applying the latest position.
  page.follow();
  assert.equal(page.video.currentTime, 50);
  page.hostUpdate(80);
  assert.deepEqual(page.writes, [20, 80]);
  assert.equal(page.video.paused, true);
});

test('independent playback ignores media events, drift settings and stale expiry callbacks', () => {
  const page = guest({video: {playbackRate: 1.5}});
  page.hostUpdate(0.5, 'playing');
  assert.equal(page.video.playbackRate, 1.05);
  page.pressPlayerKey('k');
  page.video.paused = true;
  page.video.dispatchEvent(new Event('pause'));
  assert.equal(page.video.playbackRate, 1.5);
  const reads = page.reads;
  page.configure({adjustSpeed: false, seekThreshold: 0.3});
  page.video.dispatchEvent(new Event('waiting'));
  page.video.dispatchEvent(new Event('canplay'));
  page.tick(20);
  assert.equal(page.reads, reads);
  assert.equal(page.video.paused, true);
  assert.equal(page.timerCount, 0);
  assert.deepEqual(page.writes, []);
});

test('an expired guest hold cannot interfere with another room in the same tab', () => {
  const page = playerFixture({role: 'idle', live: false, position: 0});
  const cancel = page.prepareGuest();
  page.tick(10.1);
  assert.equal(page.video.paused, false);
  page.start('guest');
  page.hostUpdate(22);
  cancel();
  page.hostUpdate(44);
  assert.deepEqual(page.writes, [22, 44]);
  assert.equal(page.video.paused, true);
  page.stop();
  assert.equal(page.video.paused, false);
  assert.equal(page.timerCount, 0);
});

test('leaving preserves a user speed chosen after a guest correction', () => {
  const page = guest({video: {playbackRate: 1.25}});
  page.hostUpdate(0.4, 'playing');
  assert.equal(page.video.playbackRate, 1.05);
  page.video.playbackRate = 1.75;
  page.stop();
  page.tick(10);
  assert.equal(page.video.playbackRate, 1.75);
});

test('delayed player attachment skips an expired sample and follows only fresh media', () => {
  const page = guest({attached: false});
  page.hostUpdate(45, 'playing');
  page.tick(7);
  page.attach();
  page.tick(7.25);
  assert.deepEqual(page.writes, []);
  page.hostUpdate(57, 'playing', 'media', {rate: 1.5}, 0.5);
  assert.deepEqual(page.writes, [57.75]);
  assert.equal(page.video.playbackRate, 1.5);
});

test('a temporary seekable gap recovers at the latest host position, not at the range boundary', () => {
  const page = guest({video: {seekable: ranges([0, 10], [60, 100])}});
  page.hostUpdate(30, 'playing');
  page.tick(1);
  assert.deepEqual(page.writes, []);
  assert.equal(page.video.paused, true);
  page.hostUpdate(42, 'playing', 'media', {}, 0.3);
  page.video.seekable = ranges([0, 100]);
  page.tick(1.2);
  assert.deepEqual(page.writes, [42.5]);
  assert.equal(page.video.paused, false);
});

test('a preroll can finish after several updates without replaying obsolete host positions', () => {
  const page = guest({youtube: {ad: true}});
  page.hostUpdate(10);
  page.tick(3);
  page.hostUpdate(42);
  page.tick(6);
  page.hostUpdate(75);
  assert.equal(page.video.paused, false);
  assert.deepEqual(page.writes, []);
  page.youtube.ad = false;
  page.video.dispatchEvent(new Event('loadedmetadata'));
  page.tick(6.1);
  assert.deepEqual(page.writes, [75]);
  assert.equal(page.video.paused, true);
});

test('a live programme can have a different local time origin and a non-unit playback rate', () => {
  const page = guest({live: true, position: 70, youtube: {program: 7000, edge: 7030}});
  page.hostUpdate(6960, 'playing', 'stream', {kind: 'live', rate: 1.25}, 0.2);
  assert.deepEqual(page.writes, [30.25]);
  assert.equal(page.video.playbackRate, 1.25);
  assert.equal(page.video.paused, false);
});

test('a live guest without an absolute broadcast clock falls back to programme time', () => {
  const page = guest({live: true, position: 91, youtube: {program: 8991, edge: 9000}});
  page.hostUpdate(1700000000, 'paused', 'broadcast', {
    kind: 'live', wallTime: 1700000030, streamPosition: 8950, edgeOffset: 30
  }, 1.5);
  assert.deepEqual(page.writes, [50]);
  assert.equal(page.video.paused, true);
});

test('the live edge advances during transit while a paused host stays on the same scene', () => {
  for (const [state, rate, target] of [['playing', 1, 94], ['paused', 1, 92.5], ['playing', 1.5, 94.75]]) {
    const page = guest({live: true, position: 80, youtube: {program: null, edge: null}});
    page.hostUpdate(6, state, 'live-offset', {kind: 'live', rate}, 1.5);
    assert.deepEqual(page.writes, [target]);
    assert.equal(page.video.paused, state === 'paused');
  }
});

test('a live stream with DVR disabled releases guest startup hold and never seeks', () => {
  const page = guest({live: true, position: 99, youtube: {dvr: false}});
  assert.equal(page.video.paused, true);
  page.hostUpdate(60, 'playing', 'stream', {kind: 'live'});
  assert.equal(page.video.paused, false);
  page.tick(3);
  page.hostUpdate(63, 'playing', 'stream', {kind: 'live'});
  assert.deepEqual(page.writes, []);
});

test('live clock calibration tolerates device clock differences and resets on timeline discontinuity', () => {
  const context = {Date: {now: () => wall * 1000}};
  const source = readFileSync(join(__dirname, '../playback/timeline.js'), 'utf8');
  vm.runInNewContext(source, context);
  const {resetClock, measurePosition, mapGuestTarget} = context.SideBySceneTimeline;
  const session = {};
  resetClock(session);
  let wall = 100000;
  const video = {readyState: 4, currentTime: 90};
  const youtube = {latency: 2, atHead: true, program: 9090};
  const observation = {video, youtube, live: true, ranges: [[0, 100]]};
  for (let i = 0; i < 4; i++) {
    wall = 100000 + i;
    video.currentTime = 90 + i;
    youtube.program = 9090 + i;
    const measured = measurePosition(session, {...observation, now: i});
    assert.equal(measured.basis, i < 3 ? 'stream' : 'broadcast');
  }
  const remote = {kind: 'live', state: 'playing', basis: 'broadcast', rate: 1,
    wallTime: 88000, position: 87990};
  assert.equal(mapGuestTarget(session, observation, remote, 1).time, 85);
  youtube.program += 30;
  assert.equal(measurePosition(session, {...observation, now: 4}).basis, 'stream');
  assert.equal(session.utcOffset, null);
});
