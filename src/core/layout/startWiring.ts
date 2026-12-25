import { coreError } from '../errors';
import { plainBlock, redstoneWire, repeater, type BlockState } from '../palette/noteBlock';
import { GAME_TICKS_PER_REDSTONE_TICK, MAX_REPEATER_DELAY, WIRE_STRENGTH } from './model';
import { boundsOf, place, sizeOf } from './placement';
import type { RegionSlice } from './regions';
import type { BlockPlacement, LayoutResult, Vec3 } from './types';
import { applyWireConnections } from './wiring';

export interface StartWiring {
  button: Vec3;
  /** Original independent heads. Borrowing lanes must never be driven a second time. */
  outputs: Vec3[];
  /** Added game ticks from the button to every head. */
  delayTicks: number;
}

export function independentHeads(layout: LayoutResult, y: number): BlockPlacement[] {
  const heads: BlockPlacement[] = [];
  for (const track of layout.tracks) {
    if (track.ride) continue;
    let first: BlockPlacement | undefined;
    for (const p of track.placements) {
      if (p.pos.y !== y || p.pos.z !== track.zBase) continue;
      if (p.block !== 'minecraft:redstone_wire' && p.block !== 'minecraft:repeater') continue;
      if (!first || p.pos.x < first.pos.x) first = p;
    }
    if (first) heads.push(first);
  }
  return heads;
}

export function inputOf({ pos }: BlockPlacement): Vec3 {
  return { ...pos, x: pos.x - 1 };
}

/**
 * Build a separate west-side start region. Place renewals only BETWEEN taps:
 * a sideways repeater neither powers a branch nor belongs beside its input.
 * The dust budget reserves one more cell for the last branch's compensation slot.
 */
export function planStartWiring(
  heads: BlockPlacement[],
  minX: number,
): { info: StartWiring; slice: RegionSlice } {
  const outputs = heads.map(inputOf);
  const sorted = [...outputs].sort((a, b) => a.z - b.z);
  const first = sorted[0];
  if (!first || outputs.some((p) => p.x !== minX - 1 || p.y !== first.y)) {
    throw coreError('START_WIRING_UNALIGNED');
  }
  const { x, y, z: low } = first;
  const high = sorted.at(-1)!.z;
  const center = low + Math.round((high - low) / 2);
  const taps = new Set(outputs.map((p) => p.z));
  const single = outputs.length === 1;
  if (taps.size !== outputs.length || sorted.some((p, i) => i > 0 && p.z - sorted[i - 1]!.z < 2)) {
    throw coreError('START_WIRING_CROWDED');
  }

  const renewals = new Set<number>();
  for (const step of [-1, 1]) {
    const limit = step < 0 ? low : high;
    let prev = center;
    while (Math.abs(limit - prev) > WIRE_STRENGTH - 2) {
      let next = prev + step * (WIRE_STRENGTH - 1);
      while (taps.has(next)) next -= step;
      renewals.add(next);
      prev = next;
    }
  }

  const depth = new Map<number, number>();
  let longest = 0;
  for (const step of [-1, 1]) {
    let count = 0;
    for (let z = center; z >= low && z <= high; z += step) {
      if (renewals.has(z)) count++;
      if (taps.has(z)) depth.set(z, count);
    }
    longest = Math.max(longest, count);
  }

  // Direct dust is safe only for short runs ending in repeaters. An existing dust
  // head may already spend its full strength budget, so restore 15 at every output.
  const direct = longest === 0 && heads.every((p) => p.block === 'minecraft:repeater');
  // On very wide songs use all-repeater branches. Each column contributes a
  // common tick and up to three extra ticks, avoiding long weak runs of padding.
  const wide = longest > MAX_REPEATER_DELAY;
  const cols = wide ? Math.ceil(longest / (MAX_REPEATER_DELAY - 1)) : Number(longest > 0);
  const busX = x - 1 - cols;
  const mountX = single ? x : busX - 1;
  const blocks: BlockPlacement[] = [];
  const put = (bx: number, z: number, state: BlockState) => {
    blocks.push(place({ x: bx, y: y - 1, z }, plainBlock('minecraft:stone')), place({ x: bx, y, z }, state));
  };
  const button = { x: mountX - 1, y, z: center };
  put(mountX, center, plainBlock('minecraft:gold_block'));
  blocks.push(
    place(button, {
      name: 'minecraft:stone_button',
      properties: { face: 'wall', facing: 'west', powered: 'false' },
    }),
  );
  if (!single) {
    for (let z = low; z <= high; z++) {
      put(busX, z, renewals.has(z) ? repeater(z < center ? 'south' : 'north', 1) : redstoneWire());
    }
    for (const { z } of outputs) {
      let extra = longest - depth.get(z)!;
      for (let i = 1; i <= cols; i++) {
        const base = wide ? 1 : 0;
        const add = Math.min(MAX_REPEATER_DELAY - base, extra);
        extra -= add;
        put(busX + i, z, base + add > 0 ? repeater('west', base + add) : redstoneWire());
      }
      put(x, z, direct ? redstoneWire() : repeater('west', 1));
    }
    // Include the original heads when computing the east side of the final dust.
    applyWireConnections([...blocks, ...heads.map((p) => ({ ...p }))]);
  }
  const delayTicks = (single || direct ? 0 : longest + (wide ? cols : 0) + 1) * GAME_TICKS_PER_REDSTONE_TICK;
  const { min, max } = boundsOf(blocks)!;
  return {
    info: { button, outputs, delayTicks },
    slice: {
      trackIndex: -3,
      position: min,
      size: sizeOf(min, max),
      blocks: blocks.map((b) => ({
        ...b,
        pos: { x: b.pos.x - min.x, y: b.pos.y - min.y, z: b.pos.z - min.z },
      })),
    },
  };
}
