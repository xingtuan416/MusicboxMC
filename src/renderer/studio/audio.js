import { studio } from './session.js';
import { $, icon, on, toast } from './ui.js';
import { loadSamples } from './samples.js';
import { payload, decode } from './platform.js';
import { createSequenceScheduler, openingSampleKeys } from './studioLogic.js';

let samples;
let lastError = -Infinity;
const VOLUME_STORAGE_KEY = 'musicboxmc.volume';
const LAST_VOLUME_STORAGE_KEY = 'musicboxmc.lastVolume';
let currentVol = 55;
let savedVol = 55;

function readStoredVolume() {
  try {
    const raw = window.localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw != null) {
      const n = Number(raw);
      if (Number.isFinite(n)) currentVol = Math.max(0, Math.min(100, Math.round(n)));
    }
    const last = window.localStorage.getItem(LAST_VOLUME_STORAGE_KEY);
    if (last != null) {
      const m = Number(last);
      if (Number.isFinite(m) && m > 0) savedVol = Math.max(1, Math.min(100, Math.round(m)));
    } else if (currentVol > 0) {
      savedVol = currentVol;
    }
  } catch {
    // Storage may be unavailable in restricted contexts; fall back to session default.
  }
}

function persistVolume() {
  try {
    window.localStorage.setItem(VOLUME_STORAGE_KEY, String(currentVol));
    if (savedVol > 0) window.localStorage.setItem(LAST_VOLUME_STORAGE_KEY, String(savedVol));
  } catch {
    // Ignore quota or privacy-mode storage errors.
  }
}

function initAudio() {
  if (!studio.ctx) {
    studio.ctx = new AudioContext();
    studio.gain = studio.ctx.createGain();
    studio.gain.connect(studio.ctx.createDynamicsCompressor()).connect(studio.ctx.destination);
    syncVolumeUI();
  }
  if (studio.ctx.state === 'suspended') studio.ctx.resume().catch(() => {});
}

function notifySampleError(force = false) {
  if (!force && performance.now() - lastError <= 5000) return;
  lastError = performance.now();
  toast('音色加载失败，请重试。');
}

function prepareOpeningSamples(
  notes,
  { startIndex = 0, tps = studio.tps, speed = 1, horizonSec = 1.2 } = {},
) {
  if (!samples) return { sync: true, ok: true };
  const usePiano = Boolean(studio.previewPack ?? studio.model?.cfg?.sample);
  const needed = openingSampleKeys(notes, {
    startIndex,
    tps,
    speed,
    horizonSec,
    usePiano,
    hasPiano: (key) => samples.piano.has(key),
  });
  if (!needed.length) return { sync: true, ok: true };
  const pending = [];
  let ok = true;
  for (const { bank, key } of needed) {
    const val = samples[bank].get(key);
    if (val instanceof Promise) pending.push(val);
    else if (!val) ok = false;
  }
  if (!pending.length) return { sync: true, ok };
  return {
    sync: false,
    promise: Promise.all(pending).then((bufs) => ok && bufs.every(Boolean)),
  };
}

async function ding(n, t, output, control = null) {
  initAudio();
  const rate = 2 ** ((n.n - 12) / 12);
  const at = Math.max(t || studio.ctx.currentTime, studio.ctx.currentTime);

  const piano = !n.original && (studio.previewPack ?? studio.model?.cfg?.sample) && samples.piano.has(n.key);
  let buffer = (piano ? samples.piano : samples.vanilla).get(n.key);
  if (buffer instanceof Promise) buffer = await buffer;
  if (control?.isStopped?.()) return;
  if (!buffer) {
    notifySampleError();
    return;
  }
  const v = studio.ctx.createGain();
  v.connect(output || studio.gain);
  const s = studio.ctx.createBufferSource();
  s.buffer = buffer;
  s.playbackRate.value = rate;
  v.gain.value = piano ? 0.26 : 0.68;
  s.connect(v);
  control?.track?.(s);
  s.start(Math.max(at, studio.ctx.currentTime));
}

function syncVolumeUI() {
  if (studio.gain) studio.gain.gain.value = currentVol / 100;
  for (const id of ['volume', 'quickVolume']) {
    const slider = $(id);
    if (slider && slider.value !== String(currentVol)) slider.value = String(currentVol);
  }
  const muted = currentVol === 0;
  const label = muted ? '取消静音' : '静音';
  for (const id of ['mute', 'quickMute']) {
    const btn = $(id);
    if (!btn) continue;
    btn.innerHTML = icon(muted ? 'mute' : 'sound');
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-pressed', String(muted));
  }
}

