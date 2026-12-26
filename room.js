import './shared/settings.js';
import { openRoomLink } from './session/room-link.js';
import { validateSample } from './session/playback-protocol.js';
import {
  createInvitation, invitationLink, isVideoId, randomToken, sameInvitation, validInvitation
} from './session/invitation.js';

const { defaults, normalize, valid } = globalThis.SideBySceneSettings;
const IDLE = { ok: true, role: 'idle', count: 0, status: '個別視聴', following: false, guestPhase: null };
const error = message => ({ ok: false, error: message });

// One active room per profile. A new link must receive a signed admission before
// it can replace an existing room. No sockets or timers exist while idle.
export function createRooms({ sendTab, loadSettings, saveSettings, openLink = openRoomLink }) {
  let active = null;
  let pending = null;

  function forTab(tabId) {
    if (active?.tabId === tabId) return active;
    return pending?.tabId === tabId ? pending : null;
  }

  function status(room) {
    if (!room || room.closed) return IDLE;
    const { tabId, role, id, invite, count, following, settings } = room;
    let guestPhase = null;
    if (role === 'guest') {
      if (!count) guestPhase = room.admitted ? 'reconnecting' : 'connecting';
      else guestPhase = following ? 'connected' : 'independent';
    }
    return {
      ok: true, role, tabId, sessionId: id, videoId: invite.video, settings,
      status: room.status, count, following, guestPhase
    };
  }

  function notify(room, type, extra = {}) {
    return sendTab(room.tabId, {
      scope: type === 'update' ? 'sessionUI' : 'player', type, ...status(room), ...extra
    });
  }

  function changeStatus(room, text, force = false) {
    if (room.closed || (!force && text === room.status)) return;
    room.status = text;
    if (forTab(room.tabId) === room) void notify(room, 'update');
  }

  function startPlayer(room, allowHostBuffer = false) {
    room.started = true;
    return notify(room, 'start', { allowHostBuffer });
  }

  function close(room, reason = IDLE.status) {
    if (!room || room.closed) return;
    if (active === room) active = null;
    if (pending === room) pending = null;
    clearInterval(room.watchdog);
    room.link?.close();
    if (room.started) void notify(room, 'stop', { reason });
    if (!forTab(room.tabId)) void notify(room, 'update', { ...IDLE, status: reason });
    room.closed = true;
  }

  function apply(room, update = room.link?.current?.()) {
    if (room === active && room.following && room.count && update) void notify(room, 'apply', update);
  }

  function membership(room, count) {
    if (room.closed) return;
    room.count = count;
    if (room.role === 'host') {
      changeStatus(room, count > 1 ? 'ホストとして共有中' : '招待受付中', true);
    } else if (!count) {
      changeStatus(room, 'ホストとの再接続を確認中', true);
    } else {
      if (pending === room) {
        close(active);
        active = room;
        pending = null;
        if (!room.started) void startPlayer(room);
      }
      const text = room.following ? (room.playbackStatus || 'ホストの再生位置を確認中') : '個別視聴中';
      room.admitted = true;
      changeStatus(room, text, true);
    }
  }

  function newRoom(tabId, role, invite, settings = defaults) {
    return {
      id: randomToken(12), tabId, role, invite, settings, started: false, closed: false,
      count: role === 'host' ? 1 : 0, following: role === 'guest', admitted: false,
      status: role === 'host' ? '招待受付中' : 'ホストを探しています',
      observedAt: performance.now(), sample: null, link: null
    };
  }

  async function connect(room, keys) {
    try {
      const link = await openLink({
        invite: room.invite, keys, settings: room.settings,
        onCount: count => membership(room, count),
        onStatus: text => {
          if (!room.count || room.role === 'host') changeStatus(room, text);
        },
        onState(update, settings) {
          if (room.closed) return;
          const changed = Object.keys(defaults).some(key => room.settings[key] !== settings[key]);
          room.settings = settings;
          if (changed) void notify(room, 'configure');
          apply(room, update);
        },
        onEnd: reason => close(room, reason)
      });
      if (room.closed) { link.close(); return; }
      room.link = link;
      if (room.role === 'host') {
        if (room.sample) link.publish(room.sample);
        room.watchdog = setInterval(() => {
          const silence = performance.now() - room.observedAt;
          if (silence > 15000) close(room, 'ホストの動画に復帰できませんでした');
          else if (silence > 5000) void notify(room, 'probe');
        }, 3000);
      }
    } catch {
      close(room, '接続を開始できませんでした');
    }
  }

  async function inviteFromTab(tabId, videoId, room) {
    if (!isVideoId(videoId)) return error('YouTubeの動画を開いてください');
    if (room?.invite.video === videoId) {
      return { ...status(room), link: invitationLink(room.invite) };
    }
    if (active) return error('使用中のルームから退出してから作成してください');
    close(pending);
    const { invite, keys } = createInvitation(videoId);
    const settings = normalize(await loadSettings());
    const host = active = newRoom(tabId, 'host', invite, settings);
    const started = await startPlayer(host, true);
    if (!started?.ok) {
      close(host);
      return error('Reload the video and try again.');
    }
    await connect(host, keys);
    if (host.closed) return error('Could not start the room.');
    return { ...status(host), link: invitationLink(invite) };
  }

  async function joinFromTab(tabId, videoId, invite) {
    if (!validInvitation(invite) || invite.video !== videoId) return error('招待リンクを確認してください');
    const existing = [active, pending].find(item => sameInvitation(item?.invite, invite));
    if (existing) {
      if (existing.tabId !== tabId) return { ...IDLE, joinIssue: 'other-tab', status: 'このルームは別のタブで開いています' };
      return restore(existing);
    }
    close(pending);
    const guest = pending = newRoom(tabId, 'guest', invite);
    // Do not disturb the current player until the new host is authenticated.
    if (active?.tabId !== tabId) await startPlayer(guest);
    await connect(guest);
    if (guest.closed) return error('Could not start the room.');
    return guest.started ? status(guest) : IDLE;
  }

  async function restore(room) {
    if (!room?.started) return IDLE;
    await startPlayer(room);
    if (room.role === 'guest') apply(room);
    return status(room);
  }

  async function handle({ type, tabId, videoId, sessionId, ...data }) {
    const room = forTab(tabId);
    if (type === 'navigated' || type === 'tabClosed' || type === 'leave') {
      for (const item of [active, pending]) {
        if (item?.tabId === tabId && (type !== 'navigated' || item.invite.video !== videoId)) close(item);
      }
      return status(forTab(tabId));
    }
    if (type === 'invite') return inviteFromTab(tabId, videoId, room);
    if (type === 'join') return joinFromTab(tabId, videoId, data.invite);
    if (!room || room.invite.video !== videoId) {
      if (type === 'status' && (active || pending)) return { ...IDLE, status: '別のタブでルームを使用中' };
      return IDLE;
    }
    if (sessionId !== undefined && sessionId !== room.id) return error('This room is no longer active.');
    switch (type) {
      case 'status': break;
      case 'restore': return restore(room);
      case 'settings': {
        if (room.role !== 'host' || room.id !== sessionId || !valid(data.settings)) return error('Invalid host settings.');
        const next = normalize(data.settings);
        await saveSettings(next);
        if (room.closed) return IDLE;
        room.settings = next;
        room.link?.configure(room.settings);
        void notify(room, 'configure');
        void notify(room, 'update');
        break;
      }
      case 'loading':
        if (room.role === 'host' && room.sample) {
          room.link?.publish({ ...room.sample, state: 'waiting', reason: 'ホストのページを読み込み中' });
        }
        break;
      case 'sample': {
        if (room.role !== 'host') break;
        const sample = validateSample(data.sample, videoId);
        if (!sample) break;
        room.observedAt = performance.now();
        room.sample = sample;
        room.link?.publish(sample);
        break;
      }
      case 'ended':
        if (room.role === 'host') close(room);
        break;
      case 'localStatus':
        if (room.role === 'guest' && room.following && room.count && typeof data.status === 'string') {
          room.playbackStatus = data.status.slice(0, 140);
          changeStatus(room, room.playbackStatus);
        }
        break;
      case 'detach':
      case 'follow':
        if (room.role === 'guest' && room === active) {
          room.following = type === 'follow';
          room.playbackStatus = null;
          if (room.following) {
            await notify(room, 'follow');
            apply(room);
          }
          changeStatus(room, room.following ? 'ホストの再生位置を確認中' : '個別視聴中', true);
        }
        break;
      default: return error('不明な操作です');
    }
    return status(room);
  }

  // Serialize tab actions so a cold-start join, a restore and closing the tab
  // cannot replace each other's player in the middle of an asynchronous action.
  let queue = Promise.resolve();
  function dispatch(command) {
    const result = queue.then(() => handle(command));
    queue = result.catch(() => {});
    return result;
  }
  return { dispatch, owns: tabId => Boolean(forTab(tabId)) };
}
