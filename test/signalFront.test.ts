import { expect, it } from 'vitest';
import { RedstoneSim } from '../src/core/sim/redstone';
import { layout } from '../src/core/layout';
import { songOfTracks } from './helpers/song';

it('keeps a silent lane near the moving signal through both sparse and dense passages', () => {
  const lead = Array.from({ length: 120 }, (_, i) =>
    Array.from({ length: i < 60 ? 1 : 14 }, (_, j) => ({ tick: 2 * i, midi: 54 + j })),
  ).flat();
  const result = layout(
    songOfTracks([
      lead,
      [
        { tick: 0, midi: 70 },
        { tick: 238, midi: 71 },
      ],
    ]),
  );
  const lines = result.tracks.map((t) => t.line!);
  let worst = 0;
  for (let rt = 1; rt <= 120; rt++) {
    const xs = lines.map((line) => line.filter((p) => p.rt <= rt).at(-1)!.x);
    worst = Math.max(worst, Math.max(...xs) - Math.min(...xs));
  }
  expect(worst).toBeLessThanOrEqual(16);
  expect(result.tracks[1]!.line!.at(-1)!.rt).toBe(120);
});

it('drives the last dust cell through a sustained run of maximum chords without shifting either lane', () => {
  const lead = Array.from({ length: 36 }, (_, i) =>
    Array.from({ length: 29 }, (_, j) => ({ tick: i * 2, midi: 48 + j })),
  ).flat();
  const result = layout(
    songOfTracks([
      lead,
      [
        { tick: 0, midi: 66 },
        { tick: 70, midi: 72 },
      ],
    ]),
  );
  const [a, b] = result.tracks;
  expect(b!.taps.at(-1)!.x).toBe(a!.taps.at(-1)!.x);
  const sim = RedstoneSim.fromPlacements(result.tracks.flatMap((t) => t.placements));
  for (const t of result.tracks) sim.set({ x: -1, y: 1, z: t.zBase }, { kind: 'source', power: 15 });
  sim.settle();
  sim.run(80);
  expect(sim.noteTriggers).toHaveLength(lead.length + 2);
  expect(sim.noteTriggers.filter((n) => n.pos.z === b!.zBase).map((n) => n.tick)).toEqual([2, 72]);
});
