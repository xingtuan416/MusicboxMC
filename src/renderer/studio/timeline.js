import { $, canvas, clamp, context, map, mm, stamp } from './ui.js';
import { pause, play, seek } from './playback.js';
import { studio } from './session.js';
import { LEFT_AXIS_W, RULER_H, colAt, request, topBlock, updateCanvasCursor } from './viewport.js';
import { headX, projectAxis, setFollow } from './follow.js';
import { projectView } from './inspect.js';
import { markTimeline } from './selection.js';
function installScrub(el, kind) {
  const applyEvent = (e) => {
    const r = el.getBoundingClientRect();
    const x = e.clientX - r.left;

    const pad = kind === 'rail' ? 10 : 0;
    const ratio = clamp((x - pad) / Math.max(1, r.width - pad * 2), 0, 1);
    seek(ratio * studio.duration, kind === 'map', false);
  };

  const finish = (e) => {
    if (!studio.scrubbing || studio.scrubbing.el !== el || studio.scrubbing.id !== e.pointerId) return;
    const resume = studio.scrubbing.resume;
    studio.scrubbing = null;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    if (resume && studio.clock < studio.duration - 0.04) play();
  };

  el.addEventListener(
    'pointerdown',
    (e) => {
      if (!studio.model || e.button !== 0 || studio.scrubbing) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      const resume = studio.playing || studio.waiting;
      if (resume) pause();
      studio.scrubbing = { el, id: e.pointerId, resume, kind };
      el.setPointerCapture(e.pointerId);
      applyEvent(e);
    },
    true,
  );

  el.addEventListener(
    'pointermove',
    (e) => {
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left;

      if (kind === 'rail' && studio.model) {
        const ratio = clamp((x - 10) / Math.max(1, r.width - 20), 0, 1);
        const tip = $('waveTip');
        tip.textContent = mm(ratio * studio.duration);
        tip.style.left = clamp(x, 22, r.width - 22) + 'px';
        tip.hidden = false;
      } else if (kind === 'map' && studio.model) {
        const ratio = clamp(x / Math.max(1, r.width), 0, 1);
        const tip = $('mapTip');
        tip.textContent = stamp(ratio * studio.duration);
        tip.style.left = clamp(x, 28, r.width - 28) + 'px';
        tip.hidden = false;
      }

      if (studio.scrubbing?.el !== el || studio.scrubbing.id !== e.pointerId) return;
      e.stopImmediatePropagation();
      applyEvent(e);
    },
    true,
  );

  el.addEventListener('pointerleave', () => {
    if (kind === 'rail') $('waveTip').hidden = true;
    if (kind === 'map') $('mapTip').hidden = true;
  });

  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    el.addEventListener(
      ev,
      (e) => {
        if (studio.scrubbing?.el === el) {
          e.stopImmediatePropagation();
          if (ev === 'pointerup') applyEvent(e);
          finish(e);
        }
      },
      true,
    );
  }
}

function showRulerTip(x, col, sec) {
  const tip = $('rulerTip');
  tip.textContent = 'X ' + col + ' · ' + stamp(sec);
  tip.style.left = clamp(x, 60, canvas.clientWidth - 60) + 'px';
  tip.hidden = false;
}

function clearRuler() {
  if (studio.rulerHoverX == null && !studio.onHandle) return;
  studio.rulerHoverX = null;
  studio.onHandle = false;
  canvas.classList.remove('rulerHover');
  $('rulerTip').hidden = true;
  request();
}

function rulerHit(e) {
  if ((studio.pen || studio.eraser || studio.wire) && e.offsetY > RULER_H) return null;
  if (
    !studio.model ||
    studio.simple ||
    !studio.journey.length ||
    studio.drag ||
    studio.boxDrag ||
    studio.wireDrag ||
    studio.spacePan ||
    e.ctrlKey ||
    e.metaKey ||
    e.shiftKey
  )
    return null;
  const x = e.offsetX,
    y = e.offsetY;
  if (x < LEFT_AXIS_W) return null;
  const h = headX();
  const pad = e.pointerType === 'mouse' ? 14 : 21;
  const near = h >= LEFT_AXIS_W && h <= studio.W && Math.abs(h - x) <= pad;
  if (y > RULER_H) {
    if (studio.hand || ((!studio.started || studio.marquee) && y > RULER_H + 26) || topBlock(colAt(e)))
      return null;
    if (!near && y > RULER_H + 8) return null;
  }
  return { near, h };
}

function previewRuler(x, near) {
  canvas.classList.add('rulerHover');
  $('tip').hidden = true;
  studio.hover = null;
  studio.onHandle = near;
  studio.rulerHoverX = clamp(x, LEFT_AXIS_W, studio.W);
  const world = (studio.rulerHoverX - studio.ox) / studio.scale;
  showRulerTip(studio.rulerHoverX, Math.floor(world), projectAxis(world, 1) / studio.tps);
  request();
}

