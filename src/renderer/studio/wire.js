// Interactive Redstone Wire drawing tool: drag to draw orthogonal wires with corners,
// live preview of real base blocks, dust directions, distance repeaters, crosstalk/occupancy checks,
// and branching out new playable tracks from the start power network.
import { studio } from './session.js';
import { $, canvas, clamp, dialog, keyOf, on, toast } from './ui.js';
import { LEFT_AXIS_W, RULER_H, request, setMode, updateCanvasCursor } from './viewport.js';
import { pause } from './playback.js';
import { clearInk, leavePen } from './pencil.js';
import { clearRuler } from './timeline.js';
import { projectView } from './inspect.js';
import { setMarquee } from './selection.js';
import { noteData, pushHistory, replayChange } from './history.js';
import { tile } from './blocks.js';
import {
  analyzePowerSources,
  analyzeWireDeletion,
  appendOrthogonalCell,
  dirBetween,
  planCustomWire,
} from './wirePlan.js';

export function leaveWire() {
  if (!studio.wire && !studio.wireDrag) return;
  studio.wire = false;
  cancelWireDrag();
}

export function setWire() {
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
  leavePen();
  setMarquee(false);
  studio.hand = false;
  studio.eraser = false;
  studio.wire = true;
  if (studio.mode !== 'all') setMode('all');
  clearRuler();
  updateCanvasCursor();
  request();
}

export function cancelWireDrag() {
  if (!studio.wireDrag) return;
  studio.wireDrag = null;
  $('inkTip').hidden = true;
  canvas.classList.remove('noPlace');
  request();
}

function gridFromEvent(e) {
  const x = Math.floor((e.offsetX - studio.ox) / studio.scale);
  const z = Math.floor((e.offsetY - studio.oy) / studio.scale);
  return { x, z };
}

function buildWireEnv() {
  const base = analyzePowerSources(studio.model.cells, studio.model.palette, studio.model.button, 1);
  const existingLaneZs = new Set();
  const existingLines = new Set();
  for (const row of studio.penRows || []) {
    existingLaneZs.add(row.z);
    existingLines.add(row.line ?? row.groups?.[0]?.first?.line ?? row.lane);
  }
  for (const l of studio.model.lanes || []) {
    existingLaneZs.add(l[0]);
    if (l[4] != null) existingLines.add(l[4]);
  }
  for (const n of studio.events || []) existingLines.add(n.line);
  return { ...base, existingLaneZs, existingLines };
}

function nextWireId() {
  let maxId = 0;
  for (const w of studio.customWires || []) maxId = Math.max(maxId, w.id);
  return maxId + 1;
}

export function beginWireDrag(e) {
  if (
    !studio.wire ||
    studio.simple ||
    studio.spacePan ||
    studio.hand ||
    studio.scrubbing ||
    e.button !== 0 ||
    e.offsetX < LEFT_AXIS_W ||
    e.offsetY < RULER_H
  )
    return false;
  pause();
  projectView();
  clearInk(true);
  const env = buildWireEnv();
  const start = gridFromEvent(e);
  const path = [start];
  const wireId = nextWireId();
  const plan = planCustomWire(path, env, { wireId });
  studio.wireDrag = {
    id: e.pointerId,
    env,
    wireId,
    path,
    plan,
    lastX: e.offsetX,
    lastY: e.offsetY,
  };
  canvas.setPointerCapture(e.pointerId);
  $('tip').hidden = true;
  canvas.classList.toggle('noPlace', Boolean(!plan.valid && !plan.pending));
  request();
  return true;
}

export function moveWireDrag(e) {
  const drag = studio.wireDrag;
  if (!drag || e.pointerId !== drag.id) return false;
  drag.lastX = e.offsetX;
  drag.lastY = e.offsetY;
  const pt = gridFromEvent(e);
  const prevLen = drag.path.length;
  const last = drag.path.at(-1);
  if (last.x !== pt.x || last.z !== pt.z) {
    drag.path = appendOrthogonalCell(drag.path, pt);
    if (drag.path.length !== prevLen || drag.path.at(-1).x !== last.x || drag.path.at(-1).z !== last.z) {
      drag.plan = planCustomWire(drag.path, drag.env, { wireId: drag.wireId });
      canvas.classList.toggle('noPlace', Boolean(!drag.plan.valid && !drag.plan.pending));
    }
  }
  request();
  return true;
}

