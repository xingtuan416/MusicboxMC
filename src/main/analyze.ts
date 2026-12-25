import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseMidi } from '../core/midi/parse';
import type { SongModel, TrackModel } from '../core/midi/types';
import { assignTrack, type InstrumentMode } from '../core/palette/assignment';
import { chooseOctaveOffset } from '../core/palette/instrumentPitch';
import { coveredRange, DEFAULT_REGIONS } from '../core/palette/pitchMap';
import { summarizeSong } from './summary';
import { MAX_TRANSPOSE_SEMITONES, type AnalyzeResult, type TransposePreview } from './types';

export function analyze(song: SongModel, path: string, summaryTps?: number): AnalyzeResult {
  return summarizeSong(song, path, basename(path), summaryTps);
}

/** Count notes outside their assigned range for every supported shift without laying out blocks. */
function buildTransposePreview(tracks: readonly TrackModel[]): TransposePreview {
  const limit = MAX_TRANSPOSE_SEMITONES;
  const shifts = Array.from({ length: 2 * limit + 1 }, (_, index) => index - limit);
  const [low, high] = coveredRange(DEFAULT_REGIONS);
  const profile: TransposePreview = { limit, tracks: {} };

  for (const track of tracks) {
    if (track.channel === 9 || track.notes.length === 0) continue;
    const frequencies = new Map<number, number>();
    for (const { midi } of track.notes) frequencies.set(midi, (frequencies.get(midi) ?? 0) + 1);
    const pitches = [...frequencies].map(([midi, count]) => ({ midi, count }));
    const countOutside = (mode: InstrumentMode): number[] => {
      const { voicing } = assignTrack(track, mode);
      if (voicing.kind === 'pitch') {
        return shifts.map((shift) =>
          pitches.reduce((count, pitch) => {
            const transposed = pitch.midi + shift;
            return transposed < low || transposed > high ? count + pitch.count : count;
          }, 0),
        );
      }
      if (voicing.kind === 'drums') return shifts.map(() => 0);
      // Automatic octave fitting can undo any whole-octave shift, so the residual
      // count depends only on the pitch class of the requested shift.
      const byPitchClass = shifts.slice(limit, limit + 12).map(
        (shift) =>
          chooseOctaveOffset(
            pitches.map(({ midi, count }) => ({ midi: midi + shift, count })),
            voicing.instrument,
          ).outside,
      );
      return shifts.map((shift) => byPitchClass[((shift % 12) + 12) % 12]!);
    };
    profile.tracks[track.index] = { native: countOutside('native'), extended: countOutside('extended') };
  }
  return profile;
}

/** Read file metadata and pitch-fit counts without generating circuits. */
export function analyzeFile(path: string): AnalyzeResult {
  const song = parseMidi(readFileSync(path));
  return { ...analyze(song, path), transposePreview: buildTransposePreview(song.tracks) };
}
