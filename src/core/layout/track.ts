import type { TrackVoicing } from '../palette/assignment';
import type { RegionTable } from '../palette/pitchMap';
import type { BlockResolver } from '../palette/blockTable';
import { noteBlock, plainBlock, redstoneWire, repeater, type BlockState } from '../palette/noteBlock';
import { coreError } from '../errors';
import { place } from './placement';
import { applyWireConnections } from './wiring';
import { groupNotes, mapTrackNotes, type NoteToPlace, type OverflowGroup } from './groups';
import type {
  BlockPlacement,
  LayoutConfig,
  LayoutWarning,
  PlacedNote,
  Tap,
  TrackSkeleton,
  Vec3,
} from './types';
import {
  ALIGN_TOLERANCE_CELLS,
  GAME_TICKS_PER_REDSTONE_TICK,
  MAX_PAD_RUN,
  WIRE_STRENGTH,
  MAX_LAYOUT_BLOCKS,
  MAX_REPEATER_DELAY,
  chordCapacity,
  conveyorLength,
  lateralReach,
  placeChord,
  groupFootprint,
  type TrackNote,
  type XPlan,
} from './model';

/**
 * Laying out one track along +X.
 *
 * The model in `model.ts` says what the circuit can do; this module decides where
 * every block goes, how far apart consecutive groups sit and how much to pad so
 * that this track stays aligned with the others.
 */

export * from './model';

export interface BuildTrackOptions {
  trackIndex: number;
  /** Source tracks this lane carries; empty when the caller does not track it. */
  sourceIndices?: number[];
  zBase: number;
  /** Source notes, mapped inside this call. Ignored when `mapped` is given. */
  notes?: TrackNote[];
  /**
   * Already-mapped notes.
   *
   * `layout()` maps each source track once, before any merging, so that a track keeps
   * the octave that suits its own range; a shared lane is then the union of several
   * tracks' mapped notes. When this is given the range policy is not run again and no
   * `OUT_OF_RANGE` warning is reported from here - it was already reported by the
   * caller, once per source note.
   */
  mapped?: NoteToPlace[];
  config: LayoutConfig;
  regions: RegionTable;
  resolve: BlockResolver;
  transpose?: number;
  outOfRange?: 'warn' | 'clamp' | 'octave' | 'drop';
  /** How this track sounds; defaults to the five-slot piano palette. */
  voicing?: TrackVoicing;
  /** Whole-track octave shift for a fixed instrument. */
  octaveOffset?: number;
  /** Track title, used only as the channel-9 name fallback. */
  trackName?: string;
  /**
   * Notes beyond the column's chord capacity are not dropped: they are recorded so
   * the caller can re-emit them on a new track.
   */
  collectOverflow?: boolean;
  /** Remaining budget shared by all lanes of one layout. */
  blockBudget?: number;
  /** False on the lanes an overflow chord is re-emitted onto; see `prepareGroups`. */
  reportRangeWarnings?: boolean;
  /**
   * Song-wide lead-in in redstone ticks (0 or 1), computed once by layout().
   *
   * A repeater cannot have delay 0, so a group landing on redstone tick 0 cannot
   * sound earlier than one redstone tick in. To preserve **relative timing across
   * tracks** that offset has to be identical everywhere: if any track has a group
   * at rt 0, every track gets +1. Inferring it per track would give the tracks
   * different first-note offsets. When omitted, it is inferred from this track's
   * first group, which is what tests and scripts calling buildTrack directly want.
   */
  base?: number;
  /**
   * Shared "song time -> X" reference line, used for multi-track spatial alignment.
   * When given, this track pads with **redstone dust** to keep up with it; when
   * omitted the track is laid out naturally, which is the single-track case.
   */
  plan?: XPlan;
  /**
   * Start this lane mid-song by tapping the lane one gap row below.
   *
   * A lane whose first note is late has to carry song time from X=0 with a delay
   * chain, which on long songs is thousands of cells of dust and hundreds of
   * repeaters that all have to stay loaded in order. Tapping a neighbour's line
   * replaces that whole head with one repeater: the guest starts at `x` already
   * knowing the time, and pads forward from there like any other lane.
   */
  ride?: {
    /** Cell where the neighbour's row is read; the guest's own row starts here. */
    x: number;
    /** Z of the tapped row: a neighbouring lane's line, not necessarily zBase - 2. */
    hostZ: number;
    /**
     * Rows between the tapped row and this lane's row, in walking order, one repeater
     * each. A neighbouring lane is not always two rows away - every chord branch adds
     * a row per side - so the tap can be several repeater delays deep. `prevRt`
     * already includes all of them.
     */
    corridor?: number[];
    /** Direction the corridor reads from: `north` when the host sits below this lane. */
    facing?: 'north' | 'south';
    /** Song time, in redstone ticks, at which the tap output turns on. */
    prevRt: number;
    hostTrackIndex: number;
  };
}

