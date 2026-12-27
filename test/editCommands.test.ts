import { describe, it, expect } from 'vitest';
import {
  editedScore,
  moveNotes,
  pitchRange,
  snappedTick,
  splitTick,
  canRemoveSelection,
  maxTick,
} from '../src/renderer/studio/edits.js';

const score = [2, 10, 10, 14].map((tick, uid) => ({ tick, uid, n: uid, line: uid % 2, key: 'harp' }));
describe('canvas commands', () => {
  it('allows removing every note in a sketch from either the keyboard or the selection panel', () => {
    expect(canRemoveSelection(4, 4)).toBe(true);
    expect(canRemoveSelection(0, 0)).toBe(false);
    const op = { plus: [], minus: score };
    const blank = editedScore(score, op);
    expect(blank.notes.size).toBe(0);
    expect([...editedScore([], op, true).notes.values()]).toEqual(score);
  });
  it('splits a four-notch repeater on the two sides of the cursor, with no zero-delay segments', () => {
    expect([0, 0.25, 0.5, 0.75, 1].map((f) => splitTick(2, 10, f, false))).toEqual([4, 4, 6, 8, 8]);
    expect(splitTick(2, 4, 0.5, false)).toBeNull();
    expect(splitTick(2, 4, 0.5, true)).toBe(4);
  });
  it('inserts time on all lanes including simultaneous notes and reverses exactly', () => {
    const extra = { ...score[1]!, uid: 4, n: 7 };
    const op = { plus: [extra], minus: [], shiftAt: 10 };
    const after = [...editedScore(score, op).notes.values()];
    expect(after.map((n) => n.tick)).toEqual([2, 12, 12, 16, 10]);
    expect([...editedScore(after, op, true).notes.values()]).toEqual(score);
    expect(score.map((n) => n.tick)).toEqual([2, 10, 10, 14]);
  });
  it('pastes across lanes with fresh ids and no cumulative start delay', () => {
    const target = snappedTick(1.4, 8);
    expect(target).toBe(20);
    expect(snappedTick(0, 10)).toBe(2);
    const copies = moveNotes(score, score.slice(1), target - 10, 80);
    expect(copies.map((n) => [n.tick, n.line, n.uid])).toEqual([
      [20, 1, 80],
      [20, 0, 81],
      [24, 1, 82],
    ]);
    expect(copies[0]!.orig).toEqual(['harp', 1]);
  });
  it('moves a group intact, including into space it previously occupied', () => {
    const two = score.slice(1, 3);
    const changed = moveNotes(score, two, -4, undefined);
    const op = { plus: changed, minus: two };
    const after = editedScore(score, op);
    expect(after.notes.get(1).tick).toBe(6);
    expect(after.notes.get(2).tick).toBe(6);
    expect(editedScore([...after.notes.values()], op, true).notes.get(1)).toEqual(score[1]);
    const overlap = [score[0]!, { ...score[0]!, uid: 6, tick: 4 }];
    expect(moveNotes(overlap, overlap, 2, undefined).map((n) => n.tick)).toEqual([4, 6]);
  });
  it('rejects collisions and either edge before any portion of the group changes', () => {
    expect(() => moveNotes(score, score, 0, 6)).toThrow(/相同/);
    expect(() => moveNotes(score, score, -2, undefined)).toThrow(/开头/);
    expect(() => moveNotes(score, score, maxTick - 10, undefined)).toThrow(/时长/);
    expect(() => editedScore(score, { plus: score, minus: [] })).toThrow(/重复/);
    expect(score.map((n) => n.uid)).toEqual([0, 1, 2, 3]);
  });
  it('describes octave limits without suggesting that zero is a valid pitch change', () => {
    expect(pitchRange([{ n: 0 }, { n: 24 }])).toEqual({ min: 0, max: 0, label: '已跨满 25 档' });
    expect(pitchRange([{ n: 3 }, { n: 14 }])).toMatchObject({ min: -3, max: 10 });
  });
});
