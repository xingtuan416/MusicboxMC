import type { NoteEvent, SongModel } from '../midi/types';
import { INSTRUMENTS, type NoteBlockInstrument } from '../palette/instruments';
import { BASE_TPS, tickToSeconds } from '../tempo/tick';

/** The editor stores musical ticks before the start wiring delay, never canvas coordinates. */
export interface ScoreNote {
  uid: number;
  line: number;
  tick: number;
  key: NoteBlockInstrument;
  n: number;
}

export const MAX_SCORE_NOTES = 100_000;

export function songFromScore(
  score: readonly ScoreNote[],
  name: string,
  laneNames: readonly string[] = [],
  bpm = 120,
  baseTps = BASE_TPS,
): SongModel {
  if (!score.length || score.length > MAX_SCORE_NOTES) {
    throw new Error('乐谱需包含 1 至 10 万个音符');
  }
  const lanes = new Map<number, NoteEvent[]>();
  const seen = new Set<number>();
  let last = 0;
  for (const { uid, tick, line, key, n } of score) {
    if (
      !Number.isSafeInteger(uid) ||
      uid < 0 ||
      seen.has(uid) ||
      !Number.isSafeInteger(tick) ||
      tick < 2 ||
      tick % 2 ||
      tick > 24 * 3600 * 20 ||
      !Number.isSafeInteger(line) ||
      line < 0 ||
      line >= MAX_SCORE_NOTES ||
      !Number.isInteger(n) ||
      n < 0 ||
      n > 24 ||
      !Object.hasOwn(INSTRUMENTS, key)
    ) {
      throw new Error('乐谱包含重复编号或无效音符');
    }
    seen.add(uid);
    let notes = lanes.get(line);
    if (!notes) {
      notes = [];
      lanes.set(line, notes);
    }
    last = Math.max(last, tick);
    // The source is already voiced. A neutral MIDI value prevents a second octave fit.
    notes.push({
      fixed: { uid, instrument: key, note: n },
      midi: 60,
      velocity: 1,
      channel: 0,
      timeSec: tickToSeconds(tick, baseTps),
      durationSec: tickToSeconds(2, baseTps),
    });
  }
  const tracks = [...lanes.entries()]
    .sort(([a], [b]) => a - b)
    .map(([line, notes], index) => ({
      index,
      name: laneNames[line] || '主线 ' + (line + 1),
      channel: 0,
      program: 0,
      percussion: false,
      instrument: 'harp',
      notes: notes.sort((a, b) => a.timeSec - b.timeSec || a.fixed!.uid - b.fixed!.uid),
    }));
  const baseBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  return {
    name,
    tracks,
    ppq: 480,
    baseBpm,
    durationSec: tickToSeconds(last + 2, baseTps),
    timeSignature: [4, 4],
    tempos: [{ ticks: 0, timeSec: 0, bpm: baseBpm }],
  };
}

/** Reject any missing, duplicated, retimed or re-voiced note before replacing the old circuit. */
export function checkPlacedScore(
  score: readonly ScoreNote[],
  placed: ReadonlyArray<{ uid?: number; key: NoteBlockInstrument; n: number; t: number }>,
  delay: number,
): void {
  const remaining = new Map(score.map((note) => [note.uid, note]));
  for (const note of placed) {
    const entry = note.uid === undefined ? undefined : remaining.get(note.uid);
    if (!entry || entry.key !== note.key || entry.n !== note.n || entry.tick !== note.t - delay) {
      throw new Error('布线会改变音符或节奏，已保留原电路');
    }
    remaining.delete(entry.uid);
  }
  if (remaining.size || score.length !== placed.length) throw new Error('有音符无法放置，已保留原电路');
}
