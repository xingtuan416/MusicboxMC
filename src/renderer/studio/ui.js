import { studio } from './session.js';
const $ = (id) => document.getElementById(id);

const on = (id, fn) => {
  const el = $(id);
  if (el) el.onclick = fn;
};

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

const keyOf = (x, z) => x + ',' + z;

const stamp = (s) => {
  const digits = studio.tps === 20 ? 1 : 2;
  const unit = 10 ** digits;
  const rounded = Math.round(s * unit);
  const minutes = Math.floor(rounded / (60 * unit));
  const seconds = (rounded % (60 * unit)) / unit;
  return String(minutes).padStart(2, '0') + ':' + seconds.toFixed(digits).padStart(3 + digits, '0');
};

const mm = (s) =>
  String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(Math.floor(s % 60)).padStart(2, '0');

const ICONS = {
  panel: 'M3 4h18v16H3zM15 4v16',
  folder: 'M2 19V5h8l3 3h9v11zM3 12h18',
  save: 'M4 3h12l5 5v13H3V3zM8 3v6h8V3M7 21v-8h10v8',
  download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  fit: 'M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5',
  sound: 'M3 9h4l5-5v16l-5-5H3zM16 9q3 3 0 6m3-9q6 6 0 12',
  mute: 'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6',
  loop: 'M4 11V6h16l-3-3m3 3-3 3M20 13v5H4l3 3m-3-3 3-3',
  close: 'M6 6l12 12M6 18 18 6',
  prev: 'M5 5v14M19 5 8 12l11 7Z',
  next: 'M19 5v14M5 5l11 7-11 7Z',
  stop: 'M6 6h12v12H6Z',
  pin: 'M12 22Q-2 8 8 3Q12 1 16 3Q26 8 12 22M15 10a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
  follow: 'M12 2v5m0 10v5M2 12h5m10 0h5M20 12a8 8 0 1 0-16 0a8 8 0 1 0 16 0',
  undo: 'M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3',
  redo: 'M15 4l6 6-6 6m6-6H10a6 6 0 0 0-6 6v3',
  select: 'M4 3l16 9-7 1 4 7-3 1-4-7-4 5Z',
  hand: 'M5 13V7q2-3 3 0v4-7q2-3 3 0v6-8q2-2 3 0v8-6q3-2 3 1v8l3-3q4-2 1 4l-5 7H9Z',
  layers: 'M2 7l10-5 10 5-10 5ZM2 12l10 5 10-5M2 17l10 5 10-5',
  note: 'M10 17V5l9-2v4l-9 2M10 17a4 3 0 1 1-8 0a4 3 0 1 1 8 0',
  warn: 'M12 3L2 20h20L12 3zm0 6v5m0 3.5h.01',
  check: 'M20 6L9 17l-5-5',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-11v5m0-8h.01',
};

const icon = (k) => '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + ICONS[k] + '"/></svg>';

const canvas = $('grid');

const map = $('map');

const side = document.querySelector('aside');

const balloon = $('balloon');

const lift = $('lift');

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

function pitchName(n) {
  const def = studio.model?.defs?.[n.key];
  const m = (def?.anchorMidi ?? 54) + n.n;
  return NOTE_NAMES[m % 12] + (Math.floor(m / 12) - 1);
}

export function renderKeys(keys, active, label, pick) {
  keys.replaceChildren();
  let white = 0;
  for (let i = 0; i <= 24; i++) {
    const button = document.createElement('button');
    if ([1, 3, 6, 8, 10].includes((i + 6) % 12)) {
      button.classList.add('black');
      button.style.left = clamp((white / 14) * 100, 2.2, 97.8) + '%';
    } else white++;
    button.classList.toggle('here', active.has(i));
    button.title = label(i);
    button.setAttribute('aria-label', button.title);
    button.onclick = () => pick(i);
    keys.append(button);
  }
}

function toast(msg) {
  clearTimeout(studio.toastTimer);
  $('notice').textContent = msg;
  $('notice').hidden = false;
  studio.toastTimer = setTimeout(() => {
    $('notice').hidden = true;
  }, 3400);
}

function dialog(title, text, action, fn, showPack = false) {
  $('box').close();
  $('dialogTitle').textContent = title;
  $('message').textContent = text;
  $('ok').textContent = action;
  $('pack').hidden = !showPack;
  on('ok', () => {
    $('box').close();
    fn();
  });
  $('box').showModal();
}

function context(c) {
  const w = c.clientWidth;
  const h = c.clientHeight;
  const dpr = Math.min(2, devicePixelRatio || 1);
  if (w > 0 && h > 0 && (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr))) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const g = c.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.lineWidth = 1;
  g.globalAlpha = 1;
  g.setLineDash([]);
  g.textAlign = 'start';
  g.textBaseline = 'alphabetic';
  g.clearRect(0, 0, w, h);
  return g;
}

export function bindUi() {
  document.querySelectorAll('[data-i]').forEach((el) => {
    el.insertAdjacentHTML('afterbegin', icon(el.dataset.i));
    if (el.title && !el.getAttribute('aria-label')) el.setAttribute('aria-label', el.title);
  });
  balloon.append($('pitch'));
  on('close', () => $('box').close());
}

export {
  $,
  balloon,
  canvas,
  clamp,
  context,
  dialog,
  icon,
  keyOf,
  lift,
  map,
  mm,
  on,
  pitchName,
  reduceMotion,
  side,
  stamp,
  toast,
};