export function endWireDrag(e) {
  const drag = studio.wireDrag;
  if (!drag || e.pointerId !== drag.id) return false;
  moveWireDrag(e);
  const plan = drag.plan;
  cancelWireDrag();
  if (!plan?.valid) {
    if (plan?.bad && !plan.pending) toast(plan.bad);
    return true;
  }
  const wire = plan.wire;
  const op = {
    name: wire.lane ? '扩出红石线主线' : '绘制红石线',
    plus: [],
    minus: [],
    wireAdd: wire,
    unpowered: !plan.powered,
  };
  replayChange(op, 2, () => {
    pushHistory(op);
  });
  return true;
}

export function requestDeleteCustomWire(wireId) {
  if (studio.saving || studio.pending || studio.reflow) return false;
  const impact = analyzeWireDeletion(wireId, studio.customWires, studio.events, studio.model.wireParents);
  if (!impact?.target) return false;
  const commit = () => {
    const op = {
      name: '删除红石线',
      plus: [],
      minus: impact.removedNotes.map(noteData),
      wireRemove: impact.removedWires,
    };
    replayChange(op, 2, () => {
      pushHistory(op);
    });
  };
  if (impact.dependentWires.length > 0 || impact.removedNotes.length > 0) {
    const parts = [];
    if (impact.removedNotes.length > 0) parts.push(impact.removedNotes.length + ' 个依赖音符');
    if (impact.dependentWires.length > 0) parts.push(impact.dependentWires.length + ' 条依赖支线');
    dialog(
      '删除自绘红石线？',
      '删除这条红石线会同时移除 ' + parts.join(' 和 ') + '。\n\n删除后仍可按 Ctrl+Z 撤销恢复。',
      '确认删除',
      commit,
    );
    return true;
  }
  commit();
  return true;
}

function previewDustProps(cells, idx, source) {
  const cur = cells[idx];
  const p = { north: 'none', east: 'none', south: 'none', west: 'none' };
  const neighbors = [];
  if (idx === 0 && source) neighbors.push(source);
  if (idx > 0) neighbors.push(cells[idx - 1]);
  if (idx + 1 < cells.length) neighbors.push(cells[idx + 1]);
  for (const nb of neighbors) {
    const dir = dirBetween(cur, nb);
    if (dir) p[dir] = 'side';
  }
  const noNS = p.north === 'none' && p.south === 'none';
  const noEW = p.east === 'none' && p.west === 'none';
  if (noNS) {
    p.west = 'side';
    p.east = 'side';
  }
  if (noEW) {
    p.north = 'side';
    p.south = 'side';
  }
  return p;
}

