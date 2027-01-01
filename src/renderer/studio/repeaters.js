// Vanilla-style repeater delay editing: right-click cycles 1->2->3->4->1,
// double-click opens a compact 1-4 tick picker, shifting only downstream triggers on this lane.
import { studio, tickLabel } from './session.js';
import { $, balloon, clamp, context, lift, stamp, toast } from './ui.js';
import { pause } from './playback.js';
import { clearInk } from './pencil.js';
import { stopAudition } from './selection.js';
import { attachPop, hidePop, select } from './inspect.js';
import { tile } from './blocks.js';
import { rebuildRailBins } from './playerView.js';
import { buildJourney } from './follow.js';
import { beginSim } from './signals.js';
import { renderTime } from './timeline.js';
import { request } from './viewport.js';
import { historyUI, pushHistory } from './history.js';
import { discardRecent } from './recent.js';
import { syncSketch } from './sketch.js';

const REPEATER_PROTECT_MESSAGES = {
  start_wiring: '自动接线同步区中继器不可修改，以免破坏多轨同步启动',
  lane_ride_corridor: '借道取电桥接中继器不可修改，以免影响跨轨取电同步',
  lane_ride_host: '该中继器位于借道轨道上游，不可直接修改，以免影响其他主线',
  lateral_chord: '横向和弦并行分支中继器需保持同档，不可单独修改',
  forced_staged: '紧凑双行总线的分支同步中继器不可修改',
  custom_branch_host: '该中继器位于自绘分叉红石线上游，不可直接修改，以免影响分叉轨道',
};

export const REPEATER_PROTECT_LABELS = {
  start_wiring: '自动接线同步区',
  lane_ride_corridor: '借道取电桥接',
  lane_ride_host: '借道上游共用段',
  lateral_chord: '横向和弦并行分支',
  forced_staged: '紧凑总线同步分支',
  custom_branch_host: '自绘分叉上游',
};

export function repeaterKey(x, y, z) {
  return x + ',' + y + ',' + z;
}

export function repeaterMeta(b) {
  if (!b || b.type !== 'repeater' || !studio.model?.repeaters) return null;
  return studio.model.repeaters[repeaterKey(b.col.x, b.y, b.col.z)] || null;
}

export function isRepeaterEdited(b) {
  if (!b || b.type !== 'repeater') return false;
  return studio.repeaterEdits.has(repeaterKey(b.col.x, b.y, b.col.z));
}

export function repeaterList() {
  const out = [];
  for (const [k, delay] of studio.repeaterEdits) {
    const [x, y, z] = k.split(',').map(Number);
    out.push({ x, y, z, delay });
  }
  return out;
}

// A layout change can put a different beat at the same coordinate. Locate the
// first downstream chord by stable note ID and keep the offset from its driver.
export function relocateRepeaters(edits, before, after) {
  const byLane = new Map();
  for (const note of before.notes) {
    if (!byLane.has(note.lane)) byLane.set(note.lane, []);
    byLane.get(note.lane).push(note);
  }
  for (const notes of byLane.values()) notes.sort((a, b) => a.root - b.root);
  const next = new Map(after.notes.map((n, i) => [n.uid ?? i, n]));
  const used = new Set();
  const moved = [];
  for (const { x, y, z, delay } of edits) {
    const key = repeaterKey(x, y, z);
    // Hand-drawn wires carry their own delay in the wire cells.
    if (after.repeaters[key]?.delay === delay && after.repeaters[key].defaultDelay !== delay) continue;
    const old = before.repeaters[key];
    const notes = byLane.get(old?.lane);
    if (!notes || old.afterRootX == null) return null;
    let lo = 0;
    let hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (notes[mid].root < old.afterRootX) lo = mid + 1;
      else hi = mid;
    }
    const anchor = notes[lo];
    const target = anchor && next.get(anchor.uid);
    if (!target) return null;
    const newX = target.root - (anchor.root - x);
    const newZ = after.lanes[target.lane][0];
    const dest = repeaterKey(newX, y, newZ);
    const meta = after.repeaters[dest];
    if (
      used.has(dest) ||
      meta?.lane !== target.lane ||
      meta.defaultDelay !== old.defaultDelay ||
      meta.afterRootX !== newX ||
      meta.protectedReason
    )
      return null;
    used.add(dest);
    moved.push({ x: newX, y, z: newZ, delay });
  }
  return moved;
}

