import type { SongModel } from '../core/midi/types';
import { layout, DEFAULT_LAYOUT_CONFIG } from '../core/layout/index';
import { independentHeads, inputOf, planStartWiring } from '../core/layout/startWiring';
import { sliceRegions } from '../core/layout/regions';
import {
  annotationSlice,
  planLaneAnnotation,
  SIGN_COLUMN_GAP,
  type LaneAnnotation,
} from '../core/layout/annotation';
import type { LayoutConfig, LayoutResult, LayoutWarning, TrackInstrumentInfo } from '../core/layout/types';
import {
  assignTracks,
  voicingMap,
  type InstrumentMode,
  type TrackAssignment,
} from '../core/palette/assignment';
import { assertNbtStringLength } from '../core/nbt/modifiedUtf8';
import { chooseOctaveOffset, mapDrumNote, mapPitchToInstrument } from '../core/palette/instrumentPitch';
import { coveredRange, DEFAULT_REGIONS, mapPitch, type RegionTable } from '../core/palette/pitchMap';
import {
  assertLitematicVolume,
  serializeLitematic,
  MC_1_20_4_DATA_VERSION,
  LITEMATIC_VERSION_1_20_4,
} from '../core/litematic/serialize';
import { speedTable } from '../core/tempo/speed';
import { buildCommandPlayback } from '../core/command';
import { playbackPitch } from '../core/command/schedule';
import { secondsToTick } from '../core/tempo/tick';
import { planLaneSharing, type LaneSharePlan, type ShareTrack } from '../core/arrangement/laneSharing';
import { summarizeSong } from './summary';
import { CoreError } from '../core/errors';
import { describeCoreError } from './messages';
import { buildPreview, toRegionData, EMPTY_PREVIEW } from './preview';
import { sanitizeGenerateOptions } from './options';
import {
  buildLaneOrder,
  classifySong,
  decideMerge,
  midiBounds,
  smartModeFor,
  SMART_RADIUS,
  type MergeMode,
  type SongCategory,
} from './smartSelection';
import type {
  AnalyzeResult,
  AuditionNote,
  GenerateOptions,
  GenerateResult,
  GenerationStage,
  LaneAnnotationInfo,
  LaneRideInfo,
  LaneSharingInfo,
  LayoutMeasure,
  ShareOutcome,
  SmartSelectionInfo,
} from './types';

/**
 * The generation pipeline: parse, lay out, slice into regions, encode bytes.
 *
 * Failures do not throw. They come back as `success: false` plus a readable
 * message, so the GUI can render them without wrapping every call.
 */

const DEFAULT_PRESETS = [1.0, 0.75, 0.5, 1.5, 2.0];

function resolveAuthor(override?: string, fallback?: string): string {
  const raw = override !== undefined ? override : fallback;
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return trimmed ? trimmed.slice(0, 100) : 'MusicboxMC';
}

/** The five-slot piano palette; fixed instruments get their own base blocks. */
const PALETTE_REGIONS: RegionTable = DEFAULT_REGIONS;

/** New API first; the old `extendedRange` boolean stays as a compatibility alias. */
function resolveMode(options: GenerateOptions): InstrumentMode {
  const mode = options.instrumentMode;
  if (mode === 'native' || mode === 'extended') return mode;
  return options.extendedRange === false ? 'native' : 'extended';
}

/** The piano span, or undefined when no track uses the five-slot extension. */
function pitchRangeFor(assignments: readonly TrackAssignment[]): { low: number; high: number } | undefined {
  if (!assignments.some((assignment) => assignment.voicing.kind === 'pitch')) return undefined;
  const [low, high] = coveredRange(PALETTE_REGIONS);
  return { low, high };
}

/** Inspect the notes the chosen voicing can actually retain. */
function inspectVoicing(
  song: SongModel,
  byTrack: Readonly<Record<number, TrackAssignment>>,
  excluded: ReadonlySet<number>,
  options: GenerateOptions,
): { silent: Set<number>; resourcePackRecommended: boolean } {
  const silent = new Set(excluded);
  let resourcePackRecommended = false;
  const policy = options.outOfRange ?? 'warn';
  for (const track of song.tracks) {
    if (excluded.has(track.index)) continue;
    const voicing = byTrack[track.index]?.voicing;
    const transpose = options.transpose?.[track.index] ?? 0;
    let audible = track.notes.length > 0;
    if (voicing?.kind === 'drums') {
      audible = track.notes.some((note) => mapDrumNote(note.midi, track.name) !== null);
    } else if (voicing?.kind === 'pitch') {
      audible = false;
      for (const note of track.notes) {
        const mapped = mapPitch(note.midi, PALETTE_REGIONS, policy, transpose);
        if (mapped.dropped) continue;
        audible = true;
        if (mapped.instrument !== 'harp') resourcePackRecommended = true;
        if (resourcePackRecommended) break;
      }
    } else if (voicing?.kind === 'instrument' && policy === 'drop') {
      const instrument = voicing.instrument;
      const { offset } = chooseOctaveOffset(track.notes, instrument, transpose);
      audible = track.notes.some(
        (note) => !mapPitchToInstrument(note.midi, instrument, policy, transpose, offset).dropped,
      );
    }
    if (!audible) silent.add(track.index);
  }
  return { silent, resourcePackRecommended };
}

/** Assignment-level notices; the layout emits the same ones for the redstone backend. */
function assignmentWarnings(assignments: readonly TrackAssignment[]): LayoutWarning[] {
  const warnings: LayoutWarning[] = [];
  for (const assignment of assignments) {
    if (assignment.voicing.kind === 'drums') continue;
    if (assignment.source === 'fallback') {
      warnings.push({ code: 'INSTRUMENT_UNKNOWN', trackIndex: assignment.trackIndex });
    }
    if (assignment.substituted && assignment.native !== 'drums' && assignment.voicing.kind === 'instrument') {
      warnings.push({
        code: 'INSTRUMENT_SUBSTITUTED',
        trackIndex: assignment.trackIndex,
        native: assignment.native,
        effective: assignment.voicing.instrument,
      });
    }
  }
  return warnings;
}

