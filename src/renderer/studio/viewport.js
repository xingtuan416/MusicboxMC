import { studio, tickLabel } from './session.js';
import { $, canvas, clamp, context, keyOf, on } from './ui.js';
import { currentHeadCol, followFrame, headX, setFollow } from './follow.js';
import { updatePower } from './signals.js';
import { attachPop, projectView, select } from './inspect.js';
import { tile } from './blocks.js';
import { drawMarquee, drawSelection, setMarquee } from './selection.js';
import { canDraw, clearInk, leavePen } from './pencil.js';
import { drawInk, paintPlan } from './preview.js';
import { drawDragOverlay, paintDragPlan } from './drag.js';
import { drawWireOverlay, leaveWire } from './wire.js';
import { customWireAt } from './wirePlan.js';
import { wheelAction } from './studioLogic.js';
import { clearRuler, renderTime } from './timeline.js';
import { pause, seek } from './playback.js';
import { refreshLite } from './playerView.js';
function topBlock(col) {
  if (!col) return null;
  if (studio.mode === 'notes') return col.note?.cell || null;
  if (studio.mode === 'base') return col.stack.at(-1) || null;
  return col.stack[0] || null;
}

const RULER_H = 26;

const LEFT_AXIS_W = 34;

function request() {
  if (!studio.frame) studio.frame = requestAnimationFrame(draw);
}

