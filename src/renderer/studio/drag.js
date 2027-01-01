// Interactive drag-move and Alt-copy for selected note blocks, reusing the real relayout Worker.
import { studio } from './session.js';
import { $, canvas, clamp, keyOf, toast } from './ui.js';
import { LEFT_AXIS_W, RULER_H, request, updateCanvasCursor } from './viewport.js';
import { hidePop } from './inspect.js';
import { chosenNotes } from './selection.js';
import { noteData, pushHistory, replayChange } from './history.js';
import { editedScore } from './edits.js';
import { GenerationJob } from './platform.js';
import { tile } from './blocks.js';
import { buildVisualLanes, computeGroupDragTarget, formatDragTip } from './dragPlan.js';
import { useLocalPreview } from './studioLogic.js';
import { pause } from './playback.js';

export function isNoteSelected(note) {
  if (!note) return false;
  if (studio.multi.size > 0) return studio.multi.has(note.uid);
  return studio.selected?.type === 'note_block' && studio.selected.col.note?.uid === note.uid;
}

export function canStartNoteDrag(e, b) {
  if (
    !studio.model ||
    studio.simple ||
    studio.model.cfg.commandPlayback ||
    studio.hand ||
    studio.spacePan ||
    studio.pen ||
    studio.eraser ||
    studio.wire ||
    e.button !== 0 ||
    e.ctrlKey ||
    e.metaKey ||
    e.offsetX < LEFT_AXIS_W ||
    e.offsetY < RULER_H
  )
    return false;
  if (studio.marquee && e.shiftKey) return false;
  if (b?.type !== 'note_block' || !b.col.note) return false;
  return isNoteSelected(b.col.note);
}

export function armNoteDrag(e, b) {
  const selectedNotes = chosenNotes();
  if (!selectedNotes.length) return null;
  const anchorNote = b.col.note;
  return {
    anchorNote,
    selectedNotes,
    wasSingle: studio.multi.size === 0,
    startX: e.offsetX,
    startY: e.offsetY,
    lastX: e.offsetX,
    lastY: e.offsetY,
    shiftKey: e.shiftKey,
    altKey: e.altKey,
  };
}

export function activateNoteDrag(arm) {
  pause();
  hidePop();
  $('tip').hidden = true;
  const lanes = buildVisualLanes(studio.penRows, studio.model.delay || 0);
  const allNotes = studio.events.map(noteData);
  const selected = arm.selectedNotes.map(noteData);
  const anchor = {
    ...noteData(arm.anchorNote),
    x: arm.anchorNote.x,
    z: arm.anchorNote.z,
    t: arm.anchorNote.t,
    lane: arm.anchorNote.lane,
  };
  const movingUids = new Set(selected.map((n) => n.uid));
  const origins = arm.selectedNotes.map((n) => ({
    uid: n.uid,
    x: n.x,
    z: n.z,
    cell: n.cell,
    line: n.line,
  }));

  studio.penEpoch++;
  studio.noteDrag = {
    active: true,
    epoch: studio.penEpoch,
    wasSingle: arm.wasSingle,
    startX: arm.startX,
    startY: arm.startY,
    lastX: arm.lastX,
    lastY: arm.lastY,
    shiftKey: arm.shiftKey,
    altKey: arm.altKey,
    lanes,
    allNotes,
    selected,
    anchor,
    movingUids,
    origins,
    lastId: '',
    target: null,
    plan: null,
    planBad: null,
    queued: false,
  };
  updateNoteDrag(arm.lastX, arm.lastY, arm.shiftKey, arm.altKey);
  updateCanvasCursor();
}