/** Per-track summary for the result page and the assignment table. */
function summarizeAssignments(
  song: SongModel,
  assignments: readonly TrackAssignment[],
  transpose: Record<number, number> | undefined,
): TrackInstrumentInfo[] {
  return assignments.map((assignment) => {
    const track = song.tracks.find((entry) => entry.index === assignment.trackIndex);
    let octaveOffset = 0;
    let outsideNotes = 0;
    if (assignment.voicing.kind === 'instrument' && track) {
      const trackTranspose = transpose?.[assignment.trackIndex] ?? 0;
      const fit = chooseOctaveOffset(track.notes, assignment.voicing.instrument, trackTranspose);
      octaveOffset = fit.offset + trackTranspose;
      outsideNotes = fit.outside;
    }
    return {
      trackIndex: assignment.trackIndex,
      native: assignment.native,
      effective:
        assignment.voicing.kind === 'pitch'
          ? 'piano'
          : assignment.voicing.kind === 'drums'
            ? 'drums'
            : assignment.voicing.instrument,
      source: assignment.source,
      substituted: assignment.substituted,
      octaveOffset,
      outsideNotes,
    };
  });
}

export interface PreparedSong {
  result: GenerateResult;
  encode?: (name?: string, author?: string, tickCount?: number) => Uint8Array<ArrayBuffer>;
  /** Worker-local editing surface. These exact regions back the deferred encoder. */
  circuit?: {
    tracks: LayoutResult['tracks'];
    regions: ReturnType<typeof toRegionData>;
    startWiringKeys?: ReadonlySet<string>;
  };
}

type Progress = (stage: GenerationStage) => void;

/** Automatic octave shifts are silent per note. Drops are the only unshifted range failures. */
function countOutsideRange(result: Pick<LayoutResult, 'rangeShift' | 'warnings'>): number {
  let count = result.rangeShift.notes;
  for (const warning of result.warnings) {
    if (warning.code === 'OUT_OF_RANGE' && warning.action === 'drop') count++;
  }
  return count;
}

function prepareCommands(
  song: SongModel,
  base: AnalyzeResult,
  options: GenerateOptions,
  start: number,
  assignments: readonly TrackAssignment[],
  smartSelection: SmartSelectionInfo | undefined,
  resourcePackRecommended: boolean,
  routeOnly: boolean,
  progress?: Progress,
): PreparedSong {
  const presets = options.speedPresets ?? DEFAULT_PRESETS;
  const baseTps = options.baseTps ?? DEFAULT_LAYOUT_CONFIG.baseTps;
  try {
    const compiled = buildCommandPlayback(song, {
      ...options,
      regions: PALETTE_REGIONS,
      assignments: voicingMap(assignments),
    });
    const region = compiled.region;
    assertLitematicVolume([region]);
    if (routeOnly) {
      return {
        result: routingResult({ base, presets, baseTps, durationSec: song.durationSec }, smartSelection),
      };
    }
    progress?.('preview');
    const name = song.name || base.file;
    assertNbtStringLength(name);
    const encode = (editedName?: string, editedAuthor?: string) =>
      serializeLitematic([region], {
        name: editedName ?? name,
        author: resolveAuthor(editedAuthor, options.author),
        description: `MusicboxMC command playback / ${compiled.info.playedNotes} notes / ${compiled.totalTicks} game ticks`,
        dataVersion: MC_1_20_4_DATA_VERSION,
        version: LITEMATIC_VERSION_1_20_4,
      });
    // Commands are vertically packed; the preview shows their top-down footprint.
    const slice = {
      trackIndex: -1,
      position: region.position,
      size: region.size,
      blocks: region.blocks
        .filter((block) => block.state.name !== 'minecraft:air')
        .map((block) => ({
          pos: { x: block.x, y: block.y, z: block.z },
          block: block.state.name,
          props: block.state.properties,
        })),
    };
    return {
      encode,
      result: {
        ...base,
        success: true,
        bytes: 0,
        playbackMode: 'command',
        resourcePackRecommended,
        commandPlayback: compiled.info,
        outOfRangeNotes: countOutsideRange(compiled),
        pitchRange: pitchRangeFor(assignments),
        stats: {
          tickCount: compiled.totalTicks,
          noteBlockCount: 0,
          commandBlockCount: compiled.commandBlockCount,
          circuitBlocks: slice.blocks.length,
          regionCount: 1,
          elapsedMs: Date.now() - start,
          outputTrackCount: 1,
          startupDelayTicks: 0,
        },
        speedTable: speedTable(song.durationSec, presets, baseTps),
        warnings: [...assignmentWarnings(assignments), ...compiled.warnings],
        // Command playback places no grouped cells, so there is nothing to point at.
        placed: [],
        rangeShift: compiled.rangeShift,
        trackInstruments: summarizeAssignments(song, assignments, options.transpose),
        ...(smartSelection ? { smartSelection } : {}),
        regions: [
          {
            name: 'region_0',
            trackIndex: -1,
            position: region.position,
            size: region.size,
            blockCount: slice.blocks.length,
          },
        ],
        preview: buildPreview([slice], true),
        audition: {
          tps: baseTps,
          notes: compiled.events.map(({ tick, instrument, pitch }) => [tick, instrument, Number(pitch)]),
        },
      },
    };
  } catch (error) {
    const result = failure({
      base,
      durationSec: song.durationSec,
      presets,
      baseTps,
      error: `命令播放生成失败：${describeCoreError(error)}`,
    });
    result.playbackMode = 'command';
    return { result };
  }
}

function layoutOptions(
  options: GenerateOptions,
  assignments: Record<number, TrackAssignment>,
  laneOrder: readonly number[] = [],
  laneGroups?: readonly (readonly number[])[],
  standTrackIndex?: number,
) {
  // Pass through only the options the user set explicitly; layout() merges the rest with defaults
  const config: Partial<LayoutConfig> = {};
  if (options.baseTps !== undefined) config.baseTps = options.baseTps;
  if (options.dMax !== undefined) config.dMax = options.dMax;
  if (options.redstoneLayout !== undefined) config.redstoneLayout = options.redstoneLayout;

  return {
    config,
    regions: PALETTE_REGIONS,
    outOfRange: options.outOfRange,
    excludeTracks: options.excludeTracks,
    transpose: options.transpose,
    blocks: options.blocks,
    mergeSameInstrument: options.mergeSameInstrument,
    forceMergeSameInstrument: options.forceMergeSameInstrument,
    assignments,
    laneOrder,
    // Centring off keeps the historical lane order, but the player still stands on the
    // lead lane: the standing row is what every hearing measurement is taken from.
    ...(standTrackIndex === undefined ? {} : { standTrackIndex }),
    ...(laneGroups && laneGroups.length > 0 ? { laneGroups } : {}),
    // Opt-in: a caller that never set the switch keeps the historical layout byte for byte.
    ...(options.laneRide === true ? { laneRide: true } : {}),
  };
}