export function drawWireOverlay(g, s) {
  const drag = studio.wireDrag;
  if (!drag) return;
  const { plan, path } = drag;
  g.save();
  g.beginPath();
  g.rect(LEFT_AXIS_W, RULER_H, studio.W - LEFT_AXIS_W, studio.H - RULER_H);
  g.clip();

  if (plan.valid && plan.wire) {
    const cells = plan.wire.cells;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      const x = studio.ox + c.x * s;
      const y = studio.oy + c.z * s;
      if (x + s < LEFT_AXIS_W || x > studio.W || y + s < RULER_H || y > studio.H) continue;
      const fakeCol = { x: c.x, z: c.z, stack: [{ type: 'stone', y: 0, p: {} }] };
      const block =
        c.kind === 'repeater'
          ? { type: 'repeater', p: { facing: c.facing, delay: String(c.delay || 1) }, y: 1, col: fakeCol }
          : { type: 'redstone_wire', p: previewDustProps(cells, i, plan.wire.source), y: 1, col: fakeCol };
      g.save();
      g.globalAlpha = 0.88;
      tile(g, block, x, y, s, plan.powered ? 12 : 0);
      g.restore();
      g.save();
      g.strokeStyle = c.kind === 'repeater' ? '#08774e' : '#b83c2a';
      g.lineWidth = c.kind === 'repeater' ? 2 : 1.3;
      g.strokeRect(x + 1, y + 1, Math.max(1, s - 2), Math.max(1, s - 2));
      g.restore();
    }
    if (plan.wire.lane) {
      const lx = studio.ox + plan.wire.lane.startX * s;
      const ly = studio.oy + plan.wire.lane.z * s;
      g.save();
      g.fillStyle = '#18a36924';
      g.strokeStyle = '#08774e';
      g.lineWidth = 1.8;
      g.setLineDash([4, 3]);
      g.fillRect(lx + 1, ly + 1, Math.max(1, s - 2), Math.max(1, s - 2));
      g.strokeRect(lx + 1, ly + 1, Math.max(1, s - 2), Math.max(1, s - 2));
      g.setLineDash([]);
      if (s >= 16) {
        g.fillStyle = '#0d5e3f';
        g.font = 'bold 12px system-ui';
        g.textAlign = 'left';
        g.textBaseline = 'middle';
        g.fillText('→ 新主线', lx + s + 6, ly + s / 2);
      }
      g.restore();
    }
  } else {
    const conflictSet = new Set((plan.conflicts || []).map((c) => keyOf(c.x, c.z)));
    for (const pt of path) {
      const x = studio.ox + pt.x * s;
      const y = studio.oy + pt.z * s;
      const bad = conflictSet.has(keyOf(pt.x, pt.z));
      g.save();
      g.fillStyle = bad ? '#dc362840' : '#4a6b5924';
      g.strokeStyle = bad ? '#c2291c' : '#587866';
      g.lineWidth = bad ? 2.2 : 1.3;
      g.setLineDash([4, 3]);
      g.fillRect(x + 1, y + 1, Math.max(1, s - 2), Math.max(1, s - 2));
      g.strokeRect(x + 1, y + 1, Math.max(1, s - 2), Math.max(1, s - 2));
      if (bad && s >= 12) {
        g.setLineDash([]);
        g.beginPath();
        g.moveTo(x + s * 0.28, y + s * 0.28);
        g.lineTo(x + s * 0.72, y + s * 0.72);
        g.moveTo(x + s * 0.72, y + s * 0.28);
        g.lineTo(x + s * 0.28, y + s * 0.72);
        g.stroke();
      }
      g.restore();
    }
  }
  g.restore();

  const tail = path.at(-1);
  const tipX = studio.ox + (tail.x + 0.5) * s;
  const tipY = studio.oy + (tail.z + 0.5) * s;
  const tip = $('inkTip');
  let text = plan.bad || '';
  if (plan.valid) {
    const parts = [plan.wire.lane ? '扩出新主线（Z ' + plan.wire.lane.z + '）' : '红石线'];
    parts.push(plan.wire.cells.length + ' 格');
    if (plan.repeatersAdded) parts.push('自动补 ' + plan.repeatersAdded + ' 个中继器');
    if (!plan.powered) parts.push('未接电源 · 需从金块或亮起红石线起笔');
    text = parts.join(' · ');
  }
  tip.textContent = text;
  tip.hidden = !text;
  tip.className = !plan.valid && !plan.pending ? 'bad' : plan.pending ? 'wait' : !plan.powered ? 'warn' : '';
  const width = tip.offsetWidth;
  tip.style.left = clamp(tipX - width / 2, LEFT_AXIS_W + 4, Math.max(5, studio.W - width - 6)) + 'px';
  const top = tipY - s * 0.5 - 42;
  tip.style.top = clamp(top > RULER_H ? top : tipY + s * 0.5 + 10, RULER_H + 3, studio.H - 38) + 'px';
}

export function bindWire() {
  on('wire', setWire);
}
