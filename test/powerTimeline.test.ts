import { describe, it, expect } from 'vitest';
import { PowerTimeline } from '../src/renderer/studio/powerTimeline.js';

describe('scrubbing a simulated circuit', () => {
  it('matches a full replay for forward, reverse and discontinuous seeks', () => {
    const size = 80;
    const timeline = new PowerTimeline(size);
    const power = new Uint8Array(size);
    const expected = [power.slice()];
    const events: number[] = [];
    for (let tick = 0; tick < 3600; tick++) {
      for (let j = 0; j < tick % 13; j++) {
        const key = (tick * 7 + j * 31) % size;
        const value = (tick + j) % 4 === 0 ? 0 : 1 + ((tick * 3 + j * 7) % 15);
        events.push(tick, key, value);
        power[key] = value;
      }
      if (tick % 60 === 59) timeline.append(new Int32Array(events.splice(0)), tick);
      expected.push(power.slice());
    }
    for (const tick of [
      10, 3599, 1800, 1801, 1900, 119, 61, 60, 59, 0, -1, 2200, 750, 2078, 2078, 60, 3599, 9000,
    ]) {
      const state = expected[Math.min(tick + 1, 3600)]!;
      expect(timeline.seek(tick)).toBe(state.filter((v) => v !== 0).length);
      expect(timeline.power).toEqual(state);
    }
  });
  it('does not latch power as new batches arrive while paused', () => {
    const log = new PowerTimeline(2);
    log.append(new Int32Array([0, 1, 15]), 0);
    expect(log.seek(0)).toBe(1);
    log.append(new Int32Array([20, 1, 0, 20, 0, 12, 21, 0, 11, 22, 0, 0]), 60);
    expect(log.power[1]).toBe(15);
    expect(log.seek(20)).toBe(1);
    expect(log.power[0]).toBe(12);
    expect(log.seek(21)).toBe(1);
    expect(log.power[0]).toBe(11);
    expect(log.seek(100)).toBe(0);
    expect(log.seek(19)).toBe(1);
    expect(log.seek(-1)).toBe(0);
  });
});
