import { $, on } from './ui.js';
import { ding, initAudio } from './audio.js';
import { INSTRUMENT_KEYS, INST_META, textureDataUrls } from './palette.js';
import { studio } from './session.js';
import { pause } from './playback.js';
let activePad = 0;

function hitPad(i) {
  activePad = i;
  for (const b of $('pads').children) b.setAttribute('aria-pressed', String(b === $('pads').children[i]));
  ding({ key: INSTRUMENT_KEYS[i], n: +$('padPitch').value, original: true });
}

export function bindPads() {
  INSTRUMENT_KEYS.forEach((key, i) => {
    const meta = INST_META[key];
    const b = document.createElement('button');
    b.innerHTML = '<span>' + meta.name + '</span><small>' + meta.baseName + '</small>';
    const img = new Image();
    img.src = textureDataUrls[meta.base];
    img.alt = '';
    b.append(img);
    b.onclick = () => hitPad(i);
    $('pads').append(b);
  });
  on('trySounds', () => {
    if (studio.playing || studio.waiting) pause();
    initAudio();
    $('sounds').showModal();
  });
  on('exitSounds', () => $('sounds').close());
  $('padPitch').oninput = () => {
    $('padPitchLabel').value = $('padPitch').value;
  };
  $('padPitch').onchange = () => hitPad(activePad);
  on('padReset', () => {
    $('padPitch').value = 12;
    $('padPitch').oninput();
    hitPad(activePad);
  });
}
