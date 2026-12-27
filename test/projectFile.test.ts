import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseProject, stringifyProject } from '../src/renderer/studio/projectFile.js';
import { defaults } from '../src/renderer/studio/settings.js';
import { INSTRUMENTS } from '../src/core/palette/instruments';

const source = readFileSync('test/fixtures/redstone-overture.mid', 'base64');
const draft = {
  name: '未命名乐谱.mid',
  midi: null,
  cfg: defaults(),
  bpm: 120,
  spacing: 2,
  lanes: ['主线 1'],
  score: [{ uid: 7, line: 0, tick: 8, key: 'bell', n: 21 }],
};
const serialized = stringifyProject(draft);
const base = JSON.parse(serialized);
describe('portable musicbox projects', () => {
  it('keeps blank scores and user-created pieces independent of MIDI files', () => {
    expect(parseProject(serialized)).toEqual(draft);
    const empty = { ...draft, score: [] };
    expect(parseProject(stringifyProject(empty))).toEqual(empty);
  });
  it('retains track choices, original bytes and edits while stripping internal fields', () => {
    const cfg = {
      ...defaults(),
      excludeTracks: [1],
      custom: { 0: 'flute' },
      author: '一🎵',
      leadTrackIndex: 2,
    };
    const needle = { ...draft, midi: source, cfg };
    const text = stringifyProject({
      ...needle,
      score: [{ ...needle.score[0], orig: ['harp', 3], cell: 'cache', path: 'unused' }],
    });
    expect(parseProject(text)).toEqual(needle);
    expect(text).not.toMatch(/cache|unused|orig/);
    const original = { ...needle, score: null, cfg: { ...cfg, commandPlayback: true } };
    expect(parseProject(stringifyProject(original))).toEqual(original);
  });
  it('accepts each supported voice without changing note identity', () => {
    const score = Object.keys(INSTRUMENTS).map((key, uid) => ({ ...draft.score[0], key, uid }));
    expect(parseProject(stringifyProject({ ...draft, score })).score).toEqual(score);
  });
  it('does not forward unrecognized settings to the generator', () => {
    const settings = JSON.parse(
      '{"midiPath":"C:/input.mid","__proto__":{"polluted":true},"constructor":true}',
    );
    expect(parseProject(JSON.stringify({ ...base, settings })).cfg).toEqual(defaults());
  });
  it.each([
    { version: 2 },
    { format: 'file' },
    { notes: null },
    { notes: [...base.notes, ...base.notes] },
    { notes: [{ ...base.notes[0], n: 25 }] },
    { notes: [{ ...base.notes[0], tick: 3 }] },
    { notes: [{ ...base.notes[0], key: '__proto__' }] },
    { name: '../file.mid' },
    { bpm: -1 },
    { spacing: 0 },
    { settings: { baseTps: 0 } },
    { settings: { excludeTracks: [1, 1] } },
    { settings: { custom: { 2: 'arbitrary' } } },
    { settings: { commandPlayback: true } },
    { midi: 'SGVsbG8=' },
  ])('rejects malformed or incompatible data %#', (bad) => {
    expect(() => parseProject(JSON.stringify({ ...base, ...bad }))).toThrow();
  });
});