export function updateNoteDrag(offsetX, offsetY, shiftKey, altKey) {
  const drag = studio.noteDrag;
  if (!drag?.active) return;
  drag.lastX = offsetX;
  drag.lastY = offsetY;
  drag.shiftKey = shiftKey;
  drag.altKey = altKey;

  const worldX = (offsetX - studio.ox) / studio.scale;
  const worldZ = (offsetY - studio.oy) / studio.scale;
  const dx = offsetX - drag.startX;
  const dy = offsetY - drag.startY;
  const target = computeGroupDragTarget({
    allNotes: drag.allNotes,
    selected: drag.selected,
    anchor: drag.anchor,
    lanes: drag.lanes,
    trails: studio.trail,
    journey: studio.journey,
    modelDelay: studio.model.delay || 0,
    worldX,
    worldZ,
    dx,
    dy,
    shiftKey,
    altKey,
    nextUid: studio.nextUid,
  });

  const targetId = [
    studio.genID,
    target.copy ? 1 : 0,
    target.dt,
    target.dVis,
    target.axis || '',
    target.valid ? 'ok' : target.bad,
    studio.layout,
  ].join('/');
  drag.target = target;
  if (targetId !== drag.lastId) {
    drag.lastId = targetId;
    drag.plan = null;
    drag.planBad = null;
    drag.queued = Boolean(target.valid && !target.noop);
  }
  canvas.classList.toggle('noPlace', Boolean(!target.valid || drag.planBad));
  queueDragPreview();
  request();
}

function dragPreviewInput(drag, target) {
  const op = {
    plus: target.moved,
    minus: target.copy ? [] : drag.selected,
  };
  const { notes } = editedScore(drag.allNotes, op, false);
  const full = [...notes.values()];
  if (!useLocalPreview(full.length, studio.customWires))
    return { local: false, score: full, anchorRef: null };

  // Large song fallback: include a wide tick window around affected lanes.
  const affectedLines = new Set([...drag.selected.map((n) => n.line), ...target.moved.map((n) => n.line)]);
  let minTick = Infinity;
  let maxTick = 0;
  for (const n of target.moved) {
    minTick = Math.min(minTick, n.tick);
    maxTick = Math.max(maxTick, n.tick);
  }
  const low = Math.max(2, minTick - 120);
  const high = maxTick + 120;
  const slice = full.filter((n) => affectedLines.has(n.line) && n.tick >= low && n.tick <= high);
  const baseTick = slice.length && low > 2 ? Math.max(0, Math.min(...slice.map((n) => n.tick)) - 2) : 0;
  const movedSet = new Set(target.moved.map((n) => n.uid));
  const anchorRef =
    studio.events.find(
      (n) =>
        !movedSet.has(n.uid) &&
        affectedLines.has(n.line) &&
        n.t - (studio.model.delay || 0) >= low &&
        n.t - (studio.model.delay || 0) <= high,
    ) || null;
  return {
    local: true,
    score: slice.map((n) => ({ ...n, tick: n.tick - baseTick })),
    anchorRef,
  };
}

