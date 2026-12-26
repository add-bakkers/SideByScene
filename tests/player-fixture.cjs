const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');

function ranges(...intervals) {
  return {
    length: intervals.length,
    start: index => intervals[index][0],
    end: index => intervals[index][1],
  };
}

// Real player entry points with a deterministic media element and clock.
// Positions are seconds in the video's own timeline.
function playerFixture(options = {}) {
  const document = new EventTarget();
  let clockMs = 0;
  let timerId = 0;
  const timers = new Map();
  function schedule(callback, delay, interval = 0) {
    timers.set(++timerId, {callback, time: clockMs + delay, interval});
    return timerId;
  }
  function tick(at) {
    const end = Math.round(at * 1000);
    while (timers.size) {
      const [id, timer] = [...timers].sort(([,a], [,b]) => a.time - b.time)[0];
      if (timer.time > end) break;
      clockMs = timer.time;
      if (timer.interval) timer.time += timer.interval;
      else timers.delete(id);
      timer.callback();
    }
    clockMs = end;
  }
  let position = options.position ?? 99;
  let attached = options.attached ?? true;
  let reads = 0;
  const writes = [];
  const samples = [];
  const detachments = [];
  const statuses = [];
  const video = Object.assign(new EventTarget(), {
    duration: options.live === false ? 100 : Infinity,
    playbackRate: 1, paused: false, readyState: 4,
    buffered: ranges([90,100]), seekable: ranges([0,100]),
    play() { this.paused = false; return Promise.resolve(); },
    pause() { this.paused = true; },
    ...options.video,
  });
  Object.defineProperty(video, 'currentTime', {
    get() { return position; },
    set(value) { writes.push(value); position = value; }
  });
  const videoId = 'a0123456789';
  const youtube = {
    id: videoId, live: true, ad: false, ended: false, dvr: true, edge: 100,
    get program() { return position; }, ...options.youtube,
  };
  if (options.live === false) youtube.live = false;

  document.getElementById = () => !attached ? null : ({
    querySelector: selector => selector.startsWith('video') ? video : null,
    closest: () => options.domId ? {getAttribute: () => options.domId} : null,
    classList: {contains: () => false}, matches: () => false,
  });
  document.addEventListener('sidebyscene-read-player-v1', () => {
    reads++;
    document.dispatchEvent(new CustomEvent('sidebyscene-player-read-v1', {detail: JSON.stringify(youtube)}));
  });
  // Capture trusted keyboard input separately: Node's synthetic DOM events are never trusted.
  let keyListener;
  const addListener = document.addEventListener.bind(document);
  document.addEventListener = (type, listener, options) => {
    if (type === 'keydown') keyListener = listener;
    return addListener(type, listener, options);
  };
  class PlayerControl {
    closest() { return null; }
  }
  const context = vm.createContext({
    URL, AbortController, Event, document, Element: PlayerControl, location: {href: 'https://www.youtube.com/watch?v=' + videoId},
    performance: {now: () => clockMs}, queueMicrotask,
    setInterval: (callback, delay) => schedule(callback, delay, delay), clearInterval: id => timers.delete(id),
    setTimeout: schedule, clearTimeout: id => timers.delete(id),
  });
  for (const file of ['shared/watch-page.js', 'shared/settings.js', 'playback/timeline.js', 'playback/host-buffer.js', 'player.js']) {
    vm.runInContext(readFileSync(join(__dirname, '..', file), 'utf8'), context, {filename: file});
  }
  if (options.role !== 'idle') context.WatchPlayer.start(options.role || 'host', {
    onSample: sample => samples.push(sample), onDetach: () => detachments.push(clockMs / 1000),
    onStatus: status => statuses.push(status)
  },
    {allowHostBuffer: options.allowHostBuffer ?? true, settings: options.settings, following: options.following});
  return {
    writes, samples, video, youtube, detachments, statuses, tick,
    get reads() { return reads; },
    get timerCount() { return timers.size; },
    configure: context.WatchPlayer.configure,
    prepareGuest: context.WatchPlayer.prepareGuest,
    start: context.WatchPlayer.start,
    stop: context.WatchPlayer.stop,
    attach() { attached = true; },
    advanceVideo(to) { position = to; },
    navigateTo(id) { context.location.href = 'https://www.youtube.com/watch?v=' + id; },
    follow: () => context.WatchPlayer.follow(),
    applyUpdate: (sample, elapsedSeconds) => context.WatchPlayer.apply(sample, elapsedSeconds),
    pressPlayerKey(key) {
      keyListener({type: 'keydown', key, isTrusted: true, target: new PlayerControl()});
    },
    hostUpdate(position, state = 'paused', basis = 'media', fields = {}, age = 0) {
      context.WatchPlayer.apply({videoId, kind: 'vod', rate: 1, state, basis, position, ...fields}, age);
    },
    userSeeksTo(at) { position = at; video.dispatchEvent(new Event('seeking')); },
  };
}

module.exports = {playerFixture, ranges};
