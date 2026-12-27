import type { NoteBlockInstrument } from '../palette/instruments';
import type { OutOfRangePolicy } from '../palette/pitchMap';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PlacedNote {
  /** Stable across lane splitting and chord rearrangements in the editor. */
  uid?: number;
  /** Note block position. */
  notePos: Vec3;
  /** Base block position, directly under the note block. */
  blockPos: Vec3;
  /** Note block pitch value, 0-24. */
  note: number;
  /** Instrument stored on the exported note block. */
  instrument: NoteBlockInstrument;
  /** Base block id, which is what selects the instrument. */
  block: string;
  /**
   * Dust cells laid specifically to reach this note, from the tap point onward.
   *
   * Not a complete propagation path: the inline note of a group has none at all, and a
   * branch's list covers its dust and repeater but stops short of the note block itself.
   * Do not treat it as the route the signal takes.
   */
  path: Vec3[];
}

/**
 * One tap point on the main line: a group of notes that fires on the same redstone tick.
 *
 * Compact groups start at their timing repeater. Staged groups start at their feed block.
 */
export interface Tap {
  /** X of the group input. */
  x: number;
  /**
   * The group's quantised **music** time, in redstone ticks.
   *
   * Not the tick the main line reaches this column: the song-wide lead-in is not included
   * and the final repeater has not fired yet. Use `LayoutResult.placed` for the tick a
   * group actually sounds at.
   */
  t: number;
  notes: PlacedNote[];
}

export interface BlockPlacement {
  pos: Vec3;
  /** Block id. */
  block: string;
  props?: Record<string, string>;
}

export interface TrackSkeleton {
  trackIndex: number;
  /**
   * Source tracks this lane actually carries.
   *
   * A merged lane, a shared lane and the forced spine all hold several source tracks,
   * so `trackIndex` alone cannot answer "is the lead track on this lane?".
   */
  sourceIndices: number[];
  zBase: number;
  placements: BlockPlacement[];
  taps: Tap[];
  /**
   * Song time at which each cell of the main row turns on, in redstone ticks.
   *
   * Only the main row is recorded. A neighbouring lane can tap it to inherit song time
   * instead of rebuilding the delay chain that produced it - see `ride`.
   */
  line?: Array<{ x: number; kind: 'dust' | 'repeater'; rt: number }>;
  /**
   * Set when this lane has no head of its own and is fed from a neighbouring lane's
   * row at `x`. The saved head is the whole run from x=0 that the delay chain would
   * otherwise need.
   */
  ride?: {
    x: number;
    hostTrackIndex: number;
    hostZ: number;
    /** Rows walked between the host's line and this one; one repeater each. */
    corridor?: number[];
    /** Input side of the corridor repeaters: `north` when the host sits below. */
    facing?: 'north' | 'south';
  };
}

export type LayoutWarning =
  | { code: 'COMMAND_PLAYBACK_REQUIREMENTS'; chainLength: number; budget: number }
  | { code: 'COMMAND_SOUND_PRESSURE'; peakNotes: number }
  /**
   * The command player holds more blocks than the safe reference count, so pasting
   * and loading it become noticeably slow.
   *
   * A healthy structure grows with frames, voices and reusable slots only - never
   * with the note count. The per-note compiler this project replaced emitted one
   * command block per note (46291 notes -> 46308 blocks); this warning exists to
   * catch that class of regression.
   */
  | { code: 'COMMAND_STRUCTURE_SIZE'; commandBlocks: number; limit: number }
  | { code: 'POLYPHONY_EXCEEDED'; tick: number; n: number; limit: number }
  /**
   * The whole circuit fires one redstone tick after song time zero, because the group
   * at redstone tick 0 still needs a repeater to drive it. Relative timing is unchanged.
   *
   * Reported **once for the song**. Reporting it per track made a by-design, song-wide
   * shift read as one timing problem per track, with no note to point at.
   */
  | { code: 'STARTUP_LEAD_IN'; ticks: number }
  /**
   * `trackIndex` and `tick` are what let the interface say which note is meant.
   *
   * `instrument`/`low`/`high` are set when the note was mapped onto one fixed
   * instrument, so the text can name that instrument's own two-octave range.
   */
  | {
      code: 'OUT_OF_RANGE';
      midi: number;
      action: string;
      trackIndex: number;
      tick: number;
      instrument?: NoteBlockInstrument;
      low?: number;
      high?: number;
    }
  /** A dense group did not fit and was re-emitted on a new track. */
  | { code: 'TRACK_SPLIT'; tick: number; notes: number }
  /**
   * Smart routing could not bring the farthest note inside the audible radius.
   *
   * The radius is measured from the row the player stands on, not from the edges of the
   * arrangement: a 60-cell wide song can be perfectly audible when the player stands in
   * the middle of it.
   *
   * `attempted` says whether any merge candidate was measured at all. A pure-harp or
   * single-instrument song is deliberately kept multi-track, and wording it as "the
   * narrowest attempt" would claim a merge that was never tried.
   */
  | { code: 'SMART_HEARING_UNREACHED'; radiusZ: number; limit: number; attempted: boolean }
  /** A merge candidate could not be built, so a wider layout was used instead. */
  | {
      code: 'SMART_MERGE_FAILED';
      mode: 'share' | 'same' | 'force';
      fallback: 'off' | 'share' | 'same' | 'force';
    }
  /** Song-wide startup compensation in game ticks; music-relative timing is unchanged. */
  | { code: 'FORCE_MERGE_LEAD_IN'; ticks: number; peakNotes: number; sectionCapacity: number }
  /** First chord that forces the entire song onto the two-row bus. */
  | {
      code: 'FORCED_STAGED_LAYOUT';
      tick: number;
      n: number;
      limit: number;
      ticks: number;
      x: number;
      z: number;
    }
  /** One chord's bus was extended with renewed power, not split into playback tracks. */
  | { code: 'FANOUT_EXPANDED'; tick: number; n: number; limit: number; stages: number }
  /** This group could not be padded with dust to reach the shared X reference line.
   *  Reports the residual drift in cells; no timing is altered and no note is dropped. */
  | { code: 'SPATIAL_DRIFT'; tick: number; drift: number; trackIndex: number; x: number; z: number }
  /** No GM program, no usable track name: the track falls back to harp. */
  | { code: 'INSTRUMENT_UNKNOWN'; trackIndex: number }
  /** Extended mode replaced one of the five piano-slot instruments. */
  | {
      code: 'INSTRUMENT_SUBSTITUTED';
      trackIndex: number;
      native: NoteBlockInstrument;
      effective: NoteBlockInstrument;
    }
  /** The whole track was moved by `octaves` to fit its instrument's two-octave range. */
  | {
      code: 'INSTRUMENT_OCTAVE_SHIFT';
      trackIndex: number;
      instrument: NoteBlockInstrument;
      octaves: number;
      notes: number;
    }
  /** The track spans more than 24 semitones, so some notes need individual handling. */
  | {
      code: 'INSTRUMENT_RANGE_OVERFLOW';
      trackIndex: number;
      instrument: NoteBlockInstrument;
      span: number;
      outside: number;
      action: OutOfRangePolicy;
    }
  /** Channel-9 notes that neither the drum map nor the track name could place. */
  | { code: 'DRUM_NOTES_DROPPED'; trackIndex: number; count: number };

