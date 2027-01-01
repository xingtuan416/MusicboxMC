import { parseMidi } from '../src/core/midi/parse';
import { INSTRUMENTS } from '../src/core/palette/instruments';
import { type ScoreNote, MAX_SCORE_NOTES } from '../src/core/editor/score';
import type { RepeaterEdit } from '../src/core/editor/repeaters';
import type { CustomWire } from '../src/core/editor/customWire';
import { prepareEditor, type VoiceEdit } from '../src/main/editor';
import { describeCoreError } from '../src/main/messages';
import type { GenerateOptions, GenerateResult } from '../src/main/types';
import { warningTitle, warningText, warnSeverity, locateWarning } from '../src/renderer/warningText.js';

type Config = Omit<GenerateOptions, 'instrumentMode'> & {
  instrumentMode?: GenerateOptions['instrumentMode'] | 'auto';
  merge?: 'auto' | 'off' | 'same' | 'force';
  custom?: GenerateOptions['instrumentOverrides'];
};
interface BuildJob {
  file: File;
  cfg: Config;
  layout: GenerateOptions['redstoneLayout'];
  score?: ScoreNote[];
  laneNames?: string[];
  bpm?: number;
  repeaters?: RepeaterEdit[];
  customWires?: CustomWire[];
  previewOnly?: boolean;
}
type Job = BuildJob | { save: VoiceEdit[]; repeaters?: RepeaterEdit[]; name?: string; author?: string };

interface Report {
  code: string;
  title: string;
  risk: boolean;
  count: number;
  details: string[];
  firstCell: { x: number; z: number } | null;
}

function reportsFor(result: GenerateResult) {
  const groups = new Map<string, Report>();
  let dropped = 0;
  for (const w of result.warnings) {
    if (w.code === 'OUT_OF_RANGE' && w.action === 'drop') dropped++;
    let entry = groups.get(w.code);
    if (!entry) {
      entry = {
        code: w.code,
        title: warningTitle(w.code),
        risk: warnSeverity(w) === 'warn' || w.code === 'OUT_OF_RANGE',
        count: 0,
        details: [],
        firstCell: null,
      };
      groups.set(w.code, entry);
    }
    entry.count++;
    if (!entry.firstCell && !result.commandPlayback) entry.firstCell = locateWarning(result, w) ?? null;
    if (entry.details.length < 5) entry.details.push(warningText(result, w));
  }
  return { reports: [...groups.values()], dropped };
}

function optionsFrom({ cfg, layout }: BuildJob): GenerateOptions {
  return {
    ...cfg,
    instrumentMode: cfg.instrumentMode === 'auto' ? undefined : cfg.instrumentMode,
    instrumentOverrides: cfg.custom,
    redstoneLayout: layout,
    smartSelection: cfg.merge === 'auto',
    mergeSameInstrument: cfg.merge === 'same',
    forceMergeSameInstrument: cfg.merge === 'force',
    autoInstrument: cfg.instrumentMode === 'auto',
  };
}

async function importSong(file: File) {
  if (file.size > 50 * 1024 * 1024) throw new Error('MIDI 文件大小超过 50 MiB，请分段后再导入。');
  const song = parseMidi(new Uint8Array(await file.arrayBuffer()));
  const count = song.tracks.reduce((sum, t) => sum + t.notes.length, 0);
  if (!count) throw new Error('乐谱中没有可播放的音符。');
  if (count > MAX_SCORE_NOTES || song.tracks.length > 512)
    throw new Error('最多支持 10 万个音符和 512 条音轨，请分段导入。');
  return song;
}

// Keep the encoder and its validated note-to-block references in this worker.
// A replacement file, mixer change or cancelled edit terminates the entire job.
let encode: ReturnType<typeof prepareEditor>['encode'] | undefined;
self.onmessage = async ({ data }: MessageEvent<Job>) => {
  try {
    if ('save' in data) {
      if (!encode) throw new Error('投影尚未生成');
      const stream = new Blob([encode(data.save, data.name, data.repeaters, data.author)])
        .stream()
        .pipeThrough(new CompressionStream('gzip'));
      self.postMessage({ blob: await new Response(stream).blob() });
      return;
    }
    encode = undefined;
    const { file, cfg, score, laneNames, bpm, repeaters, customWires } = data;
    const input = score
      ? { score, laneNames, bpm, repeaters, customWires }
      : { song: await importSong(file), repeaters, customWires };
    const prepared = prepareEditor(input, file.name, optionsFrom(data));
    const { result, view } = prepared;
    if (data.previewOnly) {
      self.postMessage(view, { transfer: [view.cells.buffer] });
      return;
    }
    const sources =
      input.song?.tracks
        .filter((t) => t.notes.length)
        .map((t) => {
          const bars: number[] = Array(42).fill(0);
          const dur = Math.max(0.001, input.song.durationSec);
          for (const n of t.notes) {
            const col = Math.min(41, Math.floor((n.timeSec / dur) * 42));
            bars[col] = (bars[col] ?? 0) + 1;
          }
          return { i: t.index, name: t.name || '音轨 ' + (t.index + 1), count: t.notes.length, bars };
        }) ?? [];
    encode = prepared.encode;
    self.postMessage(
      {
        ...view,
        ...reportsFor(result),
        sources,
        cfg,
        voices: result.trackInstruments,
        outside: result.outOfRangeNotes ?? 0,
        pack: !!result.resourcePackRecommended,
        chain: result.commandPlayback?.chainLength ?? null,
        size: result.preview.size,
        origin: result.preview.origin,
        info: result.song,
        defs: INSTRUMENTS,
        tracks: result.tracks,
        ticks: result.stats.tickCount,
        routing: result.smartSelection,
      },
      { transfer: [view.cells.buffer] },
    );
  } catch (e) {
    const message = describeCoreError(e);
    self.postMessage({
      error: /bad midi|MThd|unexpected|unrecognised|running status/i.test(message)
        ? '文件无法解析。请选择完整的 .mid 或 .midi 乐谱。'
        : message,
    });
  }
};
