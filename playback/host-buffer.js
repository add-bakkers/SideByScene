// ルーム開始時または設定変更時に、ホストが取得済みの本編を少し手前から再生する。
// buffered は取得済み区間、seekable は移動可能区間。どちらも動画要素の秒数。
(() => {
  'use strict';

  const MINIMUM_REWIND_SECONDS = 0.75;
  const STARTUP_WINDOW_SECONDS = 12;

  function containsInterval(timeRanges, start, end) {
    for (let index = 0; index < timeRanges.length; index++) {
      if (timeRanges.start(index) <= start && end <= timeRanges.end(index)) return true;
    }
    return false;
  }

  function bufferedEndAt(video) {
    const ranges = video.buffered;
    for (let index = 0; index < ranges.length; index++) {
      if (ranges.start(index) <= video.currentTime && video.currentTime <= ranges.end(index)) {
        return ranges.end(index);
      }
    }
    return null;
  }

  function create(startedAt, goal) {
    if (!Number.isInteger(goal) || goal < 1 || goal > 30) return null;
    let finished = false;

    function cancel() {
      finished = true;
    }

    function prepare({video, youtube, sample, now}) {
      if (finished) return false;
      // 時計の測定とメタデータの初期化に少し時間を渡す。後から突然巻き戻さない。
      if (now > startedAt + STARTUP_WINDOW_SECONDS) cancel();
      if (finished || now < startedAt + 1) return false;
      if (sample.kind !== 'live' || sample.state !== 'playing' || !video || !youtube?.id ||
          youtube.id !== sample.videoId || youtube.ended || youtube.ad || video.readyState < 3 ||
          video.paused || video.seeking || video.ended || !video.buffered) return false;
      if (youtube.dvr === false) { cancel(); return false; }

      // 既に遅延視聴中なら、ホストが選んでいる位置を優先する。
      const distanceFromEdge = sample.edgeOffset;
      if (!Number.isFinite(distanceFromEdge)) return false;
      const seekable = video.seekable;
      if (!seekable.length) return false;
      const localEdgeDistance = seekable.end(seekable.length - 1) - video.currentTime;
      if (distanceFromEdge >= goal || localEdgeDistance >= goal) {
        cancel();
        return false;
      }

      const bufferEnd = bufferedEndAt(video);
      if (bufferEnd === null) return false;
      const target = bufferEnd - goal;
      if (video.currentTime - target < MINIMUM_REWIND_SECONDS) { cancel(); return false; }
      if (!containsInterval(video.buffered, target, bufferEnd) ||
          !containsInterval(video.seekable, target, video.currentTime)) return false;

      // 成否にかかわらず試行は一度。プレイヤーの自動調整や手動シークと競合しない。
      cancel();
      try {
        video.currentTime = target;
        return true;
      } catch {
        return false;
      }
    }

    return {prepare, cancel, get pending() { return !finished; }};
  }

  globalThis.SideBySceneHostBuffer = Object.freeze({create});
})();
