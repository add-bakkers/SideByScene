const assert = require('node:assert/strict');
const { test } = require('node:test');
require('../shared/english-text.js');
const { display } = globalThis.SideBySceneEnglish;

test('live sync messages preserve both playback state and the time basis', () => {
  const states = ['追従を調整中', 'ホストが一時停止中', 'ホストの本編再開を待機中'];
  const bases = ['動画の再生位置', '配信時刻で推定', '配信内の時刻で推定', '各端末のライブ端から概算'];
  for (const status of states) {
    for (const basis of bases) {
      const label = display(status + '・' + basis);
      assert.equal(label, display(status) + ' · ' + display(basis));
      assert.doesNotMatch(label, /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u);
      assert.doesNotMatch(label, /unavailable/);
    }
  }
});

test('join errors from previous versions give a recovery action in English', () => {
  assert.match(display('この部屋の調子を確認しています'), /Details unavailable/);
  assert.match(display('このルームは別のタブで開いています。先に開いたYouTubeタブで視聴を続けてください。'), /original YouTube tab/);
  assert.match(display('同期リンクが不完全か、形式が違います。ホストに「同期リンク」からコピーし直してもらってください。'), /Ask the host to copy a new link/);
  assert.match(display('YouTubeの再生ボタンを押してください'), /Press Play on YouTube/);
  assert.equal(display('ルームは満員です'), 'The room is full.');
});

test('English output can be displayed twice and absent messages remain empty', () => {
  const status = '接続情報を送信できません。リレーを再試行中';
  assert.match(display(status), /Retrying the relays/);
  assert.equal(display(display(status)), display(status));
  assert.equal(display('Sync link copied.'), 'Sync link copied.');
  for (const absent of [undefined, null, '', ' ']) assert.equal(display(absent), '');
});