function draw() {
  studio.frame = 0;
  if (!studio.model || studio.simple || studio.model.cfg.commandPlayback) return;
  const g = context(canvas);
  const s = studio.scale;
  const resized = studio.W !== canvas.clientWidth || studio.H !== canvas.clientHeight;
  studio.W = canvas.clientWidth;
  studio.H = canvas.clientHeight;
  followFrame();
  updatePower();
  attachPop(resized);

  const left = Math.floor((LEFT_AXIS_W - studio.ox) / s);
  const right = Math.ceil((studio.W - studio.ox) / s);
  const up = Math.floor((RULER_H - studio.oy) / s);
  const down = Math.ceil((studio.H - studio.oy) / s);

  g.fillStyle = '#f3f3f0';
  g.fillRect(0, 0, studio.W, studio.H);

  const step = Math.max(1, Math.ceil(10 / s));
  g.beginPath();
  for (let i = left - (left % step); i <= right; i += step) {
    const gx = Math.round(studio.ox + i * s) + 0.5;
    g.moveTo(gx, RULER_H);
    g.lineTo(gx, studio.H);
  }
  for (let j = up - (up % step); j <= down; j += step) {
    const gy = Math.round(studio.oy + j * s) + 0.5;
    g.moveTo(LEFT_AXIS_W, gy);
    g.lineTo(studio.W, gy);
  }
  g.strokeStyle = '#e1e2dd';
  g.stroke();

  const focus = studio.selected?.col.note;
  const root = focus?.root;
  const center = focus && studio.model.lanes[focus.lane]?.[0];
  const selectedCustomWire =
    studio.selected && studio.mode === 'all'
      ? customWireAt(studio.selected.col.x, studio.selected.col.z, studio.customWires)
      : null;
  const selectedWireCells = selectedCustomWire
    ? new Set(selectedCustomWire.cells.map((c) => keyOf(c.x, c.z)))
    : null;
  if (focus && studio.mode === 'all' && center != null) {
    g.fillStyle = '#29735412';
    g.fillRect(LEFT_AXIS_W, studio.oy + center * s, Math.max(0, studio.ox + (root + 1) * s - LEFT_AXIS_W), s);
  }

  const showCol = (col) => {
    const b = topBlock(col);
    if (!b) return;
    const bx = studio.ox + col.x * s;
    const by = studio.oy + col.z * s;
    const active = studio.power[b.id] || 0;
    const ghostOrig =
      studio.noteDrag?.active &&
      !studio.noteDrag.target?.copy &&
      col.note &&
      studio.noteDrag.movingUids.has(col.note.uid);
    if (ghostOrig) {
      g.save();
      g.globalAlpha = studio.noteDrag.target?.noop ? 0.55 : 0.34;
      tile(g, b, bx, by, s, active);
      g.restore();
      return;
    }
    tile(g, b, bx, by, s, active);
    if (
      studio.eraser &&
      b.type === 'note_block' &&
      (studio.drag?.erase?.has(col.note?.uid) || col === studio.hover)
    ) {
      const marked = Boolean(studio.drag?.erase);
      g.fillStyle = marked ? '#ffdbd2cc' : '#f6846033';
      g.fillRect(bx, by, s, s);
      g.strokeStyle = '#ac3e2c';
      g.lineWidth = Math.max(1, Math.min(3, s / 9));
      g.strokeRect(bx + 1, by + 1, Math.max(s - 2, 1), Math.max(s - 2, 1));
      if (marked && s >= 8) {
        g.beginPath();
        g.moveTo(bx + s * 0.28, by + s * 0.28);
        g.lineTo(bx + s * 0.72, by + s * 0.72);
        g.moveTo(bx + s * 0.72, by + s * 0.28);
        g.lineTo(bx + s * 0.28, by + s * 0.72);
        g.stroke();
      }
      return;
    }
    if (col.note && studio.multi.has(col.note.uid)) drawSelection(g, bx, by, s);
    if (
      !focus &&
      studio.selected?.col.lane != null &&
      col.lane === studio.selected.col.lane &&
      studio.mode === 'all'
    ) {
      g.fillStyle = '#29735414';
      g.fillRect(bx, by, s, s);
    }
    if (selectedWireCells?.has(keyOf(col.x, col.z))) {
      g.fillStyle = '#b83c2a22';
      g.fillRect(bx, by, s, s);
      g.lineWidth = 1.6;
      g.strokeStyle = '#b83c2a';
      g.strokeRect(bx + 1, by + 1, Math.max(2, s - 2), Math.max(2, s - 2));
    }
    if (col === studio.selected?.col || col === studio.hover || (focus && col.note?.t === focus.t)) {
      g.lineWidth = col === studio.selected?.col ? 3 : 1.5;
      g.strokeStyle =
        col === studio.selected?.col ? '#297354' : col === studio.hover ? '#252624' : '#29735488';
      g.strokeRect(bx + 1, by + 1, Math.max(2, s - 2), Math.max(2, s - 2));
    }
  };

  if (studio.noteDrag?.active && studio.noteDrag.plan && s >= 10) {
    paintDragPlan(g, s, left, right, up, down);
  } else if (canDraw() && studio.ink?.plan && s >= 10) paintPlan(g, s, left, right, up, down);
  else if ((right - left) * (down - up) > studio.columns.size) {
    for (const col of studio.columns.values()) {
      if (col.x >= left && col.x <= right && col.z >= up && col.z <= down) showCol(col);
    }
  } else {
    for (let i = left; i <= right; i++) {
      for (let j = up; j <= down; j++) {
        const col = studio.columns.get(keyOf(i, j));
        if (col) showCol(col);
      }
    }
  }

  if (focus && studio.mode === 'all' && s > 14 && studio.selected.type === 'note_block' && center != null) {
    const rx = studio.ox + (root + 0.5) * s;
    const ry = studio.oy + (center + 0.5) * s;
    g.strokeStyle = '#297354';
    g.lineWidth = 2;
    g.setLineDash([4, 3]);
    g.beginPath();
    g.moveTo(rx, ry);
    g.lineTo(studio.ox + (focus.x + 0.5) * s, ry);
    g.lineTo(studio.ox + (focus.x + 0.5) * s, studio.oy + (focus.z + 0.5) * s);
    g.stroke();
    g.setLineDash([]);
  }

  // Top Interactive Seek Ruler + Left Z Axis (Mix light palette)
  g.fillStyle = '#ecece8';
  g.fillRect(0, 0, studio.W, RULER_H);
  g.fillRect(0, 0, LEFT_AXIS_W, studio.H);
  g.fillStyle = '#dadbda';
  g.fillRect(0, RULER_H - 1, studio.W, 1);

  g.font = '12px Consolas, monospace';
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  const jump = Math.max(1, 2 ** Math.ceil(Math.log2(32 / s)));
  for (let i = left; i <= right; i++) {
    if (i % jump === 0) {
      const tx = studio.ox + (i + 0.5) * s;
      if (tx > LEFT_AXIS_W + 5 && tx < studio.W - 4 && Math.abs(tx - headX()) > 14) {
        g.fillStyle = i === studio.selected?.col.x ? '#297354' : '#6a6b67';
        g.fillText(String(i), tx, 17);
      }
    }
  }
  for (let j = up; j <= down; j++) {
    if (j % jump === 0) {
      const ty = studio.oy + (j + 0.5) * s;
      if (ty > RULER_H + 5 && ty < studio.H - 4) {
        g.fillStyle = j === studio.selected?.col.z ? '#297354' : '#6a6b67';
        g.fillText(String(j), LEFT_AXIS_W / 2, ty + 4);
      }
    }
  }

  g.fillStyle = '#252625';
  g.fillRect(0, 0, LEFT_AXIS_W, RULER_H);
  g.fillStyle = '#babdb5';
  g.fillText('X/Z', LEFT_AXIS_W / 2, 17);

  if (
    !studio.onHandle &&
    studio.rulerHoverX != null &&
    studio.rulerHoverX >= LEFT_AXIS_W &&
    studio.rulerHoverX <= studio.W
  ) {
    g.save();
    g.fillStyle = '#2871ce50';
    g.fillRect(studio.rulerHoverX, RULER_H, 1.5, studio.H - RULER_H);
    g.fillStyle = '#2871ce';
    g.fillRect(studio.rulerHoverX - 1, 3, 2, RULER_H - 3);
    g.restore();
  }

  drawMarquee(g);
  drawHead(g, s);
  if (studio.noteDrag?.active) drawDragOverlay(g, s);
  else if (studio.wireDrag) drawWireOverlay(g, s);
  else drawInk(g, s);
  $('scale').textContent =
    Math.max(0.01, s < 1 ? Math.round((s / 46) * 1000) / 10 : Math.round((s / 46) * 100)) + '%';
}