function redstoneAudition(tracks: LayoutResult['tracks'], placed: LayoutResult['placed']): AuditionNote[] {
  const actualTicks = new Map(placed.map(({ x, zBase, actual }) => [`${x},${zBase}`, actual]));
  const rates = Array.from({ length: 25 }, (_, note) => Number(playbackPitch(note)));
  const notes: AuditionNote[] = [];
  for (const track of tracks) {
    for (const tap of track.taps) {
      const tick = actualTicks.get(`${tap.x},${track.zBase}`);
      if (tick === undefined) continue;
      for (const { instrument, note } of tap.notes) notes.push([tick, instrument, rates[note]!]);
    }
  }
  return notes.sort((a, b) => a[0] - b[0]);
}

/** Column capacity the layout will use, so planning matches what is actually built. */
function layoutDMax(options: GenerateOptions): number {
  return options.dMax ?? DEFAULT_LAYOUT_CONFIG.dMax;
}

/**
 * Propose which sparse tracks could share a lane.
 *
 * Planning works on trigger times, so note times are converted with the same tempo the
 * layout uses; a different grid would juggle a different set of columns than the one that
 * gets built. The result is a proposal only - folding notes onto a host can deepen its
 * chord rows, so the caller still has to lay it out and measure.
 */
function trackTicks(song: SongModel, baseTps: number): Map<number, number[]> {
  // Trigger times are the unit both planners reason in, and both run in the same pass;
  // converting once keeps the two views of a lane on one grid.
  const map = new Map<number, number[]>();
  for (const track of song.tracks) {
    map.set(
      track.index,
      track.notes.map((note) => secondsToTick(note.timeSec, baseTps)),
    );
  }
  return map;
}

function shareLanesFor(
  options: GenerateOptions,
  ticks: ReadonlyMap<number, number[]>,
  excluded: ReadonlySet<number>,
  leadIndex: number | null,
  order: readonly number[],
): LaneSharePlan | null {
  // Opt-in only: a caller that never heard of lane sharing keeps its old layout exactly.
  if (options.laneSharing !== true) return null;
  const tracks: ShareTrack[] = [];
  for (const [index, perTrack] of ticks) {
    if (excluded.has(index)) continue;
    tracks.push({ index, ticks: perTrack });
  }
  const plan = planLaneSharing(tracks, {
    dMax: layoutDMax(options),
    leadIndex,
    order,
    ...(options.laneShareSparseBelow === undefined ? {} : { sparseBelow: options.laneShareSparseBelow }),
  });
  return plan.groups.length > 0 ? plan : null;
}

/**
 * Propose which sparse *lanes* could share a lane, once lanes have been merged.
 *
 * A merge collapses instruments before lanes exist, so the source-level plan above can no
 * longer see the result: a lane that inherited four tracks counts as dense even when the
 * line it draws is nearly empty. Planning on the lanes the merge just produced is the only
 * way to fold those without touching the merge decision itself.
 */
function laneFoldPlan(
  options: GenerateOptions,
  result: LayoutResult,
  ticks: ReadonlyMap<number, number[]>,
  leadIndex: number | null,
  order: readonly number[],
): { plan: LaneSharePlan; sources: Map<number, number[]> } | null {
  if (options.laneSharing !== true) return null;
  const lanes = result.tracks.filter((track) => track.placements.length > 0);
  if (lanes.length < 2) return null;
  const sourcesByRep = new Map<number, number[]>();
  const laneTracks: ShareTrack[] = [];
  for (const track of lanes) {
    const sources =
      track.sourceIndices.length > 0
        ? [...track.sourceIndices]
        : track.trackIndex >= 0
          ? [track.trackIndex]
          : [];
    const rep = sources[0] ?? track.trackIndex;
    if (sourcesByRep.has(rep)) continue;
    sourcesByRep.set(rep, sources);
    laneTracks.push({ index: rep, ticks: sources.flatMap((source) => ticks.get(source) ?? []) });
  }
  // The order is expressed in source tracks; point it at the lane that now carries them.
  const laneOrder: number[] = [];
  for (const source of order) {
    for (const [rep, sources] of sourcesByRep) {
      if (!sources.includes(source)) continue;
      if (!laneOrder.includes(rep)) laneOrder.push(rep);
      break;
    }
  }
  const leadRep =
    leadIndex === null
      ? null
      : ([...sourcesByRep].find(([, sources]) => sources.includes(leadIndex))?.[0] ?? null);
  const plan = planLaneSharing(laneTracks, {
    dMax: layoutDMax(options),
    leadIndex: leadRep,
    order: laneOrder,
    // Never build a new lane here: that would re-mix the instruments the merge separated.
    allowCollector: false,
    ...(options.laneShareSparseBelow === undefined ? {} : { sparseBelow: options.laneShareSparseBelow }),
  });
  return plan.groups.length > 0 ? { plan, sources: sourcesByRep } : null;
}

/**
 * Keep only the facts the interface needs to explain a shared layout.
 *
 * A lane-level plan names one track per lane, because that is what the layout addresses;
 * the interface lists source tracks, so the representative is expanded back to all of them.
 */
function laneSharingInfo(plan: LaneSharePlan, expand?: (index: number) => number[]): LaneSharingInfo {
  const sources = expand ?? ((index: number) => [index]);
  return {
    groups: plan.groups.map((group) => group.flatMap(sources)),
    borrowed: plan.borrowed.flatMap(({ guest, host }) => {
      const hostTracks = sources(host);
      return sources(guest).map((source) => ({
        guest: source,
        host,
        ...(hostTracks.length > 1 ? { hostTracks } : {}),
      }));
    }),
    collector: plan.collector.flatMap(sources),
    kept: plan.kept.flatMap(sources),
  };
}

/**
 * Signs that name the lanes, plus the spot the player should stand on.
 *
 * A pasted circuit cannot say which lane carries the lead voice, and a forced merge leaves
 * no lead lane at all, so the schematic explains itself instead of leaving the player to
 * guess from the block graph.
 */
