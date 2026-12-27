import { samples, studio, vanilla } from './session.js';
import { $, icon, on } from './ui.js';
import { makeApproximation } from './synthesis.js';
import { INSTRUMENT_KEYS } from './palette.js';
import { desktop, payload, decode } from './platform.js';

// Decoding is opportunistic. A missing or unsupported sample cannot prevent opening the editor.
const original = new Set();
async function warmSamples(online = false) {
  const decoder = new OfflineAudioContext(1, 1, 48000);
  const pianoKeys = ['harp', 'bass', 'bell', 'flute', 'guitar'];
  const piano = online
    ? []
    : pianoKeys.map(async (key) => {
        const data = payload.piano?.[key];
        const bytes = data
          ? decode(data.split(',')[1]).buffer
          : await (await fetch('./audition-piano/' + key + '.ogg')).arrayBuffer();
        samples[key] = await decoder.decodeAudioData(bytes);
      });
  const local = desktop
    ?.auditionSamples(
      INSTRUMENT_KEYS.filter((k) => !original.has(k)),
      online,
    )
    .then((bank) =>
      Promise.allSettled(
        Object.entries(bank).map(async ([key, data]) => {
          vanilla[key] = await decoder.decodeAudioData(Uint8Array.from(data).buffer);
          original.add(key);
        }),
      ),
    );
  await Promise.allSettled([...piano, local]);
  if (desktop) {
    $('soundStatus').textContent =
      original.size === INSTRUMENT_KEYS.length
        ? '已加载全部原版音色'
        : original.size + ' / 16 种原版音色，其余使用合成音色';
    $('requestSamples').hidden = original.size === INSTRUMENT_KEYS.length;
    $('requestSamples').disabled = false;
  }
}
function initAudio() {
  if (!studio.ctx) {
    studio.ctx = new AudioContext();
    studio.gain = studio.ctx.createGain();
    studio.gain.connect(studio.ctx.createDynamicsCompressor()).connect(studio.ctx.destination);
    setVolume();
  }
  if (studio.ctx.state === 'suspended') studio.ctx.resume().catch(() => {});
}

function ding(n, t, output) {
  initAudio();
  const rate = 2 ** ((n.n - 12) / 12);
  const v = studio.ctx.createGain();
  v.connect(output || studio.gain);
  const at = Math.max(t || studio.ctx.currentTime, studio.ctx.currentTime);

  const piano = !n.original && (studio.previewPack ?? studio.model?.cfg?.sample) && samples[n.key];
  const s = studio.ctx.createBufferSource();
  s.buffer = piano || (vanilla[n.key] ??= makeApproximation(studio.ctx, n.key));
  s.playbackRate.value = rate;
  v.gain.value = piano ? 0.26 : 0.68;
  s.connect(v);
  s.start(at);
}

let savedVol = 55;

function setVolume() {
  const val = +$('volume').value;
  if (studio.gain) studio.gain.gain.value = val / 100;
  $('mute').innerHTML = icon(val ? 'sound' : 'mute');
}

export function bindAudio() {
  void warmSamples();
  on('requestSamples', async () => {
    $('requestSamples').disabled = true;
    $('soundStatus').textContent = '正在从 Minecraft 资源服务器加载…';
    await warmSamples(true);
    if (original.size < INSTRUMENT_KEYS.length) $('soundStatus').textContent += '。请稍后重试。';
  });
  $('volume').oninput = setVolume;
  on('mute', () => {
    const v = $('volume');
    if (+v.value) {
      savedVol = +v.value;
      v.value = '0';
    } else {
      v.value = String(savedVol || 55);
    }
    setVolume();
  });
}

export { ding, initAudio };