function drawHead(g, s) {
  const btn = studio.model.button;
  if (studio.events.length && !studio.started && btn && studio.mode === 'all' && s >= 20) {
    const x = studio.ox + (btn.x + 0.5) * s;
    const y = studio.oy + btn.z * s - 10;
    if (x >= LEFT_AXIS_W + 4 && x <= studio.W - 4 && y >= 50) {
      g.save();
      g.fillStyle = '#293832';
      g.beginPath();
      g.roundRect(x - 38, y - 25, 76, 24, 7);
      g.fill();
      g.beginPath();
      g.moveTo(x - 5, y - 2);
      g.lineTo(x + 5, y - 2);
      g.lineTo(x, y + 4);
      g.fill();
      g.fillStyle = '#fff';
      g.font = '12px sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('按下播放', x, y - 13);
      g.restore();
    }
  }

  const headCol = currentHeadCol();
  if (headCol != null) {
    const hx = Math.round(studio.ox + headCol * s);
    if (hx >= LEFT_AXIS_W && hx <= studio.W) {
      g.save();
      const active = studio.onHandle || studio.scrubbing?.el === canvas;
      const color = active ? '#1459bf' : '#2676db';
      if (studio.started || active) {
        g.fillStyle = active ? '#1769dbe6' : '#2071dbb5';
        g.fillRect(hx - 1, RULER_H, 2, studio.H - RULER_H);
      }
      const w = active ? 9 : 7;
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(hx - w, RULER_H - 13);
      g.lineTo(hx + w, RULER_H - 13);
      g.lineTo(hx + w, RULER_H - 5);
      g.lineTo(hx, RULER_H + 2);
      g.lineTo(hx - w, RULER_H - 5);
      g.closePath();
      g.strokeStyle = '#ffffff';
      g.lineWidth = 2;
      g.stroke();
      g.fill();
      g.fillStyle = '#ffffff';
      for (const d of [-2, 1]) g.fillRect(hx + d, RULER_H - 10, 1, 5);
      g.restore();
    }
  }
}

