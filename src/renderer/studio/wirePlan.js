// Pure redstone wire path normalization, power graph analysis, crosstalk detection,
// auto-repeater placement, and new-lane branch planning for the interactive Wire tool.

const DIRS = [
  { name: 'north', dx: 0, dz: -1, opp: 'south' },
  { name: 'east', dx: 1, dz: 0, opp: 'west' },
  { name: 'south', dx: 0, dz: 1, opp: 'north' },
  { name: 'west', dx: -1, dz: 0, opp: 'east' },
];

const OPP = { north: 'south', south: 'north', east: 'west', west: 'east' };
const MAX_WIRE_CELLS = 4096;

function xzKey(x, z) {
  return x + ',' + z;
}

export function dirBetween(from, to) {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (dx === 1 && dz === 0) return 'east';
  if (dx === -1 && dz === 0) return 'west';
  if (dx === 0 && dz === 1) return 'south';
  if (dx === 0 && dz === -1) return 'north';
  return null;
}

/**
 * Append a target grid cell to an orthogonal 4-connected path.
 * Supports natural backtracking when moving onto the previous cell, and steps
 * orthogonally when pointer samples jump across multiple cells or diagonals.
 */
export function appendOrthogonalCell(path, next) {
  if (!path.length) return [{ x: next.x, z: next.z }];
  const out = path.map((p) => ({ x: p.x, z: p.z }));
  let cur = out.at(-1);
  if (cur.x === next.x && cur.z === next.z) return out;

  // Backtrack cleanly if the cursor moves back onto the immediately preceding cell.
  if (out.length >= 2) {
    const prev = out[out.length - 2];
    if (prev.x === next.x && prev.z === next.z) {
      out.pop();
      return out;
    }
  }

  // Step orthogonally: follow the current travel axis first so 90-degree corners stay crisp.
  const prev = out.length >= 2 ? out[out.length - 2] : null;
  const preferX = prev ? cur.x !== prev.x : Math.abs(next.x - cur.x) >= Math.abs(next.z - cur.z);

  const stepAxis = (axis) => {
    const delta = next[axis] - cur[axis];
    const step = Math.sign(delta);
    while (cur[axis] !== next[axis] && out.length < MAX_WIRE_CELLS) {
      const candidate = axis === 'x' ? { x: cur.x + step, z: cur.z } : { x: cur.x, z: cur.z + step };
      if (out.length >= 2) {
        const back = out[out.length - 2];
        if (back.x === candidate.x && back.z === candidate.z) {
          out.pop();
          cur = out.at(-1);
          continue;
        }
      }
      out.push(candidate);
      cur = candidate;
    }
  };

  if (preferX) {
    stepAxis('x');
    stepAxis('z');
  } else {
    stepAxis('z');
    stepAxis('x');
  }
  return out;
}

/**
 * Compute static peak power strength (1..15) and arrival delay (redstone ticks)
 * for every reachable circuit-layer cell driven by the start button.
 */
