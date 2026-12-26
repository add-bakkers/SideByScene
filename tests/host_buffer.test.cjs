// node --test tests/host_buffer.test.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {playerFixture, ranges} = require('./player-fixture.cjs');

test('host gains six seconds of contiguous buffered media and broadcasts the actual position', () => {
  const host = playerFixture();
  host.tick(1);
  assert.deepEqual(host.writes, [94]);
  host.tick(1.25);
  assert.equal(host.samples.at(-1).position, 94);
  assert.equal(host.samples.at(-1).state, 'playing');
  assert.equal(host.video.buffered.end(0) - host.video.currentTime, 6);
  host.userSeeksTo(100);
  host.tick(2);
  assert.deepEqual(host.writes, [94]);
});

const skipCases = [
  ['restored host room', {allowHostBuffer: false}],
  ['guest', {role: 'guest'}],
  ['ordinary video', {live: false}],
  ['ad', {youtube: {ad: true}}],
  ['DVR disabled', {youtube: {dvr: false}}],
  ['paused host', {video: {paused: true}}],
  ['seeking host', {video: {seeking: true}}],
  ['buffering host', {video: {readyState: 2}}],
  ['delayed host', {position: 80, video: {buffered: ranges([70,81])}}],
  ['already enough data', {video: {buffered: ranges([90,106])}}],
  ['gap in downloaded data', {video: {buffered: ranges([90,95],[98,100])}}],
  ['gap in seekable data', {video: {seekable: ranges([90,95],[98,100])}}],
];
for (const [name, options] of skipCases) {
  test(name + ' retains the host-selected position', () => {
    const fixture = playerFixture(options);
    fixture.tick(1);
    fixture.tick(2);
    assert.deepEqual(fixture.writes, []);
  });
}

test('manual seek or pause before startup adjustment cancels it for the session', () => {
  for (const type of ['seeking','pause']) {
    const fixture = playerFixture();
    fixture.video.dispatchEvent(new Event(type));
    fixture.tick(1);
    assert.deepEqual(fixture.writes, []);
  }
});

test('incomplete initial download may become usable within the startup window', () => {
  const host = playerFixture({video: {buffered: ranges([98,100])}});
  host.tick(1);
  assert.deepEqual(host.writes, []);
  host.video.buffered = ranges([90,100]);
  host.tick(1.2);
  assert.deepEqual(host.writes, [94]);
});

test('startup adjustment expires, even if downloaded ranges fill later', () => {
  const host = playerFixture({video: {buffered: ranges([98,100])}});
  host.tick(12.5);
  host.video.buffered = ranges([90,100]);
  host.advanceVideo(99.5);
  host.tick(13);
  assert.deepEqual(host.writes, []);
});

test('zero disables the initial buffer, a new positive value requests one live adjustment', () => {
  const host = playerFixture({settings: {bufferSeconds: 0}});
  host.tick(2);
  assert.deepEqual(host.writes, []);
  host.configure({bufferSeconds: 8});
  host.advanceVideo(99.5);
  host.tick(3);
  assert.deepEqual(host.writes, [92]);
  host.configure({bufferSeconds: 8, adjustSpeed: false});
  host.advanceVideo(99);
  host.tick(6);
  assert.deepEqual(host.writes, [92]);
});

test('disabling the buffer while it is pending cancels the adjustment', () => {
  const host = playerFixture();
  host.tick(0.8);
  host.configure({bufferSeconds: 0});
  host.tick(4);
  assert.deepEqual(host.writes, []);
});
