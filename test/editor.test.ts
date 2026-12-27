import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { checkPlacedScore, songFromScore, type ScoreNote } from '../src/core/editor/score';
import { runSignals } from '../src/core/editor/signal';
import { parseMidi } from '../src/core/midi/parse';
import { parseLitematic } from '../src/core/litematic/build';
import { prepareEditor, type CircuitNote } from '../src/main/editor';
import { sanitizeGenerateOptions } from '../src/main/options';
import { INSTRUMENTS, INSTRUMENT_ORDER } from '../src/core/palette/instruments';

const mono = (ticks: number[]): ScoreNote[] =>
  ticks.map((tick, uid) => ({ uid, tick, n: 12, key: 'harp', line: 0 }));
function actual(score: ScoreNote[], layout: 'lateral' | 'conveyor' = 'conveyor') {
  const editor = prepareEditor({ score }, '测试.mid', {
    annotateLanes: false,
    autoWire: true,
    redstoneLayout: layout,
  });
  const { view } = editor;
  if (!('button' in view && view.button)) throw Error('No input');
  const transitions: number[][] = [];
  const hits = runSignals(
    {
      cells: view.cells,
      palette: view.palette,
      button: view.button,
      end: editor.result.stats.tickCount + 25,
    },
    (_, pack) => {
      for (let i = 0; i < pack.length; i += 3) transitions.push([...pack.slice(i, i + 3)]);
    },
  );
  const played = view.notes as CircuitNote[];
  expect(hits.sort()).toEqual(played.map((n) => [n.t, n.x, n.y, n.z]).sort());
  const last = new Map<number, number>();
  for (const [, cell, value] of transitions) last.set(cell!, value!);
  expect([...last.values()].every((value) => value === 0)).toBe(true);
  expect(transitions.some(([t, , value]) => t === 0 && value === 15)).toBe(true);
  return { editor, played, view };
}
describe('editable circuits', () => {
  it.each([
    [4, 1, 3],
    [4, 2, 2],
    [4, 3, 1],
    [3, 1, 2],
    [3, 2, 1],
  ])('splits %i into %i and %i without shifting the end', (interval, left, right) => {
    const { view } = actual(mono([2, 2 + 2 * left, 2 + 2 * interval]));
    const delays: number[] = [];
    for (let i = 0; i < view.cells.length; i += 4) {
      const [type, properties] = view.palette[view.cells[i + 3]!]!;
      if (type === 'repeater') delays.push(Number(properties?.delay));
    }
    expect(delays).toEqual([1, left, right]);
  });
  it.each(['lateral', 'conveyor'] as const)(
    'keeps every identity, pitch and base across a %s overflow chord',
    (layout) => {
      const score = mono(Array(35).fill(4));
      for (const entry of score) {
        entry.key = INSTRUMENT_ORDER[entry.uid % 16]!;
        entry.n = entry.uid % 25;
      }
      const { played, view, editor } = actual(score, layout);
      expect(view.lanes.length).toBeGreaterThan(1);
      expect(new Set(played.map((n) => n.uid))).toHaveLength(score.length);
      for (const note of played) {
        expect(note.key).toBe(score[note.uid!]!.key);
        expect(note.n).toBe(score[note.uid!]!.n);
        expect(note.t - view.delay).toBe(4);
      }
      const palette = parseLitematic(gzipSync(editor.encode())).regions.flatMap((r) =>
        r.palette.map((p) => p.name),
      );
      for (const key of INSTRUMENT_ORDER) expect(palette).toContain(INSTRUMENTS[key].baseBlock);
    },
  );
  it('does not transpose, re-fit, or reassign an edited note, including the drum note number', () => {
    const score = mono([2, 4, 6]);
    score[0]!.n = 0;
    score[1]!.n = 24;
    score[2]!.key = 'hat';
    score[2]!.n = 5;
    const { view } = prepareEditor({ score }, 'test.mid', {
      instrumentOverrides: { 0: 'flute' },
      transposeSemitones: 30,
      outOfRange: 'drop',
      baseTps: 2,
    });
    expect(view.notes.map((n) => [n.t, n.n, n.key])).toEqual(score.map((n) => [n.tick, n.n, n.key]));
  });
  it('does not mutate the prepared circuit after an invalid voice batch', () => {
    const { editor } = actual(mono([4, 10]));
    const before = parseLitematic(gzipSync(editor.encode())).regions;
    expect(() =>
      editor.encode([
        [0, 'banjo', 1],
        [77, 'harp', 2],
      ]),
    ).toThrow();
    expect(parseLitematic(gzipSync(editor.encode())).regions).toEqual(before);
    const after = parseLitematic(gzipSync(editor.encode([[0, 'banjo', 1]], '新作品')));
    expect(after.metadata.name).toBe('新作品');
    const palette = after.regions.flatMap((r) => r.palette);
    expect(palette).toContainEqual(
      expect.objectContaining({ name: 'minecraft:hay_block', properties: { axis: 'y' } }),
    );
    expect(palette).toContainEqual(
      expect.objectContaining({
        name: 'minecraft:note_block',
        properties: expect.objectContaining({ note: '1', instrument: 'banjo' }),
      }),
    );
  });
  it.each([false, true])(
    'respects a manual voice when smart selection is active, commands %s',
    (commandPlayback) => {
      const song = parseMidi(readFileSync('test/fixtures/redstone-overture.mid'));
      const { result, view } = prepareEditor({ song }, 'demo.mid', {
        commandPlayback,
        smartSelection: true,
        instrumentOverrides: Object.fromEntries(song.tracks.map((t) => [t.index, 'banjo' as const])),
      });
      expect(result.trackInstruments.every((t) => t.effective === 'banjo')).toBe(true);
      expect(view.notes.length).toBe(95);
      expect(view.notes.every((n) => n.key === 'banjo')).toBe(true);
    },
  );
  it('keeps startup compensation out of the music grid', () => {
    const score = mono(Array(18).fill(4)).map((n) => ({ ...n, line: n.uid }));
    const { view } = actual(score);
    expect(view.delay).toBeGreaterThan(0);
    expect(view.notes.every((n) => n.t === 4 + view.delay)).toBe(true);
  });
  it('rejects silent uid loss, duplicates, retiming or pitch drift', () => {
    const score = mono([2, 8]);
    const placed = score.map((n) => ({ ...n, t: n.tick + 6 }));
    checkPlacedScore(score, placed, 6);
    for (const changed of [
      placed.slice(0, 1),
      [placed[0]!, placed[0]!],
      [placed[0]!, { ...placed[1]!, t: 15 }],
      [placed[0]!, { ...placed[1]!, n: 21 }],
    ]) {
      expect(() => checkPlacedScore(score, changed, 6)).toThrow();
    }
  });
  it('validates score and manual assignment inputs before generating blocks', () => {
    const note = mono([2])[0]!;
    for (const invalid of [
      { tick: 1 },
      { tick: 0 },
      { n: 25 },
      { key: 'toString' },
      { line: -1 },
      { uid: NaN },
    ]) {
      expect(() => songFromScore([{ ...note, ...invalid } as ScoreNote], 'test')).toThrow();
    }
    expect(() => songFromScore([note, note], 'test')).toThrow();
    expect(
      sanitizeGenerateOptions({
        instrumentOverrides: { 0: 'piano', 1: 'snare', 2: 'other', 3: 'constructor', bad: 'bass' },
      }),
    ).toEqual({ instrumentOverrides: { 0: 'piano', 1: 'snare' } });
  });
});
