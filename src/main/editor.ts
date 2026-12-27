import { type ScoreNote, songFromScore, checkPlacedScore, MAX_SCORE_NOTES } from '../core/editor/score';
import {
  applyRepeaterStates,
  classifyRepeaters,
  repeaterKey,
  validateRepeaterEdits,
  type CustomRepeaterHint,
  type RepeaterEdit,
  type RepeaterInfo,
} from '../core/editor/repeaters';
import { mergeCustomWires, starterBasePlacements, type CustomWire } from '../core/editor/customWire';
import type { SongModel } from '../core/midi/types';
import { INSTRUMENTS, type NoteBlockInstrument } from '../core/palette/instruments';
import type { BlockState } from '../core/palette/noteBlock';
import {
  assertLitematicVolume,
  LITEMATIC_VERSION_1_20_4,
  MC_1_20_4_DATA_VERSION,
  serializeLitematic,
  type RegionData,
} from '../core/litematic/serialize';
import { assertNbtStringLength } from '../core/nbt/modifiedUtf8';
import { DEFAULT_LAYOUT_CONFIG } from '../core/layout/index';
import type { LayoutResult, TrackSkeleton, Vec3 } from '../core/layout/types';
import { EMPTY_PREVIEW } from './preview';
import { prepareSong, type PreparedSong } from './pipeline';
import { summarizeSong } from './summary';
import type { GenerateOptions, GenerateResult } from './types';

export interface CircuitNote {
  uid?: number;
  x: number;
  y: number;
  z: number;
  key: NoteBlockInstrument;
  n: number;
  t: number;
  /** Musical tick before start delay and before manual repeater edits. */
  baseTick?: number;
  lane: number;
  root: number;
}
export type VoiceEdit = readonly [index: number, key: NoteBlockInstrument, value: number];
export type CellPalette = [type: string, props?: Record<string, string>][];
export type Lane = [
  z: number,
  index: number,
  tapX?: number,
  hostZ?: number,
  lineId?: number,
  startX?: number,
  laneDelay?: number,
  laneName?: string,
];
export type LinePoint = [x: number, z: number, tick: number, lane: number];
export type StudioInput =
  | { song: SongModel; repeaters?: readonly RepeaterEdit[]; customWires?: readonly CustomWire[] }
  | {
      score: readonly ScoreNote[];
      laneNames?: readonly string[];
      bpm?: number;
      repeaters?: readonly RepeaterEdit[];
      customWires?: readonly CustomWire[];
    };

function boundsOfRegions(regions: readonly RegionData[]) {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const r of regions) {
    minX = Math.min(minX, r.position.x);
    minY = Math.min(minY, r.position.y);
    minZ = Math.min(minZ, r.position.z);
    maxX = Math.max(maxX, r.position.x + r.size.x);
    maxY = Math.max(maxY, r.position.y + r.size.y);
    maxZ = Math.max(maxZ, r.position.z + r.size.z);
  }
  if (!Number.isFinite(minX)) {
    return { origin: { x: 0, z: 0 }, size: { x: 1, y: 2, z: 1 } };
  }
  return {
    origin: { x: minX, z: minZ },
    size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
  };
}

