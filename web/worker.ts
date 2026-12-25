import { parseMidi } from '../src/core/midi/parse';
import { prepareSong } from '../src/main/pipeline';
import { describeCoreError } from '../src/main/messages';
import type { GenerateOptions } from '../src/main/types';

type Job = { file: File; options: GenerateOptions };

// Each worker owns one immutable file/configuration pair. Termination cancels outstanding calculations.
self.onmessage = async ({ data: { file, options } }: MessageEvent<Job>) => {
  try {
    const song = parseMidi(new Uint8Array(await file.arrayBuffer()));
    const count = song.tracks.reduce((sum, t) => sum + t.notes.length, 0);
    if (!count) throw new Error('乐谱中没有可播放的音符。');
    if (count > 100000 || song.tracks.length > 512)
      throw new Error('网页版支持最多 10 万个音符、512 条音轨。请分段或使用桌面版。');
    const { result, encode } = prepareSong(song, file.name, file.name, options);
    if (!result.success || !encode) {
      self.postMessage({ error: result.error, tracks: result.tracks });
      return;
    }
    const stream = new Blob([encode()]).stream().pipeThrough(new CompressionStream('gzip'));
    const blob = await new Response(stream).blob();
    // The canvas uses mapped notes. Do not copy the much larger sparse block grid to the UI.
    const {
      song: summary,
      tracks,
      trackInstruments,
      startInputs,
      startWiring,
      audition,
      outOfRangeNotes,
      resourcePackRecommended,
      commandPlayback,
      smartSelection,
      rangeShift,
      preview,
      regions,
      warnings,
    } = result;
    const byCode = new Map();
    for (const warning of warnings) {
      const existing = byCode.get(warning.code);
      if (existing) existing.count++;
      else byCode.set(warning.code, { warning, count: 1 });
    }
    self.postMessage({
      blob,
      song: summary,
      tracks,
      trackInstruments,
      startInputs,
      startWiring,
      audition,
      outOfRangeNotes,
      resourcePackRecommended,
      commandPlayback,
      smartSelection,
      rangeShift,
      size: preview.size,
      blocks: regions.reduce((total, r) => total + r.blockCount, 0),
      warnings: [...byCode.values()],
    });
  } catch (error) {
    const message = describeCoreError(error);
    self.postMessage({
      error: /bad midi|MThd|unexpected|unrecognised|running status/i.test(message)
        ? '文件无法解析。请选择完整的 .mid 或 .midi 乐谱。'
        : message,
    });
  }
};