function readDragPlan(d, drag, target, local, anchorRef) {
  const anchorIdx = drag.selected.findIndex((n) => n.uid === drag.anchor.uid);
  const anchorMoved = target.moved[anchorIdx >= 0 ? anchorIdx : 0];
  const placedAnchor = d.notes.find((n) => n.uid === anchorMoved.uid);
  if (!placedAnchor) throw Error('anchor');
  const old = anchorRef && d.notes.find((n) => n.uid === anchorRef.uid);
  const targetRow = drag.lanes[target.targetVis];
  const dx = old ? anchorRef.root - old.root : 0;
  const dz = local ? targetRow.z - d.lanes[placedAnchor.lane][0] : 0;
  const cells = new Map();
  const key = (x, z) => keyOf(x + dx, z + dz);
  for (let i = 0; i < d.cells.length; i += 4) {
    const x = d.cells[i];
    const y = d.cells[i + 1];
    const z = d.cells[i + 2];
    const k = key(x, z);
    let col = cells.get(k);
    if (!col) {
      col = { x: x + dx, z: z + dz, stack: [] };
      cells.set(k, col);
    }
    const [type, p] = d.palette[d.cells[i + 3]];
    col.stack.push({ type, p: p || {}, col, y });
  }
  for (const col of cells.values()) col.stack.sort((a, b) => b.y - a.y);
  const placedUids = new Set(target.moved.map((n) => n.uid));
  const movedCells = new Set();
  for (const n of d.notes) {
    const col = cells.get(key(n.x, n.z));
    if (col) {
      col.note = n;
      if (placedUids.has(n.uid)) movedCells.add(col);
    }
  }

  // Collect actual repeater delays immediately driving the moved anchor group.
  const anchorRow = d.lanes[placedAnchor.lane][0] + dz;
  const anchorRootX = placedAnchor.root + dx;
  const delays = [];
  const sideRep = cells.get(keyOf(placedAnchor.x + dx - 1, placedAnchor.z + dz))?.stack[0];
  if (placedAnchor.z + dz !== anchorRow && sideRep?.type === 'repeater') {
    delays.push(Number(sideRep.p.delay));
  } else {
    const startScan =
      cells.get(keyOf(anchorRootX, anchorRow))?.stack[0]?.type === 'repeater' ? anchorRootX : anchorRootX + 1;
    for (let x = startScan; x >= startScan - 16; x--) {
      const top = cells.get(keyOf(x, anchorRow))?.stack[0];
      if (!top) break;
      if (top.type === 'note_block' || top.type === 'smooth_stone' || top.type === 'gold_block') break;
      if (top.type === 'repeater') delays.unshift(Number(top.p.delay));
    }
  }
  return {
    cells,
    local,
    placedAnchor: cells.get(key(placedAnchor.x, placedAnchor.z)),
    movedCells,
    placedUids,
    delays,
    row: anchorRow,
    start: anchorRootX - 16,
    stop: anchorRootX + 24,
  };
}

function queueDragPreview() {
  const drag = studio.noteDrag;
  if (!drag?.active || !drag.queued || studio.penBusy || !drag.target?.valid || drag.target.noop) return;
  drag.queued = false;
  const token = drag.epoch;
  const target = drag.target;
  const targetId = drag.lastId;
  let input;
  try {
    input = dragPreviewInput(drag, target);
  } catch (error) {
    drag.planBad = error.message || '无法预览当前布线';
    canvas.classList.add('noPlace');
    request();
    return;
  }
  const w = (studio.penWorker ??= new GenerationJob());
  studio.penBusy = true;
  const finish = (d) => {
    if (token !== studio.penEpoch || w !== studio.penWorker) return;
    studio.penBusy = false;
    const current = studio.noteDrag;
    if (current?.active && current.epoch === token) {
      if (current.lastId === targetId) {
        current.queued = false;
        if (d.error) current.planBad = d.error;
        else {
          try {
            current.plan = readDragPlan(d, current, target, input.local, input.anchorRef);
          } catch {
            current.planBad = '目标位置暂时无法布线';
          }
        }
        canvas.classList.toggle('noPlace', Boolean(!current.target.valid || current.planBad));
      } else if (current.queued) {
        queueDragPreview();
      }
      request();
    }
  };
  w.onerror = () => {
    finish({ error: '预览失败，请重新拖动' });
    if (w === studio.penWorker) {
      w.terminate();
      studio.penWorker = null;
    }
  };
  w.onmessage = (e) => finish(e.data);
  w.postMessage({
    score: input.score,
    previewOnly: true,
    file: { name: studio.file.name },
    cfg: studio.model.cfg,
    layout: studio.layout,
    laneNames: studio.laneNames,
    bpm: studio.model.info.baseBpm,
    customWires: !input.local && studio.customWires?.length ? studio.customWires : undefined,
  });
}

export function cancelNoteDrag() {
  if (!studio.noteDrag) return;
  studio.penEpoch++;
  studio.penWorker?.terminate();
  studio.penWorker = null;
  studio.penBusy = false;
  studio.noteDrag = null;
  $('inkTip').hidden = true;
  canvas.classList.remove('noPlace');
  updateCanvasCursor();
  request();
}

export function commitNoteDrag() {
  const drag = studio.noteDrag;
  if (!drag?.active) return;
  const { target, planBad, wasSingle, selected } = drag;
  cancelNoteDrag();
  if (!target || target.noop) return;
  if (!target.valid || planBad) {
    toast(planBad || target.bad);
    return;
  }
  const op = {
    name: target.copy ? '复制' : '移动',
    plus: target.moved,
    minus: target.copy ? [] : selected,
    nextUid: target.copy ? studio.nextUid + target.moved.length : undefined,
    single: wasSingle && target.moved.length === 1,
  };
  replayChange(op, 2, () => {
    pushHistory(op);
  });
}