function laneLegend(
  result: LayoutResult,
  tracks: AnalyzeResult['tracks'],
  leadTrackIndex: number | null,
  silent: ReadonlySet<number>,
  minX: number,
): { annotation: LaneAnnotation; info: LaneAnnotationInfo } | null {
  const velocity = new Map(tracks.map((track) => [track.index, track.meanVelocity]));
  let topY = result.min.y;
  let noteXSum = 0;
  let noteCount = 0;
  const lanes = result.tracks
    .filter((track) => track.placements.length > 0)
    .map((track) => {
      let zMin = Number.POSITIVE_INFINITY;
      let zMax = Number.NEGATIVE_INFINITY;
      for (const placement of track.placements) {
        zMin = Math.min(zMin, placement.pos.z);
        zMax = Math.max(zMax, placement.pos.z);
        topY = Math.max(topY, placement.pos.y);
        if (placement.block === 'minecraft:note_block') {
          noteXSum += placement.pos.x;
          noteCount++;
        }
      }
      return {
        sourceTracks: (track.sourceIndices.length > 0 ? track.sourceIndices : [track.trackIndex]).filter(
          (index) => !silent.has(index),
        ),
        zBase: track.zBase,
        zMin,
        zMax,
      };
    });
  if (lanes.length === 0) return null;
  const leadLane =
    leadTrackIndex !== null ? lanes.findIndex((lane) => lane.sourceTracks.includes(leadTrackIndex)) : -1;
  // A redstone song is walked, not stood still in: the player starts at the first note and
  // keeps moving east, so naming the first column put "stand here" thousands of blocks
  // away from most of the music. The mean note column is the honest answer, and it is
  // fine for it to be approximate - the player is walking anyway.
  const playerX = noteCount === 0 ? result.min.x : Math.round(noteXSum / noteCount);

  const annotation = planLaneAnnotation({
    lanes,
    leadLane: leadLane >= 0 ? leadLane : null,
    minX,
    playerX,
    // The routing decision and the sign must name the same row, so both read the layout.
    playerZ: result.playerZ,
    spreadZ: result.hearingRadius,
    // Stand the posts on the top of the circuit so nothing is buried under wire.
    y: topY,
    label: (sourceTracks) =>
      sourceTracks.length <= 3
        ? `轨 ${sourceTracks.map((index) => index + 1).join('+')}`
        : `共 ${sourceTracks.length} 轨`,
    strength: (sourceTracks) => {
      let best = 0;
      for (const index of sourceTracks) best = Math.max(best, velocity.get(index) ?? 0);
      return best > 0 ? `力度 ${Math.round(best * 100)}%` : null;
    },
  });
  if (!annotation) return null;
  return {
    annotation,
    info: {
      signs: annotation.signs.map((sign) => ({
        role: sign.role,
        sourceTracks: sign.sourceTracks,
        z: sign.z,
        lines: sign.lines,
      })),
      player: annotation.player,
      singleLane: annotation.singleLane,
      spreadZ: annotation.spreadZ,
    },
  };
}

/**
 * Which lanes borrow their first power instead of building a head, for the interface.
 *
 * Only the three facts a user can act on are kept: which row borrows, which row it reads,
 * and where the crossing sits. Everything else about the ride is layout bookkeeping.
 */
function laneRideInfo(result: LayoutResult): LaneRideInfo | undefined {
  const lanes: LaneRideInfo['lanes'] = [];
  for (const track of result.tracks) {
    const ride = track.ride;
    if (ride) lanes.push({ z: track.zBase, hostZ: ride.hostZ, x: ride.x, rows: ride.corridor?.length ?? 1 });
  }
  return lanes.length > 0 ? { count: lanes.length, lanes } : undefined;
}

interface FailureContext {
  base: AnalyzeResult;
  /** Song duration, used to compute the speed table */
  durationSec: number;
  error: string;
  presets: number[];
  baseTps: number;
}

function failure(ctx: FailureContext): GenerateResult {
  return {
    ...ctx.base,
    success: false,
    error: ctx.error,
    bytes: 0,
    outOfRangeNotes: 0,
    stats: {
      tickCount: 0,
      noteBlockCount: 0,
      circuitBlocks: 0,
      regionCount: 0,
      elapsedMs: 0,
      outputTrackCount: 0,
      startupDelayTicks: 0,
    },
    speedTable: speedTable(ctx.durationSec, ctx.presets, ctx.baseTps),
    warnings: [],
    placed: [],
    rangeShift: { notes: 0, maxSemitones: 0 },
    trackInstruments: [],
    regions: [],
    preview: EMPTY_PREVIEW,
  };
}

function routingResult(
  context: Omit<FailureContext, 'error'>,
  smartSelection: SmartSelectionInfo | undefined,
): GenerateResult {
  const { error: _error, ...result } = failure({ ...context, error: '' });
  return { ...result, success: true, smartSelection };
}

interface PlanContext {
  song: SongModel;
  options: GenerateOptions;
  byTrack: Record<number, TrackAssignment>;
  excluded: ReadonlySet<number>;
  silent: ReadonlySet<number>;
  baseTps: number;
  lanePlan: ReturnType<typeof buildLaneOrder>;
  /** Apply the lead-centred lane order; false keeps the historical order and Z origin. */
  centerLead: boolean;
  category: SongCategory;
  smartEnabled: boolean;
  instrumentMode: InstrumentMode;
  resourcePackRecommended: boolean;
}

interface PlannedLayout {
  result: ReturnType<typeof layout>;
  mergeMode: MergeMode;
  smartSelection?: SmartSelectionInfo;
  laneSharing?: LaneSharingInfo;
  shareOutcome: ShareOutcome;
  candidates: Array<{ mode: MergeMode; radiusZ: number }>;
}

/**
 * Run the layout candidates and pick the one to keep.
 *
 * Both the generator and the configuration-step readout go through this function, so the
 * numbers the interface reports cannot drift from the file it would write.
 */