export function analyzePowerSources(cells, palette, button, circuitY = 1) {
  const occupiedXZ = new Set();
  const circuitAt = new Map();
  const solidConductors = new Set([
    'gold_block',
    'stone',
    'smooth_stone',
    'note_block',
    'dirt',
    'oak_planks',
    'sand',
    'white_wool',
    'clay',
    'packed_ice',
    'bone_block',
    'iron_block',
    'soul_sand',
    'pumpkin',
    'emerald_block',
    'hay_block',
    'copper_block',
  ]);

  for (let i = 0; i < cells.length; i += 4) {
    const x = cells[i];
    const y = cells[i + 1];
    const z = cells[i + 2];
    const [type, props] = palette[cells[i + 3]];
    const k = xzKey(x, z);
    occupiedXZ.add(k);
    if (y === circuitY) {
      circuitAt.set(k, { x, y, z, type, props: props || {} });
    }
  }

  /** @type {Map<string, {strength:number, delayRt:number, type:string}>} */
  const powered = new Map();
  if (!button) return { occupiedXZ, circuitAt, powered };

  const queue = [];
  const push = (x, z, strength, delayRt, type) => {
    if (strength <= 0) return;
    const k = xzKey(x, z);
    const prev = powered.get(k);
    if (prev && prev.delayRt <= delayRt && prev.strength >= strength) return;
    const next = {
      strength: prev && prev.delayRt === delayRt ? Math.max(prev.strength, strength) : strength,
      delayRt: prev ? Math.min(prev.delayRt, delayRt) : delayRt,
      type,
    };
    powered.set(k, next);
    queue.push({ x, z, ...next });
  };

  // Stone button mounted on gold_block strongly powers its mount block (and any adjacent wire).
  for (const d of DIRS) {
    const nb = circuitAt.get(xzKey(button.x + d.dx, button.z + d.dz));
    if (!nb) continue;
    if (nb.type === 'gold_block') push(nb.x, nb.z, 15, 0, nb.type);
    else if (nb.type === 'redstone_wire') push(nb.x, nb.z, 15, 0, nb.type);
    else if (nb.type === 'repeater' && nb.props.facing === d.opp) {
      push(nb.x, nb.z, 15, Number(nb.props.delay) || 1, nb.type);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const curState = powered.get(xzKey(cur.x, cur.z));
    if (!curState || cur.strength < curState.strength || cur.delayRt > curState.delayRt) continue;

    if (
      cur.type === 'gold_block' ||
      cur.type === 'note_block' ||
      cur.type === 'stone' ||
      cur.type === 'smooth_stone'
    ) {
      // Strongly powered conductor feeds adjacent dust and outgoing repeaters (does not chain to solids).
      for (const d of DIRS) {
        const nb = circuitAt.get(xzKey(cur.x + d.dx, cur.z + d.dz));
        if (!nb) continue;
        if (nb.type === 'redstone_wire') push(nb.x, nb.z, 15, cur.delayRt, nb.type);
        else if (nb.type === 'repeater' && nb.props.facing === d.opp) {
          push(nb.x, nb.z, 15, cur.delayRt + (Number(nb.props.delay) || 1), nb.type);
        }
      }
    } else if (cur.type === 'redstone_wire') {
      for (const d of DIRS) {
        const nb = circuitAt.get(xzKey(cur.x + d.dx, cur.z + d.dz));
        if (!nb) continue;
        if (nb.type === 'redstone_wire' && cur.strength > 1) {
          push(nb.x, nb.z, cur.strength - 1, cur.delayRt, nb.type);
        } else if (nb.type === 'repeater' && nb.props.facing === d.opp) {
          push(nb.x, nb.z, 15, cur.delayRt + (Number(nb.props.delay) || 1), nb.type);
        }
      }
    } else if (cur.type === 'repeater') {
      const cell = circuitAt.get(xzKey(cur.x, cur.z));
      const outDirName = OPP[cell?.props?.facing];
      const outDir = DIRS.find((d) => d.name === outDirName);
      if (!outDir) continue;
      const nb = circuitAt.get(xzKey(cur.x + outDir.dx, cur.z + outDir.dz));
      if (!nb) continue;
      if (nb.type === 'redstone_wire') push(nb.x, nb.z, 15, cur.delayRt, nb.type);
      else if (nb.type === 'repeater' && nb.props.facing === outDir.opp) {
        push(nb.x, nb.z, 15, cur.delayRt + (Number(nb.props.delay) || 1), nb.type);
      } else if (solidConductors.has(nb.type)) {
        push(nb.x, nb.z, 15, cur.delayRt, nb.type);
      }
    }
  }

  return { occupiedXZ, circuitAt, powered };
}

function isTapCandidate(cell, poweredInfo, fromCell, toCell) {
  if (!cell || !poweredInfo) return false;
  if (cell.type === 'gold_block') return true;
  if (cell.type === 'redstone_wire' && poweredInfo.strength >= 1) return true;
  if (cell.type === 'repeater') {
    const outDir = OPP[cell.props?.facing];
    return dirBetween(fromCell, toCell) === outDir;
  }
  return false;
}

/**
 * Validate a drawn path and plan its real redstone blocks (wire + distance repeaters)
 * and optional new playable lane when branched from the start power network.
 */
export function planCustomWire(rawPath, env, opts = {}) {
  const wireId = opts.wireId ?? 1;
  const existingLaneZs = env.existingLaneZs || new Set();
  const existingLines = env.existingLines || new Set();
  if (!rawPath?.length) return { valid: false, pending: true, bad: '拖动绘制红石线', conflicts: [] };

  let source = null;
  let newPts = rawPath;

  const firstKey = xzKey(rawPath[0].x, rawPath[0].z);
  if (env.occupiedXZ.has(firstKey)) {
    const cell = env.circuitAt.get(firstKey);
    const pInfo = env.powered.get(firstKey);
    if (cell?.type === 'stone_button') {
      return {
        valid: false,
        bad: '请从金块或红石线侧边起笔，不要覆盖启动按钮',
        conflicts: [rawPath[0]],
      };
    }
    const validStart =
      cell && pInfo && (cell.type === 'gold_block' || (cell.type === 'redstone_wire' && pInfo.strength >= 1));
    if (!validStart) {
      return {
        valid: false,
        bad: '该位置已有方块（' + rawPath[0].x + ', ' + rawPath[0].z + '），不可重复占位',
        conflicts: [rawPath[0]],
      };
    }
    source = { x: rawPath[0].x, z: rawPath[0].z };
    newPts = rawPath.slice(1);
    if (!newPts.length) {
      return {
        valid: false,
        pending: true,
        bad: '继续向空地拖动以拉出红石线',
        conflicts: [],
        source,
      };
    }
  } else {
    // Check if the starting empty cell touches an existing powered tap source.
    const occupiedNeighbors = [];
    for (const d of DIRS) {
      const nx = rawPath[0].x + d.dx;
      const nz = rawPath[0].z + d.dz;
      const nk = xzKey(nx, nz);
      if (env.occupiedXZ.has(nk)) occupiedNeighbors.push({ x: nx, z: nz, key: nk });
    }
    if (occupiedNeighbors.length === 1) {
      const nb = occupiedNeighbors[0];
      const cell = env.circuitAt.get(nb.key);
      const pInfo = env.powered.get(nb.key);
      if (isTapCandidate(cell, pInfo, nb, rawPath[0])) {
        source = { x: nb.x, z: nb.z };
      } else {
        return {
          valid: false,
          bad: '起点紧邻已有方块（' + rawPath[0].x + ', ' + rawPath[0].z + '）会串电，请留出 1 格空隙',
          conflicts: [rawPath[0]],
        };
      }
    } else if (occupiedNeighbors.length > 1) {
      return {
        valid: false,
        bad: '起点紧邻多个已有方块会串电，请留出至少 1 格空隙',
        conflicts: [rawPath[0]],
      };
    }
  }

  // 1. Check duplicate occupancy (existing blocks or self-overlap).
  const dupConflicts = [];
  const seen = new Set();
  for (const pt of newPts) {
    const k = xzKey(pt.x, pt.z);
    if (env.occupiedXZ.has(k) || seen.has(k)) dupConflicts.push(pt);
    seen.add(k);
  }
  if (dupConflicts.length) {
    const c = dupConflicts[0];
    return {
      valid: false,
      bad: '该位置已有方块（' + c.x + ', ' + c.z + '），不可重复占位',
      conflicts: dupConflicts,
      source,
    };
  }

  // 2. Check self-crosstalk (0-gap parallel U-turn) and existing-circuit crosstalk.
  for (let i = 0; i < newPts.length; i++) {
    const a = newPts[i];
    for (let j = i + 2; j < newPts.length; j++) {
      const b = newPts[j];
      if (Math.abs(a.x - b.x) + Math.abs(a.z - b.z) === 1) {
        return {
          valid: false,
          bad: '红石线相邻拐弯会串电，请留出至少 1 格空隙',
          conflicts: [a, b],
          source,
        };
      }
    }
    for (const d of DIRS) {
      const nx = a.x + d.dx;
      const nz = a.z + d.dz;
      if (i === 0 && source && nx === source.x && nz === source.z) continue;
      if (env.occupiedXZ.has(xzKey(nx, nz))) {
        return {
          valid: false,
          bad: '紧邻已有电路（' + a.x + ', ' + a.z + '）会串电，请留出至少 1 格空隙',
          conflicts: [a],
          source,
        };
      }
    }
  }

  // 3. Plan dust & distance-renewal repeaters along straight cells.
  const srcInfo = source ? env.powered.get(xzKey(source.x, source.z)) : null;
  const incomingStrength = srcInfo ? (srcInfo.type === 'redstone_wire' ? srcInfo.strength - 1 : 15) : 15;
  let delayRt = srcInfo ? srcInfo.delayRt : 0;

  const isStraight = (idx) => {
    const prev = idx === 0 ? source : newPts[idx - 1];
    const next = newPts[idx + 1];
    if (prev && next) return prev.x === next.x || prev.z === next.z;
    if (idx === newPts.length - 1 && prev) return true;
    return false;
  };

  // Pre-evaluate whether the tail could open an eastward playable lane (needs tailStrength >= 2).
  const tailPt = newPts.at(-1);
  const tailEastFree =
    Boolean(srcInfo) &&
    !existingLaneZs.has(tailPt.z) &&
    !env.occupiedXZ.has(xzKey(tailPt.x + 1, tailPt.z)) &&
    !seen.has(xzKey(tailPt.x + 1, tailPt.z)) &&
    !env.occupiedXZ.has(xzKey(tailPt.x + 2, tailPt.z)) &&
    !seen.has(xzKey(tailPt.x + 2, tailPt.z)) &&
    !env.occupiedXZ.has(xzKey(tailPt.x + 1, tailPt.z - 1)) &&
    !env.occupiedXZ.has(xzKey(tailPt.x + 1, tailPt.z + 1)) &&
    !env.occupiedXZ.has(xzKey(tailPt.x + 2, tailPt.z - 1)) &&
    !env.occupiedXZ.has(xzKey(tailPt.x + 2, tailPt.z + 1));

  const cells = newPts.map((pt) => ({ x: pt.x, z: pt.z, kind: 'wire' }));
  const strengths = new Array(newPts.length).fill(0);
  let lastRepeater = -1;
  let repeatersAdded = 0;

  const recomputeFrom = (startIdx) => {
    for (let k = startIdx; k < cells.length; k++) {
      if (cells[k].kind === 'repeater') {
        strengths[k] = 15;
      } else if (k === 0) {
        strengths[k] = incomingStrength;
      } else if (cells[k - 1].kind === 'repeater') {
        strengths[k] = 15;
      } else {
        strengths[k] = strengths[k - 1] - 1;
      }
    }
  };
  recomputeFrom(0);

  for (let i = 0; i < cells.length; i++) {
    const minNeeded = i === cells.length - 1 && tailEastFree ? 2 : 1;
    if (strengths[i] >= minNeeded) continue;

    // Pick the latest straight cell in (lastRepeater, i] to place a 1-tick renewal repeater.
    // Avoid placing a non-east repeater on the very last cell if an earlier straight cell is available.
    let pick = -1;
    for (let r = i; r > lastRepeater; r--) {
      if (!isStraight(r)) continue;
      if (r === cells.length - 1 && i === cells.length - 1) {
        const prev = r === 0 ? source : newPts[r - 1];
        const facing = prev ? dirBetween(newPts[r], prev) : null;
        if (tailEastFree && facing !== 'west') continue;
      }
      pick = r;
      break;
    }
    if (pick < 0) {
      return {
        valid: false,
        bad: '超过传输距离且缺少直线格，请留出至少 1 格直线用于自动放置中继器',
        conflicts: [newPts[i]],
        source,
      };
    }
    const prev = pick === 0 ? source : newPts[pick - 1];
    const facing = prev ? dirBetween(newPts[pick], prev) : dirBetween(newPts[pick + 1], newPts[pick]);
    if (!facing) {
      return {
        valid: false,
        bad: '无法确定中继器朝向，请拉出直线段',
        conflicts: [newPts[pick]],
        source,
      };
    }
    cells[pick] = { x: newPts[pick].x, z: newPts[pick].z, kind: 'repeater', facing, delay: 1 };
    lastRepeater = pick;
    repeatersAdded++;
    delayRt += 1;
    recomputeFrom(pick);
  }

  const tailCell = cells.at(-1);
  const tailStrength = strengths.at(-1) ?? 0;
  const canOpenLane =
    tailEastFree &&
    tailStrength >= 2 &&
    (tailCell.kind === 'wire' || (tailCell.kind === 'repeater' && tailCell.facing === 'west'));

  let lane = undefined;
  if (canOpenLane) {
    let nextLine = 0;
    while (existingLines.has(nextLine)) nextLine++;
    lane = {
      line: nextLine,
      z: tailCell.z,
      startX: tailCell.x + 1,
      baseDelayRt: delayRt,
      tailStrength,
      name: opts.laneName || '自绘主线 ' + (existingLaneZs.size + 1),
    };
  }

  const wire = {
    id: wireId,
    ...(source ? { source } : {}),
    cells,
    ...(lane ? { lane } : {}),
  };

  return {
    valid: true,
    bad: null,
    conflicts: [],
    wire,
    repeatersAdded,
    tailStrength,
    powered: Boolean(srcInfo),
    source,
  };
}

/** Find the custom drawn wire that owns grid column (x, z), or null for auto-generated circuit blocks. */
export function customWireAt(x, z, wires) {
  if (!wires?.length) return null;
  for (const w of wires) {
    if (w.cells?.some((c) => c.x === x && c.z === z)) return w;
  }
  return null;
}

/** A recorded source may be absent or unreachable after reflow. Check the actual path. */
export function isCustomWirePowered(wire, powered) {
  return Boolean(wire?.source && wire.cells.length && wire.cells.every((c) => powered.has(xzKey(c.x, c.z))));
}

/**
 * Compute the full cascading impact of deleting one custom wire:
 * any child custom wires tapping it (transitively) and any notes placed on their branched lanes.
 */
export function analyzeWireDeletion(wireId, wires = [], events = [], wireParents = null) {
  const target = wires.find((w) => w.id === wireId) || null;
  if (!target) return null;

  const removedIds = new Set([wireId]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const w of wires) {
      if (removedIds.has(w.id) || !w.source) continue;
      const hostId = wireParents ? wireParents[w.id] : customWireAt(w.source.x, w.source.z, wires)?.id;
      if (hostId != null && removedIds.has(hostId)) {
        removedIds.add(w.id);
        expanded = true;
      }
    }
  }

  const removedWires = wires.filter((w) => removedIds.has(w.id));
  const dependentWires = removedWires.filter((w) => w.id !== wireId);
  const removedLines = new Set(removedWires.filter((w) => w.lane).map((w) => w.lane.line));
  const removedNotes = removedLines.size ? events.filter((n) => removedLines.has(n.line)) : [];

  return { target, removedIds, removedWires, dependentWires, removedNotes };
}
