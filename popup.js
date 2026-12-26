(() => {
  'use strict';

  const element = id => document.getElementById(id);
  const { display } = globalThis.SideBySceneEnglish;
  const { maxGuests, guestCount } = globalThis.SideBySceneRoomCapacity;
  const settingsEditor = globalThis.SideBySceneHostSettings;
  const settings = element('settings');
  const invite = element('invite');
  const follow = element('follow');
  const leave = element('leave');
  const feedback = element('feedback');
  const manual = element('manual');
  // ポップアップは、開いたときに選択されていた視聴タブを操作する。
  const activeTab = chrome.tabs.query({ active: true, currentWindow: true }).then(tabs => tabs[0]?.id);
  let busy = false;
  let statusVersion = 0;
  let state = {};

  async function sendToWatchTab(type, data = {}) {
    try {
      const tabId = await activeTab;
      if (tabId == null) throw new Error();
      const result = await chrome.tabs.sendMessage(tabId, { scope: 'popup', type, ...data });
      if (result) return result;
    } catch {
      // Chromeの内部ページや拡張導入前から開いていたタブでは、メッセージを受け取れない。
    }
    return { ok: false, error: 'Open a YouTube video or live stream. If it is already open, reload the tab.' };
  }

  function renderStatus(result) {
    state = result;
    settingsEditor.sync(result);
    const role = result.role || 'idle';
    const joined = result.ok && (role === 'host' || role === 'guest');
    element('role').hidden = !joined;
    element('role').textContent = role === 'host' ? 'Hosting' : 'Guest';
    element('status').textContent = result.ok ? display(result.status) || (joined ? 'In a room' : 'Watching independently') : display(result.error);
    element('light').dataset.active = String(joined && (role === 'host' || result.guestPhase === 'connected'));
    const guests = guestCount(result.count);
    const showCount = joined && guests !== null;
    element('count').hidden = !showCount;
    const count = role === 'host' ? `${guests}/${maxGuests} guests` : `${guests} ${guests === 1 ? 'guest' : 'guests'}`;
    element('count').textContent = showCount ? count : '';
    invite.disabled = busy || !result.ok;
    element('hint').hidden = !result.ok;
    follow.hidden = !joined || role !== 'guest';
    settings.hidden = !joined || role !== 'host';
    leave.hidden = !joined;
    follow.disabled = leave.disabled = settings.disabled = busy;
  }

  async function refresh() {
    // リクエスト中に退出・再同期した場合は、その操作より前の状態を表示しない。
    const version = statusVersion;
    const result = await sendToWatchTab('status');
    if (version === statusVersion && !busy) renderStatus(result);
  }

  function showFeedback(text, link) {
    feedback.textContent = display(text);
    feedback.hidden = !text;
    manual.hidden = !link;
    manual.value = link || '';
    if (link) {
      manual.focus();
      manual.select();
    }
  }

  async function handleAction(type) {
    if (busy) return;
    busy = true;
    statusVersion++;
    invite.disabled = leave.disabled = follow.disabled = settings.disabled = true;
    showFeedback('');
    try {
      if (type === 'invite') {
        const result = await SideBySceneClipboard.copyInvitation(sendToWatchTab(type));
        if (result.copied) showFeedback('Sync link copied');
        else showFeedback('Select and copy the sync link.', result.link);
      } else {
        const result = await sendToWatchTab(type);
        if (!result.ok) throw new Error(result.error || 'The action could not be completed.');
        showFeedback(type === 'leave' ? 'You left the room.' : 'Sync requested.');
      }
    } catch (error) {
      showFeedback(error.message);
    } finally {
      busy = false;
      refresh();
    }
  }

  settings.addEventListener('click', () => {
    settingsEditor.open({
      anchor: settings,
      inline: true,
      state,
      save: data => sendToWatchTab('settings', data),
      onSaved(result) {
        statusVersion++;
        renderStatus(result);
        showFeedback('Room settings saved.');
      }
    });
  });
  for (const control of [invite, follow, leave]) {
    control.addEventListener('click', () => handleAction(control.id));
  }
  manual.addEventListener('focus', () => manual.select());
  refresh();
  setInterval(refresh, 3000);
})();
