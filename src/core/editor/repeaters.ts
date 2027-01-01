import type { TrackSkeleton } from '../layout/types';
import type { BlockState } from '../palette/noteBlock';
import type { RegionData } from '../litematic/build';

export interface RepeaterEdit {
  x: number;
  y: number;
  z: number;
  delay: number;
}

export type RepeaterProtectReason =
  | 'start_wiring'
  | 'lane_ride_corridor'
  | 'lane_ride_host'
  | 'lateral_chord'
  | 'forced_staged'
  | 'custom_branch_host';

export interface RepeaterInfo {
  x: number;
  y: number;
  z: number;
  defaultDelay: number;
  delay: number;
  protectedReason?: RepeaterProtectReason;
  lane?: number;
  afterRootX?: number;
}

export const REPEATER_PROTECT_TEXT: Record<RepeaterProtectReason, string> = {
  start_wiring: '自动接线同步区中继器不可修改，以免破坏多轨同步启动',
  lane_ride_corridor: '借道取电桥接中继器不可修改，以免影响跨轨取电同步',
  lane_ride_host: '该中继器位于借道轨道上游，不可直接修改，以免影响其他主线',
  lateral_chord: '横向和弦并行分支中继器需保持同档，不可单独修改',
  forced_staged: '紧凑双行总线的分支同步中继器不可修改',
  custom_branch_host: '该中继器位于自绘分叉红石线上游，不可直接修改，以免影响分叉轨道',
};

export function repeaterKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export interface CustomRepeaterHint {
  key: string;
  lane?: number;
  afterRootX?: number;
  defaultDelay?: number;
  protectedReason?: RepeaterProtectReason;
}

/**
 * Classify every repeater in the circuit as either an ordinary editable repeater
 * (with its exact single-lane downstream scope) or a protected structural repeater.
 */
export function classifyRepeaters(
  tracks: readonly TrackSkeleton[],
  regions: readonly RegionData[],
  startWiringKeys: ReadonlySet<string>,
  customHints?: ReadonlyMap<string, CustomRepeaterHint>,
): {
  info: Record<string, RepeaterInfo>;
  refs: Map<string, BlockState>;
} {
  const refs = new Map<string, BlockState>();
  const rawProps = new Map<string, { x: number; y: number; z: number; state: BlockState }>();
  for (const region of regions) {
    for (const b of region.blocks) {
      if (b.state.name !== 'minecraft:repeater') continue;
      const x = region.position.x + b.x;
      const y = region.position.y + b.y;
      const z = region.position.z + b.z;
      const k = repeaterKey(x, y, z);
      refs.set(k, b.state);
      rawProps.set(k, { x, y, z, state: b.state });
    }
  }

  // Track which repeaters belong to which lane and identify protected special zones.
  const protectedBy = new Map<string, RepeaterProtectReason>();
  const ownerLane = new Map<string, { lane: number; zBase: number; trackIndex: number }>();
  const hostMaxTapX = new Map<number, number>();
  const hasStagedSide = new Set<number>();

  for (const [laneIdx, track] of tracks.entries()) {
    if (track.ride) {
      const corridor = track.ride.corridor ?? [track.zBase - 1];
      for (const cz of corridor) {
        for (const p of track.placements) {
          if (p.block === 'minecraft:repeater' && p.pos.x === track.ride.x && p.pos.z === cz) {
            protectedBy.set(repeaterKey(p.pos.x, p.pos.y, p.pos.z), 'lane_ride_corridor');
          }
        }
      }
      const prev = hostMaxTapX.get(track.ride.hostZ) ?? Number.NEGATIVE_INFINITY;
      hostMaxTapX.set(track.ride.hostZ, Math.max(prev, track.ride.x));
    }

    for (const p of track.placements) {
      if (p.block !== 'minecraft:repeater') continue;
      const k = repeaterKey(p.pos.x, p.pos.y, p.pos.z);
      ownerLane.set(k, { lane: laneIdx, zBase: track.zBase, trackIndex: track.trackIndex });
      if (track.trackIndex === -1 && p.pos.z !== track.zBase) {
        hasStagedSide.add(laneIdx);
      }
    }

    // Detect lateral 4+ chord parallel repeater banks where neighboring note blocks sit side by side.
    for (const tap of track.taps) {
      if (tap.notes.length < 4) continue;
      const isLateral = tap.notes.some((n) => n.notePos.x === tap.x + 2 && n.notePos.z !== track.zBase);
      if (!isLateral) continue;
      for (const n of tap.notes) {
        const k = repeaterKey(tap.x + 1, n.notePos.y, n.notePos.z);
        if (rawProps.has(k)) protectedBy.set(k, 'lateral_chord');
      }
    }
  }

  const info: Record<string, RepeaterInfo> = {};
  for (const [k, { x, y, z, state }] of rawProps) {
    const rawDelay = Number(state.properties?.delay ?? 1);
    const delay = Number.isInteger(rawDelay) && rawDelay >= 1 && rawDelay <= 4 ? rawDelay : 1;
    const facing = state.properties?.facing;
    const base: RepeaterInfo = { x, y, z, defaultDelay: delay, delay };

    if (startWiringKeys.has(k)) {
      base.protectedReason = 'start_wiring';
      info[k] = base;
      continue;
    }

    const custom = customHints?.get(k);
    if (custom) {
      if (custom.defaultDelay !== undefined) base.defaultDelay = custom.defaultDelay;
      if (custom.protectedReason) {
        base.protectedReason = custom.protectedReason;
      } else {
        base.lane = custom.lane;
        base.afterRootX = custom.afterRootX;
      }
      info[k] = base;
      continue;
    }

    const preset = protectedBy.get(k);
    if (preset) {
      base.protectedReason = preset;
      info[k] = base;
      continue;
    }

    const owner = ownerLane.get(k);
    if (!owner) {
      base.protectedReason = 'forced_staged';
      info[k] = base;
      continue;
    }

    if (owner.trackIndex === -1 && hasStagedSide.has(owner.lane) && z !== owner.zBase) {
      base.protectedReason = 'forced_staged';
      info[k] = base;
      continue;
    }

    const rideTapX = hostMaxTapX.get(owner.zBase);
    if (rideTapX !== undefined && z === owner.zBase && x <= rideTapX) {
      base.protectedReason = 'lane_ride_host';
      info[k] = base;
      continue;
    }

    if (z === owner.zBase && facing === 'west') {
      base.lane = owner.lane;
      base.afterRootX = x;
    } else {
      base.protectedReason = owner.trackIndex === -1 ? 'forced_staged' : 'lateral_chord';
    }
    info[k] = base;
  }

  return { info, refs };
}