function dragRuler(e) {
  const d = studio.scrubbing;
  const x = clamp(e.offsetX - d.offset, LEFT_AXIS_W, studio.W);
  if (!d.moved && Math.abs(e.offsetX - d.pressX) >= 2) d.moved = true;
  if (!d.near || d.moved) {
    studio.clock = projectAxis((x - studio.ox) / studio.scale, 1) / studio.tps;
    studio.started = studio.clock > 0;
    studio.waiting = false;
    studio.rulerDirty = true;
  }
  previewRuler(headX(), true);
}

function renderTime() {
  if (!studio.model || studio.simple) return;
  const g = context(map);
  const w = map.clientWidth;
  const h = map.clientHeight;
  if (w < 8 || h < 8) return;
  const cacheKey = w + '-' + h + '-' + studio.genID;
  if (studio.stripKey !== cacheKey) {
    studio.stripKey = cacheKey;
    studio.strip = document.createElement('canvas');
    studio.strip.width = w * 2;
    studio.strip.height = h * 2;
    const p = studio.strip.getContext('2d');
    p.scale(2, 2);
    p.fillStyle = '#edede9';
    p.fillRect(0, 20, w, h - 20);
    const stepSec = Math.max(1, Math.ceil(studio.duration / (w / 70)));
    p.font = '12px Consolas';
    for (let i = 0; i < studio.duration; i += stepSec) {
      const gx = (i / studio.duration) * w;
      const label = stamp(i).slice(0, 5);
      p.fillStyle = '#d9dad5';
      p.fillRect(gx, 20, 1, h - 20);
      if (gx + p.measureText(label).width + 4 <= w) {
        p.fillStyle = '#696b67';
        p.fillText(label, gx + 2, 13);
      }
    }
    const laneColors = ['#9a6925', '#418066', '#bd593f', '#778644'];
    const lanes = Math.max(1, Math.min(12, studio.model.lanes.length || 1));
    const rh = (h - 22) / lanes;
    for (const n of studio.events) {
      const li = (n.lane || 0) % lanes;
      p.fillStyle = laneColors[(n.lane || 0) % 4];
      p.fillRect(
        (n.t / studio.tps / studio.duration) * w,
        21 + li * rh + rh * (1 - n.n / 24) * 0.5,
        clamp(((2 / studio.tps) * w) / studio.duration, 2, 11),
        Math.max(1, rh * 0.38),
      );
    }
  }
  g.drawImage(studio.strip, 0, 0, w, h);
  const x = (studio.clock / studio.duration) * w;
  g.fillStyle = '#2775d70f';
  markTimeline(g, w, h);
  g.fillRect(0, 20, x, h - 20);
  g.fillStyle = '#2676db';
  g.fillRect(x, 16, 2, h - 16);
  g.fillRect(x - 3, 16, 8, 4);
  $('time').textContent = stamp(studio.clock);
}

export function bindTimeline() {
  installScrub($('waveWrap'), 'rail');
  installScrub($('scrub'), 'map');
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || studio.scrubbing || studio.pending || studio.reflow || studio.saving) return;
      const hit = rulerHit(e);
      if (!hit) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const resume = studio.playing || studio.waiting;
      if (resume) pause();
      if (studio.linked) projectView();
      studio.scrubbing = {
        el: canvas,
        id: e.pointerId,
        resume,
        kind: 'ruler',
        near: hit.near,
        offset: hit.near ? e.offsetX - hit.h : 0,
        pressX: e.offsetX,
        moved: false,
      };
      canvas.setPointerCapture(e.pointerId);
      dragRuler(e);
    },
    true,
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (studio.scrubbing?.el === canvas && studio.scrubbing.id === e.pointerId) {
        e.stopImmediatePropagation();
        dragRuler(e);
        return;
      }
      if (studio.scrubbing) return;
      const hit = rulerHit(e);
      if (!hit) {
        clearRuler();
        return;
      }
      e.stopImmediatePropagation();
      previewRuler(hit.near ? hit.h : e.offsetX, hit.near);
    },
    true,
  );
  canvas.addEventListener('pointerleave', () => {
    if (studio.scrubbing?.el !== canvas) clearRuler();
  });
  for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(
      ev,
      (e) => {
        if (studio.scrubbing?.el !== canvas || e.pointerId !== studio.scrubbing.id) return;
        e.stopImmediatePropagation();
        const resume = studio.scrubbing.resume;
        if (ev === 'pointerup') dragRuler(e);
        studio.scrubbing = null;
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        clearRuler();
        if (resume && studio.clock < studio.duration - 0.04) play();
      },
      true,
    );
  }
  setFollow(studio.follow);
  updateCanvasCursor();
}

export { clearRuler, renderTime };
