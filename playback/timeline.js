// ライブ映像には端末ごとに異なる時間原点がある。共通位置をゲストの動画の秒数に写す。
(() => {
  'use strict';
  const finite = Number.isFinite;

  function resetClock(session) {
    session.offsets = [];
    session.utcOffset = null;
    session.lastOffsetSample = -Infinity;
    session.nativeDelta = null;
  }

  // At the live head only, YouTube's measured end-to-end latency relates the
  // displayed frame to wall time. Never treat a raw element offset as UTC.
  function observeClock(session, youtube, video, now) {
    if (!youtube) return;
    if (finite(youtube.program)) {
      const delta = youtube.program - video.currentTime;
      if (finite(session.nativeDelta) && Math.abs(session.nativeDelta - delta) > 2) resetClock(session);
      session.nativeDelta = delta;
    }
    if (!youtube.atHead || video.paused || video.seeking || video.readyState < 3 ||
        !finite(youtube.latency) || youtube.latency < 0 || youtube.latency > 120 ||
        now - session.lastOffsetSample < 0.24) return;
    session.lastOffsetSample = now;
    const offset = Date.now() / 1000 - youtube.latency - video.currentTime;
    if (session.offsets.length && Math.abs(session.offsets.at(-1) - offset) > 1.5) {
      session.utcOffset = null;
      session.offsets = [];
    }
    session.offsets.push(offset);
    if (session.offsets.length > 9) session.offsets.shift();
    if (session.offsets.length >= 4 && Math.max(...session.offsets) - Math.min(...session.offsets) < 1.25) {
      const sorted = [...session.offsets].sort((a, b) => a - b);
      session.utcOffset = sorted[Math.floor(sorted.length / 2)];
    }
  }

  // 観測値の基準を添えて送る。広告中や時刻未確定なら本編の位置を作らない。
  function measurePosition(session, {video, youtube, ranges, live, now}) {
    const result = {basis: 'unverified', position: 0, streamPosition: null, edgeOffset: null};
    if (!video || video.readyState < 1 || !finite(video.currentTime)) return result;

    if (!live) {
      if (finite(video.duration) && video.duration > 0) {
        result.basis = 'media';
        result.position = video.currentTime;
      }
      return result;
    }

    observeClock(session, youtube, video, now);
    result.streamPosition = finite(youtube?.program) ? youtube.program : null;
    if (finite(youtube?.edge) && result.streamPosition !== null) {
      result.edgeOffset = Math.max(0, youtube.edge - result.streamPosition);
    } else if (ranges.length) {
      result.edgeOffset = Math.max(0, ranges.at(-1)[1] - video.currentTime);
    }

    if (finite(session.utcOffset)) {
      result.basis = 'broadcast';
      result.position = session.utcOffset + video.currentTime;
      result.wallTime = Date.now() / 1000;
    } else if (result.streamPosition !== null) {
      result.basis = 'stream';
      result.position = result.streamPosition;
    } else if (result.edgeOffset !== null) {
      result.basis = 'live-offset';
      result.position = result.edgeOffset;
    }
    return result;
  }

  // 受信側は自分も観測できた基準を選び、その秒数を動画要素の currentTime に戻す。
  function mapGuestTarget(session, observation, remote, age) {
    const {video, youtube, ranges} = observation;
    const advancement = remote.state === 'playing' ? age * remote.rate : 0;
    if (remote.kind === 'vod') {
      return remote.basis === 'media' ? {time: remote.position + advancement, mode: '動画の再生位置'} : null;
    }
    if (remote.basis === 'broadcast' && finite(session.utcOffset) && finite(remote.wallTime)) {
      // Each wall clock is only a local reference. Pair the host's own position
      // and clock sample, then use the independently measured transport age.
      const apparentLag = remote.wallTime - remote.position;
      const targetOnLocalClock = Date.now() / 1000 - age - apparentLag + advancement;
      return {time: targetOnLocalClock - session.utcOffset, mode: '配信時刻で推定'};
    }
    const remoteStream = remote.streamPosition ?? (remote.basis === 'stream' ? remote.position : null);
    if (finite(remoteStream) && finite(youtube?.program)) {
      return {time: video.currentTime + remoteStream - youtube.program + advancement, mode: '配信内の時刻で推定'};
    }
    const offset = remote.edgeOffset ?? (remote.basis === 'live-offset' ? remote.position : null);
    if (!finite(offset)) return null;
    const localEdge = finite(youtube?.edge) && finite(youtube?.program) ?
      video.currentTime + youtube.edge - youtube.program : ranges.at(-1)?.[1];
    if (!finite(localEdge)) return null;
    return {time: localEdge - offset - age + advancement, mode: '各端末のライブ端から概算'};
  }

  globalThis.SideBySceneTimeline = Object.freeze({resetClock, measurePosition, mapGuestTarget});
})();