function planLayout(ctx: PlanContext): PlannedLayout {
  const { song, options, byTrack, baseTps, lanePlan, category, smartEnabled } = ctx;
  // Centring is a user setting, so every candidate is built in the order the file will use.
  const laneOrder = ctx.centerLead ? lanePlan.laneOrder : [];
  const ticks = trackTicks(song, baseTps);
  const candidates: Array<{ mode: MergeMode; layout: ReturnType<typeof layout> }> = [];
  // Without a lane order the lead lane is still the standing row, so it is passed on its own.
  const standTrack = laneOrder.length > 0 ? undefined : (lanePlan.leadTrackIndex ?? undefined);
  const build = (mode: MergeMode, laneGroups?: readonly (readonly number[])[]): ReturnType<typeof layout> =>
    layout(song, {
      ...layoutOptions(options, byTrack, laneOrder, laneGroups, standTrack),
      mergeSameInstrument: mode === 'same',
      forceMergeSameInstrument: mode === 'force',
    });
  const runLayout = (
    mode: MergeMode,
    laneGroups?: readonly (readonly number[])[],
  ): ReturnType<typeof layout> => {
    const value = build(mode, laneGroups);
    candidates.push({ mode, layout: value });
    return value;
  };
  let shareOutcome: ShareOutcome = 'disabled';
  let shareRejected = false;

  /**
   * Fold sparse tracks onto existing lanes, if that actually saves a lane.
   *
   * Runs whenever the switch is on: the saving is a lane, and a lane that plays four notes
   * is worth removing even when the song already fits the hearing radius.
   */
  const attemptShare = (
    off: ReturnType<typeof layout>,
  ): { value: ReturnType<typeof layout>; plan: LaneSharePlan } | null => {
    if (options.laneSharing !== true) return null;
    const plan = shareLanesFor(options, ticks, ctx.silent, lanePlan.leadTrackIndex, lanePlan.laneOrder);
    if (plan === null) {
      shareOutcome = 'no-plan';
      return null;
    }
    const value = runLayout('share', plan.groups);
    // Fewer lanes is the saving. The radius only has a veto when folding pushes the song
    // out of the hearing radius: staying inside it is what the player can actually hear,
    // so a fold that spreads the lanes a little but removes one is still worth taking.
    const budget = Math.max(off.hearingRadius, SMART_RADIUS.audible);
    if (value.tracks.length < off.tracks.length && value.hearingRadius <= budget) {
      return { value, plan };
    }
    shareRejected = true;
    shareOutcome = 'not-narrower';
    return null;
  };

  let laneFoldOutcome: 'applied' | 'no-sparse' | 'not-narrower' | 'failed' | null = null;

  /**
   * Fold sparse lanes onto their neighbours after a merge produced them.
   *
   * A merge already decided how instruments collapse; this only removes lanes that the
   * merge left nearly empty. The result is measured, because folding deepens the host's
   * chord rows and can make the layout wider instead of narrower.
   */
  const attemptLaneFold = (
    merged: ReturnType<typeof layout>,
  ): { value: ReturnType<typeof layout>; plan: LaneSharePlan; sources: Map<number, number[]> } | null => {
    if (options.laneSharing !== true) return null;
    const folded = laneFoldPlan(options, merged, ticks, lanePlan.leadTrackIndex, lanePlan.laneOrder);
    if (folded === null) {
      laneFoldOutcome = 'no-sparse';
      return null;
    }
    let value: ReturnType<typeof layout>;
    try {
      value = build('same', folded.plan.groups);
    } catch (error) {
      // A geometric refusal only means these lanes cannot share; anything else is a bug.
      if (!(error instanceof CoreError)) throw error;
      laneFoldOutcome = 'failed';
      return null;
    }
    const budget = Math.max(merged.hearingRadius, SMART_RADIUS.audible);
    if (value.tracks.length < merged.tracks.length && value.hearingRadius <= budget) {
      laneFoldOutcome = 'applied';
      return { value, plan: folded.plan, sources: folded.sources };
    }
    laneFoldOutcome = 'not-narrower';
    return null;
  };

  let result;
  let mergeMode: MergeMode;
  let smartSelection: SmartSelectionInfo | undefined;
  let laneSharing: LaneSharingInfo | undefined;

  if (!smartEnabled) {
    mergeMode = options.forceMergeSameInstrument ? 'force' : options.mergeSameInstrument ? 'same' : 'off';
    result = runLayout(mergeMode);
    // The sharing switch is a visible setting, so it applies without smart routing too.
    // Merging already collapses lanes, so sharing only runs on the unmerged path.
    if (mergeMode === 'off') {
      try {
        const shared = attemptShare(result);
        if (shared !== null) {
          result = shared.value;
          mergeMode = 'share';
          laneSharing = laneSharingInfo(shared.plan);
        }
      } catch (error) {
        // A geometric refusal only means sharing is not available here; anything else is
        // a bug and must surface instead of quietly falling back.
        if (!(error instanceof CoreError)) throw error;
        shareOutcome = 'failed';
        result.warnings.push({ code: 'SMART_MERGE_FAILED', mode: 'share', fallback: 'off' });
      }
    } else if (mergeMode === 'same') {
      // Sharing runs after the merge, on the lanes the merge produced: a merged lane can
      // still be nearly empty while its track count makes the source-level plan skip it.
      const folded = attemptLaneFold(result);
      if (folded !== null) {
        result = folded.value;
        // The candidate list is the map of what was tried: it must show the width that won.
        candidates[candidates.length - 1] = { mode: mergeMode, layout: result };
        laneSharing = laneSharingInfo(folded.plan, (index) => folded.sources.get(index) ?? [index]);
      }
    } else {
      // Nothing to borrow from: the forced merge already collapsed every lane into one.
      shareOutcome = 'merged';
    }
    // A manual layout still has to say when it misses the hearing radius: the interface
    // reads the width from this warning, so a 49-cell song used to build silently.
    if (result.hearingRadius > SMART_RADIUS.audible) {
      result.warnings.push({
        code: 'SMART_HEARING_UNREACHED',
        radiusZ: result.hearingRadius,
        limit: SMART_RADIUS.audible,
        attempted: false,
      });
    }
  } else {
    const off = runLayout('off');

    let shared: { value: ReturnType<typeof layout>; plan: LaneSharePlan } | null = null;
    let same: ReturnType<typeof layout> | null = null;
    let foldedSame: { plan: LaneSharePlan; sources: Map<number, number[]> } | null = null;
    let force: ReturnType<typeof layout> | null = null;
    const failed: Array<'share' | 'same' | 'force'> = [];
    // Sharing is tried before any merge: it keeps every instrument and only spends
    // columns on a lane that already exists.
    try {
      shared = attemptShare(off);
    } catch (error) {
      if (!(error instanceof CoreError)) throw error;
      failed.push('share');
      shareOutcome = 'failed';
    }
    // Once sharing brings the layout back inside the radius there is nothing left to fix,
    // so the merge candidates are not measured at all.
    const shareFits = shared !== null && shared.value.hearingRadius <= SMART_RADIUS.audible;
    if (!shareFits && category === 'multi-instrument' && off.hearingRadius >= SMART_RADIUS.compact) {
      try {
        same = runLayout('same');
      } catch (error) {
        // Only a geometric refusal is a routing outcome; anything else is a bug and
        // must not be turned into "the merge did not fit".
        if (!(error instanceof CoreError)) throw error;
        failed.push('same');
        same = null;
      }
      if (same !== null) {
        // The merge is the user's choice; folding only removes lanes it left nearly empty.
        const folded = attemptLaneFold(same);
        if (folded !== null) {
          same = folded.value;
          foldedSame = folded;
          // One merge, one width: keep the narrower of the two under the same label.
          candidates[candidates.length - 1] = { mode: 'same', layout: same };
        }
      }
      if (off.hearingRadius > SMART_RADIUS.audible && (!same || same.hearingRadius > SMART_RADIUS.audible)) {
        try {
          force = runLayout('force');
        } catch (error) {
          // The forced graph can refuse geometrically unsafe output; that is reported
          // below. A non-geometric failure is a bug and is rethrown.
          if (!(error instanceof CoreError)) throw error;
          failed.push('force');
        }
      }
    }
    const choice = decideMerge(category, {
      off: off.hearingRadius,
      ...(shared ? { share: shared.value.hearingRadius } : {}),
      ...(same ? { same: same.hearingRadius } : {}),
      ...(force ? { force: force.hearingRadius } : {}),
    });
    const measured: Record<MergeMode, ReturnType<typeof layout> | null> = {
      off,
      share: shared?.value ?? null,
      same,
      force,
    };
    result = measured[choice.mode] ?? off;
    // Report the layout that is actually in the file, not the one that was requested: a
    // candidate that threw leaves the fallback in place, and a summary that names an
    // unapplied merge is worse than no summary.
    mergeMode =
      result === shared?.value ? 'share' : result === same ? 'same' : result === force ? 'force' : 'off';
    const shareUsed = mergeMode === 'share' ? shared : null;
    // A lane fold rides on top of a merge, so it is only the kept layout when that merge won.
    const foldUsed = mergeMode === 'same' ? foldedSame : null;
    if (result.hearingRadius > SMART_RADIUS.audible) {
      result.warnings.push({
        code: 'SMART_HEARING_UNREACHED',
        radiusZ: result.hearingRadius,
        limit: SMART_RADIUS.audible,
        // A candidate that threw is still an attempt; only a category that never tries
        // to merge should read as "no merge was attempted".
        attempted: category === 'multi-instrument' && (candidates.length > 1 || failed.length > 0),
      });
    }
    for (const mode of failed) {
      result.warnings.push({ code: 'SMART_MERGE_FAILED', mode, fallback: mergeMode });
    }
    smartSelection = {
      category,
      instrumentMode: ctx.instrumentMode,
      mergeMode,
      radiusZ: result.hearingRadius,
      compactRadius: SMART_RADIUS.compact,
      audibleRadius: SMART_RADIUS.audible,
      resourcePackRecommended: ctx.resourcePackRecommended,
      leadTrackIndex: lanePlan.leadTrackIndex,
      leadBasis: lanePlan.leadBasis,
      candidates: candidates.map((candidate) => ({
        mode: candidate.mode,
        radiusZ: candidate.layout.hearingRadius,
      })),
      ...(shareUsed ? { laneSharing: laneSharingInfo(shareUsed.plan) } : {}),
      ...(foldUsed
        ? { laneSharing: laneSharingInfo(foldUsed.plan, (index) => foldUsed.sources.get(index) ?? [index]) }
        : {}),
    };
    // The check step explains the borrows even when the smart summary is absent, so the
    // plan is reported on its own field as well.
    laneSharing = shareUsed
      ? laneSharingInfo(shareUsed.plan)
      : foldUsed
        ? laneSharingInfo(foldUsed.plan, (index) => foldUsed.sources.get(index) ?? [index])
        : undefined;
  }

  // A share candidate that lost to a narrower merge is not a failure, it simply did not win.
  if (mergeMode === 'share') shareOutcome = 'applied';
  else if (mergeMode === 'force') shareOutcome = 'merged';
  else if (mergeMode === 'same') {
    // "Merged into one lane" was the wrong story here: the merge kept several lanes, and
    // the fold either ran out of sparse lanes or was not on.
    shareOutcome = laneFoldOutcome ?? (options.laneSharing === true ? 'no-sparse' : 'disabled');
  } else if (shareRejected) shareOutcome = 'not-narrower';
  else if (candidates.some((candidate) => candidate.mode === 'share')) shareOutcome = 'outranked';

  return {
    result,
    mergeMode,
    smartSelection,
    laneSharing,
    shareOutcome,
    candidates: candidates.map((candidate) => ({
      mode: candidate.mode,
      radiusZ: candidate.layout.hearingRadius,
    })),
  };
}

