(() => {
  'use strict';

  if (globalThis.__sideBySceneUiInstalled) return;
  globalThis.__sideBySceneUiInstalled = true;

  // YouTubeが操作欄を作り直しても「共有」の隣に同じボタンを差し戻す。
  const BUTTON_ID = 'rs-yt-invite';
  const CONTROLS_ID = 'rs-yt-controls';
  const { display } = globalThis.SideBySceneEnglish;
  const { maxGuests, guestCount } = globalThis.SideBySceneRoomCapacity;
  const settingsEditor = globalThis.SideBySceneHostSettings;
  const actionRoots = [
    'ytd-watch-metadata #actions',
    'ytd-video-primary-info-renderer #menu',
    'ytd-watch-metadata #top-level-buttons-computed',
  ].join(',');
  // YouTubeの共有ボタンに識別子が付かない場合は、翻訳されたラベルを使う。
  const shareLabels = new Set([
    '共有', 'シェア', 'share', '공유', '分享', '共享', 'teilen', 'partager',
    'compartir', 'compartilhar', 'partilhar', 'condividi', 'delen', 'dela', 'del',
    'udostępnij', 'paylaş', 'поделиться', 'поділитися', 'chia sẻ', 'bagikan',
    'kongsi', 'แชร์', 'مشاركة', 'שיתוף', 'शेयर करें', 'sdílet', 'jakaa',
  ]);
  const statusDefaults = { role: 'idle', count: 0, status: '', following: false };
  let state = { ...statusDefaults };
  let button;
  let controls;
  let roleBadge;
  let guestBadge;
  let shareButton;
  let sizeObserver;
  let notice;
  let noticeTimer;
  let mountedRoot;
  let rootObserver;
  let frame = 0;
  let currentVideo = '';
  let busy = false;
  let stateVersion = 0;
  const joinFeedback = globalThis.SideBySceneJoinFeedback;
  let lastShownProblem = null;

  const { videoId } = globalThis.SideBySceneWatchPage;

  function findShareControl(root) {
    const identified = root.querySelector('[target-id="watch-share-button"],[data-target-id="watch-share-button"]');
    if (identified) return identified.querySelector('button') || identified.querySelector('[role="button"]') || identified;
    return [...root.querySelectorAll('button,[role="button"]')].find(node =>
      [node.getAttribute('aria-label'), node.title, node.textContent].some(
        value => shareLabels.has(value?.trim().toLowerCase())
      )
    );
  }

  function shareItem(root, control) {
    // 挿入位置は「共有」と同じ階層。ボタンの内部に追加するとクリックもYouTubeに渡ってしまう。
    const row = control.closest('#top-level-buttons-computed,.yt-flexible-actions-view-model-wiz__actions');
    if (row && root.contains(row)) {
      let item = control;
      while (item.parentElement && item.parentElement !== row) item = item.parentElement;
      if (item.parentElement === row) return item;
    }
    const item = control.closest('ytd-button-renderer,yt-button-view-model,yt-button-renderer,view-model');
    return item && root.contains(item) ? item : control;
  }

  function roleLabel(guests) {
    if (state.role === 'host') {
      return guests === null ? 'Hosting' : `Hosting · ${guests}/${maxGuests} guests`;
    }
    if (state.role !== 'guest') return '';
    switch (state.guestPhase) {
      case 'connected': return 'Joined as guest';
      case 'independent': return 'Guest · Watching solo';
      case 'reconnecting': return 'Guest · Reconnecting';
      default: return 'Joining as guest';
    }
  }

  function updateButton() {
    if (!button) return;
    const guests = guestCount(state.count);
    const label = roleLabel(guests);
    const countLabel = state.role === 'guest' && guests !== null ? `${guests} ${guests === 1 ? 'guest' : 'guests'}` : '';
    const detail = [label, countLabel, display(state.status)].filter(Boolean).join(' · ');
    const title = 'Copy sync link' + (detail ? ' (' + detail + ')' : '');
    if (button.title !== title) {
      button.title = title;
    }
    button.disabled = busy;
    const hosting = state.role === 'host';
    const badge = hosting ? roleBadge : guestBadge;
    if (badge.textContent !== label) badge.textContent = label;
    roleBadge.hidden = !hosting;
    guestBadge.hidden = state.role !== 'guest';
    button.setAttribute('aria-describedby', badge.id);
  }

  function applyState(result) {
    if (!result || !['idle', 'host', 'guest'].includes(result.role)) return;
    if (result.videoId && result.videoId !== videoId()) return;
    const ended = result.role === 'idle' && result.sessionId && result.status && result.status !== '個別視聴';
    const blocked = result.role === 'guest' && result.status === 'YouTubeの再生ボタンを押してください';
    if ((ended || blocked) && result.status !== state.status) showNotice(result.status);
    stateVersion++;
    state = { ...statusDefaults, ...result };
    settingsEditor.sync(state);
    updateButton();
  }

  async function sendRoomCommand(type, data = {}) {
    let result;
    try {
      result = await chrome.runtime.sendMessage({ scope: 'ui', type, ...data }) ||
        { ok: false, error: 'SideByScene did not respond.' };
    } catch {
      result = { ok: false, error: 'Reload the YouTube tab and try again.' };
    }
    const problem = joinFeedback?.current();
    if (type === 'status' && problem && !['host', 'guest'].includes(result.role)) {
      return result.ok ? { ...result, status: problem.message } : { ...result, error: problem.message };
    }
    if (type === 'invite' && result.ok) joinFeedback?.clear();
    return result;
  }

  function editSettings(event) {
    event.preventDefault();
    if (!event.isTrusted || state.videoId !== videoId()) return;
    settingsEditor.open({
      anchor: roleBadge,
      state,
      save: data => sendRoomCommand('settings', data),
      onSaved(result) {
        applyState(result);
        showNotice('Room settings saved');
      }
    });
  }

  function clearNotice() {
    clearTimeout(noticeTimer);
    notice?.remove();
    notice = null;
  }

  function showNotice(message, manualLink) {
    clearNotice();
    notice = document.createElement('div');
    notice.className = 'rs-yt-notice';
    notice.lang = 'en';
    notice.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = display(message);
    notice.append(text);
    if (manualLink) {
      const link = document.createElement('input');
      link.type = 'text';
      link.readOnly = true;
      link.value = manualLink;
      link.setAttribute('aria-label', 'Sync link');
      link.addEventListener('focus', () => link.select());
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Close';
      close.addEventListener('click', clearNotice);
      notice.append(link, close);
    }
    (document.fullscreenElement || document.body).append(notice);
    if (manualLink) notice.querySelector('input').focus();
    else noticeTimer = setTimeout(clearNotice, 3400);
  }

  async function copyFromWatchPage(event) {
    if (!event.isTrusted || busy || !videoId()) return;
    busy = true;
    updateButton();
    const id = currentVideo;
    try {
      const result = await SideBySceneClipboard.copyInvitation(sendRoomCommand('invite'));
      if (id !== videoId()) return;
      applyState(result);
      if (result.copied) showNotice('Sync link copied');
      else showNotice('Select and copy the sync link.', result.link);
    } catch (error) {
      if (id === videoId()) showNotice(error.message);
    } finally {
      busy = false;
      updateButton();
    }
  }

  function makeButton() {
    const node = document.createElement('button');
    node.type = 'button';
    node.id = BUTTON_ID;
    node.setAttribute('dir', 'auto');
    node.setAttribute('aria-label', 'Copy sync link');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS(icon.namespaceURI, 'path');
    shape.setAttribute('d', 'M10 13.5a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 4.8l-1.8 1.8M14 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.8-1.8');
    icon.append(shape);
    const label = document.createElement('span');
    label.textContent = 'Sync link';
    node.append(icon, label);
    node.addEventListener('click', copyFromWatchPage);
    return node;
  }

  // 共有ボタンはレイアウトやYouTubeの表示設定で高さが変わる。
  // 外側のレンダラーには余白があるため、クリックできる要素の高さを使う。
  function matchShareHeight(target) {
    if (target === shareButton) return;
    sizeObserver?.disconnect();
    shareButton = target;
    if (!target) return;
    function measure() {
      if (shareButton !== target) return;
      const height = target.offsetHeight || target.getBoundingClientRect().height;
      if (height > 0) controls.style.setProperty('--rs-share-height', height + 'px');
    }
    measure();
    sizeObserver = new ResizeObserver(measure);
    sizeObserver.observe(target, { box: 'border-box' });
  }

  function refreshStateOnNavigation(id) {
    if (currentVideo === id) return;
    currentVideo = id;
    applyState(statusDefaults);
    clearNotice();
    if (!id) return;

    // ホストから更新が先に届いたら、古い問い合わせの結果で表示を巻き戻さない。
    const initialVersion = stateVersion;
    sendRoomCommand('status').then(result => {
      if (id === videoId() && initialVersion === stateVersion) applyState(result);
    });
  }

  // Watch only the action row and its direct chain of parents. While that
  // row is still loading, briefly watch for its arrival on watch pages only.
  let discoveryTimer;
  const discovery = new MutationObserver(schedule);
  function observeActionRow(root, id) {
    if (mountedRoot === root && (root || discoveryTimer && id)) return;
    clearTimeout(discoveryTimer);
    discoveryTimer = null;
    discovery.disconnect();
    rootObserver?.disconnect();
    mountedRoot = root;
    if (!root) {
      if (id) {
        discovery.observe(document.documentElement, { childList: true, subtree: true });
        discoveryTimer = setTimeout(() => {
          discoveryTimer = null;
          discovery.disconnect();
        }, 8000);
      }
      return;
    }
    rootObserver = new MutationObserver(schedule);
    rootObserver.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-label', 'target-id', 'data-target-id']
    });
    for (let parent = root.parentElement; parent; parent = parent.parentElement) {
      rootObserver.observe(parent, { childList: true });
    }
  }

  function reconcile() {
    frame = 0;
    const id = videoId();
    refreshStateOnNavigation(id);
    const problem = joinFeedback?.current();
    if (problem && problem !== lastShownProblem) showNotice(problem.message);
    if (!problem && lastShownProblem && notice?.textContent === display(lastShownProblem.message)) clearNotice();
    lastShownProblem = problem;
    const root = id ? document.querySelector(actionRoots) : null;
    observeActionRow(root, id);
    const share = root && findShareControl(root);
    if (!share) {
      matchShareHeight(null);
      controls?.remove();
      settingsEditor.sync(statusDefaults);
      return;
    }
    if (!controls) {
      document.getElementById(CONTROLS_ID)?.remove();
      document.getElementById(BUTTON_ID)?.remove();
      controls = document.createElement('div');
      controls.id = CONTROLS_ID;
      controls.lang = 'en';
      button = makeButton();
      roleBadge = document.createElement('button');
      roleBadge.id = 'rs-yt-role';
      roleBadge.type = 'button';
      roleBadge.title = 'Room settings';
      roleBadge.setAttribute('aria-haspopup', 'dialog');
      roleBadge.setAttribute('aria-expanded', 'false');
      roleBadge.addEventListener('click', editSettings);
      roleBadge.hidden = true;
      guestBadge = document.createElement('span');
      guestBadge.id = 'rs-yt-guest';
      guestBadge.setAttribute('role', 'status');
      guestBadge.hidden = true;
      controls.append(button, roleBadge, guestBadge);
    }
    const anchor = shareItem(root, share);
    if (controls.previousElementSibling !== anchor) anchor.after(controls);
    matchShareHeight(share);
    updateButton();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(reconcile);
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.scope === 'sessionUI' && message.type === 'update') {
      if (message.videoId && message.videoId !== videoId()) return;
      applyState(message);
      return;
    }
    if (message?.scope !== 'popup' || !['status', 'invite', 'leave', 'follow', 'settings'].includes(message.type)) return;
    if (!videoId()) {
      respond({ ok: false, error: 'Open a YouTube video or live stream.' });
      return false;
    }
    const data = message.type === 'settings' ? { sessionId: message.sessionId, settings: message.settings } : {};
    sendRoomCommand(message.type, data).then(result => {
      applyState(result);
      respond(result);
    });
    return true;
  });

  for (const event of ['yt-navigate-finish', 'yt-page-data-updated', 'yt-player-updated', 'fullscreenchange', 'watch-ui-refresh']) {
    document.addEventListener(event, schedule);
  }
  window.addEventListener('pageshow', schedule);
  joinFeedback?.events.addEventListener('change', schedule);
  schedule();
})();
