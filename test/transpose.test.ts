import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Midi } from '@tonejs/midi';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseLitematic } from '../src/core/litematic/build';
import { TagType } from '../src/core/nbt/tag';
import { INSTRUMENTS, type NoteBlockInstrument } from '../src/core/palette/instruments';
import { mapPitch } from '../src/core/palette/pitchMap';
import { analyzeFile, generate } from '../src/main/service';

describe('whole-song transposition', () => {
  let directory: string;
  let path: string;

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'musicbox-transpose-'));
    path = join(directory, 'transpose.mid');
    const midi = new Midi();
    const piano = midi.addTrack();
    [27, 29, 29, 60, 102].forEach((pitch, i) => piano.addNote({ midi: pitch, time: i, duration: 0.2 }));
    const flute = midi.addTrack();
    flute.channel = 1;
    flute.instrument.number = 73;
    [60, 71, 72, 85, 85].forEach((pitch, i) => flute.addNote({ midi: pitch, time: i, duration: 0.2 }));
    const drums = midi.addTrack();
    drums.channel = 9;
    drums.addNote({ midi: 56, time: 0, duration: 0.2 });
    writeFileSync(path, Buffer.from(midi.toArray()));
  });

  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it.each(['native', 'extended'] as const)(
    'matches the %s previews with both exported backends',
    (instrumentMode) => {
      const imported = analyzeFile(path);
      const preview = imported.transposePreview!;
      expect(preview.limit).toBe(48);
      expect(Object.keys(preview.tracks)).toHaveLength(2);
      const excluded = [imported.tracks.find((track) => track.program === 73)!.index];
      for (const excludeTracks of [[], excluded]) {
        for (const shift of [-48, -13, 0, 3, 48]) {
          const expected = imported.tracks
            .filter(({ index }) => !excludeTracks.includes(index))
            .reduce(
              (count, { index }) =>
                count + (preview.tracks[index]?.[instrumentMode][preview.limit + shift] ?? 0),
              0,
            );
          for (const commandPlayback of [false, true]) {
            const { result } = generate(path, {
              instrumentMode,
              excludeTracks,
              commandPlayback,
              transposeSemitones: shift,
            });
            expect(result.success).toBe(true);
            expect(result.outOfRangeNotes).toBe(expected);
          }
        }
      }
    },
  );

  it.each(['warn', 'octave', 'clamp', 'drop'] as const)(
    'counts shifted and dropped notes once under %s, including silent shifts',
    (outOfRange) => {
      const excludeTracks = [1, 2];
      for (const commandPlayback of [false, true]) {
        const { result } = generate(path, {
          instrumentMode: 'extended',
          excludeTracks,
          commandPlayback,
          outOfRange,
        });
        expect(result.success).toBe(true);
        expect(result.outOfRangeNotes).toBe(3);
        expect(result.rangeShift.notes).toBe(outOfRange === 'drop' ? 0 : 3);
        expect(result.warnings.filter((w) => w.code === 'OUT_OF_RANGE')).toHaveLength(
          outOfRange === 'octave' ? 0 : 3,
        );
      }
    },
  );

  it('changes the actual notes and command pitches while preserving the Cow Bell', () => {
    const imported = analyzeFile(path);
    const excludeTracks = [imported.tracks.find((track) => track.program === 73)!.index];
    expect(imported.transposePreview!.tracks[0]!.extended[48]).toBe(3);
    expect(imported.transposePreview!.tracks[0]!.extended[51]).toBe(1);
    const options = { instrumentMode: 'extended', excludeTracks, transposeSemitones: 26 } as const;
    const redstone = generate(path, options);
    const command = generate(path, { ...options, commandPlayback: true });
    expect(redstone.result.stats.noteBlockCount).toBe(6);
    expect(command.result.commandPlayback?.playedNotes).toBe(6);
    expect(command.result.audition?.notes).toHaveLength(6);
    const expected = mapPitch(60 + 26);
    const notes = parseLitematic(redstone.buffer!).regions.flatMap((region) =>
      region.palette.filter((state) => state.name === 'minecraft:note_block'),
    );
    expect(notes.some((note) => note.properties?.instrument === 'cow_bell')).toBe(true);
    expect(
      notes.some((note) => {
        const instrument = note.properties?.instrument as NoteBlockInstrument;
        return INSTRUMENTS[instrument].anchorMidi === 78 && Number(note.properties?.note) === expected.note;
      }),
    ).toBe(true);
    expect(command.result.audition?.notes).toContainEqual([
      3 * command.result.audition!.tps,
      'bell',
      Number((2 ** ((expected.note - 12) / 12)).toFixed(8)),
    ]);
    const sounds = parseLitematic(command.buffer!).regions.flatMap((region) =>
      region.tileEntities.flatMap((entity) => {
        const tag = entity.value.get('Command');
        return tag?.type === TagType.String ? [tag.value] : [];
      }),
    );
    expect(sounds.some((line) => line.includes('block.note_block.cow_bell'))).toBe(true);
    expect(
      sounds.some((line) => {
        const audio = line.match(/playsound minecraft:block\.note_block\.bell record @s ~ ~ ~ 1 (\S+)$/);
        return audio && Math.abs(Number(audio[1]) - 2 ** ((expected.note - 12) / 12)) < 0.00001;
      }),
    ).toBe(true);
  });
});
