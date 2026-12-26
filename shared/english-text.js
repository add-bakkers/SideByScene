// Translate at the display boundary to keep the player and room statuses stable.
(() => {
  'use strict';

  const messages = {
    // Finding a room and connecting to the relays.
    '個別視聴': 'Watching independently',
    '個別視聴中': 'Watching independently',
    '招待受付中': 'Ready for guests',
    '参加者を待っています': 'Waiting for guests',
    '接続先を準備中': 'Preparing the connection',
    'ホストを探しています': 'Looking for the host…',
    '接続先を再試行中': 'Reconnecting to the relays…',
    '接続情報を送信できません。リレーを再試行中': 'Could not send room updates. Retrying the relays…',
    'ホストを再接続中': 'Reconnecting to the host…',
    'ホストとの再接続を確認中': 'Checking the connection to the host…',
    '接続を開始できませんでした': 'Could not start the connection.',
    'ルームは満員です': 'The room is full.',
    'ホストが終了しました。個別視聴中': 'The host ended the room. Watching independently.',
    'ホストとの接続が切れました。個別視聴中': 'Lost connection to the host. Watching independently.',
    'ホストに接続できません。個別視聴中': 'Could not connect to the host. Watching independently.',

    // Playback, including the reason attached to a waiting sample.
    'ホストとして共有中': 'Hosting the room',
    'ホストの再生位置を確認中': 'Checking the host’s playback position',
    '別の動画または読込中': 'The video is loading or a different video is open',
    '動画を読み込み中': 'Loading the video',
    '広告の終了を待機中': 'Waiting for the ad to finish',
    'シーク中': 'Seeking',
    'バッファリング中': 'Buffering',
    '動画の時間軸を確認中': 'Checking the video timeline',
    'YouTubeの再生ボタンを押してください': 'Press Play on YouTube to continue.',
    'ホストの最新状態を待機中': 'Waiting for the host’s latest playback update',
    '対象の動画を読み込み中': 'Loading the room’s video',
    '自分の広告の終了を待機中': 'Waiting for your ad to finish',
    '自分のプレイヤーを読み込み中': 'Your player is loading',
    '動画の種類を確認中': 'Checking the video type',
    'ホストの本編再開を待機中': 'Waiting for the host’s video to resume',
    '時間軸を確認中': 'Checking the timeline',
    '現在のDVR範囲ではホストの位置に移動できません': 'The host’s position is outside your DVR window.',
    'ホストの位置を読み込み中': 'Loading the host’s playback position',
    'このプレイヤーではホストの位置に移動できません': 'Your player cannot seek to the host’s position.',
    'プレイヤーのシークを待機中': 'Waiting for your player to seek',
    '追従を調整中': 'Adjusting playback sync',
    'ホストの動画に追従中': 'Following the host’s playback',
    'ホストが一時停止中': 'The host has paused playback',
    '個別視聴・ホストへの追従を停止しました': 'Watching independently. Playback is no longer synced.',
    'ホストの最新位置を取得中': 'Getting the host’s current playback position',
    'ホストのページを読み込み中': 'The host’s page is loading',
    'ホストの動画を待っています': 'Waiting for the host’s video',
    'ホストの動画に復帰できませんでした': 'Could not reconnect to the host’s video.',
    '動画の再生位置': 'video position',
    '配信時刻で推定': 'estimated from broadcast time',
    '配信内の時刻で推定': 'estimated from stream position',
    '各端末のライブ端から概算': 'estimated from each player’s live edge',

    // Actionable feedback from the watch tab, room and extension worker.
    'YouTubeの動画を開いてください': 'Open a YouTube video.',
    '使用中のルームから退出してから作成してください': 'Leave your current room before creating another one.',
    '招待リンクを確認してください': 'Check your sync link.',
    'このルームは別のタブで開いています': 'This room is open in another tab.',
    'このルームは別のタブで開いています。先に開いたYouTubeタブで視聴を続けてください。':
      'This room is already open. Continue watching in the original YouTube tab.',
    '視聴タブがありません': 'No YouTube watch tab is open.',
    '別のタブでルームを使用中': 'A room is open in another tab.',
    '不明な操作です': 'Unknown action.',
    'ルームの操作に失敗しました': 'Could not complete the room action.',
    '動画の視聴ページで押してください。': 'Open a YouTube watch page to use this action.',
    '招待リンクの形式を確認してください。': 'Check the format of the sync link.',
    '招待先のYouTubeタブを確認できませんでした。': 'Could not find the YouTube tab for this sync link.',
    '拡張との接続に失敗しました。ページを再読み込みしてください。': 'Could not reach SideByScene. Reload the YouTube page.',
    'この形式の同期リンクには対応していません。双方のSideBySceneを更新してください。':
      'This sync link uses an unsupported format. Update SideByScene on both devices.',
    '同期リンクが不完全か、形式が違います。ホストに「同期リンク」からコピーし直してもらってください。':
      'This sync link is incomplete or invalid. Ask the host to copy a new link using “Sync link”.',
    '同期リンクを開けませんでした。SideBySceneが有効なことを確認し、ホストから届いたリンクをもう一度開いてください。':
      'Could not open the sync link. Make sure SideByScene is enabled, then open the host’s link again.'
  };

  function display(text) {
    if (typeof text !== 'string' || !text.trim()) return '';
    if (Object.hasOwn(messages, text)) return messages[text];
    // For live playback the player appends the clock basis to its status.
    const [status, basis, extra] = text.split('・');
    if (basis && extra === undefined && Object.hasOwn(messages, status) && Object.hasOwn(messages, basis)) {
      return messages[status] + ' · ' + messages[basis];
    }
    // Preserve English UI and browser messages. Do not surface unrecognized
    // localized strings from a different release as an English status.
    return /[^\x20-\x7e\n\t\u00b7\u2010-\u2015\u2018-\u201d\u2026]/u.test(text) ? 'Details unavailable.' : text;
  }

  globalThis.SideBySceneEnglish = Object.freeze({ display });
})();
