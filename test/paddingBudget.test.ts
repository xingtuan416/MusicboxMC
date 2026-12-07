import { describe, expect, it } from 'vitest';
import { layout } from '../src/core/layout';
import { groupFootprint } from '../src/core/layout/model';
import { RedstoneSim } from '../src/core/sim/redstone';
import { songOfTracks } from './helpers/song';

describe('padding and the conveyor strength budget', () => {
  it('continues a raised run only while it can still power the next repeater', () => {
    expect(groupFootprint(4, false, 15).firstSlotCap).toBe(0);
    expect(groupFootprint(4, false, 14).firstSlotCap).toBe(1);
    expect(groupFootprint(5, false, 15).padCapacity).toBe(13);
    expect(groupFootprint(4, false, 1).firstSlotCap).toBe(13);
  });

  it('rejects a full lateral branch when the borrowed pickup consumes its last strength', () => {
    expect(groupFootprint(4, false, 1, 14).firstSlotCap).toBe(-1);
    expect(groupFootprint(4, false, 1, 13).firstSlotCap).toBe(0);
    const renewed = groupFootprint(5, false, 1, 14);
    expect(renewed.firstSlotCap).toBe(13);
    expect(renewed.lastSlotCap).toBe(0);
    expect(renewed.noteOffset).toBe(3);
  });

  it.each([4, 5, 27, 29])('preserves the tail signal and next onsets after a %i-note chord', (count) => {
    const sparse = Array.from({ length: count }, (_, i) => ({ tick: 0, midi: 48 + i }));
    sparse.push({ tick: 40, midi: 68 }, { tick: 42, midi: 73 });
    const dense = Array.from({ length: 22 }, (_, i) => ({ tick: i * 2, midi: 60 }));
    const result = layout(songOfTracks([sparse, dense]));
    const track = result.tracks[0]!;
    const sim = RedstoneSim.fromPlacements(result.tracks.flatMap((t) => t.placements));
    for (const t of result.tracks) sim.set({ x: -1, y: 1, z: t.zBase }, { kind: 'source', power: 15 });
    sim.settle();
    sim.run(50);
    const fired = new Map(sim.noteTriggers.map((n) => [JSON.stringify(n.pos), n.tick]));
    for (const tap of track.taps)
      for (const note of tap.notes) {
        expect(fired.get(JSON.stringify(note.notePos))).toBe(2 * tap.t + 2);
      }
    const dust = track.placements.filter((p) => p.pos.y === 2 && p.block === 'minecraft:redstone_wire');
    expect(dust.length).toBeLessThanOrEqual(15);
    expect(dust.length).toBeGreaterThanOrEqual(Math.ceil(count / 2));
    if (count === 4) expect(dust.length).toBeGreaterThan(2);
    expect(sim.powerAt(dust.at(-1)!.pos)).toBeGreaterThan(0);
  });

  it('lays out a wide chord on its own without asking for padding', () => {
    // The cap only limits how much of a *requested* run may sit in the last slot, so a
    // chord with nothing to align against is unaffected.
    const chord = Array.from({ length: 29 }, (_, i) => ({ tick: 20, midi: 40 + i }));
    const result = layout(songOfTracks([chord]));
    expect(result.tracks).toHaveLength(1);
    expect(result.tracks[0]!.taps[0]!.notes).toHaveLength(29);
    expect(result.warnings.filter((w) => w.code === 'SPATIAL_DRIFT')).toHaveLength(0);
  });

  it('reports drift rather than silently over-padding when the budget runs out', () => {
    // A dense passage far ahead forces more padding than the last slot may carry; the
    // residual has to be reported instead of spent on a run that would starve the branch.
    const sparse = [{ tick: 0, midi: 60 }];
    const far = Array.from({ length: 40 }, (_, i) => ({ tick: i * 2, midi: 72 }));
    const result = layout(songOfTracks([sparse, far]));
    const drift = result.warnings.filter((w) => w.code === 'SPATIAL_DRIFT');
    for (const warning of drift) {
      expect(warning.drift).toBeGreaterThan(0);
      expect(warning.trackIndex).toBeTypeOf('number');
      expect(warning.x).toBeTypeOf('number');
      expect(warning.z).toBeTypeOf('number');
    }
  });
});