export function protectedReasonText(meta) {
  if (!meta?.protectedReason) return '';
  return REPEATER_PROTECT_MESSAGES[meta.protectedReason] || '该中继器属于保护结构，不可直接修改';
}

function paletteIndexForRepeater(props) {
  const palette = studio.model.palette;
  const serialized = JSON.stringify(props || {});
  for (let i = 0; i < palette.length; i++) {
    const [type, p] = palette[i];
    if (type === 'repeater' && JSON.stringify(p || {}) === serialized) return i;
  }
  palette.push(['repeater', { ...props }]);
  return palette.length - 1;
}

export function applyRepeaterOp(op, direction) {
  const { x, y, z, from, to } = op.repeater;
  const delay = direction === 1 ? from : to;
  const k = repeaterKey(x, y, z);
  const meta = studio.model?.repeaters?.[k];
  const col = studio.columns.get(x + ',' + z);
  const block = col?.stack.find((item) => item.y === y && item.type === 'repeater');
  if (!meta || !block || meta.protectedReason) {
    toast('当前中继器无法修改');
    return false;
  }

  clearInk(true);
  stopAudition();
  pause();
  discardRecent();
  if (studio.linked && studio.linked !== block) hidePop();

  const prevDelay = Number(block.p.delay) || meta.delay || 1;
  const deltaTicks = (delay - prevDelay) * 2;
  block.p = { ...block.p, delay: String(delay) };
  meta.delay = delay;
  if (delay === meta.defaultDelay) studio.repeaterEdits.delete(k);
  else studio.repeaterEdits.set(k, delay);

  // Persist delay changes on custom-drawn wire repeaters so subsequent structural reflows
  // (e.g. adding notes on another lane) never reset the repeater back to 1 tick.
  if (deltaTicks !== 0 && y === 1 && studio.customWires?.length) {
    for (let i = 0; i < studio.customWires.length; i++) {
      const w = studio.customWires[i];
      const cellIdx = w.cells?.findIndex((c) => c.kind === 'repeater' && c.x === x && c.z === z) ?? -1;
      if (cellIdx < 0) continue;
      const nextCells = w.cells.map((c, idx) => (idx === cellIdx ? { ...c, delay } : c));
      const nextLane = w.lane
        ? { ...w.lane, baseDelayRt: w.lane.baseDelayRt + (delay - prevDelay) }
        : undefined;
      studio.customWires[i] = { ...w, cells: nextCells, ...(nextLane ? { lane: nextLane } : {}) };
      if (meta.lane != null && studio.model.lanes?.[meta.lane]?.[6] != null) {
        studio.model.lanes[meta.lane][6] += deltaTicks;
      }
      break;
    }
  }

  // Keep the raw cell buffer synchronized so RedstoneSim simulates the real edited delay.
  if (block.id != null && studio.model.cells.length >= block.id * 4 + 4) {
    studio.model.cells[block.id * 4 + 3] = paletteIndexForRepeater(block.p);
  }

  if (deltaTicks !== 0 && meta.lane != null && meta.afterRootX != null) {
    for (const n of studio.events) {
      if (n.lane === meta.lane && n.root >= meta.afterRootX) n.t += deltaTicks;
    }
    const lineCols = studio.trail[meta.lane];
    if (lineCols) {
      for (const cell of lineCols) {
        if (cell.x >= meta.afterRootX && cell.t != null) cell.t += deltaTicks;
      }
    }
    studio.events.sort((a, b) => a.t - b.t || a.z - b.z || a.x - b.x);
    studio.groups = new Map();
    let maxTick = 0;
    for (const n of studio.events) {
      if (!studio.groups.has(n.t)) studio.groups.set(n.t, []);
      studio.groups.get(n.t).push(n);
      if (n.t > maxTick) maxTick = n.t;
    }
    studio.model.ticks = maxTick;
    studio.clock = Math.min(studio.clock, studio.duration);
    $('duration').textContent = '/ ' + stamp(studio.duration);
    $('description').textContent =
      stamp(studio.duration) +
      '　·　' +
      Math.round(studio.model.info.baseBpm) +
      ' BPM　·　' +
      studio.events.length.toLocaleString() +
      ' 音';

    rebuildRailBins();
    buildJourney();
    syncSketch();
  }

  studio.stripKey = '';
  historyUI();
  beginSim();

  if (studio.linked === block) {
    refreshRepeaterPop(block);
    tile(context(lift), block, 0, 0, studio.scale);
    tile(context($('blockIcon')), block, 0, 0, 27);
  }
  if (studio.selected === block) {
    select(block, false, false, studio.linked === block);
  }
  renderTime();
  request();
  return true;
}

