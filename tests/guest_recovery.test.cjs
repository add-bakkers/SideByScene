const {test} = require('node:test');
const assert = require('node:assert/strict');
const {setImmediate} = require('node:timers/promises');
const {playerFixture, ranges} = require('./player-fixture.cjs');

const policyError = () => new DOMException('User gesture required', 'NotAllowedError');

function guest(video = {}, youtube = {}) {
  return playerFixture({role: 'guest', live: false, position: 0, video: {paused: true, ...video}, youtube});
}

test('guest ad clock is untouched and guest seeks when the programme resumes', () => {
  const player = guest({}, {ad: true});
  player.hostUpdate(60);
  assert.deepEqual(player.writes, []);
  assert.equal(player.statuses.at(-1), '自分の広告の終了を待機中');
  player.youtube.ad = false;
  player.tick(0.25);
  assert.deepEqual(player.writes, [60]);
  assert.equal(player.statuses.at(-1), 'ホストが一時停止中');
});

test('empty metadata and seekable ranges can arrive in separate observations', () => {
  const player = guest({readyState: 0, seekable: ranges()});
  player.hostUpdate(60);
  assert.equal(player.statuses.at(-1), '自分のプレイヤーを読み込み中');
  player.video.readyState = 1;
  player.video.dispatchEvent(new Event('loadedmetadata'));
  player.tick(0.25);
  assert.equal(player.statuses.at(-1), 'ホストの位置を読み込み中');
  assert.deepEqual(player.writes, []);
  player.video.seekable = ranges([0, 100]);
  player.tick(0.5);
  assert.deepEqual(player.writes, [60]);
});

test('stale host sample is held back until a fresh update gives a usable position', () => {
  const player = guest();
  player.hostUpdate(20, 'playing', 'media', {}, 6);
  assert.equal(player.statuses.at(-1), 'ホストの最新状態を待機中');
  assert.deepEqual(player.writes, []);
  player.hostUpdate(60);
  assert.deepEqual(player.writes, [60]);
});

test('autoplay denial permits a later paused host seek without a guest gesture', async () => {
  let attempts = 0;
  const player = guest({play() { attempts++; return Promise.reject(policyError()); }});
  player.hostUpdate(0, 'playing');
  await setImmediate();
  assert.equal(player.statuses.at(-1), 'YouTubeの再生ボタンを押してください');
  player.hostUpdate(60);
  assert.deepEqual(player.writes, [60]);
  assert.equal(player.video.paused, true);
  assert.equal(player.statuses.at(-1), 'ホストが一時停止中');
  assert.equal(attempts, 1);
});

test('a blocked guest resumes at the latest host position after one manual play', async () => {
  let attempts = 0;
  const player = guest({play() { attempts++; return Promise.reject(policyError()); }});
  player.hostUpdate(0, 'playing');
  await setImmediate();
  player.hostUpdate(60, 'playing');
  assert.deepEqual(player.writes, []);
  assert.equal(player.statuses.at(-1), 'YouTubeの再生ボタンを押してください');
  assert.equal(attempts, 1);
  player.pressPlayerKey('k');
  player.video.paused = false;
  player.video.dispatchEvent(new Event('play'));
  player.tick(0.25);
  // The play event is processed after the browser's 20 ms event burst.
  assert.deepEqual(player.writes, [60.02]);
  assert.equal(player.statuses.at(-1), 'ホストの動画に追従中');
  assert.equal(player.detachments.length, 0);
});

test('a late autoplay rejection does not overwrite the new paused host state', async () => {
  let rejectPlay;
  const player = guest({play() { return new Promise((resolve, reject) => { rejectPlay = reject; }); }});
  player.hostUpdate(0, 'playing');
  player.hostUpdate(60);
  rejectPlay(policyError());
  await setImmediate();
  assert.deepEqual(player.writes, [60]);
  assert.equal(player.statuses.at(-1), 'ホストが一時停止中');
});

test('manual seek after initial synchronization can be undone with follow', () => {
  const player = guest();
  player.hostUpdate(60);
  player.pressPlayerKey('ArrowLeft');
  player.userSeeksTo(15);
  player.hostUpdate(65);
  assert.equal(player.video.currentTime, 15);
  assert.equal(player.detachments.length, 1);
  player.follow();
  assert.equal(player.video.currentTime, 65);
});

test('a paused live target outside the guest DVR window is not clamped to another scene', () => {
  const player = playerFixture({role: 'guest', live: true, position: 90, video: {paused: true, seekable: ranges([80, 100])}});
  player.hostUpdate(60, 'paused', 'stream', {kind:'live', streamPosition:60});
  assert.deepEqual(player.writes, []);
  assert.equal(player.statuses.at(-1), '現在のDVR範囲ではホストの位置に移動できません');
  player.hostUpdate(85, 'paused', 'stream', {kind:'live', streamPosition:85});
  assert.deepEqual(player.writes, [85]);
});
