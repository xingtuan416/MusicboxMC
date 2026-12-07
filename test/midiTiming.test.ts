import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { writeMidi, type MidiEvent } from 'midi-file';
import { resolve } from 'node:path';
import { parseMidi } from '../src/core/midi/parse';
import { layout } from '../src/core/layout';
import { CoreError } from '../src/core/errors';
import { expectCoreError } from './helpers/errors';
import { song } from './helpers/song';

/**
 * MIDI files that are legal but were not handled.
 *
 * Both came out of an external review with binary fixtures. They live in the repository
 * rather than beside the review notes, because a test that reads a gitignored path runs
 * for its author and nobody else - which is exactly what happened the first time.
 */
const fixture = (name: string): Buffer => readFileSync(resolve('test/fixtures', name));

describe('MIDI timebase and tempo handling', () => {
  it.each([1, 2, 3, 4])('ignores %i padding bytes after the declared tracks', (padding) => {
    const midi = fixture('delayed-tempo.mid');
    expect(parseMidi(Buffer.concat([midi, Buffer.alloc(padding)]))).toEqual(parseMidi(midi));
  });

  it('skips a well-formed unknown chunk before a declared track', () => {
    const midi = fixture('delayed-tempo.mid');
    const headerEnd = 8 + midi.readUInt32BE(4);
    const unknown = Buffer.from([0x54, 0x45, 0x53, 0x54, 0, 0, 0, 2, 0, 0]);
    expect(
      parseMidi(Buffer.concat([midi.subarray(0, headerEnd), unknown, midi.subarray(headerEnd)])),
    ).toEqual(parseMidi(midi));
  });

  it('reports a bad MIDI header for a PNG renamed to .mid', () => {
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    expect(() => parseMidi(png)).toThrow(/mthd|bad midi/i);
  });

  it.each([
    ['a missing program number', [0, 0xc0]],
    ['an out-of-range program number', [0, 0xc0, 0x80]],
  ] as const)('rejects a program change with %s', (_label, events) => {
    const header = Buffer.from('4d546864000000060000000101e04d54726b00000000', 'hex');
    header.writeUInt32BE(events.length, 18);
    expectCoreError(() => parseMidi(Buffer.concat([header, Buffer.from(events)])), 'MIDI_TRUNCATED');
  });

  it('requires a complete header and all declared tracks', () => {
    const midi = fixture('delayed-tempo.mid');
    const shortHeader = Buffer.concat([midi.subarray(0, 13), midi.subarray(14)]);
    shortHeader.writeUInt32BE(5, 4);
    const overlongHeader = Buffer.from(midi);
    overlongHeader.writeUInt32BE(midi.length, 4);
    const missingTrack = Buffer.from(midi);
    missingTrack.writeUInt16BE(midi.readUInt16BE(10) + 1, 10);
    const headerEnd = 8 + midi.readUInt32BE(4);
    const unknown = Buffer.from('5445535400000002', 'hex');
    const truncatedChunk = Buffer.concat([midi.subarray(0, headerEnd), unknown, Buffer.alloc(1)]);
    for (const invalid of [shortHeader, overlongHeader, missingTrack, truncatedChunk]) {
      expectCoreError(() => parseMidi(invalid), 'MIDI_TRUNCATED');
    }
  });

  it('uses the last tempo at a tick and rejects a zero tempo and a truncated track', () => {
    const notes: MidiEvent[] = [
      { deltaTime: 480, type: 'noteOn', channel: 9, noteNumber: 36, velocity: 100 },
      { deltaTime: 0, meta: true, type: 'endOfTrack' },
    ];
    const bytes = (tempo: number) =>
      Uint8Array.from(
        writeMidi({
          header: { format: 1, numTracks: 1, ticksPerBeat: 480 },
          tracks: [
            [
              { deltaTime: 0, type: 'setTempo', microsecondsPerBeat: 500_000, meta: true },
              { deltaTime: 0, type: 'setTempo', microsecondsPerBeat: tempo, meta: true },
              { deltaTime: 0, type: 'programChange', channel: 9, programNumber: 1 },
              ...notes,
            ],
          ],
        }),
      );
    const parsed = parseMidi(bytes(1_000_000));
    expect(parsed.baseBpm).toBe(60);
    expect(parsed.tempos).toHaveLength(1);
    expect(parsed.tracks[0]).toMatchObject({ instrument: expect.any(String), notes: [{ timeSec: 1 }] });
    expectCoreError(() => parseMidi(bytes(0)), 'MIDI_INVALID_TIMING');
    expectCoreError(() => parseMidi(bytes(1_000_000).slice(0, -1)), 'MIDI_TRUNCATED');
  });
  it('does not create tracks for setup events and retains an attack at end of track', () => {
    const events: MidiEvent[] = [
      { deltaTime: 0, meta: true, type: 'channelPrefix', channel: 2 },
      { deltaTime: 0, type: 'controller', channel: 0, controllerType: 7, value: 100 },
      { deltaTime: 0, type: 'programChange', channel: 0, programNumber: 40 },
      { deltaTime: 0, type: 'noteOn', channel: 0, noteNumber: 60, velocity: 100 },
      { deltaTime: 480, meta: true, type: 'endOfTrack' },
    ];
    const bytes = writeMidi({ header: { format: 1, numTracks: 1, ticksPerBeat: 480 }, tracks: [events] });
    const parsed = parseMidi(Uint8Array.from(bytes));
    expect(parsed.tracks).toHaveLength(1);
    expect(parsed.tracks[0]).toMatchObject({ program: 40, notes: [{ midi: 60, durationSec: 0.5 }] });
  });
  it('refuses an SMPTE timebase instead of producing NaN times', () => {
    // SMPTE division has no ticks-per-quarter-note, so the library leaves ppq undefined
    // and every time becomes NaN. That used to send the layout into an infinite loop.
    expectCoreError(() => parseMidi(fixture('smpte.mid')), 'MIDI_UNSUPPORTED_TIMEBASE');
  });

  it('measures the opening of a song at the default tempo when the first tempo starts late', () => {
    // PPQ 480, first tempo at tick 480 (60 BPM), notes at ticks 240 and 480. The span
    // before the first tempo plays at the specification's 120 BPM, so the notes are at
    // 0.25s and 0.5s. Measuring that span at 60 BPM put the second note at 1.0s.
    const parsed = parseMidi(fixture('delayed-tempo.mid'));
    expect(parsed.ppq).toBe(480);
    expect(parsed.tempos[0]).toMatchObject({ ticks: 0, bpm: 120 });
    const times = parsed.tracks.flatMap((track) => track.notes.map((note) => note.timeSec));
    expect(times).toEqual([0.25, 0.5]);
  });

  it('keeps the declared tempo after the late one', () => {
    const parsed = parseMidi(fixture('delayed-tempo.mid'));
    expect(parsed.tempos).toHaveLength(2);
    expect(parsed.tempos[1]).toMatchObject({ ticks: 480, bpm: 60 });
  });

  it('refuses a tick that cannot be laid out, rather than looping forever', () => {
    // A hand-built model, since the parser now rejects the ways this could arise. The
    // point is that the layout fails instead of spinning: the grouping loop compares
    // times with `===`, and `NaN === NaN` never advances it.
    const broken = song([{ tick: 0, midi: 60 }]);
    broken.tracks[0]!.notes[0]!.timeSec = Number.NaN;
    expectCoreError(() => layout(broken), 'LAYOUT_INVALID_TICK');
  });

  it('reports the failing track for an invalid tick', () => {
    const broken = song([{ tick: 0, midi: 60 }]);
    broken.tracks[0]!.notes[0]!.timeSec = Number.NaN;
    try {
      layout(broken);
      expect.unreachable('layout should have refused the tick');
    } catch (error) {
      expect(error).toBeInstanceOf(CoreError);
      expect((error as CoreError).details.track).toBe(0);
    }
  });
});