function prepareSongContext(source: SongModel, path: string, file: string, options: GenerateOptions) {
  const baseTps = options.baseTps ?? DEFAULT_LAYOUT_CONFIG.baseTps;
  const base = summarizeSong(source, path, file, baseTps);
  const excluded = new Set(options.excludeTracks ?? []);
  const semitones = options.transposeSemitones ?? 0;
  // Apply the same pitched input to all backends. GM drum keys name instruments,
  // while source metadata and the smart instrument choice still describe the import.
  const song =
    semitones === 0
      ? source
      : {
          ...source,
          tracks: source.tracks.map((track) =>
            track.channel === 9 || excluded.has(track.index)
              ? track
              : { ...track, notes: track.notes.map((note) => ({ ...note, midi: note.midi + semitones })) },
          ),
        };
  const activeTrackIndices = new Set(
    base.tracks
      .filter((track) => !excluded.has(track.index) && track.noteCount > 0)
      .map((track) => track.index),
  );
  const nativeAssignments = assignTracks(song, 'native');
  const category: SongCategory = classifySong(nativeAssignments, activeTrackIndices);
  const smartEnabled = options.smartSelection === true;
  const smartMode =
    (options.autoInstrument ?? smartEnabled)
      ? smartModeFor(category, midiBounds(base.tracks, activeTrackIndices, options.transpose))
      : null;
  const instrumentMode = smartMode ?? resolveMode(options);
  const assignments = assignTracks(song, instrumentMode);
  for (const assignment of assignments) {
    const instrument = options.instrumentOverrides?.[assignment.trackIndex];
    if (!instrument) continue;
    assignment.voicing = instrument === 'piano' ? { kind: 'pitch' } : { kind: 'instrument', instrument };
    assignment.substituted = false;
  }
  // Excluded tracks must disappear from every derived view, not just from the notes:
  // warnings, the assignment table and the piano span all follow this filtered list.
  const activeAssignments = assignments.filter((assignment) => !excluded.has(assignment.trackIndex));
  const byTrack: Record<number, TrackAssignment> = {};
  for (const assignment of activeAssignments) byTrack[assignment.trackIndex] = assignment;
  const centerLead = options.centerLead !== false;
  // Every song has a lead track: the player stands on its line, and the lanes are laid out
  // by how loud each one is. A layout without a lead would leave the player standing at a
  // Z that belongs to no lane, so this is no longer conditional on smart routing.
  const { silent, resourcePackRecommended } = inspectVoicing(song, byTrack, excluded, options);
  const lanePlan = buildLaneOrder(base.tracks, silent, options.leadTrackIndex);

  return {
    song,
    options,
    base,
    baseTps,
    excluded,
    activeAssignments,
    lanePlan,
    byTrack,
    silent,
    centerLead,
    category,
    smartEnabled,
    instrumentMode,
    resourcePackRecommended,
  };
}

