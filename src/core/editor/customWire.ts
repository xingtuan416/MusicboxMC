import { DEFAULT_LAYOUT_CONFIG, layoutResolver } from '../layout/index';
import { place } from '../layout/placement';
import { sliceRegions, type RegionSlice } from '../layout/regions';
import { buildTrack } from '../layout/track';
import type { BlockPlacement, LayoutConfig, LayoutResult, TrackSkeleton, Vec3 } from '../layout/types';
import { applyWireConnections } from '../layout/wiring';
import type { RegionData } from '../litematic/build';
import { INSTRUMENTS } from '../palette/instruments';
import { plainBlock, redstoneWire, repeater, type RepeaterFacing } from '../palette/noteBlock';
import { DEFAULT_REGIONS } from '../palette/pitchMap';
import type { NoteToPlace } from '../layout/groups';
import { repeaterKey, type CustomRepeaterHint } from './repeaters';
import { MAX_SCORE_NOTES, type ScoreNote } from './score';

export interface CustomWireCell {
  x: number;
  z: number;
  kind: 'wire' | 'repeater';
  facing?: RepeaterFacing;
  delay?: number;
}

export interface CustomWireLane {
  line: number;
  z: number;
  startX: number;
  baseDelayRt: number;
  tailStrength: number;
  name: string;
}

export interface CustomWire {
  id: number;
  source?: { x: number; z: number };
  cells: CustomWireCell[];
  lane?: CustomWireLane;
}

export interface CustomLaneBuildResult {
  tracks: TrackSkeleton[];
  placed: Array<{ trackIndex: number; zBase: number; tick: number; actual: number; x: number }>;
  laneMeta: Array<{
    laneIndexOffset: number;
    zBase: number;
    line: number;
    startX: number;
    laneDelayTicks: number;
    name: string;
    wireId: number;
  }>;
  regions: RegionData[];
  repeaterHints: Map<string, CustomRepeaterHint>;
  wireParents: Record<number, number>;
  maxTick: number;
}

const VALID_FACINGS = new Set<string>(['north', 'east', 'south', 'west']);
const MAX_CUSTOM_WIRES = 256;
const MAX_WIRE_CELLS = 4096;

function xzKey(x: number, z: number): string {
  return `${x},${z}`;
}

export function validateCustomWires(wires: readonly CustomWire[]): CustomWire[] {
  if (wires.length > MAX_CUSTOM_WIRES) throw new Error('自绘红石线数量超出上限');
  const seenIds = new Set<number>();
  const seenLines = new Set<number>();
  const out: CustomWire[] = [];
  for (const wire of wires) {
    if (!Number.isSafeInteger(wire.id) || wire.id < 0 || seenIds.has(wire.id)) {
      throw new Error('红石线编号无效或重复');
    }
    seenIds.add(wire.id);
    if (!Array.isArray(wire.cells) || wire.cells.length === 0 || wire.cells.length > MAX_WIRE_CELLS) {
      throw new Error('红石线路径无效');
    }
    const cells: CustomWireCell[] = [];
    for (let i = 0; i < wire.cells.length; i++) {
      const c = wire.cells[i]!;
      if (
        !Number.isSafeInteger(c.x) ||
        !Number.isSafeInteger(c.z) ||
        (c.kind !== 'wire' && c.kind !== 'repeater')
      ) {
        throw new Error('红石线格数据无效');
      }
      if (i > 0) {
        const prev = wire.cells[i - 1]!;
        if (Math.abs(c.x - prev.x) + Math.abs(c.z - prev.z) !== 1) {
          throw new Error('红石线路径必须连续正交');
        }
      }
      if (c.kind === 'repeater') {
        const delay = c.delay ?? 1;
        if (!c.facing || !VALID_FACINGS.has(c.facing) || !Number.isInteger(delay) || delay < 1 || delay > 4) {
          throw new Error('红石线中继器参数无效');
        }
        cells.push({ x: c.x, z: c.z, kind: 'repeater', facing: c.facing, delay });
      } else {
        cells.push({ x: c.x, z: c.z, kind: 'wire' });
      }
    }
    let source: { x: number; z: number } | undefined;
    if (wire.source) {
      if (!Number.isSafeInteger(wire.source.x) || !Number.isSafeInteger(wire.source.z)) {
        throw new Error('红石线起点无效');
      }
      const first = cells[0]!;
      if (Math.abs(first.x - wire.source.x) + Math.abs(first.z - wire.source.z) !== 1) {
        throw new Error('红石线必须与起点相邻');
      }
      source = { x: wire.source.x, z: wire.source.z };
    }
    let lane: CustomWireLane | undefined;
    if (wire.lane) {
      const l = wire.lane;
      if (
        !Number.isSafeInteger(l.line) ||
        l.line < 0 ||
        l.line >= MAX_SCORE_NOTES ||
        seenLines.has(l.line) ||
        !Number.isSafeInteger(l.z) ||
        !Number.isSafeInteger(l.startX) ||
        !Number.isSafeInteger(l.baseDelayRt) ||
        l.baseDelayRt < 0 ||
        !Number.isInteger(l.tailStrength) ||
        l.tailStrength < 1 ||
        l.tailStrength > 15
      ) {
        throw new Error('自绘音轨参数无效');
      }
      seenLines.add(l.line);
      lane = {
        line: l.line,
        z: l.z,
        startX: l.startX,
        baseDelayRt: l.baseDelayRt,
        tailStrength: l.tailStrength,
        name: typeof l.name === 'string' && l.name.trim() ? l.name.slice(0, 240) : `主线 ${l.line + 1}`,
      };
    }
    out.push({ id: wire.id, ...(source ? { source } : {}), cells, ...(lane ? { lane } : {}) });
  }
  return out;
}