/**
 * Build one track: the main line plus every chord branch.
 *
 * Time model: the gap between groups, in redstone ticks, is the sum of the delays
 * of the repeaters ahead of the group (dust contributes none). Each timing stage takes
 * one to four ticks, using shorter waits where the reference advances quickly.
 * One final repeater drives either the inline note or the first stone of a
 * raised dust run. All the notes alongside that run sound together.
 */
export function buildTrack(opts: BuildTrackOptions): {
  track: TrackSkeleton;
  warnings: LayoutWarning[];
  /** Only ever non-empty when collectOverflow = true. */
  overflow: OverflowGroup[];
  /** Intended and actual trigger tick for each placed group, in game ticks (actual = 2*rt). */
  placed: Array<{ tick: number; actual: number; x: number }>;
  /** How many notes the range policy moved on this track, and by how much at most. */
  rangeShift: { notes: number; maxSemitones: number };
} {
  const maxChordNotes = chordCapacity(opts.config.dMax);

  // 1) Map pitches (unless the caller already did), then 2) group by redstone tick and
  // hand any surplus off as overflow
  const mapping = opts.mapped
    ? null
    : mapTrackNotes({
        notes: opts.notes ?? [],
        regions: opts.regions,
        outOfRange: opts.outOfRange ?? 'warn',
        transpose: opts.transpose ?? 0,
        trackIndex: opts.trackIndex,
        voicing: opts.voicing,
        octaveOffset: opts.octaveOffset,
        trackName: opts.trackName,
      });
  const laneNotes = opts.mapped ?? mapping?.notes ?? [];
  const groupResult = groupNotes({
    notes: laneNotes,
    maxChordNotes,
    collectOverflow: opts.collectOverflow === true,
  });
  const prepared = groupResult.groups;
  const overflow = groupResult.overflow;
  const rangeShift = mapping?.rangeShift ?? { notes: 0, maxSemitones: 0 };
  const warnings = [
    // When the caller mapped, it owns the reporting: re-reporting here counted one
    // source note once per lane it was re-emitted onto.
    ...(mapping && opts.reportRangeWarnings !== false ? mapping.warnings : []),
    ...groupResult.warnings,
  ];

  // 3) Lay the delay chain and chord groups along +X.
  const placements: BlockPlacement[] = [];
  const taps: Tap[] = [];
  // Main-row arrival times, for a neighbouring lane that wants to tap this one.
  const line: Array<{ x: number; kind: 'dust' | 'repeater'; rt: number }> = [];
  // Song time of the cell about to be written. Dust is transparent to it; a repeater
  // adds its own delay.
  let arrive = 0;
  const placed: Array<{ tick: number; actual: number; x: number }> = [];

  /**
   * The block written under dust and repeaters.
   *
   * Neither can exist on air, and the forced layout has always refused that; the
   * ordinary layout used to write it anyway and report success. Whether a *non-air*
   * block can actually carry them is a separate question - a torch passes this check and
   * cannot hold dust - which is tracked as a known limitation rather than guessed at
   * here.
   */
  const supportBlock = (): BlockState => {
    const block = opts.resolve({ slot: 'wireSupport', trackIndex: opts.trackIndex });
    if (block === 'minecraft:air') throw coreError('LAYOUT_SUPPORT_IS_AIR');
    return plainBlock(block);
  };

  const putWire = (x: number, z: number): void => {
    // A schematic is pasted **unpowered**: dust is always written with power=0 and
    // the game propagates it once the player applies power at the start. Writing 15
    // would paste a pre-lit line, which is not what placing these blocks produces.
    placements.push(place({ x, y: opts.config.circuitY, z }, redstoneWire(0)));
    placements.push(place({ x, y: opts.config.floorY, z }, supportBlock()));
    if (z === opts.zBase) line.push({ x, kind: 'dust', rt: arrive });
  };

  // Raised runs end against a repeater input. Keep them off the ground-level
  // tap list so a corridor cannot connect to the wrong layer.
  const putStoneWire = (x: number): void => {
    const { circuitY, floorY } = opts.config;
    const z = opts.zBase;
    placements.push(place({ x, y: floorY, z }, supportBlock()));
    placements.push(place({ x, y: circuitY, z }, plainBlock('minecraft:smooth_stone')));
    placements.push(place({ x, y: circuitY + 1, z }, redstoneWire(0)));
  };

  const putRelay = (x: number, z: number, delay: number): void => {
    // The output must point +X, towards the note blocks. Note the blockstate
    // semantics: facing points from the output side back towards the input side, the
    // opposite of the arrow - output east means facing=west.
    placements.push(place({ x, y: opts.config.circuitY, z }, repeater('west', delay)));
    placements.push(place({ x, y: opts.config.floorY, z }, supportBlock()));
    if (z === opts.zBase) {
      arrive += delay;
      line.push({ x, kind: 'repeater', rt: arrive });
    }
  };

  const putNote = (x: number, z: number, n: NoteToPlace, path: Vec3[]): PlacedNote => {
    const notePos: Vec3 = { x, y: opts.config.circuitY, z };
    placements.push(place(notePos, noteBlock(n.note, n.instrument)));
    // The five-slot palette picks the base by pitch region; a fixed instrument picks
    // it by the instrument itself. A track-level override wins over either.
    const base = n.region
      ? opts.resolve({ slot: 'noteBase', trackIndex: opts.trackIndex, region: n.region })
      : opts.resolve({ slot: 'noteBase', trackIndex: opts.trackIndex, instrument: n.instrument });
    placements.push(place({ x, y: opts.config.floorY, z }, plainBlock(base)));
    return {
      ...(n.source.fixed ? { uid: n.source.fixed.uid } : {}),
      notePos,
      blockPos: { x, y: opts.config.floorY, z },
      note: n.note,
      instrument: n.instrument,
      block: n.block,
      path,
    };
  };

  let x = 0;
  let prevRt = 0;
  let first = true;

  const ride = opts.ride;
  let corridor: number[] = [];
  let facing: 'north' | 'south' = 'north';
  if (ride) {
    // Walk the host's row up to this lane one repeater at a time: `facing` names the
    // input side, so a repeater facing north reads the row below it and drives the row
    // above it. One repeater per crossed row, and `prevRt` already counts them all.
    corridor = ride.corridor ?? [opts.zBase - 1];
    facing = ride.facing ?? 'north';
    for (const z of corridor) {
      placements.push(place({ x: ride.x, y: opts.config.circuitY, z }, repeater(facing, 1)));
      placements.push(place({ x: ride.x, y: opts.config.floorY, z }, supportBlock()));
    }
    prevRt = ride.prevRt;
    arrive = ride.prevRt;
    putWire(ride.x, opts.zBase);
    x = ride.x + 1;
  }

  // A group at rt 0 still needs one redstone tick to drive (the minimum repeater
  // delay), so the whole track shifts by one redstone tick: relative timing is
  // unchanged and everything simply fires 0.1s later. layout() computes this once
  // for the song and passes it in; when absent it is inferred from this track.
  const base = opts.base ?? (prepared.length > 0 && prepared[0]!.rt === 0 ? 1 : 0);
  // The lead-in itself is reported once for the song by layout(), not per track: it
  // shifts every track equally, so a per-track report reads as N separate problems.

  let previousRun = 0;
  for (const g of prepared) {
    const gap = g.rt + base - prevRt; // >= 1: equal rts are merged and base keeps the first >= 1
    const branchReach = lateralReach(g.notes.length, opts.config.redstoneLayout);

    const atRt = g.rt + base;
    const head = first && !ride;
    const spent = first && ride ? 1 : previousRun;
    const minimum = groupFootprint(gap, head, spent, branchReach);
    const targetX = opts.plan?.targetX(atRt) ?? x + minimum.noteOffset;
    const tolerance = opts.plan?.isSynchronized(atRt) === true ? 0 : ALIGN_TOLERANCE_CELLS;
    const distance = Math.max(minimum.noteOffset, targetX - tolerance - x);
    const available = (opts.blockBudget ?? MAX_LAYOUT_BLOCKS) - placements.length;
    if (minimum.restCells * 2 > available)
      throw coreError('LAYOUT_BLOCK_LIMIT', { limit: MAX_LAYOUT_BLOCKS });
    const renewed = !(first && ride);
    const footprint = (stages: number) => groupFootprint(gap, head, spent, branchReach, { stages, renewed });
    // From two stages onward the head and tail budgets are fixed. Each
    // additional timing stage can span one relay plus a fresh run of dust.
    let required = minimum.restCells + 1;
    const compact = footprint(required);
    if (gap > 1 && distance > compact.noteOffset + compact.padCapacity) {
      const pair = footprint(2);
      required = Math.min(
        gap,
        Math.max(2, 2 + Math.ceil((distance - pair.noteOffset - pair.padCapacity) / (WIRE_STRENGTH + 1))),
      );
    }
    const delays = timingStages(gap, prevRt, distance, head, branchReach, required, opts.plan);
    const r = delays.at(-1)!;
    const { restCells, firstSlotCap, lastSlotCap, padCapacity, lead, noteOffset } = footprint(delays.length);
    arrive = prevRt;
    const noteXNatural = x + noteOffset;
    const deficit = Math.max(0, targetX - noteXNatural);
    const padNeeded = Math.max(0, deficit - tolerance);
    const slots = delays.length;
    const pad = Math.min(padNeeded, padCapacity);
    const columns = conveyorLength(g.notes.length, opts.config.redstoneLayout);
    const branchBlocks = branchReach ? 4 * g.notes.length - 2 : 0;
    const groupBlocks = 2 * (restCells + pad + lead + 1 + g.notes.length) + columns * 3 + branchBlocks;
    // Reject enormous gaps before allocating one padding slot per delay stage.
    if (groupBlocks > available) throw coreError('LAYOUT_BLOCK_LIMIT', { limit: MAX_LAYOUT_BLOCKS });
    const padCaps = new Array<number>(slots).fill(WIRE_STRENGTH);
    if (restCells > 0) padCaps[slots - 1] = lastSlotCap;
    padCaps[0] = firstSlotCap;
    const padSlots =
      opts.plan && pad
        ? followFront(pad, padCaps, delays, prevRt, x + lead, opts.plan)
        : distributePad(pad, padCaps);
    if (previousRun > 0 && groupBlocks + padSlots[0]! > available) {
      throw coreError('LAYOUT_BLOCK_LIMIT', { limit: MAX_LAYOUT_BLOCKS });
    }
    const eastDrift = ride ? Math.max(0, noteXNatural - targetX - tolerance) : 0;
    if (padNeeded > pad || eastDrift > 0) {
      warnings.push({
        code: 'SPATIAL_DRIFT',
        tick: g.tick,
        drift: eastDrift > 0 ? noteXNatural - targetX : deficit - pad,
        trackIndex: opts.trackIndex,
        x: noteXNatural + pad,
        z: opts.zBase,
      });
    }
    if (lead) {
      putWire(x, opts.zBase);
      x += lead;
    }

    // Padding runs: dust only, zero delay
    const putPad = (slot: number): void => {
      for (let i = 0; i < padSlots[slot]!; i++) {
        if (slot === 0 && previousRun > 0) putStoneWire(x);
        else putWire(x, opts.zBase);
        x += 1;
      }
    };
    putPad(0);

    for (let slot = 1; slot < slots; slot++) {
      putRelay(x++, opts.zBase, delays[slot - 1]!);
      putPad(slot);
    }
    const rootX = x;
    const placedNotes: PlacedNote[] = [];
    x = placeChord(g.notes.length, rootX, opts.config.circuitY, opts.zBase, r, opts.config.redstoneLayout, {
      wire: putWire,
      relay: putRelay,
      stoneWire: putStoneWire,
      note: (index, noteX, z, path) => {
        placedNotes.push(putNote(noteX, z, g.notes[index]!, path));
      },
    });
    taps.push({ x: rootX, t: g.rt, notes: placedNotes });
    placed.push({ tick: g.tick, actual: (g.rt + base) * GAME_TICKS_PER_REDSTONE_TICK, x: rootX });
    previousRun = columns;
    prevRt = g.rt + base;
    first = false;
  }

  applyWireConnections(placements);

  return {
    track: {
      trackIndex: opts.trackIndex,
      sourceIndices: opts.sourceIndices ?? [],
      zBase: opts.zBase,
      placements,
      taps,
      line,
      ...(ride
        ? { ride: { x: ride.x, hostTrackIndex: ride.hostTrackIndex, hostZ: ride.hostZ, corridor, facing } }
        : {}),
    },
    warnings,
    overflow,
    placed,
    rangeShift,
  };
}