export function paintDragPlan(g, s, left, right, up, down) {
  const drag = studio.noteDrag;
  const p = drag?.plan;
  if (!p) return false;
  const region = (x, z) => !p.local || (x >= p.start && x <= p.stop && Math.abs(z - p.row) <= 4);
  for (let i = left; i <= right; i++) {
    for (let j = up; j <= down; j++) {
      const k = keyOf(i, j);
      const a = studio.columns.get(k);
      const c = region(i, j) ? p.cells.get(k) : a;
      if (!c) continue;
      const b = c.stack[0];
      const prev = a?.stack[0];
      const movedHere = p.movedCells.has(c);
      const changed =
        movedHere || prev?.type !== b.type || prev?.p.delay !== b.p.delay || a?.note?.uid !== c.note?.uid;
      const x = studio.ox + i * s;
      const y = studio.oy + j * s;
      g.save();
      g.globalAlpha = movedHere ? 0.88 : changed ? 0.86 : 1;
      tile(g, b, x, y, s);
      g.restore();
      if (movedHere || (changed && b.type === 'repeater')) {
        g.save();
        g.lineWidth = movedHere ? 2.4 : 1.7;
        g.strokeStyle = movedHere ? '#08774e' : '#429878';
        g.fillStyle = movedHere ? '#18a36924' : '#39be8a14';
        g.fillRect(x + 1, y + 1, s - 2, s - 2);
        if (movedHere) g.setLineDash([5, 2]);
        g.strokeRect(x + 1, y + 1, s - 2, s - 2);
        if (!movedHere && s < 26) {
          g.fillStyle = '#21503a';
          g.fillRect(x + s - 12, y + s - 13, 12, 13);
          g.fillStyle = '#fff';
          g.font = 'bold 11px monospace';
          g.textAlign = 'center';
          g.fillText(b.p.delay, x + s - 6, y + s - 2);
        }
        g.restore();
      }
    }
  }
  return true;
}

