// 実際の client → service worker の経路。Chromeのメッセージ配送・履歴・ルームからの応答を模擬する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';
import { registerHooks } from 'node:module';
import { invitationLink } from '../session/invitation.js';

const route = id => 'https://www.youtube.com/watch?v=' + id;
const video = 'a0123456789', other = 'b0123456789';
const invite = { video, room: 'A'.repeat(22), secret: 'B'.repeat(43), host: 'C'.repeat(43) };
const copiedLink = invitationLink(invite);
const idle = { ok: true, role: 'idle', status: '個別視聴' };
let workerRun = 0;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './room.js' && context.parentURL?.includes('/worker.js?')) {
      return { url: 'data:text/javascript,export function createRooms(){ return globalThis.testRooms; }', shortCircuit: true };
    }
    return next(specifier, context);
  }
});

async function openTab(t, href, { roomReply = () => idle, tabUrl } = {}) {
  const starts = [], roomCalls = [], holds = [];
  const location = { href };
  const window = new EventTarget();
  const extensionId = 'test-extension';
  let workerListener;
  const oldChrome = globalThis.chrome;
  globalThis.testRooms = {
    async dispatch(message) {
      if (message.type === 'restore') return idle;
      roomCalls.push(message);
      return roomReply(message);
    }
  };
  globalThis.chrome = {
    runtime: {
      id: extensionId,
      onMessage: { addListener: listener => { workerListener = listener; } }
    },
    tabs: {
      get: async () => ({ url: typeof tabUrl === 'function' ? tabUrl() : tabUrl ?? location.href }),
      onRemoved: { addListener() {} }, onUpdated: { addListener() {} }
    }
  };
  t.after(() => {
    delete globalThis.testRooms;
    if (oldChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = oldChrome;
  });
  await import('../worker.js?invitation-route-test=' + ++workerRun);

  const page = createContext({
    URL, Event, EventTarget, window, location,
    history: { replaceState(_, __, path) { location.href = new URL(path, location.href).href; } },
    setInterval() {}, clearInterval() {}, setTimeout: fn => queueMicrotask(fn),
    chrome: { runtime: {
      id: extensionId, onMessage: { addListener() {} },
      sendMessage: message => new Promise(resolve => {
        const sender = { id: extensionId, frameId: 0, url: location.href, tab: { id: 7 } };
        workerListener(message, sender, resolve);
      })
    } },
    WatchPlayer: {
      prepareGuest() { holds.push('hold'); return () => holds.push('clear'); },
      start: role => starts.push(role), stop() {}
    }
  });
  for (const file of ['shared/watch-page.js', 'client.js']) {
    runInContext(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), page, { filename: file });
  }
  await settle();
  return {
    location, starts, roomCalls, holds, problem: () => page.SideBySceneJoinFeedback.current(),
    async navigate(url) {
      location.href = url;
      window.dispatchEvent(new Event('yt-navigate-finish'));
      await settle();
    }
  };
}

const guest = { ok: true, role: 'guest', sessionId: 'guest-session', videoId: video };

test('the original invitation reaches the room once and is removed from the watch address', async t => {
  const tab = await openTab(t, copiedLink, { roomReply: () => guest });
  assert.deepEqual(tab.roomCalls.map(c => c.type), ['join']);
  assert.deepEqual({ ...tab.roomCalls[0].invite }, invite);
  assert.equal(tab.location.href, route(video));
  assert.deepEqual(tab.starts, ['guest']);
  assert.equal(tab.problem(), null);
});

test('a URL copied without its fragment is an ordinary watch URL', async t => {
  const tab = await openTab(t, route(video));
  assert.deepEqual(tab.holds, []);
  assert.deepEqual(tab.roomCalls, []);
  assert.deepEqual(tab.starts, []);
  assert.equal(tab.problem(), null);
});

test('a truncated fragment produces feedback without starting a room', async t => {
  const tab = await openTab(t, copiedLink.slice(0, -4));
  assert.match(tab.problem().message, /不完全/);
  assert.deepEqual(tab.roomCalls, []);
  assert.equal(tab.location.href, route(video));
});

test('an unsupported invitation version produces the version-specific message', async t => {
  const tab = await openTab(t, copiedLink.replace('#ls=3.', '#ls=2.'));
  assert.match(tab.problem().message, /形式の同期リンクには対応していません/);
  assert.deepEqual(tab.roomCalls, []);
});

