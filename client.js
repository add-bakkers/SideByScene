// 視聴タブ側の入口。招待URLを受け取り、ルームから届く指示をこの動画のプレイヤーに渡す。
(() => {
  'use strict';

  const videoId = globalThis.SideBySceneWatchPage.videoId;
  const INVITATION_FRAGMENT = /^#ls=3\.([\w-]{22})\.([\w-]{43})\.([\w-]{43})$/;
  const RETRY_DELAYS = [100, 250, 500, 1000, 2000, 3000];
  let active = null;
  let lastUrl = '';
  let visitNumber = 0;
  let currentVideo = '';
  let cancelHold;
  let joinProblem = null;
  // document_startで異常が分かっても、後から描画される視聴画面とポップアップで同じ案内を出せる。
  // この通知は拡張の隔離環境内のみに置き、ページやコンソールには招待値を流さない。
  const feedbackEvents = new EventTarget();
  function setJoinProblem(id, message) {
    joinProblem = message ? { id, message } : null;
    feedbackEvents.dispatchEvent(new Event('change'));
  }
  globalThis.SideBySceneJoinFeedback = {
    events: feedbackEvents,
    current: () => joinProblem?.id === videoId() ? joinProblem : null,
    clear: () => { if (joinProblem) setJoinProblem('', ''); }
  };

  function sendEvent(type, data = {}) {
    try {
      return chrome.runtime.sendMessage({ scope: 'client', type, videoId: videoId(), ...data }).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  function stopPlayer() {
    if (!active) return;
    clearInterval(active.watchdog);
    active = null;
    globalThis.WatchPlayer.stop();
  }

  function startPlayer({ role, videoId: id, sessionId, allowHostBuffer = false, settings, following }) {
    if (!['host', 'guest'].includes(role) || !id || id !== videoId() || !sessionId) return;
    if (active?.sessionId === sessionId && active.videoId === id && active.role === role) return;
    if (active) stopPlayer();
    const session = { role, videoId: id, sessionId, revision: 0 };
    active = session;

    // 退出済みのプレイヤーから遅れて届いたイベントを、新しいルームへ送らない。
    function publish(type, data = {}) {
      if (active === session) void sendEvent(type, { ...data, sessionId });
    }
    globalThis.WatchPlayer.start(role, {
      onSample(sample) {
        if (role === 'host' && sample.videoId === id) publish('sample', { sample });
      },
      onStatus(status) { publish('localStatus', { status }); },
      onDetach() { if (role === 'guest') publish('detach'); },
      onEnded() { if (role === 'host') publish('ended'); }
    }, { allowHostBuffer, settings, following });

    // Only a room tab checks liveness. If the worker restarted or the extension
    // was reloaded, release any pause or speed correction owned by this session.
    session.watchdog = setInterval(async () => {
      if (active !== session) return;
      const result = await sendEvent('status');
      if (active === session && (!result || result.ok && result.sessionId !== sessionId)) stopPlayer();
    }, 12000);
  }

  function handlePlayerCommand(command) {
    const id = videoId();
    if (command.videoId && command.videoId !== id && command.type !== 'stop') return false;
    if (command.type === 'start') {
      startPlayer(command);
      return true;
    }
    if (!active || command.sessionId !== active.sessionId) return false;

    switch (command.type) {
      case 'apply':
        if (active.role === 'guest' && command.sample?.videoId === id && command.revision >= active.revision) {
          active.revision = command.revision;
          globalThis.WatchPlayer.configure(command.settings);
          globalThis.WatchPlayer.apply(command.sample, Number(command.elapsedSeconds) || 0);
        }
        break;
      case 'configure':
        globalThis.WatchPlayer.configure(command.settings);
        break;
      case 'probe':
        if (active.role === 'host') {
          const sample = globalThis.WatchPlayer.snapshot();
          if (sample?.videoId === id) void sendEvent('sample', { sample, sessionId: active.sessionId });
        }
        break;
      case 'follow':
        if (active.role === 'guest' && command.following !== false) globalThis.WatchPlayer.follow();
        break;
      case 'stop':
        stopPlayer();
        break;
      default:
        return false;
    }
    return true;
  }

  chrome.runtime.onMessage.addListener((command, sender, reply) => {
    if (sender.id !== chrome.runtime.id || command?.scope !== 'player') return;
    try { reply({ ok: handlePlayerCommand(command) }); }
    catch { reply({ ok: false }); }
  });

  function takeInvitation(url, id) {
    if (!id || !url.hash.startsWith('#ls=')) return null;
    const match = INVITATION_FRAGMENT.exec(url.hash);
    // 鍵を読み取ったら、動画や履歴の位置を変えずにアドレスバーから取り除く。
    try { history.replaceState(history.state, '', url.pathname + url.search); }
    catch { /* URLを書き換えられなくても参加できる。 */ }
    if (!match) {
      const message = /^#ls=\d+\./.test(url.hash) && !url.hash.startsWith('#ls=3.')
        ? 'この形式の同期リンクには対応していません。双方のSideBySceneを更新してください。'
        : '同期リンクが不完全か、形式が違います。ホストに「同期リンク」からコピーし直してもらってください。';
      setJoinProblem(id, message);
      return null;
    }
    if (joinProblem) setJoinProblem('', '');
    const [, room, secret, host] = match;
    return { room, secret, host, video: id };
  }

  async function visit(force = false) {
    if (!force && lastUrl === location.href) return;
    const url = new URL(location.href);
    const id = videoId(url);
    if (joinProblem && joinProblem.id !== id) setJoinProblem('', '');
    const invite = takeInvitation(url, id);
    lastUrl = location.href;
    // 同じ動画のクエリ変更は、進行中の参加をrestoreで上書きしない。
    // 別動画への移動、新しい招待、履歴からの復帰では新たに処理する。
    if (!force && id === currentVideo && !url.hash.startsWith('#ls=')) return;
    const thisVisit = ++visitNumber;
    currentVideo = id;
    cancelHold?.();
    cancelHold = null;

    if (active && id !== active.videoId) {
      stopPlayer();
      await sendEvent('navigated');
      if (thisVisit !== visitNumber) return;
    }
    if (!id || (!force && !invite) || (url.hash.startsWith('#ls=') && !invite)) return;
    if (invite && !active) cancelHold = globalThis.WatchPlayer.prepareGuest();
    let room;
    for (let attempt = 0; ; attempt++) {
      if (thisVisit !== visitNumber || id !== videoId()) return;
      room = invite ? await sendEvent('join', { invite }) : await sendEvent('restore');
      if (thisVisit !== visitNumber || id !== videoId()) return;
      if ((room && !room.retry) || attempt >= RETRY_DELAYS.length) break;
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS[attempt]));
    }
    if (room?.ok && room.videoId === id) startPlayer(room);
    cancelHold?.();
    cancelHold = null;
    if (!room?.ok) {
      if (invite) setJoinProblem(id, '同期リンクを開けませんでした。SideBySceneが有効なことを確認し、ホストから届いたリンクをもう一度開いてください。');
      return;
    }
    if (invite && room.joinIssue === 'other-tab') {
      setJoinProblem(id, room.status + '。先に開いたYouTubeタブで視聴を続けてください。');
      return;
    }
  }

  void visit(true);
  for (const event of ['yt-navigate-finish', 'yt-page-data-updated', 'hashchange', 'popstate']) {
    window.addEventListener(event, () => { void visit(); }, true);
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted) stopPlayer();
    void visit(event.persisted);
  }, true);
  // History updates need no idle polling. Defer our own fragment removal.
  window.navigation?.addEventListener('currententrychange', () => queueMicrotask(() => void visit()));
})();
