// Player time is in seconds. All wire and local monotonic timestamps are milliseconds.
const MAX_AGE_MS = 6000;
const BASES = ['media', 'broadcast', 'stream', 'live-offset', 'unverified'];

export function validateSample(sample, videoId) {
  if (!sample || sample.videoId !== videoId || !['live', 'vod'].includes(sample.kind)
    || !['paused', 'playing', 'waiting'].includes(sample.state) || !BASES.includes(sample.basis)
    || !Number.isFinite(sample.position) || !Number.isFinite(sample.rate)
    || sample.rate <= 0 || sample.rate > 16) return null;

  const { kind, state, position, rate, basis, reason } = sample;
  const clean = { videoId, kind, state, position, rate, basis, reason: typeof reason === 'string' ? reason.slice(0, 160) : '' };
  for (const field of ['streamPosition', 'edgeOffset', 'wallTime']) {
    if (Number.isFinite(sample[field])) clean[field] = sample[field];
  }
  return clean;
}

export function createPlaybackClock(videoId, now = () => performance.now()) {
  const timings = [];
  let latest;

  // Use the shortest recent round trip to estimate clock offset across devices.
  function measure(sent, hostSent, hostReceived = hostSent) {
    const received = now();
    const processing = hostSent - hostReceived;
    const rtt = received - sent - processing;
    if (!Number.isFinite(rtt) || processing < 0 || rtt < 0 || rtt > MAX_AGE_MS) return;
    timings.push({ rtt, offset: ((hostReceived - sent) + (hostSent - received)) / 2 });
    if (timings.length > 8) timings.shift();
  }

  function record({ rev, at, sent, sample }) {
    if (!Number.isSafeInteger(rev) || rev <= (latest?.revision ?? 0) ||
        !Number.isFinite(at) || !Number.isFinite(sent) || sent < at || sent - at > MAX_AGE_MS) return false;
    const clean = validateSample(sample, videoId);
    if (!clean) return false;
    const received = now();
    const best = timings.reduce((a, b) => !a || b.rtt < a.rtt ? b : a, null);
    const age = Math.max(sent - at, best ? received + best.offset - at : 0);
    if (age > MAX_AGE_MS) return false;
    latest = { sample: clean, revision: rev, localTime: received - age };
    return true;
  }

  function current() {
    if (!latest) return null;
    const age = now() - latest.localTime;
    if (age > MAX_AGE_MS) return null;
    return { sample: latest.sample, revision: latest.revision, elapsedSeconds: Math.max(0, age) / 1000 };
  }

  return { measure, record, current };
}