function home() {
  if (studio.pen) clearInk();
  studio.W = canvas.clientWidth || 960;
  studio.H = canvas.clientHeight || 460;
  studio.scale = Math.min(
    innerWidth < 700 ? 30 : 46,
    Math.max(23, Math.floor((studio.H - 62) / Math.min(studio.model.size.z, 9))),
  );
  studio.ox = 38 - (studio.model.origin.x - 0.65) * studio.scale;
  studio.oy = (studio.H + RULER_H) / 2 - studio.scale / 2;
  request();
}

function setMode(m) {
  if (m === 'base' && studio.eraser) setHand(false);
  if (m !== 'all' && (studio.pen || studio.wire)) {
    leavePen();
    leaveWire();
    updateCanvasCursor();
  }
  studio.mode = m;
  for (const k of ['all', 'notes', 'base']) $(k).classList.toggle('on', k === m);
  if (studio.selected) {
    const t = topBlock(studio.selected.col);
    if (t) select(t, false, false, Boolean(studio.linked));
    else projectView();
  }
  request();
}

const toolHints = {
  select: '选中音符可拖动（Alt 复制 / Shift 锁轴）　双击或右键调音　拖动空白框选',
  pencil: () =>
    '点击添加　续写间隔 ' +
    studio.spacing +
    ' 档（' +
    tickLabel(studio.spacing * 2) +
    '）　1–4 改间隔　Alt 插入时间',
  wire: '从金块或亮起红石线起笔拖动　自动补中继器　Esc 取消',
  eraser: '拖动擦除音符盒　松手生效　Esc 取消',
  marquee: '拖动框选　Shift 加选　拖动选区可移动　右键编辑',
  pan: '拖动平移　滚轮缩放',
};

function updateCanvasCursor() {
  const effectiveHand = studio.hand || studio.spacePan || studio.drag?.pan;
  const active = effectiveHand
    ? 'pan'
    : studio.pen
      ? 'pencil'
      : studio.wire
        ? 'wire'
        : studio.eraser
          ? 'eraser'
          : studio.marquee
            ? 'marquee'
            : 'select';
  const hint = typeof toolHints[active] === 'function' ? toolHints[active]() : toolHints[active];
  if ($('toolHint').textContent !== hint) $('toolHint').textContent = hint;
  canvas.classList.toggle('eraser', active === 'eraser');
  canvas.classList.toggle('pencil', active === 'pencil');
  canvas.classList.toggle('wire', active === 'wire');
  if (active !== 'pencil' && studio.ink) clearInk();
  if (effectiveHand) {
    clearRuler();
    $('tip').hidden = true;
  }
  canvas.classList.toggle('panning', Boolean(effectiveHand && !studio.drag));
  canvas.classList.toggle('grabbing', Boolean(effectiveHand && studio.drag));
  canvas.classList.toggle('marquee', active === 'marquee');
  canvas.classList.toggle('draggingNote', Boolean(studio.noteDrag?.active));
  canvas.classList.toggle('copying', Boolean(studio.noteDrag?.active && studio.noteDrag.target?.copy));
  if (studio.noteDrag?.active) canvas.classList.remove('moveReady');
  for (const id of Object.keys(toolHints)) {
    $(id).classList.toggle('on', active === id);
    $(id).setAttribute('aria-pressed', String(active === id));
  }
}