/** What a source track became after mode selection and instrument detection. */
export interface TrackInstrumentInfo {
  trackIndex: number;
  /** `drums` means mixed channel-9 percussion, mapped note by note. */
  native: NoteBlockInstrument | 'drums';
  /** `piano` means the five-slot extension rather than one fixed instrument. */
  effective: NoteBlockInstrument | 'piano' | 'drums';
  source: 'gm' | 'name' | 'drum' | 'fallback';
  substituted: boolean;
  /** Whole-track octave shift; 0 for the piano extension and for drums. */
  octaveOffset: number;
  /** Notes still outside the instrument's range after that shift. */
  outsideNotes: number;
}

export interface LayoutResult {
  tracks: TrackSkeleton[];
  size: Vec3;
  /**
   * Row the player is meant to stand on, in layout coordinates.
   *
   * The lead lane's main line is a real row of dust, so standing there is possible while
   * the song plays; the sign wall says "stand here" on the same row. A layout without a
   * lead falls back to the middle of the note rows.
   */
  playerZ: number;
  /**
   * Distance from `playerZ` to the farthest note block, in blocks.
   *
   * This - not `size.z` - is what decides whether the song is audible: a note block is
   * heard within 48 blocks of the player.
   */
  hearingRadius: number;
  /** Minimum x/y/z over the whole layout, used to translate into litematic local space. */
  min: Vec3;
  totalTicks: number;
  /** Uniform startup latency in game ticks for the opt-in forced layout. */
  startupDelayTicks?: number;
  warnings: LayoutWarning[];
  /**
   * Intended and actual trigger tick of every placed group, in track order.
   *
   * `x` and `zBase` are the cell it landed on, which is what lets the interface point
   * at the group a warning is about.
   */
  placed: Array<{
    trackIndex: number;
    zBase: number;
    tick: number;
    actual: number;
    x: number;
  }>;
  /**
   * How many notes the out-of-range policy moved, and the largest move in semitones.
   *
   * Counted from the mapping rather than from the warning list, because the `octave`
   * policy is deliberately silent per note: a song whose notes were all shifted used to
   * report zero.
   */
  rangeShift: { notes: number; maxSemitones: number };
  /** One entry per source track that was laid out, in track order. */
  trackInstruments: TrackInstrumentInfo[];
}

/** Chord topology for ordinary and compact forced redstone tracks. */
export type RedstoneLayout = 'lateral' | 'conveyor';

export interface LayoutConfig {
  redstoneLayout: RedstoneLayout;
  baseTps: number;
  /** Notes, repeaters and spine stones sit here. Conveyor dust sits one block higher. */
  circuitY: number;
  /** Floor layer, directly under the circuit layer, so dust does not pop off. */
  floorY: number;
  /** Capacity setting for ordinary lanes (2*dMax + 1 notes) and staged bus sections. */
  dMax: number;
  trackPitch: number | 'auto';
}
