import type { RedstoneLayout, Vec3 } from './types';
import type { FixedVoice } from '../midi/types';

/**
 * The redstone circuit model behind the layout.
 *
 * This is the part that is dictated by Minecraft rather than by this project: how
 * long a redstone tick is, how far dust can carry power, how many notes a single
 * chord column can hold and which rows they occupy. `track.ts` uses it to lay a
 * track out, `index.ts` uses it to align tracks against each other, and
 * `forced.ts` relies on the same limits.
 */

/** One note's timing and pitch. `tick` is in game ticks (20 per second by default). */
export interface TrackNote {
  fixed?: FixedVoice;
  /** Quantised trigger time, in game ticks. */
  tick: number;
  midi: number;
}

/** 1 redstone tick = 2 game ticks = 0.1s at 20 TPS. */
export const GAME_TICKS_PER_REDSTONE_TICK = 2;

/** Highest delay a single repeater can be set to, in redstone ticks. */
export const MAX_REPEATER_DELAY = 4;

/** Full signal strength of redstone dust. */
export const WIRE_STRENGTH = 15;

/** Maximum dMax setting, also used by the staged layout's lateral renewal buses. */
export const MAX_SIDE_ROWS = WIRE_STRENGTH - 1;

/** Configured ordinary lane limit. A 29-note conveyor uses 15 dust cells. */
export const MAX_CHORD_NOTES = 2 * MAX_SIDE_ROWS + 1;

/** Convert the user's setting into a column capacity, clamped by signal strength. */
export function chordCapacity(dMax: number): number {
  if (!Number.isFinite(dMax)) return MAX_CHORD_NOTES;
  const rows = Math.max(1, Math.min(MAX_SIDE_ROWS, Math.floor(dMax)));
  return 2 * rows + 1;
}

/** Bounding the number of materialized circuit blocks keeps long gaps predictable. */
export const MAX_LAYOUT_BLOCKS = 1_000_000;

/** Game ticks -> redstone ticks, rounded onto the 0.1s grid. */
export function gameTickToRedstone(tick: number): number {
  return Math.round(tick / GAME_TICKS_PER_REDSTONE_TICK);
}

/**
 * Spatial alignment tolerance between tracks, in cells.
 *
 * A track's X follows **song time** (see XPlan), and it is only padded once the
 * deficit exceeds this value, so tracks stay within a bounded distance of each
 * other instead of drifting apart over a long song. The 10-15 range is an order of
 * magnitude for the check interval, not a promised worst case for any song.
 */
export const ALIGN_TOLERANCE_CELLS = 12;

/**
 * Conservative dust budget for pickups and branches. Fully driven runs can use 15 cells.
 *
 * Signal strength is 15 and powering a repeater or note block at the far end needs
 * at least 1. Padding uses **dust only** because
 * dust adds no delay, which is what lets padding change geometry without changing
 * when anything fires.
 */
export const MAX_PAD_RUN = 13;

/**
 * Shared "song time -> X" reference line for the whole song.
 *
 * It is the upper envelope of positions reachable from each track's actual padded X.
 * Each track only ever pads forward - it never has to move back or be compressed, so
 * no group delay is altered and no cross-track wiring is needed.
 */
export interface XPlan {
  /** Reference X (note column position) at a song time, including the song-wide lead-in. */
  targetX(atRt: number): number;
  /** Whether two or more independent tracks land a note at this time, so X should be shared. */
  isSynchronized(atRt: number): boolean;
}

/** Each stone carries dust above and can sound one adjacent note on each side. */
export function conveyorLength(notes: number, layout: RedstoneLayout = 'conveyor'): number {
  return layout === 'conveyor' && notes > 3 ? Math.ceil(notes / 2) : 0;
}

/** Longest lateral dust path from the powered center of a classic chord. */
export function lateralReach(notes: number, layout: RedstoneLayout): number {
  return layout === 'lateral' && notes > 3 ? Math.floor(notes / 2) : 0;
}

interface ChordBlocks {
  wire(x: number, z: number): void;
  relay(x: number, z: number, delay: number): void;
  stoneWire(x: number): void;
  note(index: number, x: number, z: number, path: Vec3[]): void;
}

/** Place the timing repeaters and notes for one compact group. Returns the first free X. */
export function placeChord(
  count: number,
  x: number,
  y: number,
  z: number,
  delay: number,
  layout: RedstoneLayout,
  blocks: ChordBlocks,
): number {
  if (lateralReach(count, layout)) {
    for (let index = 0; index < count; index++) {
      const row = index % 2 === 0 ? z - index / 2 : z + (index + 1) / 2;
      blocks.wire(x, row);
      blocks.relay(x + 1, row, delay);
      blocks.note(index, x + 2, row, [
        { x, y, z: row },
        { x: x + 1, y, z: row },
      ]);
    }
    return x + 3;
  }

  blocks.relay(x, z, delay);
  const firstX = x + 1;
  const columns = conveyorLength(count, layout);
  if (columns === 0) {
    blocks.note(0, firstX, z, []);
    if (count >= 2) blocks.note(1, firstX, z + (count === 2 ? 1 : -1), []);
    if (count === 3) blocks.note(2, firstX, z + 1, []);
    return firstX + 1;
  }
  for (let column = 0; column < columns; column++) {
    const noteX = firstX + column;
    const first = 2 * column;
    const path = { x: noteX, y: y + 1, z };
    blocks.stoneWire(noteX);
    blocks.note(first, noteX, z + 1, [{ ...path }]);
    if (first + 1 < count) blocks.note(first + 1, noteX, z - 1, [{ ...path }]);
  }
  return firstX + columns;
}