// Measurement, preview, audition and serialization all use this same start geometry.
function redstoneRegions(result: LayoutResult, context: ReturnType<typeof prepareSongContext>) {
  const { options, base, lanePlan, silent } = context;
  const slices = sliceRegions(result);
  const heads = independentHeads(result, DEFAULT_LAYOUT_CONFIG.circuitY);
  const start = options.autoWire === false ? null : planStartWiring(heads, result.min.x);
  if (start) slices.push(start.slice);
  const legend =
    options.annotateLanes === false
      ? null
      : laneLegend(
          result,
          base.tracks,
          lanePlan.leadTrackIndex,
          silent,
          start?.slice.position.x ?? result.min.x,
        );
  const decoration = legend ? annotationSlice(legend.annotation) : null;
  if (decoration) slices.push(decoration);
  assertLitematicVolume(slices);
  const delay = start?.info.delayTicks ?? 0;
  return {
    slices,
    legend,
    startInputs: start ? [start.info.button] : heads.map(inputOf),
    startWiring: start?.info,
    wiringBlocks: start?.slice.blocks.length ?? 0,
    delay,
    totalTicks: result.totalTicks + delay,
  };
}

/** Prepare diagnostics and a deferred encoder for one source and option snapshot. */
export function prepareSong(
  source: SongModel,
  path: string,
  file: string,
  rawOptions: GenerateOptions = {},
  routeOnly = false,
  progress?: Progress,
  editable = false,
): PreparedSong {
  const options = sanitizeGenerateOptions(rawOptions);
  const start = Date.now();
  const presets = options.speedPresets ?? DEFAULT_PRESETS;
  const baseTps = options.baseTps ?? DEFAULT_LAYOUT_CONFIG.baseTps;

  const context = prepareSongContext(source, path, file, options);
  const {
    song,
    base,
    excluded,
    activeAssignments,
    lanePlan,
    silent,
    category,
    smartEnabled,
    instrumentMode,
    resourcePackRecommended,
  } = context;
  progress?.('layout');

  if (options.commandPlayback) {
    const commandSmart: SmartSelectionInfo | undefined = smartEnabled
      ? {
          category,
          instrumentMode,
          mergeMode: 'off',
          radiusZ: 0,
          compactRadius: SMART_RADIUS.compact,
          audibleRadius: SMART_RADIUS.audible,
          resourcePackRecommended,
          leadTrackIndex: lanePlan.leadTrackIndex,
          leadBasis: lanePlan.leadBasis,
          candidates: [],
        }
      : undefined;
    return prepareCommands(
      song,
      base,
      options,
      start,
      activeAssignments,
      commandSmart,
      resourcePackRecommended,
      routeOnly,
      progress,
    );
  }

  const included = song.tracks.filter((t) => t.notes.length > 0 && !excluded.has(t.index));
  if (included.length === 0) {
    return {
      result: failure({
        base,
        durationSec: song.durationSec,
        error: '没有可生成的音轨（全部为空或被排除）',
        presets,
        baseTps,
      }),
    };
  }

  let planned: PlannedLayout;
  try {
    planned = planLayout(context);
  } catch (e) {
    return {
      result: failure({
        base,
        durationSec: song.durationSec,
        error: `电路布局失败：${describeCoreError(e)}`,
        presets,
        baseTps,
      }),
    };
  }
  const { result, smartSelection, laneSharing } = planned;
  const metadata = { base, durationSec: song.durationSec, presets, baseTps };
  if (!result.tracks.some((track) => track.placements.length > 0)) {
    const f = failure({
      base,
      durationSec: song.durationSec,
      error: '没有可生成的音符（可能全部被音域策略丢弃）',
      presets,
      baseTps,
    });
    f.warnings = result.warnings;
    f.outOfRangeNotes = countOutsideRange(result);
    return { result: f };
  }
  if (routeOnly) return { result: routingResult(metadata, smartSelection) };

  try {
    progress?.('preview');
    const ride = laneRideInfo(result);
    const { slices, legend, startInputs, startWiring, wiringBlocks, delay, totalTicks } = redstoneRegions(
      result,
      context,
    );
    // Keep the source tick intact for warning locations. Only the actual onsets move.
    const placed =
      delay === 0 ? result.placed : result.placed.map((p) => ({ ...p, actual: p.actual + delay }));
    const name = song.name || base.file;
    assertNbtStringLength(name);
    const startWiringKeys = editable
      ? new Set(
          slices
            .filter((s) => s.trackIndex === -3)
            .flatMap((s) =>
              s.blocks
                .filter((b) => b.block === 'minecraft:repeater')
                .map((b) => `${s.position.x + b.pos.x},${s.position.y + b.pos.y},${s.position.z + b.pos.z}`),
            ),
        )
      : undefined;
    const circuit = editable
      ? { tracks: result.tracks, regions: toRegionData(slices), startWiringKeys }
      : undefined;
    const encode = (editedName?: string, editedAuthor?: string, editedTicks?: number) =>
      serializeLitematic(circuit?.regions ?? toRegionData(slices), {
        name: editedName ?? name,
        author: resolveAuthor(editedAuthor, options.author),
        description: `MusicboxMC — ${result.tracks.length} 轨 / ${editedTicks ?? totalTicks} ticks`,
        dataVersion: MC_1_20_4_DATA_VERSION,
        version: LITEMATIC_VERSION_1_20_4,
      });

    const outOfRangeNotes = countOutsideRange(result);
    const noteBlockCount = result.tracks.reduce(
      (s, t) => s + t.placements.filter((p) => p.block === 'minecraft:note_block').length,
      0,
    );

    return {
      result: {
        ...base,
        success: true,
        playbackMode: 'redstone',
        resourcePackRecommended,
        startInputs,
        ...(startWiring ? { startWiring } : {}),
        mergedAllTracks:
          result.tracks.length === 1 &&
          song.tracks.some((track) => !silent.has(track.index) && track.index !== lanePlan.leadTrackIndex),
        bytes: 0,
        outOfRangeNotes,
        pitchRange: pitchRangeFor(activeAssignments),
        stats: {
          tickCount: totalTicks,
          noteBlockCount,
          circuitBlocks: result.tracks.reduce((s, t) => s + t.placements.length, wiringBlocks),
          regionCount: slices.length,
          elapsedMs: Date.now() - start,
          outputTrackCount: result.tracks.length,
          startupDelayTicks: (result.startupDelayTicks ?? 0) + delay,
        },
        speedTable: speedTable(song.durationSec, presets, baseTps),
        warnings: result.warnings,
        placed,
        rangeShift: result.rangeShift,
        trackInstruments: result.trackInstruments,
        ...(smartSelection ? { smartSelection } : {}),
        ...(laneSharing ? { laneSharing } : {}),
        ...(legend ? { laneAnnotation: legend.info } : {}),
        ...(ride ? { laneRide: ride } : {}),
        regions: slices.map((s, i) => ({
          name: `region_${i}`,
          trackIndex: s.trackIndex,
          position: s.position,
          size: s.size,
          blockCount: s.blocks.length,
        })),
        preview: buildPreview(slices, false, editable),
        ...(editable ? {} : { audition: { tps: baseTps, notes: redstoneAudition(result.tracks, placed) } }),
        previewLanes: result.tracks.flatMap((track) => {
          const first = track.taps[0]?.notes[0];
          return first
            ? [
                {
                  trackIndex: track.trackIndex,
                  sourceIndices: track.sourceIndices,
                  x: first.notePos.x,
                  z: track.zBase,
                },
              ]
            : [];
        }),
      },
      encode,
      circuit,
    };
  } catch (error) {
    const f = failure({ ...metadata, error: '准备投影失败：' + describeCoreError(error) });
    f.warnings = result.warnings;
    f.outOfRangeNotes = countOutsideRange(result);
    return { result: f };
  }
}

