import { defaults } from './settings.js';
import { maxNotes, maxTick } from './edits.js';
import { INSTRUMENT_KEYS } from './samples.js';

export const projectLimit = 80 * 1024 * 1024;
const allowed = new Set(INSTRUMENT_KEYS);
const choices = {
  instrumentMode: ['native', 'auto', 'extended'],
  merge: ['auto', 'same', 'force', 'off'],
  redstoneLayout: ['lateral', 'conveyor'],
  outOfRange: ['warn', 'drop', 'clamp'],
  preset: ['', 'native', 'auto', 'piano', 'compact', 'show'],
};
const limits = {
  baseTps: [1, 100],
  transposeSemitones: [-48, 48],
  laneShareSparseBelow: [1, 500],
  dMax: [1, 14],
  commandChainBudget: [1, 65536],
  leadTrackIndex: [0, 65535],
};
function requireValid(ok) {
  if (!ok) throw Error('工程文件内容不完整或格式无效。');
}

const int = (n, a, b) => Number.isSafeInteger(n) && n >= a && n <= b;
const object = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
function readSettings(raw) {
  requireValid(object(raw));
  const settings = defaults();
  // Legacy projects stored only the final switch value. Preserve any explicit choice.
  if (Object.hasOwn(raw, 'sample') && !Object.hasOwn(raw, 'sampleAutoSync')) settings.sampleAutoSync = false;
  for (const [key, value] of Object.entries(raw)) {
    if (!Object.hasOwn(settings, key) && key !== 'leadTrackIndex') continue;
    if (Object.hasOwn(choices, key)) requireValid(choices[key].includes(value));
    else if (Object.hasOwn(limits, key)) requireValid(int(value, ...limits[key]));
    else if (key === 'custom') {
      requireValid(object(value) && Object.keys(value).length <= 512);
      for (const [index, voice] of Object.entries(value)) {
        requireValid(
          String(+index) === index && int(+index, 0, 65535) && (allowed.has(voice) || voice === 'piano'),
        );
      }
    } else if (key === 'excludeTracks') {
      requireValid(
        Array.isArray(value) &&
          value.length <= 512 &&
          new Set(value).size === value.length &&
          value.every((t) => int(t, 0, 65535)),
      );
    } else if (key === 'author') requireValid(typeof value === 'string' && value.length <= 100);
    else requireValid(typeof value === 'boolean');
    settings[key] = value;
  }
  return settings;
}

function validateNotes(notes) {
  requireValid(Array.isArray(notes) && notes.length <= maxNotes);
  const ids = new Set();
  const lines = new Set();
  for (const n of notes) {
    requireValid(
      object(n) &&
        int(n.uid, 0, 0x7fffffff) &&
        !ids.has(n.uid) &&
        int(n.n, 0, 24) &&
        allowed.has(n.key) &&
        int(n.tick, 2, maxTick) &&
        n.tick % 2 === 0 &&
        int(n.line, 0, maxNotes - 1),
    );
    ids.add(n.uid);
    lines.add(n.line);
  }
  requireValid(lines.size <= 4096);
  return notes.map(({ uid, n, key, tick, line }) => ({ uid, n, key, tick, line }));
}

function validateRepeaters(list) {
  requireValid(Array.isArray(list) && list.length <= maxNotes);
  const seen = new Set();
  return list.map((r) => {
    requireValid(
      object(r) && int(r.x, -1e7, 1e7) && int(r.y, -64, 320) && int(r.z, -1e7, 1e7) && int(r.delay, 1, 4),
    );
    const key = [r.x, r.y, r.z].join(',');
    requireValid(!seen.has(key));
    seen.add(key);
    return { x: r.x, y: r.y, z: r.z, delay: r.delay };
  });
}

