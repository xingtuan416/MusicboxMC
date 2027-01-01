// Pure geometry and timing helpers for dragging selected note groups across time and lanes.
import { gridTick, moveNotes } from './edits.js';
import { tickLabel } from './session.js';

/**
 * Deduplicate physical rows into logical lanes sorted from top (lowest Z) to bottom (highest Z).
 */
export function buildVisualLanes(penRows, defaultDelay = 0) {
  const byLine = new Map();
  for (const row of penRows || []) {
    const line = row.line ?? row.groups?.[0]?.first?.line ?? row.lane;
    const prev = byLine.get(line);
    if (!prev || row.z < prev.z) {
      byLine.set(line, {
        lane: row.lane,
        line,
        z: row.z,
        startX: row.startX ?? 0,
        baseDelay: row.baseDelay ?? defaultDelay,
        groups: row.groups || [],
      });
    }
  }
  return [...byLine.values()]
    .sort((a, b) => a.z - b.z || a.line - b.line)
    .map((entry, visIdx) => ({ ...entry, visIdx }));
}

export function lockAxis(dx, dy, shiftKey) {
  if (!shiftKey) return null;
  return Math.abs(dx) >= Math.abs(dy) ? 'x' : 'z';
}

function snapEven(value, baseDelay) {
  return Math.round((value - baseDelay) / gridTick) * gridTick + baseDelay;
}

function projectJourneyX(journey, worldX) {
  if (!journey?.length) return null;
  if (worldX <= journey[0][1]) return journey[0][0];
  const last = journey.at(-1);
  if (worldX >= last[1]) return last[0];
  let lo = 0;
  let hi = journey.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (journey[mid][1] <= worldX) lo = mid;
    else hi = mid;
  }
  const a = journey[lo];
  const b = journey[hi];
  if (b[1] === a[1]) return a[0];
  return a[0] + ((worldX - a[1]) * (b[0] - a[0])) / (b[1] - a[1]);
}

function trailCheckpoints(trailCols, startX, baseDelay) {
  const points = [{ x: startX - 0.5, t: baseDelay }];
  if (!trailCols?.length) return points;
  for (const col of trailCols) {
    if (col.t == null) continue;
    const last = points.at(-1);
    const x = col.x + 0.5;
    if (col.t > last.t) {
      points.push({ x, t: col.t });
    } else if (col.t === last.t && col.note) {
      last.x = x;
    }
  }
  return points;
}

/**
 * Snap a canvas world X coordinate onto the target lane's actual redstone timing.
 * Returns an absolute game tick (including the target lane's startup delay).
 */
export function snapLaneTime(worldX, targetRow, trailCols, defaultDelay = 0, journey = []) {
  const baseDelay = targetRow.baseDelay ?? defaultDelay;
  const startX = targetRow.startX ?? 0;
  const groups = targetRow.groups || [];

  // 1. Direct snap to an existing note group for effortless chord alignment and lane switches.
  for (const g of groups) {
    if (worldX >= g.x - 0.45 && worldX <= g.end + 0.45) return g.t;
  }

  let lo = 0;
  let hi = groups.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (groups[mid].x <= worldX) lo = mid + 1;
    else hi = mid;
  }
  const left = groups[lo - 1] || null;
  const right = groups[lo] || null;

  // 2. Clearly before the track head -> produce a tick before the start so validation flags it.
  if (!left && worldX < startX - 0.5) {
    const stepsLeft = Math.floor(worldX - (startX - 0.5));
    return baseDelay + stepsLeft * gridTick;
  }

  // 3. Within the track's timed span (before `right` group).
  if (right) {
    const checkpoints = trailCheckpoints(trailCols, startX, baseDelay);
    let idx = 0;
    while (idx + 1 < checkpoints.length && checkpoints[idx + 1].x <= worldX) idx++;
    const a = checkpoints[idx];
    const b = checkpoints[idx + 1];
    if (a && b && worldX >= a.x && worldX <= b.x && b.x > a.x && b.t > a.t) {
      const ratio = (worldX - a.x) / (b.x - a.x);
      const snapped = snapEven(a.t + ratio * (b.t - a.t), baseDelay);
      return Math.max(baseDelay + gridTick, Math.min(right.t, snapped));
    }
    const u = left ? left.end : startX - 0.5;
    const tA = left ? left.t : baseDelay;
    const ratio = Math.max(0, Math.min(1, (worldX - u) / Math.max(1, right.x - u)));
    const snapped = snapEven(tA + ratio * (right.t - tA), baseDelay);
    return Math.max(baseDelay + gridTick, Math.min(right.t, snapped));
  }

  // 4. Past this lane's last note, but still inside the song's global timeline on multi-track songs.
  const lastEnd = left ? left.end : startX - 0.5;
  const lastT = left ? left.t : baseDelay;
  const lastJourney = journey?.at(-1);
  if (lastJourney && worldX <= lastJourney[1] && worldX > lastEnd + 0.45) {
    const projected = projectJourneyX(journey, worldX);
    if (projected != null) {
      const snapped = snapEven(projected, baseDelay);
      if (snapped >= lastT + gridTick) return Math.max(baseDelay + gridTick, snapped);
    }
  }

  // 5. Extending past the tail: 1 redstone tick (2 game ticks) per grid cell.
  const steps = Math.max(1, Math.round(worldX - lastEnd));
  return Math.max(baseDelay + gridTick, lastT + steps * gridTick);
}

