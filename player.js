(() => {
  'use strict';

  const finite = Number.isFinite;
  const monotonic = () => performance.now() / 1000;
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const SYNC_INTERVAL_MS = 3000;
  const RETRY_MS = 200;
  const HOST_SAMPLE_EXPIRY_SECONDS = 2 * SYNC_INTERVAL_MS / 1000;
  const MEDIA_EVENTS = [
    'play', 'playing', 'pause', 'waiting', 'stalled', 'seeking', 'seeked',
    'loadedmetadata', 'loadeddata', 'canplay', 'emptied', 'ended'
  ];
  const {normalize} = globalThis.SideBySceneSettings;
  const {resetClock, measurePosition, mapGuestTarget} = globalThis.SideBySceneTimeline;
  let active = null;

  const pageVideoId = globalThis.SideBySceneWatchPage.videoId;

  function readYouTube() {
    let data = null;
    function receive(event) {
      if (typeof event.detail !== 'string' || event.detail.length > 1500) return;
      try { data = JSON.parse(event.detail); } catch { /* Adapter not ready. */ }
    }
    document.addEventListener('sidebyscene-player-read-v1', receive);
    try { document.dispatchEvent(new Event('sidebyscene-read-player-v1')); }
    finally { document.removeEventListener('sidebyscene-player-read-v1', receive); }
    return data;
  }

  function sendStatus(session, label) {
    if (session.status === label) return;
    session.status = label;
    session.callbacks.onStatus?.(label);
  }

  function seekableRanges(video) {
    const ranges = [];
    for (let i = 0; i < video.seekable.length; i++) {
      const start = video.seekable.start(i), end = video.seekable.end(i);
      if (finite(start) && finite(end) && end > start) ranges.push([start, end]);
    }
    return ranges;
  }

  function currentVideo(root) {
    return root?.querySelector('video.html5-main-video') || root?.querySelector('video') || null;
  }

  function matchesVideo(session, root, youtube) {
    if (session.videoId !== pageVideoId()) return false;
    // During SPA navigation, the URL can change while the previous video is
    // still playing. Use the DOM as a fallback when player data is unavailable.
    const id = youtube?.id || root?.closest('ytd-watch-flexy[video-id]')?.getAttribute('video-id');
    return !id || id === session.videoId;
  }

  function observeVideoElement(session, next) {
    if (next === session.video) return;
    session.mediaListeners?.abort();
    restoreRate(session);
    session.video = next;
    session.ownedPause = false;
    session.userRate = null;
    session.writtenRate = null;
    session.blocked = false;
    session.playRequest = null;
    session.expectedToggle = null;
    session.expectedSeek = null;
    session.seekingUntil = 0;
    session.lastSeekError = null;
    session.failedSeeks = 0;
    session.stoppedSince = null;
    session.lastProgress = null;
    session.waiting = false;
    session.wasAd = false;
    session.hasFollowedHost = false;
    resetClock(session);
    if (!next) return;
    const aborter = session.mediaListeners = new AbortController();
    const onEvent = event => onMediaEvent(session, event);
    const options = {signal: aborter.signal};
    for (const type of MEDIA_EVENTS) next.addEventListener(type, onEvent, options);
    if (session.role === 'host') next.addEventListener('ratechange', onEvent, options);
  }

  // 動画要素とYouTubeの公開画面から、現在表示している本編の状態を読み取る。
  function observePlayer(session) {
    const root = document.getElementById('movie_player');
    const video = currentVideo(root);
    observeVideoElement(session, video);
    const now = monotonic();
    const youtube = video ? readYouTube() : null;
    const matching = matchesVideo(session, root, youtube);
    const ad = Boolean(root?.matches('.ad-showing, .ad-interrupting') || youtube?.ad);
    const liveBadge = root?.querySelector('.ytp-live-badge');
    const visibleLive = liveBadge && liveBadge.getClientRects().length > 0;
    const live = Boolean(youtube?.live || root?.classList.contains('ytp-live') || visibleLive || video?.duration === Infinity);
    const kind = live ? 'live' : 'vod';
    const ranges = video ? seekableRanges(video) : [];
    const seenLive = session.seenLive;
    if (matching && !ad && live) session.seenLive = true;

    if (seenLive && matching && !ad && (youtube?.ended || video?.ended) && !session.endedSent) {
      session.endedSent = true;
      queueMicrotask(() => { if (active === session) session.callbacks.onEnded?.(); });
    }
    if (ad && !session.wasAd) {
      resetClock(session);
      restoreRate(session);
      session.playRequest = null;
      session.ownedPause = false;
      session.hasFollowedHost = false;
      session.waiting = false;
    }
    session.wasAd = ad;

    let reason = '';
    if (!matching) reason = '別の動画または読込中';
    else if (!video || video.readyState < 1 || !finite(video.currentTime)) reason = '動画を読み込み中';
    else if (ad) reason = '広告の終了を待機中';
    else if (video.seeking) reason = 'シーク中';
    else if (!video.paused && !video.ended) {
      if (session.lastProgress === null || Math.abs(session.lastProgress - video.currentTime) > 0.025) {
        session.lastProgress = video.currentTime;
        session.stoppedSince = now;
        if (video.readyState >= 3) session.waiting = false;
      }
      const secondsWithoutProgress = now - (session.stoppedSince ?? now);
      const playerIsBuffering = video.readyState < 3 || youtube?.playerState === 3;
      if (session.waiting || (playerIsBuffering && secondsWithoutProgress > 0.3) || secondsWithoutProgress > 1.4) {
        reason = 'バッファリング中';
      }
    } else {
      session.stoppedSince = now;
      session.lastProgress = video.currentTime;
    }
    const timeline = measurePosition(session, {
      video: matching && !ad ? video : null, youtube, ranges, live, now
    });
    if (!reason && timeline.basis === 'unverified') reason = '動画の時間軸を確認中';
    let state = 'playing';
    if (reason) state = 'waiting';
    else if (video.paused || video.ended) state = 'paused';

    const sample = {
      videoId: session.videoId, kind, state, reason,
      rate: finite(video?.playbackRate) ? video.playbackRate : 1,
      ...timeline
    };
    return {video, youtube, ranges, ad, matching, sample, now};
  }

  function hostSnapshot(session, observed) {
    const {sample, now} = observed;
    if (sample.state !== 'waiting') {
      session.lastGood = {sample: {...sample}, at: now};
      return sample;
    }
    // A stalled frame is the best known hold point. Any ad clock, partially
    // loaded clock, or in-flight seek must instead use the previous programme sample.
    if (sample.reason === 'バッファリング中' && sample.basis !== 'unverified') return sample;
    if (!session.lastGood) return {...sample, basis: 'unverified', position: 0, streamPosition: null, edgeOffset: null};
    const hold = {...session.lastGood.sample, state: 'waiting', reason: sample.reason};
    if (hold.basis === 'broadcast') hold.wallTime = Date.now() / 1000;
    if (finite(hold.edgeOffset)) {
      hold.edgeOffset += now - session.lastGood.at;
      if (hold.basis === 'live-offset') hold.position = hold.edgeOffset;
    }
    return hold;
  }

  function restoreRate(session) {
    const video = session.video;
    if (video && session.userRate !== null && session.writtenRate !== null && Math.abs(video.playbackRate - session.writtenRate) < 0.001) {
      try { video.playbackRate = session.userRate; } catch { /* Player may have been replaced. */ }
    }
    session.userRate = null;
    session.writtenRate = null;
  }

  function writeRate(session, target) {
    const video = session.video;
    if (Math.abs(video.playbackRate - target) < 0.002) return;
    if (session.userRate === null || session.writtenRate !== null && Math.abs(video.playbackRate - session.writtenRate) > 0.002) session.userRate = video.playbackRate;
    try { video.playbackRate = target; session.writtenRate = video.playbackRate; } catch { /* Seek correction remains available. */ }
  }

  function requestPlay(session, video) {
    if (session.blocked || session.playRequest || !video.paused || video.ended) return;
    let promise;
    session.expectedToggle = {type: 'play', until: monotonic() + 0.8};
    try { promise = video.play(); } catch { return; }
    const request = {};
    session.playRequest = request;
    Promise.resolve(promise).catch(error => {
      if (active !== session || session.video !== video || session.playRequest !== request) return;
      if (error?.name === 'NotAllowedError') {
        session.blocked = true;
        sendStatus(session, 'YouTubeの再生ボタンを押してください');
      }
    }).finally(() => { if (session.playRequest === request) session.playRequest = null; });
  }

  function hold(session, video) {
    // An earlier play() rejection must not overwrite a newer host pause.
    session.playRequest = null;
    if (video.paused) return;
    session.ownedPause = true;
    session.expectedToggle = {type: 'pause', until: monotonic() + 0.8};
    video.pause();
  }

  function release(session, resume) {
    const video = session.video;
    restoreRate(session);
    if (resume && session.videoId === pageVideoId() && session.ownedPause && video?.paused && !video.ended) {
      const root = document.getElementById('movie_player');
      const youtube = readYouTube();
      if (currentVideo(root) === video && !root.matches('.ad-showing,.ad-interrupting') &&
          !youtube?.ad && matchesVideo(session, root, youtube)) {
        try { Promise.resolve(video.play()).catch(() => {}); } catch { /* Native play button remains available. */ }
      }
    }
    session.ownedPause = false;
    session.playRequest = null;
    session.blocked = false;
  }

  // 初期化や広告の終了時は、seekable の確定がメディアイベントより遅れることがある。
  // 準備でき次第このタイマーは打ち切り、以後はホストの通知と操作イベントだけで追従する。
  function retryWhenReady(session, status) {
    if (status) sendStatus(session, status);
    if (session.retryTimer == null) {
      session.retryTimer = setTimeout(() => updatePlayback(session), RETRY_MS);
    }
  }

  function expireSample(session) {
    if (active !== session || session.detached) return;
    restoreRate(session);
    sendStatus(session, 'ホストの最新状態を待機中');
  }

  // ゲストは届いた時刻を自分の動画上の秒数に変換してから、停止・シーク・再生する。
  function followHostSample(session, observation) {
    const {video, sample: local, now, ad, matching, ranges, youtube} = observation;
    if (session.intent?.until >= now) return;
    if (!video || !matching) return retryWhenReady(session, '対象の動画を読み込み中');
    if (ad) return retryWhenReady(session, '自分の広告の終了を待機中');
    // A play event can precede loadedmetadata. Hold a confirmed main video
    // immediately instead of letting it start at zero during a cold join.
    if (!session.hasFollowedHost && video.readyState < 1 && youtube?.id === session.videoId) {
      hold(session, video);
    }
    if (video.readyState < 1 || video.seeking || local.reason === 'バッファリング中') {
      return retryWhenReady(session, '自分のプレイヤーを読み込み中');
    }

    // 招待から入ったゲストの本編だけを止める。もともと停止中なら停止の所有権を取らない。
    // 最初の状態が届くまではユーザーが再生を押しても個別視聴に切り替えない。
    if (!session.remote) {
      hold(session, video);
      return;
    }
    const remote = session.remote.sample;
    const age = session.remote.age + now - session.remote.at;
    if (age >= HOST_SAMPLE_EXPIRY_SECONDS) return expireSample(session);
    if (session.blocked && remote.state === 'playing') {
      sendStatus(session, 'YouTubeの再生ボタンを押してください'); return;
    }
    if (local.kind !== remote.kind) {
      if (!session.hasFollowedHost) hold(session, video);
      return retryWhenReady(session, '動画の種類を確認中');
    }
    if (remote.state !== 'playing') hold(session, video);
    const target = remote.basis !== 'unverified' && mapGuestTarget(session, observation, remote, age);
    if (!target || !finite(target.time)) {
      if (!session.hasFollowedHost) hold(session, video);
      restoreRate(session);
      if (remote.basis === 'unverified') return sendStatus(session, 'ホストの本編再開を待機中');
      return retryWhenReady(session, '時間軸を確認中');
    }

    // Leave an expired DVR position alone. Seeking repeatedly to the nearest end
    // would silently show the guest a different play.
    const range = ranges.find(([first, last]) => target.time >= first - 0.15 && target.time <= last + 0.5);
    const delta = target.time - video.currentTime;
    const needsSeek = Math.abs(delta) > (remote.state === 'playing' ? session.settings.seekThreshold : 0.12);
    if (!needsSeek || !finite(session.lastSeekError) || Math.abs(delta - session.lastSeekError) > 0.8) session.failedSeeks = 0;
    if (needsSeek && (!range || remote.kind === 'live' && youtube?.dvr === false)) {
      restoreRate(session);
      if (remote.kind === 'live' && (youtube?.dvr === false || ranges.length)) {
        if (remote.state === 'playing') release(session, true);
        return sendStatus(session, '現在のDVR範囲ではホストの位置に移動できません');
      }
      if (!session.hasFollowedHost) hold(session, video);
      return retryWhenReady(session, 'ホストの位置を読み込み中');
    }
    if (needsSeek) {
      if (now < session.seekingUntil) return retryWhenReady(session);
      if (session.failedSeeks >= 3) {
        restoreRate(session);
        sendStatus(session, 'このプレイヤーではホストの位置に移動できません');
        return;
      }
      session.lastSeekError = delta;
      session.failedSeeks++;
      session.seekingUntil = now + 0.9;
      const time = clamp(target.time, range[0], Math.max(range[0], range[1] - 0.015));
      session.expectedSeek = {time, until: now + 0.8};
      try { video.currentTime = time; }
      catch { return retryWhenReady(session, 'プレイヤーのシークを待機中'); }
    }
    // 最初に使える目標位置を適用するまでは、参加時の再生クリックを追従解除と見なさない。
    session.hasFollowedHost = true;
    if (remote.state === 'playing') {
      const trim = session.settings.adjustSpeed && !needsSeek && Math.abs(delta) > 0.20 ? Math.sign(delta) * 0.05 : 0;
      writeRate(session, clamp(remote.rate * (1 + trim), 0.25, 4));
      requestPlay(session, video);
      if (!video.paused) session.ownedPause = false;
      sendStatus(session, remote.kind === 'live' ? '追従を調整中・' + target.mode : 'ホストの動画に追従中');
    } else {
      restoreRate(session);
      const label = remote.state === 'paused' ? 'ホストが一時停止中' : 'ホストの本編再開を待機中';
      sendStatus(session, remote.kind === 'live' ? label + '・' + target.mode : label);
    }
  }

  function updatePlayback(session, force = false) {
    clearTimeout(session.retryTimer);
    session.retryTimer = null;
    if (active !== session || session.detached || session.videoId !== pageVideoId()) return;
    const observation = observePlayer(session);
    if (session.role === 'host') {
      if (session.hostBuffer?.prepare(observation)) {
        session.forceSample = true;
        return retryWhenReady(session);
      }
      const sample = hostSnapshot(session, observation);
      const signature = [sample.kind, sample.state, sample.reason, sample.rate].join('|');
      if (force || session.forceSample || session.signature !== signature) {
        session.forceSample = false;
        session.signature = signature;
        session.callbacks.onSample?.(sample);
      }
      if (sample.state === 'waiting' || (sample.kind === 'live' && session.hostBuffer?.pending)) {
        retryWhenReady(session);
      }
      sendStatus(session, sample.reason || 'ホストとして共有中');
    } else followHostSample(session, observation);
  }

  function detach(session, resumeOwnedPause) {
    if (session.detached) return;
    session.detached = true;
    // The room stops forwarding updates while watching solo. Never jump
    // back to the pre-detach position when the guest requests a fresh sync.
    session.remote = null;
    clearTimeout(session.expiryTimer);
    clearTimeout(session.retryTimer);
    session.retryTimer = null;
    release(session, resumeOwnedPause);
    sendStatus(session, '個別視聴・ホストへの追従を停止しました');
    session.callbacks.onDetach?.();
  }

  function onMediaEvent(session, event) {
    if (active !== session || session.detached || session.videoId !== pageVideoId()) return;
    const now = monotonic();
    if (event.type === 'emptied' || event.type === 'loadedmetadata') {
      resetClock(session);
      session.stoppedSince = now;
    }
    if (event.type === 'waiting') session.waiting = true;
    if (['play','playing','pause','seeked','canplay','emptied'].includes(event.type)) session.waiting = false;
    if (session.role === 'host') {
      if ((event.type === 'seeking' || event.type === 'pause') && !session.wasAd) session.hostBuffer?.cancel();
      if (event.type === 'seeked') session.forceSample = true;
    } else {
      if (session.blocked && (event.type === 'play' || event.type === 'playing')) {
        session.blocked = false;
        session.intent = null;
      }
      const intent = session.intent;
      if (intent && intent.until >= now && !session.wasAd) {
        const ownSeek = session.expectedSeek?.until >= now && Math.abs(session.video.currentTime - session.expectedSeek.time) < 0.16;
        const ownToggle = session.expectedToggle?.until >= now && session.expectedToggle.type === event.type;
        const manualSeek = event.type === 'seeking' && intent.seek && !ownSeek;
        const manualToggle = (event.type === 'pause' || event.type === 'play') && intent.toggle && !ownToggle;
        if (manualSeek || manualToggle) { session.intent = null; detach(session, manualSeek); return; }
      }
      if (event.type === session.expectedToggle?.type) session.expectedToggle = null;
      if (event.type === 'seeked') session.expectedSeek = null;
    }
    // Coalesce the browser's seek/pause/metadata burst after all native handlers.
    if (session.eventTimer === null) session.eventTimer = setTimeout(() => {
      session.eventTimer = null;
      updatePlayback(session);
    }, 20);
  }

  function recordControlInput(session, event) {
    if (!event.isTrusted || session.detached || session.blocked || !session.video) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest('input,textarea,[contenteditable="true"],[role=textbox]')) return;
    let seek = false, toggle = false;
    if (event.type === 'keydown') {
      if (event.altKey || event.metaKey || event.ctrlKey) return;
      const key = event.key.toLowerCase();
      seek = ['j','l','arrowleft','arrowright','home','end','mediatrackprevious','mediatracknext'].includes(key) || /^[0-9]$/.test(key);
      toggle = ['k',' ','mediaplaypause','mediapause','mediaplay'].includes(key);
    } else {
      if (!target.closest('#movie_player')) return;
      seek = Boolean(target.closest('.ytp-progress-bar,.ytp-progress-bar-container,.ytp-live-badge'));
      toggle = Boolean(target.closest('video,.ytp-play-button,.ytp-large-play-button'));
    }
    if (session.role === 'host') {
      if (seek || toggle) session.hostBuffer?.cancel();
      return;
    }
    if (!session.hasFollowedHost) return;
    if (seek || toggle) session.intent = {seek, toggle, until: monotonic() + (seek ? 1.5 : 0.75)};
  }

  function stop() {
    const session = active;
    active = null;
    if (!session) return;
    clearInterval(session.timer);
    clearTimeout(session.eventTimer);
    clearTimeout(session.retryTimer);
    clearTimeout(session.expiryTimer);
    clearTimeout(session.joinTimer);
    session.listeners.abort();
    session.mediaListeners?.abort();
    if (session.role !== 'host') release(session, !session.detached);
  }

  // セッションの入口。ホストはスナップショットを送信し、ゲストは通知された位置に追従する。
  function start(role, callbacks = {}, options = {}) {
    const videoId = pageVideoId();
    // Preserve the original paused/playing state when the worker takes over
    // the temporary guest hold. A stop/start here would briefly play from zero.
    if (active?.joining && role === 'guest' && active.videoId === videoId && options.following !== false) {
      clearTimeout(active.joinTimer);
      active.joining = false;
      active.settings = normalize(options.settings);
      active.callbacks = callbacks;
      active.status = null;
      updatePlayback(active);
      return;
    }
    stop();
    if (!videoId || !['host', 'guest'].includes(role)) return;
    const settings = normalize(options.settings);
    const session = {
      role, callbacks, videoId, settings,
      hostBuffer: role === 'host' && options.allowHostBuffer === true
        ? globalThis.SideBySceneHostBuffer.create(monotonic(), settings.bufferSeconds) : null,
      listeners: new AbortController(), mediaListeners: null, hasFollowedHost: false,
      video: null, signature: '', remote: null, status: null, detached: role === 'guest' && options.following === false,
      intent: null, eventTimer: null, lastGood: null, seenLive: false, endedSent: false
    };
    active = session;
    resetClock(session);
    for (const event of ['pointerdown','pointerup','keydown']) {
      document.addEventListener(event, e => recordControlInput(session, e), {capture: true, signal: session.listeners.signal});
    }
    if (role === 'host') {
      session.timer = setInterval(() => updatePlayback(session, true), SYNC_INTERVAL_MS);
    } else {
      // 「再生」はバブルしない。YouTube が video を後から挿入・交換する場合も捕捉する。
      document.addEventListener('play', event => {
        if (session.detached || session.videoId !== pageVideoId()) return;
        if ((!session.hasFollowedHost || session.video !== event.target) &&
            currentVideo(document.getElementById('movie_player')) === event.target) updatePlayback(session);
      }, {capture: true, signal: session.listeners.signal});
    }
    updatePlayback(session, true);
  }

  function prepareGuest() {
    if (active || !pageVideoId()) return;
    start('guest');
    const session = active;
    session.joining = true;
    function cancel() {
      if (active === session && session.joining) stop();
    }
    session.joinTimer = setTimeout(cancel, 10000);
    return cancel;
  }

  function configure(input) {
    const session = active;
    if (!session) return;
    const settings = normalize(input);
    const previous = session.settings;
    session.settings = settings;
    if (session.role === 'host') {
      if (settings.bufferSeconds === previous.bufferSeconds) return;
      session.hostBuffer = globalThis.SideBySceneHostBuffer.create(monotonic(), settings.bufferSeconds);
    } else if (settings.seekThreshold === previous.seekThreshold && settings.adjustSpeed === previous.adjustSpeed) {
      return;
    }
    updatePlayback(session);
  }

  function apply(sample, elapsedSeconds = 0) {
    const session = active;
    if (!session || session.role === 'host' || !sample || sample.videoId !== session.videoId ||
        !['playing','paused','waiting'].includes(sample.state) || !['vod','live'].includes(sample.kind) ||
        !['media','broadcast','stream','live-offset','unverified'].includes(sample.basis) ||
        !finite(sample.position) || !finite(sample.rate) || sample.rate <= 0 || sample.rate > 16) return;
    const previous = session.remote;
    const now = monotonic();
    const age = finite(elapsedSeconds) ? Math.max(0, elapsedSeconds) : 0;
    // A normal 3-second step in the host position is not a new seek.
    if (previous && hostChangedPosition(previous, sample, now - age)) {
      session.seekingUntil = 0;
      session.failedSeeks = 0;
    }
    session.remote = {sample: {...sample}, age, at: now};
    clearTimeout(session.expiryTimer);
    if (age < HOST_SAMPLE_EXPIRY_SECONDS) {
      session.expiryTimer = setTimeout(() => expireSample(session), (HOST_SAMPLE_EXPIRY_SECONDS - age) * 1000);
    }
    updatePlayback(session);
  }

  function hostChangedPosition(previous, sample, sampledAt) {
    const old = previous.sample;
    if (sample.state !== old.state || sample.basis !== old.basis) return true;
    const elapsed = sampledAt - previous.at + previous.age;
    const advance = old.state === 'playing' ? elapsed * old.rate : 0;
    const expected = old.position + (old.basis === 'live-offset' ? elapsed - advance : advance);
    return Math.abs(sample.position - expected) > 0.8;
  }

  function follow() {
    if (!active || active.role === 'host') return;
    active.detached = false;
    active.intent = null;
    active.hasFollowedHost = false;
    active.seekingUntil = 0;
    active.failedSeeks = 0;
    sendStatus(active, 'ホストの最新位置を取得中');
    updatePlayback(active);
  }

  globalThis.WatchPlayer = {
    start, prepareGuest, stop, configure, apply, follow,
    snapshot() {
      if (active?.role !== 'host' || active.videoId !== pageVideoId()) return null;
      return hostSnapshot(active, observePlayer(active));
    }
  };
})();