function setHand(b) {
  setMarquee(false);
  leaveWire();
  studio.hand = b;
  updateCanvasCursor();
}

function zoom(next, x = studio.W / 2, y = studio.H / 2) {
  if (studio.pen) clearInk();
  const k = clamp(next, 0.02, 110) / studio.scale;
  studio.ox = x - (x - studio.ox) * k;
  studio.oy = y - (y - studio.oy) * k;
  studio.scale *= k;
  request();
}

function centerOn(b, always = true) {
  if (!b) return;
  const { x, z } = b.col;
  if (always && studio.scale < 20) studio.scale = 42;
  const xx = studio.ox + (x + 0.5) * studio.scale;
  const yy = studio.oy + (z + 0.5) * studio.scale;
  if (always || xx > studio.W - 34 || xx < 50) studio.ox = studio.W * 0.36 - (x + 0.5) * studio.scale;
  if (always || yy > studio.H - 24 || yy < 45) studio.oy = studio.H * 0.52 - (z + 0.5) * studio.scale;
  request();
}

function colAt(e) {
  const r = canvas.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  if (x < LEFT_AXIS_W || y < RULER_H) return null;
  return (
    studio.columns.get(
      keyOf(Math.floor((x - studio.ox) / studio.scale), Math.floor((y - studio.oy) / studio.scale)),
    ) || null
  );
}

function topOf(x, z) {
  return studio.columns.get(keyOf(x, z))?.stack[0] || null;
}

function locate(b) {
  if (!b) return;
  if (studio.mode !== 'all') setMode('all');
  select(b, false, true);
  centerOn(b, true);
}

export function bindViewport() {
  for (const k of ['all', 'notes', 'base']) on(k, () => setMode(k));
  on('select', () => setHand(false));
  on('pan', () => setHand(true));
  on('more', () => zoom(studio.scale * 1.25));
  on('less', () => zoom(studio.scale / 1.25));
  on('scale', () => zoom(46));
  on('fit', () => {
    if (!studio.model) return;
    const m = studio.model.size;
    studio.scale = Math.min((studio.W - 54) / m.x, (studio.H - 60) / m.z, 88);
    studio.ox = (studio.W + LEFT_AXIS_W - m.x * studio.scale) / 2 - studio.model.origin.x * studio.scale;
    studio.oy = (studio.H + RULER_H - m.z * studio.scale) / 2 - studio.model.origin.z * studio.scale;
    request();
  });
  canvas.onwheel = (e) => {
    e.preventDefault();
    if (studio.drag || studio.boxDrag) return;
    const action = wheelAction(e, studio.scale, studio.H);
    if (action.kind === 'pan') {
      if (studio.playing && studio.follow) setFollow(false);
      studio.ox -= action.dx;
      request();
    } else if (action.kind === 'zoom') {
      zoom(action.nextScale, e.offsetX, e.offsetY);
    }
  };
  on('start', () => {
    const p = studio.model?.button;
    if (p) {
      pause();
      seek(0, false, false);
      locate(topOf(p.x, p.z));
    }
  });
  window.addEventListener('resize', () => {
    request();
    renderTime();
    requestAnimationFrame(refreshLite);
  });
  new ResizeObserver(() => {
    if (
      !studio.simple &&
      studio.model &&
      studio.H &&
      canvas.clientHeight > 0 &&
      !studio.drag &&
      !studio.boxDrag &&
      !studio.scrubbing
    ) {
      studio.oy += (canvas.clientHeight - studio.H) / 2;
      studio.H = canvas.clientHeight;
    }
    request();
    renderTime();
  }).observe($('area'));
}

export {
  LEFT_AXIS_W,
  RULER_H,
  centerOn,
  colAt,
  home,
  locate,
  request,
  setHand,
  setMode,
  topBlock,
  topOf,
  updateCanvasCursor,
};