function createAudioBus() {
  initAudio();
  const bus = studio.ctx.createGain();
  bus.connect(studio.gain);
  return bus;
}

/**
 * Schedule every note whose timestamp falls within the active lookahead window.
 * Shared across main playback, mixer preview, and selection audition without changing timing.
 */
function scheduleNoteWindow(
  notes,
  startIndex,
  zeroTime,
  speed,
  lookaheadSec,
  bus,
  nowClock = null,
  tps = studio.tps,
) {
  let index = startIndex;
  const currentTime = studio.ctx.currentTime;
  const control = { isStopped: () => studio.audio !== bus };
  while (index < notes.length) {
    const n = notes[index];
    const seconds = n.t / tps;
    const at = zeroTime + seconds / speed;
    const within =
      nowClock != null ? seconds <= nowClock + lookaheadSec * speed : at <= currentTime + lookaheadSec;
    if (!within) break;
    index++;
    if (at >= currentTime - 0.06) ding(n, Math.max(at, currentTime), bus, control);
  }
  return index;
}

/** Play a fixed note list from its first note through a trailing tail, returning a stop handle. */
function startNoteSequence(
  notes,
  {
    leadIn = 0.05,
    lookahead = 1.0,
    maxAhead = 96,
    resumeLead = 0.02,
    tail = 0.9,
    interval = 30,
    tps = studio.tps,
    onEnd,
  } = {},
) {
  const bus = createAudioBus();
  const activeSources = new Set();
  let stopped = false;
  let timer = null;
  let scheduler = null;
  const control = {
    isStopped: () => stopped,
    track: (src) => {
      activeSources.add(src);
      src.onended = () => activeSources.delete(src);
    },
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    scheduler?.stop();
    for (const src of activeSources) {
      try {
        src.stop();
      } catch {
        // Ignore already-stopped or unstarted sources.
      }
    }
    activeSources.clear();
    bus.disconnect();
  };
  const feed = () => {
    if (stopped || !scheduler) return;
    if (scheduler.feed()) {
      stop();
      onEnd?.();
    }
  };
  const begin = () => {
    if (stopped) return;
    scheduler = createSequenceScheduler(notes, {
      tps,
      now: () => studio.ctx.currentTime,
      schedule: (n, at) => {
        void ding(n, at, bus, control);
      },
      leadIn,
      lookahead,
      maxAhead,
      resumeLead,
      tail,
    });
    timer = setInterval(feed, interval);
    feed();
  };
  const prep = prepareOpeningSamples(notes, { tps, horizonSec: Math.max(lookahead, 1.2) });
  if (prep.sync) {
    if (!prep.ok) {
      notifySampleError(true);
      stop();
      onEnd?.();
    } else {
      begin();
    }
  } else {
    void Promise.all([
      studio.ctx.state === 'suspended' ? studio.ctx.resume().catch(() => {}) : null,
      prep.promise,
    ]).then(([, ok]) => {
      if (stopped) return;
      if (!ok) {
        notifySampleError(true);
        stop();
        onEnd?.();
        return;
      }
      begin();
    });
  }
  return { bus, stop };
}

function setVolumeValue(rawVal, persist = true) {
  const next = Math.max(0, Math.min(100, Math.round(Number(rawVal) || 0)));
  currentVol = next;
  if (next > 0) savedVol = next;
  syncVolumeUI();
  if (persist) persistVolume();
}

function toggleMute() {
  if (currentVol > 0) {
    savedVol = currentVol;
    setVolumeValue(0);
  } else {
    setVolumeValue(savedVol || 55);
  }
}

export function bindAudio() {
  readStoredVolume();
  samples = loadSamples(new OfflineAudioContext(1, 1, 48000), payload, decode);
  syncVolumeUI();
  for (const id of ['volume', 'quickVolume']) {
    const slider = $(id);
    if (slider) slider.oninput = (e) => setVolumeValue(e.target.value);
  }
  on('mute', toggleMute);
  on('quickMute', toggleMute);
}

export {
  createAudioBus,
  ding,
  initAudio,
  notifySampleError,
  prepareOpeningSamples,
  scheduleNoteWindow,
  startNoteSequence,
};
