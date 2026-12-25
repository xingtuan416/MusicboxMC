import { describe, expect, it } from 'vitest';
import { planStartWiring } from '../src/core/layout/startWiring';
import { place } from '../src/core/layout/placement';
import { redstoneWire, repeater } from '../src/core/palette/noteBlock';
import { RedstoneSim } from '../src/core/sim/redstone';
import { sanitizeGenerateOptions } from '../src/main/options';

describe('button distribution', () => {
  it.each([
    ['a single dust head', [0], false, 0],
    ['two adjacent repeater lanes', [-4, 0], true, 0],
    ['two dust lanes', [-4, 0], false, 2],
    ['renewals next to taps', [-33, -28, -14, 0, 14, 28, 33], false, 6],
    [
      'thirty independently powered lanes',
      [
        -70, -66, -54, -46, -38, -35, -32, -28, -24, -20, -16, -12, -8, -4, 0, 4, 8, 12, 16, 20, 24, 28, 32,
        40, 44, 48, 52, 56, 60, 63,
      ],
      false,
      10,
    ],
    ['more than four renewals per side', Array.from({ length: 91 }, (_, i) => 4 * i - 180), false, null],
  ] as const)('synchronises both edges twice for %s', (_label, rows, relays, expected) => {
    const heads = rows.map((z) => place({ x: 0, y: 1, z }, relays ? repeater('west', 1) : redstoneWire()));
    const { info, slice } = planStartWiring(heads, 0);
    if (expected !== null) expect(info.delayTicks).toBe(expected);
    else expect(info.delayTicks).toBeGreaterThan(10);
    const start = slice.blocks.map(({ pos, ...b }) => ({
      ...b,
      pos: { x: pos.x + slice.position.x, y: pos.y + slice.position.y, z: pos.z + slice.position.z },
    }));
    const button = start.find((p) => p.block === 'minecraft:stone_button')!;
    expect(button.pos).toEqual(info.button);
    expect(button.props).toEqual({ face: 'wall', facing: 'west', powered: 'false' });
    const sim = RedstoneSim.fromPlacements([...start, ...heads]);
    expect(sim.size).toBe(start.length + heads.length);
    expect(sim.get({ ...button.pos, x: button.pos.x + 1 })).toMatchObject({
      kind: 'solid',
      block: 'minecraft:gold_block',
    });
    const first = info.delayTicks + (relays ? 2 : 0);
    const period = first + 24;
    for (let t = 0; t < period * 2; t++) {
      if (t % period === 0 || t % period === 20) {
        sim.set(button.pos, t % period === 0 ? { kind: 'source', power: 15 } : { kind: 'air' });
        sim.settle();
      }
      const active = t % period >= first && t % period < first + 20;
      const wrong = heads.filter((p) => {
        const b = sim.get(p.pos);
        return b.kind === 'wire'
          ? b.power !== (active ? 15 : 0)
          : b.kind !== 'repeater' || b.powered !== active;
      });
      expect(wrong, `tick ${t}`).toEqual([]);
      sim.step();
    }
  });
  it('rejects unsafe taps and keeps the IPC setting strictly boolean', () => {
    const head = (x: number, z: number) => place({ x, y: 1, z }, redstoneWire());
    expect(() => planStartWiring([head(0, 0), head(1, 4)], 0)).toThrow('START_WIRING_UNALIGNED');
    expect(() => planStartWiring([head(0, 0), head(0, 1)], 0)).toThrow('START_WIRING_CROWDED');
    expect(sanitizeGenerateOptions({ autoWire: 'false' })).toEqual({});
    expect(sanitizeGenerateOptions({ autoWire: false })).toEqual({ autoWire: false });
  });
});