/** A pad slot can share a strength budget with the previous stone run or the next lateral branch. */
export function groupFootprint(
  gap: number,
  needsStartingWire: boolean,
  previousRun = 0,
  branchReach = 0,
  {
    stages = Math.ceil(gap / MAX_REPEATER_DELAY),
    renewed = false,
  }: { stages?: number; renewed?: boolean } = {},
) {
  const restCells = stages - 1;
  const cap = renewed && !branchReach ? WIRE_STRENGTH : MAX_PAD_RUN;

  const lead = needsStartingWire && restCells > 0 ? 1 : 0;
  const lastSlotCap = branchReach
    ? Math.min(MAX_PAD_RUN, WIRE_STRENGTH - 1 - branchReach - (restCells === 0 ? previousRun : 0))
    : cap;
  const firstSlotCap = Math.min(cap, WIRE_STRENGTH - previousRun - lead, restCells === 0 ? lastSlotCap : cap);
  return {
    restCells,
    lead,
    firstSlotCap,
    lastSlotCap,
    padCapacity: firstSlotCap + (restCells === 0 ? 0 : (restCells - 1) * WIRE_STRENGTH + lastSlotCap),
    noteOffset: lead + restCells + (branchReach ? 2 : 1),
  };
}

export interface XSample {
  atRt: number;
  x: number;
  padCapacity: number;
}

/**
 * X samples of each group when a track is laid out naturally (no padding), used by
 * index.ts to advance the shared reference line from each track's actual padded position.
 *
 * Samples anchor the first note of each chord. Its remaining columns consume X
 * before the next group can begin, including on overflow lanes.
 */
export function naturalSamples(
  notes: TrackNote[],
  base: number,
  maxNotes: number = MAX_CHORD_NOTES,
  layout: RedstoneLayout = 'conveyor',
): XSample[][] {
  const counts = new Map<number, number>();
  for (const n of notes) {
    const rt = gameTickToRedstone(n.tick);
    counts.set(rt, (counts.get(rt) ?? 0) + 1);
  }
  const rts = [...counts.keys()].sort((a, b) => a - b);
  const lanes: XSample[][] = [];
  const previousRuns: number[] = [];
  for (const rt of rts) {
    const atRt = rt + base;
    let notesLeft = counts.get(rt)!;
    for (let i = 0; notesLeft > 0; i++) {
      const lane = (lanes[i] ??= []);
      const previous = lane.at(-1);
      const n = Math.min(notesLeft, maxNotes);
      const previousRun = previousRuns[i] ?? 0;
      const footprint = groupFootprint(
        atRt - (previous?.atRt ?? 0),
        previous === undefined,
        previousRun,
        lateralReach(n, layout),
      );
      // The same time gap can use up to one timing stage per redstone tick.
      const gap = atRt - (previous?.atRt ?? 0);
      const widest = groupFootprint(gap, !previous, previousRun, lateralReach(n, layout), {
        stages: gap,
        renewed: true,
      });
      previousRuns[i] = conveyorLength(n, layout);
      lane.push({
        atRt,
        x: (previous ? previous.x + Math.max(1, previousRun) : 0) + footprint.noteOffset,
        padCapacity: widest.noteOffset - footprint.noteOffset + widest.padCapacity,
      });
      notesLeft -= n;
    }
  }
  return lanes;
}

export interface ChordSides {
  /** Rows above the main line (negative Z). */
  up: number;
  /** Rows below the main line (positive Z). */
  down: number;
}

/** Z rows occupied by a chord on each side of the central lane. */
export function chordDepth(count: number, layout: RedstoneLayout): ChordSides {
  if (lateralReach(count, layout)) return { up: Math.floor((count - 1) / 2), down: Math.floor(count / 2) };
  return { up: count >= 3 ? 1 : 0, down: count >= 2 ? 1 : 0 };
}

/** Reserve the widest chord on a lane after applying its configured split capacity. */
export function chordSideRows(notes: TrackNote[], maxNotes: number, layout: RedstoneLayout): ChordSides {
  const counts = new Map<number, number>();
  for (const n of notes) {
    const rt = gameTickToRedstone(n.tick);
    counts.set(rt, (counts.get(rt) ?? 0) + 1);
  }

  let peak = 0;
  for (const count of counts.values()) peak = Math.max(peak, Math.min(count, maxNotes));
  return chordDepth(peak, layout);
}