export function drawDragOverlay(g, s) {
  const drag = studio.noteDrag;
  if (!drag?.active || !drag.target) return;
  queueDragPreview();
  const { target, plan, planBad, anchor, origins } = drag;
  const bad = Boolean(!target.valid || planBad);

  g.save();
  g.beginPath();
  g.rect(LEFT_AXIS_W, RULER_H, studio.W - LEFT_AXIS_W, studio.H - RULER_H);
  g.clip();

  // Keep original moved positions visibly semi-transparent even when relayout preview replaces the cell.
  if (!target.copy && !target.noop) {
    for (const orig of origins) {
      const ox = studio.ox + orig.x * s;
      const oy = studio.oy + orig.z * s;
      if (ox + s < LEFT_AXIS_W || ox > studio.W || oy + s < RULER_H || oy > studio.H) continue;
      if (plan) {
        const at = plan.cells.get(keyOf(orig.x, orig.z));
        if (at?.note && plan.placedUids.has(at.note.uid)) continue;
        g.save();
        g.globalAlpha = 0.34;
        tile(g, orig.cell, ox, oy, s);
        g.restore();
      }
      g.save();
      g.strokeStyle = '#60786c99';
      g.lineWidth = 1.4;
      g.setLineDash([3, 3]);
      g.strokeRect(ox + 1.5, oy + 1.5, Math.max(1, s - 3), Math.max(1, s - 3));
      g.restore();
    }
  }

  // Axis lock guide line when Shift is held.
  if (target.axis) {
    const ax = studio.ox + (anchor.x + 0.5) * s;
    const ay = studio.oy + (anchor.z + 0.5) * s;
    g.save();
    g.strokeStyle = '#256c4f66';
    g.lineWidth = 1.25;
    g.setLineDash([5, 4]);
    g.beginPath();
    if (target.axis === 'x') {
      g.moveTo(LEFT_AXIS_W, ay);
      g.lineTo(studio.W, ay);
    } else {
      g.moveTo(ax, RULER_H);
      g.lineTo(ax, studio.H);
    }
    g.stroke();
    g.restore();
  }

  const targetRow = drag.lanes[target.targetVis] || drag.lanes[0];
  const worldX = (drag.lastX - studio.ox) / studio.scale;
  const tx = plan?.placedAnchor
    ? studio.ox + (plan.placedAnchor.x + 0.5) * s
    : studio.ox + (target.axis === 'z' ? anchor.x + 0.5 : worldX) * s;
  const ty = plan?.placedAnchor
    ? studio.oy + (plan.placedAnchor.z + 0.5) * s
    : studio.oy + ((targetRow?.z ?? anchor.z) + 0.5) * s;

  // Draw dashed guide vector from anchor origin to target.
  const startCx = studio.ox + (anchor.x + 0.5) * s;
  const startCy = studio.oy + (anchor.z + 0.5) * s;
  if (Math.hypot(tx - startCx, ty - startCy) > 6) {
    g.save();
    g.strokeStyle = bad ? '#c73424cc' : '#1b7a54cc';
    g.lineWidth = 1.6;
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(startCx, startCy);
    g.lineTo(tx, ty);
    g.stroke();
    g.restore();
  }

  // Ghost target boxes when waiting for plan or showing a conflict.
  if (!plan || bad) {
    const gx = Math.floor((tx - studio.ox) / s);
    const dCellX = gx - anchor.x;
    const dCellZ = (targetRow?.z ?? anchor.z) - anchor.z;
    for (const orig of origins) {
      const bx = studio.ox + (orig.x + dCellX) * s;
      const by = studio.oy + (orig.z + dCellZ) * s;
      g.save();
      g.fillStyle = bad ? '#dc362838' : '#26785328';
      g.strokeStyle = bad ? '#c2291c' : '#267853';
      g.lineWidth = bad ? 2.2 : 1.6;
      g.setLineDash([4, 3]);
      g.fillRect(bx + 1, by + 1, Math.max(1, s - 2), Math.max(1, s - 2));
      g.strokeRect(bx + 1, by + 1, Math.max(1, s - 2), Math.max(1, s - 2));
      if (bad && s >= 12) {
        g.setLineDash([]);
        g.beginPath();
        g.moveTo(bx + s * 0.28, by + s * 0.28);
        g.lineTo(bx + s * 0.72, by + s * 0.72);
        g.moveTo(bx + s * 0.72, by + s * 0.28);
        g.lineTo(bx + s * 0.28, by + s * 0.72);
        g.stroke();
      }
      g.restore();
    }
  }
  g.restore();

  const tip = $('inkTip');
  tip.textContent = formatDragTip(target, plan, planBad, drag.selected.length, studio.tps);
  tip.hidden = false;
  tip.className = bad ? 'bad' : plan || target.noop ? '' : 'wait';
  const width = tip.offsetWidth;
  tip.style.left = clamp(tx - width / 2, LEFT_AXIS_W + 4, Math.max(5, studio.W - width - 6)) + 'px';
  const top = ty - s * 0.5 - 42;
  tip.style.top = clamp(top > RULER_H ? top : ty + s * 0.5 + 10, RULER_H + 3, studio.H - 38) + 'px';
}

export function bindDrag() {
  for (const ev of ['keydown', 'keyup']) {
    window.addEventListener(ev, (e) => {
      if (!studio.noteDrag?.active) return;
      if (e.key !== 'Alt' && e.key !== 'Shift') return;
      if (e.key === 'Alt') e.preventDefault();
      updateNoteDrag(
        studio.noteDrag.lastX,
        studio.noteDrag.lastY,
        e.key === 'Shift' ? ev === 'keydown' : studio.noteDrag.shiftKey,
        e.key === 'Alt' ? ev === 'keydown' : studio.noteDrag.altKey,
      );
      updateCanvasCursor();
    });
  }
}
