import { $ } from './state.js';

const PIANO = new Set(['bass', 'guitar', 'harp', 'flute', 'bell']);
// Reference pitch, decay and harmonic weights for an offline approximation of each vanilla sound.
const VOICES = {
  harp: [66, 0.27, [1, 0.42, 0.22, 0.11]],
  bass: [42, 0.32, [1, 0.38, 0.13]],
  guitar: [54, 0.25, [1, 0.7, 0.24, 0.18, 0.08]],
  flute: [78, 0.23, [1, 0.08, 0.19]],
  bell: [90, 0.4, [1, 0.18, 0.43]],
  chime: [90, 0.32, [1, 0.41, 0.09, 0.22]],
  xylophone: [90, 0.11, [1, 0.03, 0.23]],
  iron_xylophone: [66, 0.19, [1, 0.15, 0.25]],
  cow_bell: [78, 0.13, [0.7, 1, 0.04, 0.17]],
  didgeridoo: [42, 0.22, [1, 0.62, 0.37, 0.23, 0.14]],
  bit: [66, 0.18, [1, 0, 0.33, 0, 0.21]],
  banjo: [66, 0.18, [1, 0.7, 0.49, 0.34, 0.27]],
  pling: [66, 0.34, [1, 0.55, 0.27, 0.18]],
};

const pianoSamples = new Map();
const vanillaSamples = new Map();
const approximations = new Map();
let bundledPiano;
let onPosition;
/** The standalone page embeds its samples and uses the same player as the desktop. */
export function configureWebAudition(samples, updatePosition) {
  bundledPiano = samples;
  onPosition = updatePosition;
}
let context;
let compressor;
let data;
let duration = 0;
let position = 0;
let token = 0;
let loading = false;
let session;
let resumeAfterSeek = false;

function makeApproximation(instrument) {
  const pitched = VOICES[instrument];
  const decay = pitched?.[1] ?? (instrument === 'hat' ? 0.045 : 0.13);
  const sampleRate = context.sampleRate;
  const frameCount = Math.ceil(decay * 4.6 * sampleRate);
  const buffer = context.createBuffer(1, frameCount, sampleRate);
  const samples = buffer.getChannelData(0);
  let seed = 71;
  let lastNoise = 0;
  for (let frame = 0; frame < frameCount; frame++) {
    const sec = frame / sampleRate;
    let value;
    if (pitched) {
      const [midi, , weights] = pitched;
      const phase = 2 * Math.PI * 440 * 2 ** ((midi - 69) / 12) * sec;
      value = weights.reduce(
        (sum, gain, harmonic) =>
          sum + gain * Math.sin(phase * (harmonic + 1)) * Math.exp((-harmonic * sec) / decay),
        0,
      );
    } else if (instrument === 'basedrum') {
      value = Math.sin(2 * Math.PI * (105 * sec + 12 * (1 - Math.exp(-sec * 24))));
    } else {
      seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
      const noise = seed / 2147483648;
      value = instrument === 'hat' ? (noise - lastNoise) * 0.7 : noise * 0.8 + 0.18 * Math.sin(880 * sec);
      lastNoise = noise;
    }
    const attack = Math.min(1, sec * 500);
    samples[frame] = 0.48 * value * attack * Math.exp(-sec / decay);
  }
  return buffer;
}

function pianoSample(instrument) {
  if (!pianoSamples.has(instrument)) {
    pianoSamples.set(
      instrument,
      fetch(bundledPiano?.[instrument] ?? `./audition-piano/${instrument}.ogg`)
        .then((response) => {
          if (!response.ok) throw new Error(`sample ${response.status}`);
          return response.arrayBuffer();
        })
        .then((bytes) => context.decodeAudioData(bytes))
        .catch(() => null),
    );
  }
  return pianoSamples.get(instrument);
}

async function loadVoices(notes, usePack) {
  const instruments = new Set(notes.map((note) => note[1]));
  const voices = new Map();
  const missing = [...instruments].filter(
    (name) => !(usePack && PIANO.has(name)) && !vanillaSamples.has(name),
  );
  const request = missing.length > 0 ? window.musicbox?.auditionSamples?.(missing) : undefined;
  const native = Promise.resolve(request).catch(() => ({}));
  let approximated = false;
  await Promise.all(
    [...instruments].map(async (instrument) => {
      const wantsPiano = usePack && PIANO.has(instrument);
      let sample = wantsPiano ? await pianoSample(instrument) : vanillaSamples.get(instrument);
      if (!wantsPiano && !sample) {
        const bytes = (await native)?.[instrument];
        if (bytes) {
          sample = await context.decodeAudioData(Uint8Array.from(bytes).buffer).catch(() => null);
          if (sample) vanillaSamples.set(instrument, sample);
        }
      }
      if (sample) {
        voices.set(instrument, sample);
        return;
      }
      approximated = true;
      if (!approximations.has(instrument)) approximations.set(instrument, makeApproximation(instrument));
      voices.set(instrument, approximations.get(instrument));
    }),
  );
  return { voices, approximated };
}

