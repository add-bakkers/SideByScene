// Sign once, fan out to all available relays and deduplicate before delivery.
import { randomHex, ROOM_EVENT_KIND } from './room-events.js';

const RELAY_URLS = ['wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net'];
const INITIAL_BACKOFF_MS = 1500;
const MAX_BACKOFF_MS = 45000;
const isOpen = relay => relay.socket?.readyState === WebSocket.OPEN;

export function openRelayPool({ identity, hostAuthor, onFrame, onReady, onFailure }) {
  const subscriptionId = randomHex(8);
  const relays = RELAY_URLS.map(url => ({ url, backoffMs: INITIAL_BACKOFF_MS, writeAfter: 0 }));
  const verifying = new Set();
  const seen = new Set();
  let closed = false;

  async function publish(frame) {
    if (closed || !relays.some(isOpen)) return;
    const message = JSON.stringify(['EVENT', await identity.seal(frame)]);
    if (closed) return;
    for (const relay of relays) {
      if (!isOpen(relay) || Date.now() < relay.writeAfter || relay.socket.bufferedAmount > 64000) continue;
      try { relay.socket.send(message); } catch { relay.socket.close(); }
    }
  }

  async function receiveEvent(event) {
    if (hostAuthor && event?.pubkey !== hostAuthor) return;
    if (typeof event?.id !== 'string' || seen.has(event.id) || verifying.has(event.id) || verifying.size >= 40) return;
    verifying.add(event.id);
    try {
      const frame = await identity.open(event);
      if (!frame || closed) return;
      seen.add(event.id);
      if (seen.size > 512) seen.delete(seen.values().next().value);
      await onFrame(event.pubkey, frame);
    } finally {
      verifying.delete(event.id);
    }
  }

  function subscribe(relay) {
    relay.awaitingEose = Date.now();
    // limit=0 で過去の保存分を読み飛ばし、これから届くイベントを購読する。
    const filter = { kinds: [ROOM_EVENT_KIND], '#t': [identity.topic], limit: 0 };
    if (hostAuthor) filter.authors = [hostAuthor];
    relay.socket.send(JSON.stringify(['REQ', subscriptionId, filter]));
  }

  async function answerRelayChallenge(relay, challenge) {
    if (typeof challenge !== 'string' || challenge.length > 256 || relay.challenge === challenge) return;
    relay.challenge = challenge;
    const socket = relay.socket;
    const event = await identity.signRelayChallenge(relay.url, challenge);
    if (closed || socket !== relay.socket || !isOpen(relay)) return;
    relay.authId = event.id;
    socket.send(JSON.stringify(['AUTH', event]));
  }

  function handleReceipt(relay, [ , eventId, accepted, reason, retryAfter]) {
    if (typeof accepted !== 'boolean') return;
    if (accepted && relay.authId && eventId === relay.authId) {
      subscribe(relay);
      onReady();
      return;
    }
    const detail = String(reason ?? '');
    relay.writeError = !accepted && !/^(duplicate|mute):/.test(detail);
    if (!accepted && detail.startsWith('rate-limited:')) {
      const retryMs = Number(retryAfter);
      relay.writeAfter = Date.now() + (Number.isFinite(retryMs) && retryMs > 0 ? retryMs : 20000);
    }
    if (relay.writeError && relays.every(item => !isOpen(item) || item.writeError)) {
      onFailure('接続情報を送信できません。リレーを再試行中');
    }
  }

  function handleMessage(relay, data) {
    if (closed || typeof data !== 'string' || data.length > 12000) return;
    let message;
    try { message = JSON.parse(data); } catch { return; }
    if (!Array.isArray(message)) return;
    const [type, reference, payload] = message;
    switch (type) {
      case 'EVENT':
        if (reference === subscriptionId) void receiveEvent(payload).catch(() => {});
        break;
      case 'AUTH':
        void answerRelayChallenge(relay, reference).catch(() => {});
        break;
      case 'OK':
        handleReceipt(relay, message);
        break;
      case 'EOSE':
        if (reference !== subscriptionId) return;
        relay.backoffMs = INITIAL_BACKOFF_MS;
        relay.awaitingEose = 0;
        relay.lastConfirmed = Date.now();
        break;
      case 'CLOSED':
        if (reference === subscriptionId && !String(payload).startsWith('auth-required:')) relay.socket.close();
        break;
    }
  }

  function reconnect(relay) {
    if (closed) return;
    if (!relays.some(isOpen)) onFailure('接続先を再試行中');
    relay.retryTimer = setTimeout(() => connect(relay), relay.backoffMs + Math.random() * 700);
    relay.backoffMs = Math.min(MAX_BACKOFF_MS, relay.backoffMs * 2);
  }

  function connect(relay) {
    let socket;
    try { socket = new WebSocket(relay.url); } catch { reconnect(relay); return; }
    relay.socket = socket;
    relay.connectTimer = setTimeout(() => socket.close(), 14000);
    socket.onopen = () => {
      clearTimeout(relay.connectTimer);
      if (closed) return;
      relay.authId = null;
      relay.challenge = null;
      relay.writeError = false;
      relay.writeAfter = 0;
      subscribe(relay);
      onReady();
    };
    socket.onmessage = ({ data }) => handleMessage(relay, data);
    socket.onclose = () => {
      clearTimeout(relay.connectTimer);
      relay.socket = null;
      reconnect(relay);
    };
  }

  for (const relay of relays) connect(relay);
  let previousCheck = Date.now();
  const watchTimer = setInterval(() => {
    const now = Date.now();
    // スリープ復帰時には、見かけ上開いている WebSocket の購読も再確認する。
    for (const relay of relays.filter(isOpen)) {
      if (relay.awaitingEose) {
        if (now - relay.awaitingEose > 20000) relay.socket.close();
      } else if (now - previousCheck > 45000 || now - relay.lastConfirmed > 100000) {
        subscribe(relay);
      }
    }
    previousCheck = now;
  }, 12000);

  function close() {
    closed = true;
    clearInterval(watchTimer);
    for (const relay of relays) {
      clearTimeout(relay.retryTimer);
      clearTimeout(relay.connectTimer);
      relay.socket?.close();
    }
    seen.clear();
  }

  return { publish, close };
}
