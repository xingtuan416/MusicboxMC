import { $, canvas, clamp, keyOf, on, side, toast } from './ui.js';
import { studio, tickLabel } from './session.js';
import { pause } from './playback.js';
import { projectView } from './inspect.js';
import { setMarquee } from './selection.js';
import {
  LEFT_AXIS_W,
  RULER_H,
  colAt,
  request,
  setHand,
  setMode,
  topBlock,
  updateCanvasCursor,
} from './viewport.js';
import { clearRuler } from './timeline.js';
import { initAudio } from './audio.js';
import { pushHistory, replayChange } from './history.js';
import { splitTick } from './edits.js';
import { leaveWire } from './wire.js';
function syncPenPanel() {
  $('penPanel').hidden = !studio.pen;
  $('penHelp').textContent =
    studio.penKind === 'push'
      ? '从落点起，所有轨道后移 ' + tickLabel(2) + '。'
      : studio.penKind === 'chord'
        ? '点现有音符附近，添加同时发声的音。'
        : !studio.events.length
          ? '在金块右侧放下第一个音。'
          : '点两音之间插入，上下加和弦，向右续写。';
  $('stepDuration').textContent = tickLabel(studio.spacing * 2);
  for (const b of document.querySelectorAll('[data-pen]'))
    b.setAttribute('aria-pressed', String(b.dataset.pen === studio.penKind));
  for (const b of document.querySelectorAll('[data-step]'))
    b.setAttribute('aria-pressed', String(+b.dataset.step === studio.spacing));
  if (studio.pen) updateCanvasCursor();
}

function leavePen() {
  if (!studio.pen) return;
  studio.pen = false;
  clearInk(true);
  syncPenPanel();
}

function setPen() {
  if (
    !studio.model ||
    studio.simple ||
    studio.pending ||
    studio.saving ||
    studio.reflow ||
    studio.model.cfg.commandPlayback
  )
    return;
  pause();
  projectView();
  setMarquee(false);
  leaveWire();
  studio.hand = false;
  studio.pen = true;
  if (studio.mode !== 'all') setMode('all');
  side.hidden = false;
  $('panelToggle').title = '收起右侧面板';
  $('project').scrollTop = 0;
  clearRuler();
  syncPenPanel();
  updateCanvasCursor();
  request();
}

function penModeKey(e) {
  if (studio.simple || e.ctrlKey || e.metaKey || e.altKey || studio.reflow || studio.pending || studio.saving)
    return false;
  if (e.key.toLowerCase() === 'b') {
    if (!e.repeat) {
      setPen();
      if (studio.lastPointer) penMove(studio.lastPointer);
    }
    e.preventDefault();
    return true;
  }
  if (!studio.pen) return false;
  if (e.key === 'Escape') {
    if (studio.linked || studio.selected || studio.multi.size) projectView();
    else setHand(false);
    clearInk();
    e.preventDefault();
    return true;
  }
  if (/^[1-4]$/.test(e.key)) {
    studio.spacing = Number(e.key);
    syncPenPanel();
    if (studio.lastPointer) penMove(studio.lastPointer);
    e.preventDefault();
    return true;
  }
  return false;
}

function canDraw() {
  return (
    studio.pen &&
    studio.model &&
    !studio.simple &&
    !studio.pending &&
    !studio.saving &&
    !studio.reflow &&
    !studio.scrubbing &&
    !studio.boxDrag &&
    !studio.drag &&
    !studio.wireDrag &&
    !studio.spacePan &&
    !studio.playing &&
    !studio.waiting
  );
}

