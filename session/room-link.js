import '../shared/room-capacity.js';
import '../shared/settings.js';
import { openRelayPool } from '../network/nostr-relays.js';
import { createIdentity } from '../network/room-events.js';
import { hostAuthor } from './invitation.js';
import { createPlaybackClock } from './playback-protocol.js';

const { maxGuests } = globalThis.SideBySceneRoomCapacity;
const { valid, normalize } = globalThis.SideBySceneSettings;
const JOIN_TIMEOUT = 45_000;
const LOST_TIMEOUT = 15_000;
const PRESENCE_INTERVAL = 6000;
const RETRY_INTERVAL = 3000;

// Every guest uses a fresh Nostr author. Only a host-signed membership list
// containing that author can admit it or supply its playback state.
export async function openRoomLink({ invite, keys, settings, onStatus, onCount, onState, onEnd,
                                      now = () => performance.now() }) {
  const identity = await createIdentity(invite, keys);
  const host = hostAuthor(invite);
  const isHost = identity.author === host;
  let closed = false;
  let seq = 0;

  function send(fields) {
    return pool.publish({ ...fields, seq: ++seq }).catch(() => {
      if (!closed) onStatus('接続情報を送信できません。リレーを再試行中');
    });
  }

  const handlers = isHost
    ? hostLink({ send, now, settings, onCount })
    : guestLink({ send, now, invite, author: identity.author, onCount, onState, onEnd, onStatus });
  const pool = openRelayPool({
    identity,
    hostAuthor: isHost ? null : host,
    onFrame(author, frame) {
      if (closed || !Number.isSafeInteger(frame.seq) || frame.seq <= 0) return;
      handlers.receive(author, frame);
    },
    onReady() {
      if (!closed) handlers.ready();
    },
    onFailure(status) {
      if (!closed) onStatus(status);
    }
  });

  const timer = setInterval(handlers.tick, 1000);
  return {
    publish: handlers.publish,
    configure: handlers.configure,
    current: handlers.current,
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      // Keep the sockets alive until the signed goodbye has been queued.
      void send({ t: isHost ? 'end' : 'leave' }).finally(pool.close);
    }
  };
}

function hostLink({ send, now, settings, onCount }) {
  const members = new Map();
  const sequences = new Map();
  let playback = null;
  let revision = 0;

  function broadcast() {
    if (!members.size) return;
    // A heartbeat only renews membership. Echo its timestamps in the next
    // scheduled update so eight guests still share a single 3-second broadcast.
    const echoes = {};
    for (const [author, { pingId, seen }] of members) echoes[author] = { pingId, seen };
    void send({
      t: 'state', sent: now(), members: echoes, settings, ...playback
    });
  }

  function prune() {
    const before = members.size;
    for (const [key, { seen }] of members) {
      if (now() - seen > LOST_TIMEOUT) members.delete(key);
    }
    if (members.size !== before) {
      onCount(1 + members.size);
      broadcast();
    }
  }

  function receive(author, { t, seq, pingId, joining }) {
    if (!['hello', 'leave'].includes(t) || seq <= (sequences.get(author) ?? 0)) return;
    if (t === 'hello' && !Number.isSafeInteger(pingId)) return;
    sequences.delete(author);
    sequences.set(author, seq);
    if (sequences.size > 256) sequences.delete(sequences.keys().next().value);
    if (t === 'leave') {
      if (members.delete(author)) {
        onCount(1 + members.size);
        broadcast();
      }
      return;
    }

    prune();
    const isNew = !members.has(author);
    if (isNew) {
      if (members.size >= maxGuests) {
        void send({ t: 'full', to: author });
        return;
      }
      onCount(2 + members.size);
    }
    members.set(author, { seen: now(), pingId });
    if (isNew || joining === true) broadcast();
  }

  return {
    receive, tick: prune, ready: () => onCount(1 + members.size),
    publish(sample) {
      playback = { sample, at: now(), rev: ++revision };
      broadcast();
    },
    configure(next) {
      settings = next;
      broadcast();
    }
  };
}

function guestLink({ send, now, invite, author, onCount, onState, onEnd, onStatus }) {
  const clock = createPlaybackClock(invite.video, now);
  const started = now();
  const pings = new Map();
  let lastHello = -Infinity;
  let lastHost = null;
  let highest = 0;
  let count = 0;
  let pingId = 0;

  function hello() {
    lastHello = now();
    pings.set(++pingId, lastHello);
    if (pings.size > 6) pings.delete(pings.keys().next().value);
    void send({ t: 'hello', pingId, joining: !count });
  }

  function receive(_, frame) {
    if (frame.seq <= highest) return;
    if (frame.t === 'full' && frame.to === author) return onEnd('ルームは満員です');
    if (frame.t === 'end') return onEnd('ホストが終了しました。個別視聴中');
    if (frame.t !== 'state' || !frame.members || !Object.hasOwn(frame.members, author) ||
        !Number.isFinite(frame.sent) || !valid(frame.settings)) return;
    const size = Object.keys(frame.members).length;
    const echo = frame.members[author];
    if (size > maxGuests || !echo || !Number.isFinite(echo.seen) || echo.seen > frame.sent) return;
    highest = frame.seq;
    lastHost = now();
    if (pings.has(echo.pingId)) {
      clock.measure(pings.get(echo.pingId), frame.sent, echo.seen);
      pings.delete(echo.pingId);
    }
    if (count !== size + 1) {
      count = size + 1;
      onCount(count);
    }
    const changed = clock.record(frame);
    onState(changed ? clock.current() : null, normalize(frame.settings));
  }

  function tick() {
    const time = now();
    if (lastHost === null && time - started >= JOIN_TIMEOUT) return onEnd('ホストに接続できません。個別視聴中');
    if (lastHost !== null && time - lastHost >= LOST_TIMEOUT) return onEnd('ホストとの接続が切れました。個別視聴中');
    if (count && time - lastHost > PRESENCE_INTERVAL) {
      count = 0;
      onCount(0);
    }
    if (time - lastHello >= (count ? PRESENCE_INTERVAL : RETRY_INTERVAL)) hello();
  }

  return {
    receive, current: clock.current, tick,
    ready() {
      if (lastHost === null) onStatus('ホストを探しています');
      if (now() - lastHello > 400) hello();
    }
  };
}