/**
 * Spread `pad` dust cells over the slots between repeaters, one cell per slot per pass.
 *
 * Filling the earliest slots first (the previous behaviour) put a run of thirteen dust
 * behind one repeater at the start of a track and then hundreds of bare repeaters packed
 * one cell apart at the end. The total length is identical either way, because padding is
 * dust and dust costs no time - but the front-loaded shape reads as a broken wire in game
 * and was reported as exactly that. Round-robin keeps every gap within one cell of every
 * other, subject to each slot's own cap.
 */
export function distributePad(pad: number, caps: readonly number[]): number[] {
  const out = caps.map(() => 0);
  let left = pad;
  while (left > 0) {
    let placed = false;
    for (let i = 0; i < out.length && left > 0; i++) {
      const room = (caps[i] ?? 0) - (out[i] ?? 0);
      if (room <= 0) continue;
      out[i] = (out[i] ?? 0) + 1;
      left -= 1;
      placed = true;
    }
    if (!placed) break;
  }
  return out;
}

// Repartition only the musical wait. Every stage consumes existing time,
// including the final chord driver. Dust slots never introduce a delay.
function timingStages(
  gap: number,
  start: number,
  distance: number,
  head: boolean,
  reach: number,
  required: number,
  plan?: XPlan,
) {
  const stages: number[] = [];
  const limit = distance - (reach ? 1 : 0) - (head ? 1 : 0);
  let elapsed = 0;
  while (elapsed < gap) {
    const left = gap - elapsed;
    let d = left > MAX_REPEATER_DELAY ? Math.min(MAX_REPEATER_DELAY, left - MAX_REPEATER_DELAY) : left;
    if (plan && stages.length + Math.ceil(left / MAX_REPEATER_DELAY) < limit) {
      const here = elapsed + start;
      while (
        d > 1 &&
        plan.targetX(here + d) - plan.targetX(here) > MAX_PAD_RUN &&
        stages.length + 1 + Math.ceil((left - d + 1) / MAX_REPEATER_DELAY) <= limit
      )
        d--;
    }
    d = Math.min(d, left - Math.max(0, required - stages.length - 1));
    stages.push(d);
    elapsed += d;
  }
  return stages;
}

// Clamp cumulative dust to what the remaining slots can still carry.
function followFront(pad: number, caps: number[], delays: number[], rt: number, x: number, plan: XPlan) {
  let capacity = caps.reduce((sum, n) => sum + n, 0);
  return caps.map((cap, i) => {
    capacity -= cap;
    const desired = plan.targetX(rt + Math.floor(delays[i]! / 2)) - x;
    const n = Math.max(pad - capacity, Math.min(cap, pad, Math.max(0, desired)));
    x += n + 1;
    rt += delays[i]!;
    pad -= n;
    return n;
  });
}