function candidate(p) {
  if (!canDraw() || p.x < LEFT_AXIS_W || p.y < RULER_H || !studio.penRows.length) return null;
  const x = (p.x - studio.ox) / studio.scale,
    z = (p.y - studio.oy) / studio.scale;
  const under = studio.columns.get(keyOf(Math.floor(x), Math.floor(z)));
  if (under?.stack[0]?.type === 'stone_button') return null;
  const lane =
    studio.penRows[under?.note?.lane] ||
    studio.penRows.reduce((a, b) => (Math.abs(z - b.z - 0.5) < Math.abs(z - a.z - 0.5) ? b : a));
  const row = lane.z,
    list = lane.groups,
    delay = lane.baseDelay ?? (studio.model.delay || 0);
  const startX = lane.startX ?? 0;
  const local = (g) => g.t - delay;
  if (x < startX - 0.5) return null;
  if (studio.scale < 10) return { bad: '请先放大画布', x, z: row };
  let lo = 0,
    hi = list.length;
  while (lo < hi) {
    const m = (lo + hi) >>> 1;
    if (list[m].x <= x) lo = m + 1;
    else hi = m;
  }
  const left = list[lo - 1],
    right = list[lo];
  const near = !right ? left : !left ? right : x - left.end < right.x - x ? left : right;
  const over = Math.abs(z - row - 0.5) > 0.55;
  const onNote = near && x >= near.x - 0.48 && x <= near.end + 0.48;
  const push = p.alt || studio.penKind === 'push';
  let tick,
    kind = 'snap',
    shiftAt = null;
  if (!push && (studio.penKind === 'chord' || onNote || (over && near && Math.abs(x - near.x) < 0.94))) {
    if (!near) return { bad: '先放置一个单音', x, z: row };
    kind = 'chord';
    tick = local(near);
  } else if (!right) {
    const base = left ? left.end : startX;
    const distance = Math.max(0, Math.round(x - base - (left ? 2 : 1.5)));
    tick = (left ? local(left) : 0) + studio.spacing * 2 + distance * 8;
    kind = 'tail';
  } else {
    const begin = left ? local(left) : 0,
      end = local(right);
    const u = left ? left.end : startX - 0.5;
    const ratio = clamp((x - u) / Math.max(1, right.x - u), 0, 1);
    tick = splitTick(begin, end, ratio, push);
    if (tick == null) return { bad: '间隔不足 · 按住 Alt 插入 ' + tickLabel(2), x, z: row };
    if (push) {
      kind = 'push';
      shiftAt = tick;
    }
  }
  const base = (kind === 'chord' ? near : left || right)?.first;
  const key = base?.key || 'harp';
  let n = base?.n ?? 6;
  if (kind === 'chord') {
    const taken = new Set(near.notes.filter((a) => a.key === key).map((a) => a.n));
    const alternatives = [4, 7, 3, -5, -3, -4, -7, 12, -12, ...Array.from({ length: 25 }, (_, i) => i - n)];
    const next = alternatives.map((delta) => n + delta).find((v) => v >= 0 && v <= 24 && !taken.has(v));
    if (next == null) return { bad: '该音色在此处已满', x, z: row };
    n = next;
  }
  const entry = { uid: studio.nextUid, key, n, line: base?.line ?? lane.line ?? 0, tick, orig: [key, n] };
  const id = [studio.genID, lane.lane, kind, tick, key, n, studio.nextUid, studio.layout].join('/');
  const before = left ? local(left) : 0;
  const after = right ? local(right) : null;
  return { id, entry, kind, shiftAt, x, z: row, lane, left, right, near, index: lo, before, after };
}

function clearInk(reset = false) {
  studio.ink = null;
  studio.penQueued = false;
  $('inkTip').hidden = true;
  canvas.classList.remove('noPlace');
  if (reset) {
    studio.penEpoch++;
    studio.penWorker?.terminate();
    studio.penWorker = null;
    studio.penBusy = false;
  }
  request();
}

function penMove(p) {
  if (!canDraw()) return;
  $('tip').hidden = true;
  studio.hover = null;
  const target = candidate(p);
  if (!target) {
    clearInk();
    return;
  }
  if (studio.ink?.id && studio.ink.id === target.id) return;
  studio.ink = target;
  studio.penQueued = !target.bad;
  canvas.classList.toggle('noPlace', !!target.bad);
  request();
}

function commitAt(p) {
  if (studio.reflow || studio.pending || studio.saving) return;
  if (studio.playing || studio.waiting) pause();
  const target = candidate(p);
  if (!target) return;
  if (target.bad || (studio.ink?.id === target.id && studio.ink.bad)) {
    toast(target.bad || studio.ink.bad);
    return;
  }
  const op = { name: '添加', ink: true, plus: [target.entry], minus: [], shiftAt: target.shiftAt };
  initAudio();
  clearInk(true);
  replayChange(op, 2, () => {
    studio.nextUid++;
    pushHistory(op);
  });
}

function point(e) {
  return { x: e.offsetX, y: e.offsetY, alt: e.altKey };
}

export function bindPencil() {
  on('pencil', setPen);
  for (const b of document.querySelectorAll('[data-pen],[data-step]'))
    b.onclick = () => {
      if (b.dataset.pen) studio.penKind = b.dataset.pen;
      if (b.dataset.step) studio.spacing = +b.dataset.step;
      clearInk();
      syncPenPanel();
      request();
      canvas.focus({ preventScroll: true });
    };
  for (const ev of ['keydown', 'keyup'])
    window.addEventListener(ev, (e) => {
      if (e.key !== 'Alt' || !canDraw() || !studio.lastPointer) return;
      e.preventDefault();
      studio.lastPointer.alt = ev === 'keydown';
      penMove(studio.lastPointer);
    });
  canvas.addEventListener(
    'pointermove',
    (e) => {
      studio.lastPointer = point(e);
      if (!canDraw() || e.offsetY < RULER_H || e.buttons || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.stopImmediatePropagation();
      clearRuler();
      penMove(studio.lastPointer);
    },
    true,
  );
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (
        !studio.pen ||
        studio.simple ||
        studio.spacePan ||
        studio.scrubbing ||
        e.button !== 0 ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.offsetX < LEFT_AXIS_W ||
        e.offsetY <= RULER_H ||
        topBlock(colAt(e))?.type === 'stone_button'
      ) {
        if (studio.pen) clearInk();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      canvas.focus({ preventScroll: true });
      commitAt(point(e));
    },
    true,
  );
  canvas.addEventListener('pointerleave', () => {
    studio.lastPointer = null;
    if (studio.pen) clearInk();
  });
}

export { canDraw, clearInk, leavePen, penModeKey, setPen, syncPenPanel };
