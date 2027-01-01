import { $, clamp, context, mm, on, stamp } from './ui.js';
import { clearInk } from './pencil.js';
import { studio } from './session.js';
import { centerOn, home, request, updateCanvasCursor } from './viewport.js';
import { projectView } from './inspect.js';
import { lastAt, pause, play } from './playback.js';
import { stopAudition } from './selection.js';
import { renderTime } from './timeline.js';
import { INST_META, textures } from './palette.js';

function rebuildRailBins(reset = false) {
  const binCount = 64;
  if (reset || studio.railBins.length !== binCount) {
    studio.railBins = Array.from({ length: binCount }, () => ({ count: 0, color: '#c47d43' }));
  } else {
    for (const bin of studio.railBins) bin.count = 0;
  }
  for (const n of studio.events) {
    const bi = clamp(Math.floor((n.t / studio.tps / studio.duration) * binCount), 0, binCount - 1);
    const bin = studio.railBins[bi];
    bin.count++;
    bin.color = INST_META[n.key]?.color || bin.color;
  }
}
function paintPlay(el, active) {
  if (!el) return;
  const state = active ? 'pause' : 'play';
  if (el.dataset.state === state) return;
  el.dataset.state = state;
  el.setAttribute('aria-label', active ? '暂停' : '播放');
  el.title = active ? '暂停' : '播放';
  el.innerHTML =
    '<svg viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true">' +
    (active ? '<path d="M3 2h4v12H3zM9 2h4v12H9z"/>' : '<path d="M3 1h2v2h3v2h3v2h2v2h-2v2H8v2H5v2H3z"/>') +
    '</svg>';
}

function simpleMode(b) {
  clearInk(true);
  studio.lastPointer = null;
  if (studio.awaitingAudio) pause();
  if (b) stopAudition();
  const wasWaiting = studio.waiting;
  studio.simple = b;
  document.body.classList.toggle('quick', b);
  $('return').hidden = b;
  if (b) {
    studio.spacePan = false;
    updateCanvasCursor();
    projectView();
    if (wasWaiting) {
      studio.waiting = false;
      play();
    }
    requestAnimationFrame(refreshLite);
  } else {
    requestAnimationFrame(() => {
      home();
      if (studio.clock > 0 && studio.events.length) {
        const n = studio.events[Math.max(0, lastAt(studio.clock * studio.tps))];
        if (n?.cell) centerOn(n.cell, false);
      }
      renderTime();
      request();
    });
  }
}

function drawRail() {
  const c = $('wave');
  if (!c || !studio.model) return;
  const g = context(c);
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (w < 8 || h < 8) return;
  g.imageSmoothingEnabled = false;

  const progress = clamp(studio.clock / studio.duration, 0, 1);
  const px = Math.round(progress * (w - 20)) + 10;
  const cy = Math.round(h * 0.62);

  g.fillStyle = '#dad8ce';
  g.fillRect(8, cy - 5, w - 16, 10);
  g.fillStyle = '#c2c0b5';
  g.fillRect(8, cy + 4, w - 16, 2);
  g.fillStyle = '#ecebe3';
  g.fillRect(8, cy - 5, w - 16, 1);

  g.fillStyle = '#732924';
  g.fillRect(10, cy - 2, w - 20, 4);
  const litW = Math.max(0, px - 10);
  if (litW > 0) {
    g.fillStyle = '#d9341e';
    g.fillRect(10, cy - 2, litW, 4);
    g.fillStyle = '#ff7d47';
    g.fillRect(10, cy - 1, litW, 2);
  }

  const repStep = Math.max(28, Math.floor((w - 20) / 14));
  for (let rx = 24; rx < w - 18; rx += repStep) {
    const isLit = rx <= px;
    g.fillStyle = '#97948b';
    g.fillRect(rx - 4, cy - 6, 9, 12);
    g.fillStyle = '#d8d6cd';
    g.fillRect(rx - 3, cy - 5, 7, 10);
    g.fillStyle = isLit ? '#f44323' : '#6c2722';
    g.fillRect(rx - 1, cy - 3, 3, 3);
    g.fillRect(rx - 1, cy + 1, 3, 2);
    if (isLit) {
      g.fillStyle = '#fff39c';
      g.fillRect(rx, cy - 2, 1, 1);
    }
  }

  const nBins = studio.railBins.length;
  const maxBin = Math.max(1, ...studio.railBins.map((b) => b.count));
  const usableW = w - 24;
  for (let i = 0; i < nBins; i++) {
    const b = studio.railBins[i];
    if (!b.count) continue;
    const bx = Math.round(12 + (i + 0.5) * (usableW / nBins));
    const blocks = Math.max(1, Math.min(3, Math.ceil((b.count / maxBin) * 3)));
    const passed = bx <= px;
    const nearHead = studio.playing && Math.abs(bx - px) < 14;
    for (let k = 0; k < blocks; k++) {
      const by = cy - 12 - k * 6;
      g.fillStyle = '#3c2517';
      g.fillRect(bx - 3, by - 3, 6, 5);
      g.fillStyle = nearHead ? '#47b872' : passed ? b.color : '#b9b7ac';
      g.fillRect(bx - 2, by - 2, 4, 3);
      if (nearHead && k === blocks - 1) {
        g.fillStyle = '#34a35d';
        g.fillRect(bx - 1, by - 8, 2, 4);
        g.fillRect(bx + 1, by - 8, 2, 2);
      }
    }
  }

  const tx = clamp(px, 11, w - 11);
  g.fillStyle = studio.playing ? '#b82c1a' : '#4a2e1a';
  g.fillRect(tx - 10, cy - 10, 20, 20);
  if (textures.note_block) {
    g.drawImage(textures.note_block, tx - 8, cy - 8, 16, 16);
  } else {
    g.fillStyle = '#a46d40';
    g.fillRect(tx - 8, cy - 8, 16, 16);
  }
  g.strokeStyle = studio.playing ? '#ff6a3c' : '#f7f6f0';
  g.lineWidth = 1.5;
  g.strokeRect(tx - 9.2, cy - 9.2, 18.4, 18.4);
}

function refreshLite() {
  if (!studio.model) return;
  paintPlay($('play'), studio.playing || studio.waiting || studio.awaitingAudio);
  paintPlay($('quickPlay'), studio.playing || studio.awaitingAudio);
  $('time').textContent = stamp(studio.clock);
  if (!studio.simple) return;
  $('quickTime').textContent = mm(studio.clock);
  drawRail();
}

export function bindPlayerView() {
  paintPlay($('quickPlay'), false);
  paintPlay($('play'), false);
  on('advanced', () => simpleMode(false));
  on('return', () => {
    simpleMode(true);
    if (!studio.events.length && !(studio.customWires?.length > 0)) document.body.classList.add('empty');
  });
  on('pulseInfo', () => $('start').click());
}

export { paintPlay, rebuildRailBins, refreshLite, simpleMode };
