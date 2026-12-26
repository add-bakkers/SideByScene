/* Read-only adapter for YouTube's watch-page player. Keep extension privileges and
   all playback commands out of the page world. Missing/private fields are optional. */
(() => {
  'use strict';
  const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
  function call(player, name) {
    try { return typeof player[name] === 'function' ? player[name]() : null; }
    catch { return null; }
  }

  document.addEventListener('sidebyscene-read-player-v1', () => {
    const player = document.getElementById('movie_player');
    if (!player) return;
    const data = call(player, 'getVideoData') || {};
    const response = call(player, 'getPlayerResponse') || {};
    const details = response.microformat?.playerMicroformatRenderer?.liveBroadcastDetails;
    const stats = call(player, 'getStatsForNerds') || {};
    const progress = call(player, 'getProgressState') || {};
    const id = data.video_id || response.videoDetails?.videoId;
    if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) return;
    const latencyValue = stats.live_latency_secs;
    const liveLatency = latencyValue === '' || latencyValue == null ? null : finite(Number.parseFloat(latencyValue));
    const ended = Boolean(details?.endTimestamp && details.isLiveNow !== true);
    const live = !ended && (details?.isLiveNow === true || data.isLive === true ||
      progress.isLive === true || stats.live_latency_style === '' && liveLatency !== null ||
      player.classList.contains('ytp-live'));
    const dvrFlag = response.playabilityStatus?.liveStreamability?.liveStreamabilityRenderer?.dvrEnabled;
    const sample = {
      id, live, ended,
      program: finite(progress.current),
      edge: finite(progress.seekableEnd),
      first: finite(progress.seekableStart),
      atHead: progress.isAtLiveHead === true,
      latency: liveLatency,
      dvr: typeof dvrFlag === 'boolean' ? dvrFlag : null,
      playerState: finite(call(player, 'getPlayerState')),
      ad: player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting')
    };
    document.dispatchEvent(new CustomEvent('sidebyscene-player-read-v1', {detail: JSON.stringify(sample)}));
  });
})();