function indexCircuit(
  tracks: readonly TrackSkeleton[],
  regions: readonly RegionData[],
  placedEntries: LayoutResult['placed'],
  delay: number,
  button: Vec3 | undefined,
  startWiringKeys: ReadonlySet<string>,
  baseScore: readonly ScoreNote[] | undefined,
  customLaneNotes: readonly ScoreNote[] | undefined,
  laneExtras: Map<number, { line: number; startX: number; laneDelayTicks: number; name: string }>,
  repeaterHints: ReadonlyMap<string, CustomRepeaterHint> | undefined,
  initialRepeaters: readonly RepeaterEdit[] | undefined,
  initialMaxTick: number,
  customWires: readonly CustomWire[] | undefined,
) {
  const ticks = new Map(placedEntries.map((p) => [`${p.x},${p.zBase}`, p.actual]));
  const notes: CircuitNote[] = [];
  const lanes: Lane[] = [];
  const lines: LinePoint[] = [];
  for (const track of tracks) {
    const lane = lanes.length;
    const extra = laneExtras.get(lane);
    const laneDelay = extra ? extra.laneDelayTicks : delay;
    lanes.push(
      extra
        ? [
            track.zBase,
            track.trackIndex,
            undefined,
            undefined,
            extra.line,
            extra.startX,
            laneDelay,
            extra.name,
          ]
        : [track.zBase, track.trackIndex, track.ride?.x, track.ride?.hostZ],
    );
    for (const step of track.line ?? []) {
      lines.push([step.x, track.zBase, extra ? step.rt * 2 : step.rt * 2 + delay, lane]);
    }
    for (const tap of track.taps) {
      const t = ticks.get(`${tap.x},${track.zBase}`);
      if (t === undefined) throw new Error('音符未关联触发时间');
      for (const n of tap.notes) {
        notes.push({
          ...n.notePos,
          uid: n.uid,
          key: n.instrument,
          n: n.note,
          t,
          baseTick: t - laneDelay,
          lane,
          root: tap.x,
        });
      }
    }
  }
  notes.sort((a, b) => a.t - b.t || a.z - b.z || a.x - b.x);
  if (baseScore) {
    const baseOnly = notes.filter((n) => !laneExtras.has(n.lane));
    checkPlacedScore(baseScore, baseOnly, delay);
  }
  if (customLaneNotes?.length) {
    const customOnly = notes.filter((n) => laneExtras.has(n.lane));
    // Verify every custom-lane note against its own lane's delay.
    const remaining = new Map(customLaneNotes.map((note) => [note.uid, note]));
    for (const note of customOnly) {
      const extra = laneExtras.get(note.lane)!;
      const entry = note.uid === undefined ? undefined : remaining.get(note.uid);
      if (
        !entry ||
        entry.key !== note.key ||
        entry.n !== note.n ||
        entry.tick !== note.t - extra.laneDelayTicks
      ) {
        throw new Error('自绘音轨布线会改变音符或节奏，已保留原电路');
      }
      remaining.delete(entry.uid);
    }
    if (remaining.size || customLaneNotes.length !== customOnly.length) {
      throw new Error('自绘音轨有音符无法放置，已保留原电路');
    }
  }

  const { info: repeaters, refs: repeaterRefs } = classifyRepeaters(
    tracks,
    regions,
    startWiringKeys,
    repeaterHints,
  );

  // Apply saved/initial repeater delay overrides before building the cell grid and sorting notes.
  const activeRepeaters: RepeaterEdit[] = [];
  if (initialRepeaters?.length) {
    const valid = validateRepeaterEdits(initialRepeaters, repeaters);
    applyRepeaterStates(valid, repeaters, repeaterRefs);
    for (const edit of valid) {
      const meta = repeaters[repeaterKey(edit.x, edit.y, edit.z)]!;
      const deltaTicks = (edit.delay - meta.delay) * 2;
      meta.delay = edit.delay;
      if (edit.delay !== meta.defaultDelay) activeRepeaters.push(edit);
      if (deltaTicks !== 0 && meta.lane !== undefined && meta.afterRootX !== undefined) {
        for (const n of notes) {
          if (n.lane === meta.lane && n.root >= meta.afterRootX) n.t += deltaTicks;
        }
        for (const pt of lines) {
          if (pt[3] === meta.lane && pt[0] >= meta.afterRootX) pt[2] += deltaTicks;
        }
      }
    }
    notes.sort((a, b) => a.t - b.t || a.z - b.z || a.x - b.x);
  }

  const lookup = new Map(notes.map((n, i) => [n.x + ',' + n.z, i]));
  const refs = notes.map(() => [] as BlockState[]);
  const cells = new Int32Array(regions.reduce((count, r) => count + r.blocks.length, 0) * 4);
  const palette: CellPalette = [];
  const codes = new Map<string, number>();
  let cursor = 0;
  for (const region of regions) {
    for (const b of region.blocks) {
      const x = b.x + region.position.x,
        y = b.y + region.position.y,
        z = b.z + region.position.z;
      const id = lookup.get(x + ',' + z);
      if (id !== undefined) {
        const dy = notes[id]!.y - y;
        if (dy === 0 || dy === 1) refs[id]![dy] = b.state;
      }
      const type = b.state.name.slice(10);
      const code = type + JSON.stringify(b.state.properties ?? {});
      let index = codes.get(code);
      if (index === undefined) {
        index = palette.length;
        codes.set(code, index);
        palette.push([type, b.state.properties]);
      }
      cells[cursor++] = x;
      cells[cursor++] = y;
      cells[cursor++] = z;
      cells[cursor++] = index;
    }
  }
  if (
    lookup.size !== notes.length ||
    refs.some((pair) => pair[0]?.name !== 'minecraft:note_block' || !pair[1])
  ) {
    throw new Error('无法关联音符盒和底座');
  }

  // Validate the entire batch before changing any region retained for future exports.
  function applyEdits(edits: readonly VoiceEdit[], repeaterEdits?: readonly RepeaterEdit[]) {
    for (const [id, key, n] of edits) {
      if (
        !Number.isInteger(id) ||
        !refs[id] ||
        !Object.hasOwn(INSTRUMENTS, key) ||
        !Number.isInteger(n) ||
        n < 0 ||
        n > 24
      )
        throw new Error('音符盒状态无效');
    }
    if (repeaterEdits !== undefined) validateRepeaterEdits(repeaterEdits, repeaters);
    for (const [id, key, n] of edits) {
      const noteBlock = refs[id]![0]!,
        base = refs[id]![1]!;
      const block = INSTRUMENTS[key].baseBlock;
      noteBlock.properties = { ...noteBlock.properties, instrument: key, note: String(n) };
      if (base.name !== block) {
        base.name = block;
        base.properties =
          block === 'minecraft:bone_block' || block === 'minecraft:hay_block' ? { axis: 'y' } : {};
      }
    }
    if (repeaterEdits !== undefined) applyRepeaterStates(repeaterEdits, repeaters, repeaterRefs);
  }
  const maxTick = notes.reduce((m, n) => Math.max(m, n.t), initialMaxTick);
  return {
    view: {
      cells,
      palette,
      notes,
      lanes,
      lines,
      total: cursor / 4,
      delay,
      button,
      repeaters: repeaters as Record<string, RepeaterInfo>,
      repeaterEdits: activeRepeaters,
      ...(customWires?.length ? { customWires: [...customWires] } : {}),
    },
    maxTick,
    applyEdits,
  };
}