/**
 * Measure one layout without building the schematic.
 *
 * The configuration step shows X/Y/Z and how many Minecraft tracks the result needs.
 * That is `layout()` plus `sliceRegions()` - not the litematic bytes - so this stays cheap
 * enough to run whenever an option changes.
 */
export function measureSong(
  source: SongModel,
  path: string,
  file: string,
  rawOptions: GenerateOptions = {},
): LayoutMeasure {
  const started = Date.now();
  const options = sanitizeGenerateOptions(rawOptions);
  const context = prepareSongContext(source, path, file, options);
  const sourceTrackCount = context.song.tracks.filter((track) => !context.silent.has(track.index)).length;
  if (options.commandPlayback) {
    const { region, totalTicks, warnings } = buildCommandPlayback(context.song, {
      ...options,
      regions: PALETTE_REGIONS,
      assignments: voicingMap(context.activeAssignments),
    });
    assertLitematicVolume([region]);
    return {
      size: region.size,
      min: region.position,
      playerZ: 0,
      hearingRadius: 0,
      trackCount: 1,
      sourceTrackCount,
      regionCount: 1,
      noteBlockCount: 0,
      blockCount: region.blocks.filter((block) => block.state.name !== 'minecraft:air').length,
      totalTicks,
      mergeMode: 'off',
      sharedLanes: 0,
      shareOutcome: 'disabled',
      candidates: [],
      annotatedSigns: 0,
      annotatedExtraX: 0,
      riddenLanes: 0,
      elapsedMs: Date.now() - started,
      warnings: warnings.length + assignmentWarnings(context.activeAssignments).length,
    };
  }
  if (sourceTrackCount === 0) throw new Error('没有可生成的音符（可能全部被排除或音域策略丢弃）');
  const planned = planLayout(context);
  const result = planned.result;
  const { slices, legend, totalTicks } = redstoneRegions(result, context);
  const placements = result.tracks.flatMap((track) => track.placements);
  const min = { ...result.min };
  const size = { ...result.size };
  for (const slice of slices) {
    for (const axis of ['x', 'y', 'z'] as const) {
      const far = Math.max(min[axis] + size[axis], slice.position[axis] + slice.size[axis]);
      min[axis] = Math.min(min[axis], slice.position[axis]);
      size[axis] = far - min[axis];
    }
  }
  const annotatedSigns = legend?.info.signs.length ?? 0;
  return {
    size,
    min,
    playerZ: result.playerZ,
    hearingRadius: result.hearingRadius,
    trackCount: result.tracks.length,
    sourceTrackCount,
    // Both the start wiring and sign wall have their own optional region.
    regionCount: slices.length,
    noteBlockCount: placements.filter((placement) => placement.block === 'minecraft:note_block').length,
    blockCount: slices.reduce((sum, slice) => sum + slice.blocks.length, 0),
    totalTicks,
    mergeMode: planned.mergeMode,
    sharedLanes: planned.laneSharing?.groups.length ?? 0,
    shareOutcome: planned.shareOutcome,
    candidates: planned.candidates,
    annotatedSigns,
    annotatedExtraX: annotatedSigns > 0 ? SIGN_COLUMN_GAP : 0,
    riddenLanes: result.tracks.filter((track) => track.ride !== undefined).length,
    elapsedMs: Date.now() - started,
    warnings: result.warnings.length,
  };
}