/** Build the starter button + gold block placements when a sketch has custom wires but 0 base notes. */
export function starterBasePlacements(
  circuitY = 1,
  floorY = 0,
): {
  button: Vec3;
  placements: BlockPlacement[];
} {
  const button: Vec3 = { x: -2, y: circuitY, z: 0 };
  return {
    button,
    placements: [
      place(button, {
        name: 'minecraft:stone_button',
        properties: { face: 'wall', facing: 'west', powered: 'false' },
      }),
      place({ x: -1, y: circuitY, z: 0 }, plainBlock('minecraft:gold_block')),
      place({ x: -1, y: floorY, z: 0 }, plainBlock('minecraft:stone')),
    ],
  };
}

function toNoteToPlace(n: ScoreNote): NoteToPlace {
  if (
    !Number.isSafeInteger(n.uid) ||
    n.uid < 0 ||
    !Number.isSafeInteger(n.tick) ||
    n.tick < 2 ||
    n.tick % 2 !== 0 ||
    !Number.isInteger(n.n) ||
    n.n < 0 ||
    n.n > 24 ||
    !Object.hasOwn(INSTRUMENTS, n.key)
  ) {
    throw new Error('自绘音轨包含无效音符');
  }
  return {
    source: {
      tick: n.tick,
      midi: 60,
      fixed: { uid: n.uid, instrument: n.key, note: n.n },
    },
    midi: 60,
    note: n.n,
    instrument: n.key,
    block: INSTRUMENTS[n.key].baseBlock,
    degraded: false,
  };
}

function extractPlacements(regions: readonly RegionData[]): {
  circuitPlacements: BlockPlacement[];
  signRegions: RegionData[];
} {
  const circuitPlacements: BlockPlacement[] = [];
  const signRegions: RegionData[] = [];
  for (const r of regions) {
    if (r.tileEntities?.length) {
      signRegions.push(r);
      continue;
    }
    for (const b of r.blocks) {
      circuitPlacements.push({
        pos: { x: r.position.x + b.x, y: r.position.y + b.y, z: r.position.z + b.z },
        block: b.state.name,
        ...(b.state.properties ? { props: { ...b.state.properties } } : {}),
      });
    }
  }
  return { circuitPlacements, signRegions };
}

function regionsFromSlices(slices: readonly RegionSlice[]): RegionData[] {
  return slices.map((s) => ({
    position: s.position,
    size: s.size,
    blocks: s.blocks.map((b) => ({
      x: b.pos.x,
      y: b.pos.y,
      z: b.pos.z,
      state: { name: b.block, properties: b.props ?? {} },
    })),
    ...(s.tileEntities ? { tileEntities: s.tileEntities } : {}),
  }));
}