function prepareWireOnlySketch(
  filename: string,
  options: GenerateOptions,
  bpm: number,
  customWires: readonly CustomWire[],
  customNotes: readonly ScoreNote[],
  initialRepeaters?: readonly RepeaterEdit[],
) {
  const starter = starterBasePlacements(DEFAULT_LAYOUT_CONFIG.circuitY, DEFAULT_LAYOUT_CONFIG.floorY);
  const starterRegion: RegionData = {
    position: { x: -2, y: 0, z: 0 },
    size: { x: 2, y: 2, z: 1 },
    blocks: starter.placements.map((p) => ({
      x: p.pos.x + 2,
      y: p.pos.y,
      z: p.pos.z,
      state: { name: p.block, properties: p.props ?? {} },
    })),
  };

  const merged = mergeCustomWires({
    baseRegions: [starterRegion],
    baseTracks: [],
    customWires,
    customNotes,
    layoutConfig: {
      dMax: options.dMax ?? DEFAULT_LAYOUT_CONFIG.dMax,
      redstoneLayout: options.redstoneLayout ?? DEFAULT_LAYOUT_CONFIG.redstoneLayout,
    },
    baseMaxTick: 0,
  });

  // Always include the starter default row (z = 0) if no custom lane took z = 0, so pencil can also place there.
  const laneExtras = new Map<
    number,
    { line: number; startX: number; laneDelayTicks: number; name: string }
  >();
  for (const m of merged.laneMeta) {
    laneExtras.set(m.laneIndexOffset, {
      line: m.line,
      startX: m.startX,
      laneDelayTicks: m.laneDelayTicks,
      name: m.name,
    });
  }

  const circuit = indexCircuit(
    merged.tracks,
    merged.regions,
    merged.placed,
    0,
    starter.button,
    new Set(),
    undefined,
    customNotes,
    laneExtras,
    merged.repeaterHints,
    initialRepeaters,
    merged.maxTick,
    customWires,
  );

  // Add the empty starter lane (z = 0) if no custom wire claimed z = 0 so users can still write on z = 0.
  const hasZ0 = circuit.view.lanes.some((l) => l[0] === 0);
  if (!hasZ0) {
    const usedLines = new Set(
      circuit.view.lanes.map((l) => l[4]).filter((v): v is number => v !== undefined),
    );
    let starterLine = 0;
    while (usedLines.has(starterLine)) starterLine++;
    circuit.view.lanes.unshift([0, starterLine, undefined, undefined, starterLine, 0, 0, '主线 1']);
    for (const n of circuit.view.notes) n.lane += 1;
    for (const pt of circuit.view.lines) pt[3] += 1;
    for (const r of Object.values(circuit.view.repeaters)) {
      if (r.lane !== undefined) r.lane += 1;
    }
  }

  const bounds = boundsOfRegions(merged.regions);
  const name = filename.replace(/\.midi?$/i, '') || '未命名乐谱';
  assertNbtStringLength(name);
  assertLitematicVolume(merged.regions);

  const baseBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  const syntheticSong: SongModel = {
    name,
    ppq: 480,
    baseBpm,
    durationSec: Math.max(0.5, circuit.maxTick / 20),
    timeSignature: [4, 4],
    tempos: [{ ticks: 0, timeSec: 0, bpm: baseBpm }],
    tracks: circuit.view.lanes.map((l, i) => ({
      index: l[1],
      name: l[7] || `主线 ${i + 1}`,
      channel: 0,
      program: 0,
      percussion: false,
      instrument: 'harp',
      notes: customNotes
        .filter((n) => n.line === (l[4] ?? i))
        .map((n) => ({
          fixed: { uid: n.uid, instrument: n.key, note: n.n },
          midi: 60,
          velocity: 1,
          channel: 0,
          timeSec: n.tick / 20,
          durationSec: 0.1,
        })),
    })),
  };
  const summary = summarizeSong(syntheticSong, filename, filename, 20);
  const result: GenerateResult = {
    ...summary,
    success: true,
    playbackMode: 'redstone',
    resourcePackRecommended: false,
    startInputs: [starter.button],
    startWiring: { button: starter.button, outputs: [], delayTicks: 0 },
    bytes: 0,
    outOfRangeNotes: 0,
    stats: {
      tickCount: circuit.maxTick,
      noteBlockCount: customNotes.length,
      circuitBlocks: circuit.view.total,
      regionCount: merged.regions.length,
      elapsedMs: 0,
      outputTrackCount: circuit.view.lanes.length,
      startupDelayTicks: 0,
    },
    speedTable: [],
    warnings: [],
    placed: merged.placed,
    rangeShift: { notes: 0, maxSemitones: 0 },
    trackInstruments: [],
    regions: merged.regions.map((r, i) => ({
      name: `region_${i}`,
      trackIndex: i,
      position: r.position,
      size: r.size,
      blockCount: r.blocks.length,
    })),
    preview: { ...EMPTY_PREVIEW, size: bounds.size, origin: bounds.origin },
  };

  return {
    result,
    view: circuit.view,
    encode(edits: readonly VoiceEdit[] = [], editedName?: string, repeaterEdits?: readonly RepeaterEdit[]) {
      circuit.applyEdits(edits, repeaterEdits);
      return serializeLitematic(merged.regions, {
        name: editedName ?? name,
        author: options.author ?? 'MusicboxMC',
        description: `MusicboxMC — ${circuit.view.lanes.length} 轨 / ${circuit.maxTick} ticks`,
        dataVersion: MC_1_20_4_DATA_VERSION,
        version: LITEMATIC_VERSION_1_20_4,
      });
    },
  };
}