test('same-video URL rewrite preserves a pending guest join', async t => {
  const ack = Promise.withResolvers();
  const tab = await openTab(t, copiedLink, { roomReply: m => m.type === 'join' ? ack.promise : idle });
  await tab.navigate(route(video) + '&list=ordinary-playlist');
  assert.deepEqual(tab.holds, ['hold']);
  ack.resolve(guest);
  await settle();
  assert.deepEqual(tab.roomCalls.map(c => c.type), ['join']);
  assert.deepEqual(tab.starts, ['guest']);
});

test('same-video rewrite preserves the join failure shown to the guest', async t => {
  const ack = Promise.withResolvers();
  const tab = await openTab(t, copiedLink, { roomReply: m => m.type === 'join' ? ack.promise : idle });
  await tab.navigate(route(video) + '&t=1');
  ack.resolve({ ok: false });
  await settle();
  assert.match(tab.problem()?.message ?? '', /同期リンクを開けません/);
});

test('a delayed join cannot start playback after navigating to a different video', async t => {
  const ack = Promise.withResolvers();
  const tab = await openTab(t, copiedLink, { roomReply: m => m.type === 'join' ? ack.promise : idle });
  await tab.navigate(route(other));
  ack.resolve(guest);
  await settle();
  assert.deepEqual(tab.starts, []);
  assert.equal(tab.problem(), null);
});

test('the service worker rejects a join whose requested video differs from the tab', async t => {
  const tab = await openTab(t, copiedLink, { tabUrl: route(other) });
  assert.match(tab.problem()?.message ?? '', /同期リンクを開けません/);
  assert.deepEqual(tab.roomCalls, []);
});

test('a fresh invitation on the same watch URL supersedes a pending join', async t => {
  const first = Promise.withResolvers();
  const newer = { ...invite, room: 'D'.repeat(22) };
  const tab = await openTab(t, copiedLink, {
    roomReply: m => m.invite?.room === newer.room ? guest : first.promise
  });
  await tab.navigate(invitationLink(newer));
  first.resolve({ ok: false });
  await settle();
  assert.deepEqual(tab.roomCalls.map(c => c.type), ['join', 'join']);
  assert.deepEqual(tab.starts, ['guest']);
  assert.equal(tab.problem(), null);
});

test('YouTube SPA navigation reads a live-page invitation in the same document', async t => {
  const tab = await openTab(t, 'https://www.youtube.com/', { roomReply: () => guest });
  await tab.navigate('https://www.youtube.com/live/' + video + new URL(copiedLink).hash);
  assert.deepEqual(tab.roomCalls.map(c => c.type), ['join']);
  assert.equal(tab.location.href, 'https://www.youtube.com/live/' + video);
  assert.deepEqual(tab.starts, ['guest']);
});

test('an unavailable tab URL reports the failure instead of silently consuming the invitation', async t => {
  const tab = await openTab(t, copiedLink, { tabUrl: 'about:blank' });
  assert.deepEqual(tab.holds, ['hold', 'clear']);
  assert.match(tab.problem()?.message ?? '', /同期リンクを開けません/);
  assert.deepEqual(tab.roomCalls, []);
});

test('a cold tab first reports about:blank and the previous video, then joins exactly once without reopening', async t => {
  const urls = ['about:blank', route(other), route(video)];
  const tab = await openTab(t, copiedLink, { tabUrl: () => urls.shift(), roomReply: () => guest });
  assert.equal(urls.length, 0);
  assert.equal(tab.location.href, route(video));
  assert.deepEqual(tab.starts, ['guest']);
  assert.deepEqual(tab.roomCalls.map(c => c.type), ['join']);
  assert.deepEqual({ ...tab.roomCalls[0].invite }, invite);
  assert.equal(tab.problem(), null);
});

test('the duplicate-tab explanation survives a restore and a successful retry clears it', async t => {
  const duplicate = { ...idle, joinIssue: 'other-tab', status: 'このルームは別のタブで開いています' };
  let taken = true;
  const tab = await openTab(t, copiedLink, { roomReply: m => m.type === 'join' ? (taken ? duplicate : guest) : idle });
  assert.match(tab.problem()?.message ?? '', /別のタブ/);
  await tab.navigate(route(video) + '&list=example');
  assert.match(tab.problem()?.message ?? '', /別のタブ/);
  assert.deepEqual(tab.starts, []);
  taken = false;
  await tab.navigate(copiedLink);
  assert.equal(tab.problem(), null);
  assert.deepEqual(tab.starts, ['guest']);
});

test('a pending join alongside a different active room does not report a duplicate', async t => {
  const tab = await openTab(t, copiedLink, { roomReply: () => idle });
  assert.deepEqual(tab.roomCalls.map(c => c.type), ['join']);
  assert.equal(tab.problem(), null);
  assert.deepEqual(tab.starts, []);
});