function clock(seconds) {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

function paintPosition() {
  $('auditionSeek').value = String(position);
  $('auditionTime').textContent = `${clock(position)} / ${clock(duration)}`;
  onPosition?.(position, duration);
}

function paintHint(text) {
  $('auditionHint').textContent =
    text ||
    (bundledPiano
      ? '按投影的音高和时间试听。原版乐器使用合成音色。'
      : '按导出时序与音高播放。Minecraft 音色首次试听时可能需要联网加载。');
}

function stopSession() {
  const wasActive = loading || Boolean(session);
  token++;
  loading = false;
  if (session) {
    position = Math.min(duration, Math.max(position, context.currentTime - session.zero));
    clearInterval(session.timer);
    session.bus.disconnect();
    for (const source of session.sources) source.stop();
    session = undefined;
  }
  $('btnAudition').textContent = '播放';
  paintPosition();
  return wasActive;
}

/** Stop playback when navigated away from, retaining the position of the checked result. */
export function pauseAudition() {
  stopSession();
  resumeAfterSeek = false;
  paintHint();
}

/** Replace the player with the notes from the current check or clear it after invalidation. */
export function setAudition(result) {
  pauseAudition();
  data = result?.audition;
  const ready = Boolean(data?.notes.length);
  $('auditionPlayer').hidden = !ready;
  if (!ready) return;
  position = 0;
  duration = data.notes.at(-1)[0] / data.tps + 1;
  $('auditionSeek').max = String(duration);
  $('auditionPackOption').hidden = !data.notes.some((note) => PIANO.has(note[1]));
  $('auditionPack').checked = Boolean(result.trackInstruments?.some((track) => track.effective === 'piano'));
  if (!bundledPiano) $('btnAuditionTranspose').hidden = !result.tracks?.some((track) => !track.percussion);
  paintPosition();
  paintHint();
}

function firstNote(notes, tick) {
  let low = 0;
  let high = notes.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (notes[mid][0] < tick) low = mid + 1;
    else high = mid;
  }
  return low;
}

function schedule() {
  const current = session;
  const { notes, tps } = data;
  const now = context.currentTime;
  const until = (now + 0.15 - current.zero) * tps;
  for (let event = notes[current.cursor]; event && event[0] <= until; event = notes[current.cursor]) {
    const tick = event[0];
    const voicesAtTick = new Map();
    do {
      const [, instrument, rate] = event;
      const key = `${instrument}:${rate}`;
      const voice = voicesAtTick.get(key);
      if (voice) voice.count++;
      else voicesAtTick.set(key, { instrument, rate, count: 1 });
      event = notes[++current.cursor];
    } while (event?.[0] === tick);

    for (const { instrument, rate, count } of voicesAtTick.values()) {
      const source = context.createBufferSource();
      source.buffer = current.voices.get(instrument);
      source.playbackRate.value = rate;
      const volume = context.createGain();
      volume.gain.value = Math.sqrt(count);
      source.connect(volume).connect(current.bus);
      current.sources.add(source);
      source.onended = () => {
        source.disconnect();
        volume.disconnect();
        current.sources.delete(source);
      };
      source.start(Math.max(now, current.zero + tick / tps));
    }
  }
  position = Math.min(duration, Math.max(position, now - current.zero));
  paintPosition();
  if (position >= duration) stopSession();
}

async function start() {
  if (!data?.notes.length) return;
  const id = ++token;
  loading = true;
  $('btnAudition').textContent = '取消';
  paintHint('正在准备试听音色…');
  try {
    if (!context) {
      context = new AudioContext();
      compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -18;
      compressor.connect(context.destination);
    }
    await context.resume();
    if (id !== token) return;
    const { voices, approximated } = await loadVoices(data.notes, $('auditionPack').checked);
    if (id !== token) return;
    loading = false;
    const { notes, tps } = data;
    if (position >= duration - 0.05) position = 0;
    const last = notes.at(-1)[0] / tps;
    const longestTail = Math.max(...[...voices.values()].map((voice) => voice.duration)) * 2;
    duration = last;
    for (let i = notes.length - 1; i >= 0 && notes[i][0] / tps >= last - longestTail; i--) {
      const [tick, instrument, rate] = notes[i];
      duration = Math.max(duration, tick / tps + voices.get(instrument).duration / rate);
    }
    $('auditionSeek').max = String(duration);
    const bus = context.createGain();
    bus.gain.value = 0.22;
    bus.connect(compressor);
    session = {
      zero: context.currentTime + 0.04 - position,
      cursor: firstNote(notes, position * tps),
      sources: new Set(),
      timer: setInterval(schedule, 25),
      bus,
      voices,
    };
    $('btnAudition').textContent = '暂停';
    paintHint(
      approximated ? '部分采样暂不可用，相关乐器使用近似音色。' : '已加载采样，按导出时序与音高播放。',
    );
    schedule();
  } catch {
    if (id !== token) return;
    stopSession();
    paintHint('无法播放试听，请检查音频输出后重试。');
  }
}

$('btnAudition').addEventListener('click', () => {
  if (loading || session) pauseAudition();
  else void start();
});
$('auditionPack').addEventListener('change', () => {
  const active = stopSession();
  paintHint();
  if (active) void start();
});
$('auditionSeek').addEventListener('input', (event) => {
  const target = Number(event.target.value);
  resumeAfterSeek = stopSession() || resumeAfterSeek;
  position = target;
  paintPosition();
});
$('auditionSeek').addEventListener('change', () => {
  if (resumeAfterSeek) void start();
  resumeAfterSeek = false;
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden && (session || loading)) pauseAudition();
});
