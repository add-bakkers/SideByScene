import { setTimeout as delay } from 'node:timers/promises';
import { createRooms } from '../room.js';

export const videoId = 'a0123456789';
export const sample = (position, state = 'paused') => ({
  videoId, kind: 'vod', state, basis: 'media', rate: 1, position
});

export async function waitFor(check, label) {
  const deadline = performance.now() + 5000;
  while (!check()) {
    if (performance.now() >= deadline) throw new Error('Missing test observation: ' + label);
    await delay(5);
  }
}

export function readInvite(link) {
  const url = new URL(link);
  const [version, room, secret, host] = url.hash.slice(1).split('.');
  if (version !== 'ls=3') throw new Error('Unexpected invitation format');
  return { room, secret, host, video: url.searchParams.get('v') };
}

// Each profile runs the actual room and event code. Only Chrome and the
// WebSocket server are simulated. Duplicate and out-of-order events are normal.
export function localNetwork(t, { autoOpen = true } = {}) {
  const sockets = [];
  const profiles = [];
  const events = new Map();
  const original = globalThis.WebSocket;

  class RelaySocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
      if (autoOpen) queueMicrotask(() => this.open());
    }
    open() {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen();
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose();
    }
    send(raw) {
      const [type, arg, filter] = JSON.parse(raw);
      if (type === 'REQ') {
        this.subscription = arg;
        this.filter = filter;
        this.onmessage({ data: JSON.stringify(['EOSE', arg]) });
      }
      if (type !== 'EVENT') return;
      this.sent.push(arg);
      events.set(arg.id, arg);
      for (const socket of sockets) {
        if (socket.url === this.url) socket.deliver(arg);
      }
    }
    deliver(event) {
      if (this.readyState !== 1 || !this.filter?.['#t']?.includes(event.tags[0][1])) return;
      const data = JSON.stringify(['EVENT', this.subscription, event]);
      this.onmessage({ data });
      this.onmessage({ data });
    }
  }
  globalThis.WebSocket = RelaySocket;
  t.after(async () => {
    await Promise.all(profiles.map(profile => profile.command('leave')));
    globalThis.WebSocket = original;
  });

  function profile() {
    const notices = [];
    let settings;
    const rooms = createRooms({
      async sendTab(tabId, message) {
        notices.push(message);
        return { ok: true };
      },
      loadSettings: async () => settings,
      saveSettings: async next => { settings = next; }
    });
    const instance = {
      notices, updates: () => notices.filter(message => message.type === 'apply'),
      command: (type, data = {}) => rooms.dispatch({ type, tabId: 1, videoId, ...data })
    };
    profiles.push(instance);
    return instance;
  }
  return { sockets, events, profile };
}