/**
 * Compute the complete group drag result (target positions, deltas, or conflict error).
 */
export function computeGroupDragTarget({
  allNotes,
  selected,
  anchor,
  lanes,
  trails,
  journey,
  modelDelay = 0,
  worldX,
  worldZ,
  dx,
  dy,
  shiftKey,
  altKey,
  nextUid,
}) {
  const axis = lockAxis(dx, dy, shiftKey);
  const copy = Boolean(altKey);
  const anchorVis = lanes.findIndex((l) => l.line === anchor.line);
  if (anchorVis < 0) {
    return {
      valid: false,
      noop: false,
      bad: '无法识别原主线',
      copy,
      axis,
      dt: 0,
      dVis: 0,
      targetVis: 0,
      targetAnchorT: anchor.t,
      moved: null,
    };
  }

  let targetVis = anchorVis;
  if (axis !== 'x' && lanes.length > 1) {
    let bestDist = Infinity;
    for (const lane of lanes) {
      const d = Math.abs(worldZ - (lane.z + 0.5));
      if (d < bestDist) {
        bestDist = d;
        targetVis = lane.visIdx;
      }
    }
  }
  const dVis = targetVis - anchorVis;
  const targetRow = lanes[targetVis];

  let targetAnchorT = anchor.t;
  if (axis !== 'z') {
    targetAnchorT = snapLaneTime(worldX, targetRow, trails?.[targetRow.lane], modelDelay, journey);
  }
  const dt = targetAnchorT - anchor.t;

  const visByLine = new Map(lanes.map((l) => [l.line, l.visIdx]));
  const perNote = (n) => {
    const fromVis = visByLine.get(n.line);
    if (fromVis == null) return null;
    const toVis = fromVis + dVis;
    if (toVis < 0 || toVis >= lanes.length) return null;
    const fromLane = lanes[fromVis];
    const toLane = lanes[toVis];
    const soundT = n.tick + fromLane.baseDelay + dt;
    return { line: toLane.line, tick: soundT - toLane.baseDelay };
  };

  if (dt === 0 && dVis === 0 && !copy) {
    return {
      valid: true,
      noop: true,
      bad: null,
      copy,
      axis,
      dt: 0,
      dVis: 0,
      targetVis,
      targetAnchorT,
      moved: selected,
    };
  }

  try {
    const moved = moveNotes(allNotes, selected, 0, copy ? nextUid : undefined, perNote);
    return {
      valid: true,
      noop: false,
      bad: null,
      copy,
      axis,
      dt,
      dVis,
      targetVis,
      targetAnchorT,
      moved,
    };
  } catch (error) {
    return {
      valid: false,
      noop: false,
      bad: error.message || '目标位置不可放置',
      copy,
      axis,
      dt,
      dVis,
      targetVis,
      targetAnchorT,
      moved: null,
    };
  }
}

export function formatDragTip(target, plan, planBad, count, tps = 20) {
  const mode = target.copy ? '复制' : '移动';
  if (planBad || !target.valid) return '冲突 · ' + (planBad || target.bad);
  if (target.noop) {
    const lock = target.axis === 'x' ? ' · 锁横向' : target.axis === 'z' ? ' · 锁纵向' : '';
    return mode + ' ' + count + ' 音 · 原位（松手不改动）' + lock;
  }
  const parts = [mode + ' ' + count + ' 音'];
  if (target.dt !== 0) {
    parts.push((target.dt > 0 ? '+' : '−') + tickLabel(Math.abs(target.dt), tps));
  } else {
    parts.push('时间不变');
  }
  if (target.dVis !== 0) parts.push('主线 ' + (target.dVis > 0 ? '+' : '−') + Math.abs(target.dVis));
  if (target.axis === 'x') parts.push('锁横向');
  else if (target.axis === 'z') parts.push('锁纵向');
  if (plan) {
    if (plan.delays?.length && plan.delays.length <= 6)
      parts.push('中继器 ' + plan.delays.join(' + ') + ' 档');
    else if (plan.delays?.length > 6) parts.push('中继器 ' + plan.delays.length + ' 级');
  } else {
    parts.push('计算布线…');
  }
  return parts.join(' · ');
}
