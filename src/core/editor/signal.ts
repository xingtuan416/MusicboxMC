import { RedstoneSim, toSimBlock } from '../sim/redstone';
import type { Vec3 } from '../layout/types';

export interface SignalInput {
  cells: Int32Array;
  palette: [string, Record<string, string>?][];
  button: Vec3;
  end: number;
}

/** Simulate the actual circuit, including startup compensation and the button's falling edge. */
export function runSignals(
  { cells, palette, button, end }: SignalInput,
  emit: (tick: number, changes: Int32Array) => void,
) {
  const ids = new WeakMap<object, number>();
  const changed = new Map<number, number>();
  const sim = new RedstoneSim({
    onPower(block, power) {
      const id = ids.get(block);
      if (id !== undefined) changed.set(id, power);
    },
  });
  let source = -1;
  for (let i = 0; i < cells.length; i += 4) {
    const pos = { x: cells[i]!, y: cells[i + 1]!, z: cells[i + 2]! };
    const [name, props] = palette[cells[i + 3]!]!;
    const block = toSimBlock({ pos, block: 'minecraft:' + name, props });
    if (!block) continue;
    if (name === 'stone_button' && pos.x === button.x && pos.y === button.y && pos.z === button.z)
      source = i / 4;
    sim.set(pos, block);
    if (block.kind !== 'solid') ids.set(block, i / 4);
  }
  if (source < 0) throw new Error('未找到启动按钮');
  const press = (down: boolean) => {
    sim.setSource(button, down);
    changed.set(source, down ? 15 : 0);
  };
  const pack: number[] = [];
  let lastSent = 0;
  for (let tick = 0; tick <= end; tick++) {
    if (tick === 0) press(true);
    else sim.step();
    if (tick === 20) press(false);
    for (const [id, value] of changed) pack.push(tick, id, value);
    changed.clear();
    if (tick === 0 || tick === 20 || tick === end || tick - lastSent >= 60) {
      emit(tick, new Int32Array(pack));
      lastSent = tick;
      pack.length = 0;
    }
  }
  return sim.noteTriggers.map(({ tick, pos }) => [tick, pos.x, pos.y, pos.z]);
}