export function validateRepeaterEdits(
  edits: readonly RepeaterEdit[],
  info: Readonly<Record<string, RepeaterInfo>>,
): RepeaterEdit[] {
  const seen = new Set<string>();
  const out: RepeaterEdit[] = [];
  for (const edit of edits) {
    if (
      !Number.isSafeInteger(edit.x) ||
      !Number.isSafeInteger(edit.y) ||
      !Number.isSafeInteger(edit.z) ||
      !Number.isInteger(edit.delay) ||
      edit.delay < 1 ||
      edit.delay > 4
    ) {
      throw new Error('中继器档位无效');
    }
    const k = repeaterKey(edit.x, edit.y, edit.z);
    if (seen.has(k)) throw new Error('重复的中继器修改记录');
    seen.add(k);
    const meta = info[k];
    if (!meta) throw new Error('未找到对应的中继器');
    if (meta.protectedReason) throw new Error(REPEATER_PROTECT_TEXT[meta.protectedReason]);
    out.push({ x: edit.x, y: edit.y, z: edit.z, delay: edit.delay });
  }
  return out;
}

/**
 * Apply validated repeater delay edits directly onto retained RegionData BlockStates.
 * Resets any previously edited repeater not present in `edits` back to its defaultDelay
 * so repeated exports after undo/redo remain strictly consistent.
 */
export function applyRepeaterStates(
  edits: readonly RepeaterEdit[],
  info: Readonly<Record<string, RepeaterInfo>>,
  refs: ReadonlyMap<string, BlockState>,
): void {
  const validated = validateRepeaterEdits(edits, info);
  const nextByKey = new Map<string, number>();
  for (const edit of validated) nextByKey.set(repeaterKey(edit.x, edit.y, edit.z), edit.delay);

  for (const [k, meta] of Object.entries(info)) {
    if (meta.protectedReason) continue;
    const state = refs.get(k);
    if (!state) continue;
    const target = nextByKey.get(k) ?? meta.defaultDelay;
    if (state.properties?.delay !== String(target)) {
      state.properties = { ...state.properties, delay: String(target) };
    }
  }
}
