import './shared/watch-page.js';
import { createRooms } from './room.js';

const watchPage = globalThis.SideBySceneWatchPage;
const UI = new Set(['invite', 'status', 'leave', 'follow', 'settings']);
const PLAYER = new Set(['join', 'restore', 'status', 'navigated', 'sample', 'detach', 'ended', 'localStatus']);

const rooms = createRooms({
  async sendTab(id, message) {
    try { return await chrome.tabs.sendMessage(id, message, { frameId: 0 }); }
    catch { return { ok: false }; } // A reloaded document requests restore.
  },
  async loadSettings() {
    return (await chrome.storage.local.get('hostSettings')).hostSettings;
  },
  saveSettings: settings => chrome.storage.local.set({ hostSettings: settings })
});

async function route(message, sender) {
  const tabId = sender.tab.id;
  const client = message.scope === 'client';
  const { type, sessionId } = message;
  if (!(client ? PLAYER : UI).has(type)) return { ok: false };
  const tab = await chrome.tabs.get(tabId);
  const page = watchPage.parse(tab.url);
  // Chrome may still report about:blank or the previous URL at document_start.
  // Don't consume or redirect an invitation during that transient state.
  if (!page || (client && message.videoId !== page.videoId)) {
    return { ok: false, retry: true };
  }
  const command = { type, tabId, videoId: page.videoId };
  if (type === 'join') command.invite = message.invite;
  if (type === 'settings') Object.assign(command, { sessionId, settings: message.settings });
  if (client && !['join', 'restore', 'status', 'navigated'].includes(type)) {
    if (typeof sessionId !== 'string') return { ok: false };
    Object.assign(command, { sessionId, sample: message.sample, status: message.status });
  }
  return rooms.dispatch(command);
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0 ||
      !watchPage.parse(sender.url) || !['ui', 'client'].includes(message?.scope)) return;
  route(message, sender).then(reply, () => reply({
    ok: false, retry: true, error: '拡張との接続に失敗しました。ページを再読み込みしてください。'
  }));
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  void rooms.dispatch({ type: 'tabClosed', tabId });
});

chrome.tabs.onUpdated.addListener((tabId, changes, tab) => {
  if (!rooms.owns(tabId)) return;
  // After a cross-origin navigation Chrome may hide the destination URL.
  if (changes.url || changes.status === 'complete') {
    const url = changes.url || tab.url;
    void rooms.dispatch({ type: 'navigated', tabId, videoId: url ? watchPage.videoId(url) : '' });
  } else if (changes.status === 'loading' && tab.url) {
    void rooms.dispatch({ type: 'loading', tabId, videoId: watchPage.videoId(tab.url) });
  }
});
