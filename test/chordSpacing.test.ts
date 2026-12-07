import { describe, expect, it } from 'vitest';
import { validateForcedTrack } from '../src/core/layout/forcedValidation';
import { layout } from '../src/core/layout/index';
import { songOfSpecs } from './helpers/song';

function forced(notes: number[]) {
  return layout(songOfSpecs([{ notes: notes.map((midi) => ({ tick: 0, midi })) }]), {
    forceMergeSameInstrument: true,
  });
}

function noteRows(result: ReturnType<typeof layout>): number[] {
  return result.tracks[0]!.placements.filter((p) => p.block === 'minecraft:note_block')
    .map((p) => p.pos.z)
    .sort((a, b) => a - b);
}

describe('chord rows in the forced single spine', () => {
  it('uses one repeater and three adjacent note blocks for a three-note chord', () => {
    const result = forced([60, 64, 67]);
    expect(result.tracks).toHaveLength(1);
    const rows = noteRows(result);
    expect(rows).toHaveLength(3);
    expect(rows[1]! - rows[0]!).toBe(1);
    expect(rows[2]! - rows[1]!).toBe(1);
    const repeaters = result.tracks[0]!.placements.filter((p) => p.block === 'minecraft:repeater').length;
    expect(repeaters).toBe(1);
  });

  it('detects a break in the elevated dust before exporting a forced conveyor', () => {
    const result = forced([60, 61, 62, 63, 64, 65]);
    const track = result.tracks[0]!;
    const dust = track.placements.filter((p) => p.pos.y === 2 && p.block === 'minecraft:redstone_wire');
    expect(dust).toHaveLength(3);
    track.placements = track.placements.filter((p) => p !== dust[1]);
    expect(() => validateForcedTrack(track, 1, [result.placed[0]!.actual])).toThrow();
  });

  it.each([4, 5, 6, 20, 27])('places %i notes along one powered stone spine', (count) => {
    const result = forced(Array.from({ length: count }, (_, i) => 48 + i));
    const track = result.tracks[0]!;
    expect(new Set(noteRows(result))).toEqual(new Set([track.zBase - 1, track.zBase + 1]));
    expect(track.placements.filter((p) => p.block === 'minecraft:repeater')).toHaveLength(1);
    expect(
      track.placements.filter((p) => p.block === 'minecraft:smooth_stone' && p.pos.y === 1),
    ).toHaveLength(Math.ceil(count / 2));
    expect(track.taps[0]!.notes).toHaveLength(count);
  });
});
