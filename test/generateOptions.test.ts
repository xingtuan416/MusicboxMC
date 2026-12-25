import { describe, expect, it } from 'vitest';
import { DEFAULT_COMMAND_CHAIN_BUDGET } from '../src/core/command';
import { sanitizeGenerateOptions } from '../src/main/options';

describe('generate option sanitisation at the IPC boundary', () => {
  it('accepts only bounded whole octaves and canonical track keys', () => {
    expect(
      sanitizeGenerateOptions({ transpose: { 0: 1, '': 8, '01': 2, 2: 0.05, 3: 1e308, 4: -8 } }),
    ).toEqual({ transpose: { 0: 1, 4: -8 } });
  });

  it('accepts whole semitone shifts up to four octaves in either direction', () => {
    for (const shift of [-48, -13, 0, 13, 48]) {
      expect(sanitizeGenerateOptions({ transposeSemitones: shift }).transposeSemitones).toBe(shift);
    }
    for (const shift of [-49, 49, 1.5, '12', Number.NaN]) {
      expect(sanitizeGenerateOptions({ transposeSemitones: shift })).toEqual({});
    }
  });
  it('drops invalid modes, policies, numbers and non-booleans', () => {
    expect(
      sanitizeGenerateOptions({
        instrumentMode: 'native\0',
        redstoneLayout: 'unknown',
        outOfRange: 'explode',
        baseTps: 0,
        dMax: 99,
        mergeSameInstrument: 'yes',
        autoWire: 'yes',
        commandPlayback: 1,
      }),
    ).toEqual({});
    expect(sanitizeGenerateOptions(null)).toEqual({});
    expect(sanitizeGenerateOptions([])).toEqual({});
  });

  it('accepts only known block slots, regions and plain namespaced block ids', () => {
    expect(
      sanitizeGenerateOptions({
        blocks: {
          tracks: {
            0: { noteBase: 'minecraft:stone', wireSupport: 'minecraft:dirt', unknown: 'minecraft:air' },
            '-1': { floor: 'minecraft:stone' },
            2: { floor: 'minecraft:oak_stairs[facing=east]' },
          },
          regions: {
            A: { wireSupport: 'minecraft:stone' },
            Z: { wireSupport: 'minecraft:stone' },
            B: { noteBase: 'not-namespaced' },
          },
          extra: 'ignored',
        },
      }),
    ).toEqual({
      blocks: {
        tracks: {
          0: { noteBase: 'minecraft:stone', wireSupport: 'minecraft:dirt' },
        },
        regions: {
          A: { wireSupport: 'minecraft:stone' },
        },
      },
    });
  });

  it('bounds block IDs at 128 characters', () => {
    const floor = 'minecraft:' + 's'.repeat(118);
    const regions = { A: { floor, noteBase: floor + 's' } };
    expect(sanitizeGenerateOptions({ blocks: { regions } })).toEqual({
      blocks: { regions: { A: { floor } } },
    });
  });

  it('caps command chain budgets and keeps valid smaller limits', () => {
    for (const budget of [1, DEFAULT_COMMAND_CHAIN_BUDGET]) {
      expect(sanitizeGenerateOptions({ commandChainBudget: budget }).commandChainBudget).toBe(budget);
    }
    expect(
      sanitizeGenerateOptions({ commandChainBudget: DEFAULT_COMMAND_CHAIN_BUDGET + 1 }).commandChainBudget,
    ).toBe(DEFAULT_COMMAND_CHAIN_BUDGET);
  });

  it('omits a blank author and trims a non-empty author', () => {
    expect(sanitizeGenerateOptions({ author: ' \t  ' })).not.toHaveProperty('author');
    expect(sanitizeGenerateOptions({ author: ' test ' }).author).toBe('test');
  });

  it('keeps valid fields and normalizes arrays and transpose entries', () => {
    expect(
      sanitizeGenerateOptions({
        instrumentMode: 'native',
        redstoneLayout: 'lateral',
        outOfRange: 'drop',
        excludeTracks: [10, -1, 2, 1.5, 'x', 0, 2],
        transpose: { 0: 1, x: 2, 1: Number.POSITIVE_INFINITY, 2: -1 },
        baseTps: 20,
        dMax: 14,
        speedPresets: [1, 0.5, 0],
        author: 'test',
        mergeSameInstrument: true,
        forceMergeSameInstrument: false,
        commandPlayback: true,
        smartSelection: true,
        leadTrackIndex: 2,
      }),
    ).toEqual({
      instrumentMode: 'native',
      redstoneLayout: 'lateral',
      outOfRange: 'drop',
      excludeTracks: [0, 2, 10],
      transpose: { 0: 1, 2: -1 },
      baseTps: 20,
      dMax: 14,
      speedPresets: [1, 0.5],
      author: 'test',
      mergeSameInstrument: true,
      forceMergeSameInstrument: false,
      commandPlayback: true,
      smartSelection: true,
      leadTrackIndex: 2,
    });
  });
});
