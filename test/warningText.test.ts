import { describe, expect, it } from 'vitest';
import { trackDisplayName } from '../src/renderer/instruments.js';
import {
  locateWarning,
  trackLabel,
  warnSeverity,
  warningText,
  warningTitle,
} from '../src/renderer/warningText.js';

describe('renderer warningText helpers', () => {
  const sampleResult = {
    song: { summaryTps: 20 },
    pitchRange: { low: 30, high: 102 },
    tracks: [
      { index: 0, name: 'Lead' },
      { index: 1, name: '' },
      { index: 2, name: 'Drums' },
    ],
    trackInstruments: [
      { trackIndex: 0, effective: 'piano' },
      { trackIndex: 1, effective: 'flute' },
      { trackIndex: 2, effective: 'drums' },
    ],
    previewLanes: [
      { trackIndex: 0, sourceIndices: [0, 1], x: 10, z: 0 },
      { trackIndex: 2, sourceIndices: [2], x: 12, z: 6 },
    ],
    placed: [
      { trackIndex: 0, tick: 20, x: 18, zBase: 0 },
      { trackIndex: 0, tick: 80, x: 42, zBase: 0 },
      { trackIndex: 2, tick: 40, x: 24, zBase: 6 },
    ],
  };

  it('distinguishes an undeclared instrument from explicit GM 0 in track and lead labels', () => {
    const track = { name: 'Flute', detectedInstrument: 'flute', instrument: 'acoustic grand piano' };
    expect(trackDisplayName(track)).toBe('Flute');
    expect(trackDisplayName({ ...track, program: 0 })).toContain('acoustic grand piano');
    expect(trackDisplayName({ ...track, name: '' })).toBe('长笛');
    expect(trackDisplayName({ ...track, name: '', percussion: true })).toBe('打击乐');
  });

  it('explains the staged switch, including the first trigger, capacity and actual delay', () => {
    const warning = { code: 'FORCED_STAGED_LAYOUT', tick: 20, n: 28, limit: 27, ticks: 6, x: 7, z: 28 };
    const message = warningText(sampleResult, warning);
    for (const part of ['1.00 秒', '28', '27', '全曲', '两行总线', '6 游戏刻', '0.30 秒']) {
      expect(message).toContain(part);
    }
    expect(locateWarning(sampleResult, warning)).toEqual({ x: 7, z: 28 });
    expect(warnSeverity(warning)).toBe('warn');
  });

  it('describes a dropped note accurately in the whole-track overflow notice', () => {
    const text = warningText(sampleResult, {
      code: 'INSTRUMENT_RANGE_OVERFLOW',
      trackIndex: 1,
      instrument: 'flute',
      span: 40,
      outside: 2,
      action: 'drop',
    });
    expect(text).toContain('跳过');
    expect(text).not.toContain('单独移调');
  });

  it('formats track labels as 1-based numbers', () => {
    expect(trackLabel(sampleResult, 0)).toBe('轨1「Lead」');
    expect(trackLabel(sampleResult, 1)).toBe('轨2');
    expect(trackLabel(sampleResult, 4)).toBe('轨5');
  });

  it('marks dropped out-of-range notes as warn and shifted notes as info', () => {
    expect(warnSeverity({ code: 'OUT_OF_RANGE', action: 'drop' })).toBe('warn');
    expect(warnSeverity({ code: 'OUT_OF_RANGE', action: 'warn' })).toBe('info');
    expect(warnSeverity({ code: 'OUT_OF_RANGE', action: 'octave' })).toBe('info');
    expect(warnSeverity({ code: 'OUT_OF_RANGE', action: 'clamp' })).toBe('info');
    expect(warnSeverity({ code: 'DRUM_NOTES_DROPPED' })).toBe('warn');
    expect(warnSeverity({ code: 'STARTUP_LEAD_IN' })).toBe('info');
  });

  it('locates warnings directly, by track index, and across shared preview lanes', () => {
    expect(locateWarning(sampleResult, { code: 'SPATIAL_DRIFT', x: 99, z: -4 })).toEqual({ x: 99, z: -4 });
    // Track 1 shares lane z=0 with track 0, so a dropped note on track 1 finds the nearest group on z=0.
    expect(locateWarning(sampleResult, { code: 'OUT_OF_RANGE', trackIndex: 1, tick: 75 })).toEqual({
      x: 42,
      z: 0,
    });
    expect(locateWarning(sampleResult, { code: 'OUT_OF_RANGE', trackIndex: 99, tick: 20 })).toBeNull();
  });

  it('renders readable Chinese warning text and titles including GM 1 drum drop copy', () => {
    const drumText = warningText(sampleResult, { code: 'DRUM_NOTES_DROPPED', trackIndex: 2, count: 3 });
    expect(drumText).toContain('轨3「Drums」');
    expect(drumText).toContain('GM 1');
    expect(drumText).not.toContain('底鼓/军鼓/踩镲');

    const oorText = warningText(sampleResult, {
      code: 'OUT_OF_RANGE',
      trackIndex: 0,
      tick: 20,
      midi: 108,
      action: 'drop',
    });
    expect(oorText).toContain('轨1「Lead」');
    expect(oorText).toContain('1.00 秒');
    expect(oorText).toContain('跳过');
    expect(warningTitle('OUT_OF_RANGE')).toBe('音符超出乐器音域');
  });
});