/** One prepared scene backs the canvas, preview player and export until an edit commits. */
export function prepareEditor(input: StudioInput, filename: string, options: GenerateOptions) {
  const customWires = input.customWires?.length ? input.customWires : undefined;
  const customLineIds = new Set((customWires ?? []).filter((w) => w.lane).map((w) => w.lane!.line));

  if ('score' in input) {
    const baseScore = input.score.filter((n) => !customLineIds.has(n.line));
    const customNotes = input.score.filter((n) => customLineIds.has(n.line));
    if (baseScore.length === 0 && customWires?.length) {
      return prepareWireOnlySketch(
        filename,
        options,
        input.bpm ?? 120,
        customWires,
        customNotes,
        input.repeaters,
      );
    }
  }

  const baseScore = 'score' in input ? input.score.filter((n) => !customLineIds.has(n.line)) : undefined;
  const customNotes = 'score' in input ? input.score.filter((n) => customLineIds.has(n.line)) : [];

  const song =
    'song' in input
      ? input.song
      : songFromScore(baseScore!, filename.replace(/\.midi?$/i, ''), input.laneNames, input.bpm);
  if (song.tracks.reduce((n, t) => n + t.notes.length, 0) + customNotes.length > MAX_SCORE_NOTES)
    throw new Error('超过 10 万音，请分段导入');

  const choice: GenerateOptions =
    'song' in input
      ? options
      : {
          // Reflow physical lanes without re-running source selection, tempo or instrument inference.
          autoWire: options.autoWire,
          dMax: options.dMax,
          laneRide: options.laneRide,
          annotateLanes: options.annotateLanes,
          author: options.author,
          redstoneLayout: options.redstoneLayout,
          centerLead: false,
          leadTrackIndex: 0,
          instrumentMode: 'native',
          baseTps: 20,
          smartSelection: false,
          laneSharing: false,
        };
  const prepared: PreparedSong = prepareSong(song, filename, filename, choice, false, undefined, true);
  const { result, encode } = prepared;
  if (!result.success || !encode) throw new Error(result.error || '生成失败');

  if (!prepared.circuit) {
    const view = {
      notes: (result.audition?.notes ?? [])
        .map(([t, key, p]) => ({
          key,
          t,
          n: Math.max(0, Math.min(24, Math.round(12 + 12 * Math.log2(p)))),
        }))
        .sort((a, b) => a.t - b.t),
      cells: new Int32Array(),
      palette: [] as CellPalette,
      lanes: [] as Lane[],
      lines: [] as LinePoint[],
      total: result.stats.circuitBlocks,
      delay: 0,
      repeaters: {} as Record<string, RepeaterInfo>,
      repeaterEdits: [] as RepeaterEdit[],
    };
    return {
      result,
      view,
      encode(_edits: readonly VoiceEdit[] = [], name?: string) {
        return encode(name);
      },
    };
  }

  let allTracks = prepared.circuit.tracks;
  let allRegions = prepared.circuit.regions;
  let allPlaced = result.placed;
  let maxTick = result.stats.tickCount;
  const laneExtras = new Map<
    number,
    { line: number; startX: number; laneDelayTicks: number; name: string }
  >();
  let repeaterHints: Map<string, CustomRepeaterHint> | undefined;
  let finalEncode = encode;

  if (customWires?.length) {
    const merged = mergeCustomWires({
      baseRegions: prepared.circuit.regions,
      baseTracks: prepared.circuit.tracks,
      customWires,
      customNotes,
      layoutConfig: {
        dMax: options.dMax ?? DEFAULT_LAYOUT_CONFIG.dMax,
        redstoneLayout: options.redstoneLayout ?? DEFAULT_LAYOUT_CONFIG.redstoneLayout,
      },
      baseMaxTick: result.stats.tickCount,
    });
    const baseLaneCount = prepared.circuit.tracks.length;
    allTracks = [...prepared.circuit.tracks, ...merged.tracks];
    allRegions = merged.regions;
    allPlaced = [...result.placed, ...merged.placed];
    maxTick = merged.maxTick;
    repeaterHints = merged.repeaterHints;
    for (const m of merged.laneMeta) {
      laneExtras.set(baseLaneCount + m.laneIndexOffset, {
        line: m.line,
        startX: m.startX,
        laneDelayTicks: m.laneDelayTicks,
        name: m.name,
      });
    }
    const bounds = boundsOfRegions(allRegions);
    result.preview = { ...result.preview, size: bounds.size, origin: bounds.origin };
    result.stats.regionCount = allRegions.length;
    result.stats.outputTrackCount = allTracks.length;
    result.stats.noteBlockCount += customNotes.length;
    const baseName = song.name || filename;
    assertLitematicVolume(allRegions);
    finalEncode = (editedName?: string) =>
      serializeLitematic(allRegions, {
        name: editedName ?? baseName,
        author: options.author ?? 'MusicboxMC',
        description: `MusicboxMC — ${allTracks.length} 轨 / ${maxTick} ticks`,
        dataVersion: MC_1_20_4_DATA_VERSION,
        version: LITEMATIC_VERSION_1_20_4,
      });
  }

  const circuit = indexCircuit(
    allTracks,
    allRegions,
    allPlaced,
    result.startWiring?.delayTicks ?? 0,
    result.startWiring?.button,
    prepared.circuit.startWiringKeys ?? new Set(),
    baseScore,
    customNotes.length ? customNotes : undefined,
    laneExtras,
    repeaterHints,
    input.repeaters,
    maxTick,
    customWires,
  );
  result.stats.tickCount = circuit.maxTick;
  result.stats.circuitBlocks = circuit.view.total;

  return {
    result,
    view: circuit.view,
    encode(edits: readonly VoiceEdit[] = [], name?: string, repeaterEdits?: readonly RepeaterEdit[]) {
      circuit.applyEdits(edits, repeaterEdits);
      return finalEncode(name);
    },
  };
}