const wireFacings = new Set(['north', 'east', 'south', 'west']);
function validateWires(list) {
  requireValid(Array.isArray(list) && list.length <= 256);
  const seenIds = new Set();
  const seenLines = new Set();
  return list.map((w) => {
    requireValid(object(w) && int(w.id, 0, 0x7fffffff) && !seenIds.has(w.id));
    seenIds.add(w.id);
    requireValid(Array.isArray(w.cells) && w.cells.length > 0 && w.cells.length <= 4096);
    const cells = w.cells.map((c, idx) => {
      requireValid(
        object(c) &&
          int(c.x, -1e7, 1e7) &&
          int(c.z, -1e7, 1e7) &&
          (c.kind === 'wire' || c.kind === 'repeater'),
      );
      if (idx > 0) {
        const prev = w.cells[idx - 1];
        requireValid(Math.abs(c.x - prev.x) + Math.abs(c.z - prev.z) === 1);
      }
      if (c.kind === 'repeater') {
        requireValid(wireFacings.has(c.facing) && int(c.delay ?? 1, 1, 4));
        return { x: c.x, z: c.z, kind: 'repeater', facing: c.facing, delay: c.delay ?? 1 };
      }
      return { x: c.x, z: c.z, kind: 'wire' };
    });
    let source;
    if (w.source !== undefined) {
      requireValid(object(w.source) && int(w.source.x, -1e7, 1e7) && int(w.source.z, -1e7, 1e7));
      requireValid(Math.abs(cells[0].x - w.source.x) + Math.abs(cells[0].z - w.source.z) === 1);
      source = { x: w.source.x, z: w.source.z };
    }
    let lane;
    if (w.lane !== undefined) {
      const l = w.lane;
      requireValid(
        object(l) &&
          int(l.line, 0, maxNotes - 1) &&
          !seenLines.has(l.line) &&
          int(l.z, -1e7, 1e7) &&
          int(l.startX, -1e7, 1e7) &&
          int(l.baseDelayRt, 0, 1e6) &&
          int(l.tailStrength, 1, 15) &&
          typeof l.name === 'string' &&
          l.name.length > 0 &&
          l.name.length <= 240,
      );
      seenLines.add(l.line);
      lane = {
        line: l.line,
        z: l.z,
        startX: l.startX,
        baseDelayRt: l.baseDelayRt,
        tailStrength: l.tailStrength,
        name: l.name,
      };
    }
    return { id: w.id, ...(source ? { source } : {}), cells, ...(lane ? { lane } : {}) };
  });
}

// A project contains the original MIDI bytes, if present, and the editable notes.
// It stores no filesystem paths, device identifiers, cached downloads or executable content.
export function parseProject(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error('工程文件无法读取，请选择完整的 .musicbox 文件。', { cause: error });
  }
  requireValid(object(data) && data.format === 'MusicboxMC');
  if (data.version !== 1) throw Error('无法打开这个版本的工程，请更新 MusicboxMC。');
  const { name, midi, bpm, lanes, spacing } = data;
  requireValid(
    typeof name === 'string' &&
      name.length > 0 &&
      name.length <= 255 &&
      !/[\\/:*?"<>|\p{Cc}]/u.test(name) &&
      /\.midi?$/i.test(name),
  );
  requireValid(
    Array.isArray(lanes) &&
      lanes.length <= maxNotes &&
      lanes.every((s) => typeof s === 'string' && s.length <= 240),
  );
  requireValid(int(spacing, 1, 4) && Number.isFinite(bpm) && bpm > 0);
  const cfg = readSettings(data.settings);
  if (midi !== null)
    requireValid(
      typeof midi === 'string' &&
        midi.length <= Math.ceil((50 * 1024 * 1024) / 3) * 4 &&
        midi.startsWith('TVRoZA') &&
        midi.length % 4 === 0 &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(midi),
    );
  requireValid(!cfg.commandPlayback || midi !== null);
  const score = data.notes === null ? null : validateNotes(data.notes);
  requireValid((midi !== null || score !== null) && (!cfg.commandPlayback || score === null));
  const repeaters = data.repeaters === undefined ? undefined : validateRepeaters(data.repeaters);
  const wires = data.wires === undefined ? undefined : validateWires(data.wires);
  requireValid(!cfg.commandPlayback || (!repeaters?.length && !wires?.length));
  return {
    name,
    midi,
    cfg,
    bpm,
    lanes,
    spacing,
    score,
    ...(repeaters?.length ? { repeaters } : {}),
    ...(wires?.length ? { wires } : {}),
  };
}

/**
 * @param {{name:string,midi:string|null,cfg:Record<string,any>,bpm:number,lanes:string[],spacing:number,score:any[]|null,repeaters?:Array<{x:number,y:number,z:number,delay:number}>,wires?:any[]}} input
 */
export function stringifyProject({
  name,
  midi,
  cfg,
  bpm,
  lanes,
  spacing,
  score,
  repeaters = undefined,
  wires = undefined,
}) {
  const notes = score === null ? null : validateNotes(score);
  const validRepeaters = repeaters?.length ? validateRepeaters(repeaters) : undefined;
  const validWires = wires?.length ? validateWires(wires) : undefined;
  const payload = {
    format: 'MusicboxMC',
    version: 1,
    name,
    midi,
    settings: readSettings(cfg),
    bpm,
    lanes: lanes.map((s) => s.slice(0, 240)),
    spacing,
    notes,
    ...(validRepeaters ? { repeaters: validRepeaters } : {}),
    ...(validWires ? { wires: validWires } : {}),
  };
  const content = JSON.stringify(payload);
  if (content.length > projectLimit) throw Error('工程超过 80 MiB，请先分段。');
  return content;
}