/**
 * Materialize user-drawn redstone wires and any notes placed on their branched lanes,
 * verify zero occupancy conflicts and zero crosstalk, recalculate all wire connections
 * across the combined circuit, and produce strictly non-overlapping litematic regions.
 */
export function mergeCustomWires(params: {
  baseRegions: readonly RegionData[];
  baseTracks: readonly TrackSkeleton[];
  customWires: readonly CustomWire[];
  customNotes: readonly ScoreNote[];
  layoutConfig?: Partial<LayoutConfig>;
  baseMaxTick: number;
}): CustomLaneBuildResult {
  const wires = validateCustomWires(params.customWires);
  const config: LayoutConfig = { ...DEFAULT_LAYOUT_CONFIG, ...params.layoutConfig };
  const resolve = layoutResolver(DEFAULT_REGIONS);
  const { circuitPlacements: basePlacements, signRegions } = extractPlacements(params.baseRegions);

  const occupiedXZ = new Set<string>();
  const wireOwnerByXZ = new Map<string, number>();
  for (const p of basePlacements) occupiedXZ.add(xzKey(p.pos.x, p.pos.z));
  for (const sr of signRegions) {
    for (const b of sr.blocks) {
      occupiedXZ.add(xzKey(sr.position.x + b.x, sr.position.z + b.z));
    }
  }

  const notesByLine = new Map<number, ScoreNote[]>();
  for (const n of params.customNotes) {
    let list = notesByLine.get(n.line);
    if (!list) {
      list = [];
      notesByLine.set(n.line, list);
    }
    list.push(n);
  }

  const syntheticTracks: TrackSkeleton[] = [];
  const addedTracks: TrackSkeleton[] = [];
  const addedPlaced: CustomLaneBuildResult['placed'] = [];
  const laneMeta: CustomLaneBuildResult['laneMeta'] = [];
  const repeaterHints = new Map<string, CustomRepeaterHint>();
  const wireParents: Record<number, number> = {};
  const tappedThrough = new Map<number, number>();
  let maxTick = params.baseMaxTick;

  // Keep base placements in one synthetic skeleton so sliceRegions guarantees non-overlapping regions
  // between base blocks and custom wire blocks even when a wire wraps around the start region.
  const baseTrackSet = new Set<string>();
  for (const tr of params.baseTracks) {
    syntheticTracks.push({
      ...tr,
      placements: tr.placements.map((p) => {
        baseTrackSet.add(`${p.pos.x},${p.pos.y},${p.pos.z}`);
        return { ...p, props: p.props ? { ...p.props } : undefined };
      }),
    });
  }
  const startOnlyPlacements = basePlacements.filter(
    (p) => !baseTrackSet.has(`${p.pos.x},${p.pos.y},${p.pos.z}`),
  );
  if (startOnlyPlacements.length > 0) {
    syntheticTracks.push({
      trackIndex: -3,
      sourceIndices: [],
      zBase: 0,
      placements: startOnlyPlacements,
      taps: [],
    });
  }

  const allPlacements: BlockPlacement[] = syntheticTracks.flatMap((t) => t.placements);

  for (const wire of wires) {
    // Track if this wire taps a previously drawn custom wire (so upstream repeaters on that wire stay protected).
    if (wire.source) {
      const hostWireId = wireOwnerByXZ.get(xzKey(wire.source.x, wire.source.z));
      if (hostWireId !== undefined) {
        wireParents[wire.id] = hostWireId;
        tappedThrough.set(hostWireId, Math.max(tappedThrough.get(hostWireId) ?? -Infinity, wire.source.x));
      }
    }

    const wirePlacements: BlockPlacement[] = [];
    const wireLine: NonNullable<TrackSkeleton['line']> = [];
    const ownXZ = new Set<string>();

    // Validate duplicate occupancy and crosstalk before writing blocks.
    for (let i = 0; i < wire.cells.length; i++) {
      const cell = wire.cells[i]!;
      const k = xzKey(cell.x, cell.z);
      if (occupiedXZ.has(k) || ownXZ.has(k)) {
        throw new Error(`该位置已有方块（${cell.x}, ${cell.z}），不可重复占位`);
      }
      ownXZ.add(k);
    }
    for (let i = 0; i < wire.cells.length; i++) {
      const cell = wire.cells[i]!;
      // Check self-adjacency for non-consecutive cells (0-gap U-turns cause crosstalk).
      for (let j = i + 2; j < wire.cells.length; j++) {
        const other = wire.cells[j]!;
        if (Math.abs(cell.x - other.x) + Math.abs(cell.z - other.z) === 1) {
          throw new Error('红石线相邻拐弯会串电，请留出至少 1 格空隙');
        }
      }
      // Check adjacency to existing circuit blocks (only cell[0] may touch wire.source).
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const nx = cell.x + dx;
        const nz = cell.z + dz;
        if (i === 0 && wire.source && nx === wire.source.x && nz === wire.source.z) continue;
        if (occupiedXZ.has(xzKey(nx, nz))) {
          throw new Error(`紧邻已有电路（${cell.x}, ${cell.z}）会串电，请留出至少 1 格空隙`);
        }
      }
    }

    for (const cell of wire.cells) {
      const k = xzKey(cell.x, cell.z);
      occupiedXZ.add(k);
      wireOwnerByXZ.set(k, wire.id);
      wirePlacements.push(place({ x: cell.x, y: config.floorY, z: cell.z }, plainBlock('minecraft:stone')));
      if (cell.kind === 'repeater') {
        wirePlacements.push(
          place(
            { x: cell.x, y: config.circuitY, z: cell.z },
            repeater(cell.facing ?? 'west', cell.delay ?? 1),
          ),
        );
      } else {
        wirePlacements.push(place({ x: cell.x, y: config.circuitY, z: cell.z }, redstoneWire(0)));
      }
    }

    const customLaneIndexOffset = addedTracks.length;
    const finalLaneIndex = params.baseTracks.length + customLaneIndexOffset;
    const lane = wire.lane;
    const laneNotes = lane ? (notesByLine.get(lane.line) ?? []) : [];

    // Register repeaters on the drawn wire itself (always default to 1 tick so user delay edits stay tracked).
    for (const cell of wire.cells) {
      if (cell.kind !== 'repeater') continue;
      const rk = repeaterKey(cell.x, config.circuitY, cell.z);
      repeaterHints.set(rk, {
        key: rk,
        defaultDelay: 1,
        ...(lane ? { lane: finalLaneIndex, afterRootX: -1e9 } : {}),
      });
    }

    const laneTaps: TrackSkeleton['taps'] = [];
    if (lane) {
      laneMeta.push({
        laneIndexOffset: customLaneIndexOffset,
        zBase: lane.z,
        line: lane.line,
        startX: lane.startX,
        laneDelayTicks: lane.baseDelayRt * 2,
        name: lane.name,
        wireId: wire.id,
      });

      if (laneNotes.length > 0) {
        const sortedNotes = [...laneNotes].sort((a, b) => a.tick - b.tick || a.uid - b.uid);
        const mapped = sortedNotes.map(toNoteToPlace);
        const built = buildTrack({
          trackIndex: lane.line,
          sourceIndices: [lane.line],
          zBase: lane.z,
          mapped,
          config,
          regions: DEFAULT_REGIONS,
          resolve,
          base: 0,
          collectOverflow: false,
        });
        if (built.warnings.some((w) => w.code === 'POLYPHONY_EXCEEDED')) {
          throw new Error(`自绘主线「${lane.name}」同一时刻音符过多，请分轨放置`);
        }

        const shiftX = lane.startX;
        const laneOwnXZ = new Set<string>();
        for (const p of built.track.placements) {
          const wx = p.pos.x + shiftX;
          const wz = p.pos.z;
          const k = xzKey(wx, wz);
          if (occupiedXZ.has(k)) {
            throw new Error(`自绘主线「${lane.name}」在 (${wx}, ${wz}) 与已有电路冲突，已保留原电路`);
          }
          laneOwnXZ.add(k);
        }

        // Prevent the extended track from crosstalking with unrelated blocks (only its head touches the wire tail).
        const tail = wire.cells.at(-1)!;
        for (const p of built.track.placements) {
          if (p.pos.y < config.circuitY) continue;
          const wx = p.pos.x + shiftX;
          const wz = p.pos.z;
          for (const [dx, dz] of [
            [1, 0],
            [-1, 0],
            [0, 1],
            [0, -1],
          ] as const) {
            const nx = wx + dx;
            const nz = wz + dz;
            if (nx === tail.x && nz === tail.z && wx === lane.startX && wz === lane.z) continue;
            const nk = xzKey(nx, nz);
            if (occupiedXZ.has(nk) && !laneOwnXZ.has(nk)) {
              throw new Error(`自绘主线「${lane.name}」在 (${wx}, ${wz}) 紧邻其他电路会串电，已保留原电路`);
            }
          }
        }

        for (const k of laneOwnXZ) occupiedXZ.add(k);
        for (const p of built.track.placements) {
          const shifted: BlockPlacement = {
            pos: { x: p.pos.x + shiftX, y: p.pos.y, z: p.pos.z },
            block: p.block,
            ...(p.props ? { props: { ...p.props } } : {}),
          };
          wirePlacements.push(shifted);
          // A playable lane can itself feed another branch through generated dust.
          if (
            shifted.pos.y === config.circuitY &&
            (shifted.block === 'minecraft:redstone_wire' || shifted.block === 'minecraft:repeater')
          ) {
            wireOwnerByXZ.set(xzKey(shifted.pos.x, shifted.pos.z), wire.id);
          }
        }
        for (const step of built.track.line ?? []) {
          wireLine.push({ x: step.x + shiftX, kind: step.kind, rt: step.rt + lane.baseDelayRt });
        }
        for (const tap of built.track.taps) {
          laneTaps.push({
            x: tap.x + shiftX,
            t: tap.t,
            notes: tap.notes.map((n) => ({
              ...n,
              notePos: { ...n.notePos, x: n.notePos.x + shiftX },
              blockPos: { ...n.blockPos, x: n.blockPos.x + shiftX },
              path: n.path.map((pt) => ({ ...pt, x: pt.x + shiftX })),
            })),
          });
        }
        for (const pl of built.placed) {
          const actual = pl.actual + lane.baseDelayRt * 2;
          maxTick = Math.max(maxTick, actual);
          addedPlaced.push({
            trackIndex: lane.line,
            zBase: lane.z,
            tick: pl.tick,
            actual,
            x: pl.x + shiftX,
          });
        }
      }

      const customTrack: TrackSkeleton = {
        trackIndex: lane.line,
        sourceIndices: [lane.line],
        zBase: lane.z,
        placements: wirePlacements,
        taps: laneTaps,
        line: wireLine,
      };
      addedTracks.push(customTrack);
      syntheticTracks.push(customTrack);
    } else {
      // Standalone/non-lane custom wire: still materialized as a real non-overlapping region.
      syntheticTracks.push({
        trackIndex: -10 - wire.id,
        sourceIndices: [],
        zBase: wire.cells[0]!.z,
        placements: wirePlacements,
        taps: [],
      });
    }
    allPlacements.push(...wirePlacements);
  }

  // Protect repeaters on any custom wire that feeds another branched custom wire.
  for (const wire of wires) {
    if (!tappedThrough.has(wire.id)) continue;
    for (const cell of wire.cells) {
      if (cell.kind !== 'repeater') continue;
      const rk = repeaterKey(cell.x, config.circuitY, cell.z);
      repeaterHints.set(rk, { key: rk, defaultDelay: 1, protectedReason: 'custom_branch_host' });
    }
  }
  for (const lane of laneMeta) {
    const tapX = tappedThrough.get(lane.wireId);
    if (tapX === undefined) continue;
    for (const p of addedTracks[lane.laneIndexOffset]!.placements) {
      if (p.block !== 'minecraft:repeater' || p.pos.x > tapX || p.pos.x < lane.startX) continue;
      const key = repeaterKey(p.pos.x, p.pos.y, p.pos.z);
      if (!repeaterHints.has(key)) repeaterHints.set(key, { key, protectedReason: 'custom_branch_host' });
    }
  }

  // Recalculate all redstone dust connections across the entire combined circuit.
  applyWireConnections(allPlacements);

  const syntheticResult: Pick<LayoutResult, 'tracks'> = { tracks: syntheticTracks };
  const sliced = sliceRegions(syntheticResult as LayoutResult);
  const regions = [...regionsFromSlices(sliced), ...signRegions];

  return {
    tracks: addedTracks,
    placed: addedPlaced,
    laneMeta,
    regions,
    repeaterHints,
    wireParents,
    maxTick,
  };
}