export function setRepeaterDelay(b, nextDelay) {
  if (!b || b.type !== 'repeater' || studio.pending || studio.reflow || studio.saving) return false;
  const meta = repeaterMeta(b);
  if (!meta) return false;
  if (meta.protectedReason) {
    select(b, false, false, false);
    toast(protectedReasonText(meta));
    return false;
  }
  const from = Number(b.p.delay) || meta.delay || 1;
  const to = clamp(Math.round(nextDelay), 1, 4);
  if (to === from) return true;
  const op = {
    name: '中继器档位',
    repeater: { x: b.col.x, y: b.y, z: b.col.z, from, to },
  };
  if (!applyRepeaterOp(op, 2)) return false;
  pushHistory(op);
  historyUI();
  const delta = (to - from) * 2;
  toast('中继器 ' + to + ' 档 · 下游' + (delta > 0 ? '延后 ' : '提前 ') + tickLabel(Math.abs(delta)));
  return true;
}

export function cycleRepeater(b) {
  if (!b || b.type !== 'repeater') return false;
  const meta = repeaterMeta(b);
  if (!meta) return false;
  if (meta.protectedReason) {
    select(b, false, false, false);
    toast(protectedReasonText(meta));
    return true;
  }
  const current = Number(b.p.delay) || meta.delay || 1;
  const next = (current % 4) + 1;
  setRepeaterDelay(b, next);
  return true;
}

function refreshRepeaterPop(b) {
  const delay = clamp(Number(b.p.delay) || 1, 1, 4);
  $('repInfo').textContent = delay + ' 档 · ' + delay * 2 + ' 游戏刻（' + tickLabel(delay * 2) + '）';
  for (const btn of document.querySelectorAll('#repSteps button')) {
    btn.setAttribute('aria-pressed', String(Number(btn.dataset.delay) === delay));
  }
}

export function openRepeaterPop(b) {
  if (!b || b.type !== 'repeater') {
    hidePop();
    return;
  }
  const meta = repeaterMeta(b);
  if (!meta || meta.protectedReason) {
    hidePop();
    if (meta?.protectedReason) toast(protectedReasonText(meta));
    return;
  }
  $('tip').hidden = true;
  $('inspect').classList.remove('noteView');
  $('groupPitch').hidden = true;
  $('pitch').hidden = true;
  $('repeaterPop').hidden = false;
  $('audNote').hidden = true;
  $('popTitle').textContent = '红石中继器';
  balloon.setAttribute('aria-label', '调整中继器档位');
  $('popId').textContent = 'X ' + b.col.x + ' · Z ' + b.col.z;
  refreshRepeaterPop(b);
  studio.needsPop = studio.linked !== b || balloon.hidden;
  studio.linked = b;
  attachPop(true);
}

export function bindRepeaters() {
  for (const btn of document.querySelectorAll('#repSteps button')) {
    btn.onclick = () => {
      if (studio.linked?.type === 'repeater') setRepeaterDelay(studio.linked, Number(btn.dataset.delay));
    };
  }
  balloon.addEventListener('keydown', (e) => {
    if (studio.linked?.type !== 'repeater' || $('repeaterPop').hidden) return;
    if (/^[1-4]$/.test(e.key)) {
      e.preventDefault();
      e.stopPropagation();
      setRepeaterDelay(studio.linked, Number(e.key));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      const cur = Number(studio.linked.p.delay) || 1;
      const next = e.key === 'ArrowRight' ? (cur % 4) + 1 : ((cur + 2) % 4) + 1;
      setRepeaterDelay(studio.linked, next);
    }
  });
}
