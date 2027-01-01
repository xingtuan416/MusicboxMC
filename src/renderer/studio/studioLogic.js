// Pure, DOM-free helpers for studio UI policies: sample syncing, light settings diffing,
// review summary classification, wheel/trackpad gesture interpretation, preview scoping,
// and unsupported file format classification.
import { defaults } from './settings.js';
import { penPreviewLimit } from './session.js';
import { analyzePowerSources, isCustomWirePowered } from './wirePlan.js';

export const MIX_FIELDS = Object.keys(defaults()).filter(
  (k) => !['custom', 'excludeTracks', 'preset', 'sampleAutoSync'].includes(k),
);
export const LIGHT_MIX_FIELDS = new Set(['author', 'sample', 'sampleAutoSync']);

export function copyLightSettings(target, source) {
  let changed = false;
  for (const field of LIGHT_MIX_FIELDS) {
    if (target[field] === source[field]) continue;
    target[field] = source[field];
    changed = true;
  }
  return changed;
}

function sameMapEntries(a, b) {
  const keysA = Object.keys(a || {});
  const keysB = Object.keys(b || {});
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => a[k] === b[k]);
}

function sameNumberList(a, b) {
  const listA = [...(a || [])].sort((x, y) => x - y);
  const listB = [...(b || [])].sort((x, y) => x - y);
  return listA.length === listB.length && listA.every((v, i) => v === listB[i]);
}

/** Return true only when at least one setting that changes the generated circuit or note voicing differs. */
export function hasLayoutSettingChanges(before, after) {
  if (!before || !after) return true;
  for (const k of MIX_FIELDS) {
    if (LIGHT_MIX_FIELDS.has(k)) continue;
    if (before[k] !== after[k]) return true;
  }
  if ((before.leadTrackIndex ?? null) !== (after.leadTrackIndex ?? null)) return true;
  if (!sameMapEntries(before.custom, after.custom)) return true;
  if (!sameNumberList(before.excludeTracks, after.excludeTracks)) return true;
  return false;
}

/** Decide whether the simulated piano pack switch should follow the layout's pack recommendation. */
export function resolveSyncedSample(currentSample, recommendedPack, autoSync) {
  return autoSync ? Boolean(recommendedPack) : Boolean(currentSample);
}

/**
 * Determine how a single source track maps to physical lines in a redstone model.
 * Tracks that share a physical lane with another source track are never guessed by lane index.
 * @param {any} model
 * @param {number} trackId
 * @returns {{ kind: 'command' | 'excluded' | 'merged' | 'live'; lines: number[] }}
 */
export function classifySoloTrack(model, trackId) {
  if (!model) return { kind: 'merged', lines: [] };
  if (model.cfg?.commandPlayback) return { kind: 'command', lines: [] };
  if ((model.cfg?.excludeTracks || []).includes(trackId)) return { kind: 'excluded', lines: [] };
  if (!Array.isArray(model.laneSources)) return { kind: 'merged', lines: [] };
  const lines = [];
  for (let i = 0; i < model.laneSources.length; i++) {
    const sources = model.laneSources[i];
    if (!Array.isArray(sources) || !sources.includes(trackId)) continue;
    if (sources.length > 1) return { kind: 'merged', lines: [] };
    lines.push(i);
  }
  return { kind: 'live', lines };
}

/**
 * Resolve how single-track solo audition should obtain its notes:
 * - Unchanged generation settings: use live edited events when the track maps uniquely to its lines;
 *   fall back to original-track generation only when tracks were merged/shared, excluded, or in command mode.
 * - Changed generation settings: mirror the pending draft preview when uniquely mapped, else calculate with draft.
 * @param {any} model
 * @param {any} draft
 * @param {any} previewData
 * @param {any[]} events
 * @param {number} trackId
 * @returns {{ mode: 'notes'; notes: any[]; tps: number; originalLabel: false } | { mode: 'calculate'; originalLabel: boolean }}
 */
export function resolveSoloAudition(model, draft, previewData, events, trackId) {
  const unchanged = Boolean(model && previewData === model && !hasLayoutSettingChanges(model.cfg, draft));
  if (unchanged) {
    const cls = classifySoloTrack(model, trackId);
    if (cls.kind === 'live') {
      const lineSet = new Set(cls.lines);
      const notes = (events || []).filter((n) => lineSet.has(n.line ?? n.lane));
      return { mode: 'notes', notes, tps: model.cfg.baseTps, originalLabel: false };
    }
    return { mode: 'calculate', originalLabel: cls.kind === 'merged' };
  }
  if (
    previewData &&
    !draft?.commandPlayback &&
    !(draft?.excludeTracks || []).includes(trackId) &&
    Array.isArray(previewData.laneSources)
  ) {
    const cls = classifySoloTrack(previewData, trackId);
    if (cls.kind === 'live') {
      const laneSet = new Set(cls.lines);
      const notes = (previewData.notes || []).filter((n) => laneSet.has(n.lane));
      return { mode: 'notes', notes, tps: previewData.cfg?.baseTps ?? draft.baseTps, originalLabel: false };
    }
  }
  return { mode: 'calculate', originalLabel: false };
}

const RANGE_REPORT_CODES = new Set(['OUT_OF_RANGE', 'INSTRUMENT_RANGE_OVERFLOW']);
const powerSourceCache = new WeakMap();

/**
 * @typedef {{
 *   hasNotes: boolean;
 *   totalWires: number;
 *   poweredWires: number;
 *   unpoweredWires: number;
 *   unpoweredNoteWires?: number;
 *   unpoweredEmptyWires?: number;
 *   unpoweredNoteCount?: number;
 * }} WirePowerSummary
 */

function cachedPowerSources(model) {
  const entry = powerSourceCache.get(model);
  if (
    entry &&
    entry.cells === model.cells &&
    entry.palette === model.palette &&
    entry.button === model.button
  ) {
    return entry.powered;
  }
  const { powered } = analyzePowerSources(model.cells, model.palette, model.button);
  powerSourceCache.set(model, {
    cells: model.cells,
    palette: model.palette,
    button: model.button,
    powered,
  });
  return powered;
}

/**
 * Summarize whether a redstone circuit has notes and distinguish unpowered custom wires
 * that carry notes from isolated empty wires that do not affect any note.
 * @param {any} model
 * @param {any[]} [customWires]
 * @param {any[]} [events]
 * @returns {WirePowerSummary | null}
 */
export function summarizeWirePower(model, customWires = [], events = model?.notes) {
  if (!model) return null;
  const wires = customWires || [];
  const list = events || model.notes || [];
  const hasNotes = Boolean(list.length);
  if (!wires.length || model.cfg?.commandPlayback || !model.button) {
    return {
      hasNotes,
      totalWires: wires.length,
      poweredWires: 0,
      unpoweredWires: 0,
      unpoweredNoteWires: 0,
      unpoweredEmptyWires: 0,
      unpoweredNoteCount: 0,
    };
  }
  const powered = cachedPowerSources(model);
  const notesByLine = new Map();
  for (const n of list) {
    const line = n.line ?? model.lanes?.[n.lane]?.[4] ?? n.lane;
    notesByLine.set(line, (notesByLine.get(line) || 0) + 1);
  }

  let poweredWires = 0;
  const unpoweredList = [];
  for (const wire of wires) {
    if (isCustomWirePowered(wire, powered)) {
      poweredWires++;
    } else {
      const wireNotes = wire.lane?.line != null ? notesByLine.get(wire.lane.line) || 0 : 0;
      unpoweredList.push({ wire, wireNotes });
    }
  }

  const parents = model.wireParents || {};
  const feedsNotes = new Set();
  for (const { wire, wireNotes } of unpoweredList) {
    if (wireNotes <= 0) continue;
    let cur = parents[wire.id];
    const seen = new Set([wire.id]);
    while (cur != null && !seen.has(cur)) {
      seen.add(cur);
      feedsNotes.add(cur);
      cur = parents[cur];
    }
  }

  let unpoweredNoteWires = 0;
  let unpoweredEmptyWires = 0;
  let unpoweredNoteCount = 0;
  for (const { wire, wireNotes } of unpoweredList) {
    if (wireNotes > 0) {
      unpoweredNoteWires++;
      unpoweredNoteCount += wireNotes;
    } else if (!feedsNotes.has(wire.id)) {
      unpoweredEmptyWires++;
    }
  }
  return {
    hasNotes,
    totalWires: wires.length,
    poweredWires,
    unpoweredWires: unpoweredList.length,
    unpoweredNoteWires,
    unpoweredEmptyWires,
    unpoweredNoteCount,
  };
}

/**
 * @param {any} model
 * @param {string} [simError]
 * @param {WirePowerSummary | null} [wirePower]
 * @returns {string[]}
 */
export function riskMessagesFor(model, simError = '', wirePower = null) {
  if (!model) return [];
  const list = [];
  if (model.outside > 0) {
    const policy =
      { warn: '按八度移回', clamp: '取最近音高', drop: '已跳过' }[model.cfg.outOfRange] ||
      model.cfg.outOfRange;
    list.push(model.outside + ' 个音超出音域（' + policy + '）');
  }
  if (model.pack) list.push('扩展钢琴建议搭配资源包');
  if (!model.cfg.autoWire && !model.cfg.commandPlayback) list.push('未接线，需手动同步启动');
  if (wirePower && !model.cfg.commandPlayback) {
    if (!wirePower.hasNotes && wirePower.totalWires > 0) {
      list.push('当前只有线路，没有可播放的音符');
      if (wirePower.unpoweredWires > 0) {
        list.push('有 ' + wirePower.unpoweredWires + ' 条自绘红石线未接电源');
      }
    } else if (wirePower.hasNotes) {
      const noteWires =
        wirePower.unpoweredNoteWires ??
        (wirePower.unpoweredEmptyWires == null ? wirePower.unpoweredWires : 0);
      const emptyWires = wirePower.unpoweredEmptyWires ?? 0;
      const noteCount = wirePower.unpoweredNoteCount ?? 0;
      if (noteWires > 0) {
        list.push(
          '有 ' +
            noteWires +
            ' 条带音符的自绘红石线未接电源' +
            (noteCount > 0 ? '（' + noteCount + ' 个音不会触发）' : ''),
        );
      }
      if (emptyWires > 0) {
        list.push(
          (noteWires > 0 ? '另有 ' : '有 ') +
            emptyWires +
            ' 条未接电源的空红石线' +
            (noteWires > 0 || simError ? '' : '（不影响现有音符）'),
        );
      }
    }
  }
  if (simError && !model.cfg.commandPlayback) list.push('模拟异常：' + simError);
  return list;
}

/**
 * @param {any} model
 * @param {string} [simError]
 * @param {WirePowerSummary | null} [wirePower]
 */
export function reviewCounts(model, simError = '', wirePower = null) {
  if (!model) {
    return {
      risks: [],
      extraRisks: [],
      technicalReports: [],
      attentionCount: 0,
      technicalCount: 0,
    };
  }
  const risks = riskMessagesFor(model, simError, wirePower);
  const reports = model.reports || [];
  const suppressRangeReports = (model.outside || 0) > 0;
  const extraRisks = [];
  const technicalReports = [];
  for (const item of reports) {
    if (item.risk && !(suppressRangeReports && RANGE_REPORT_CODES.has(item.code))) {
      extraRisks.push(item);
    } else {
      technicalReports.push(item);
    }
  }
  return {
    risks,
    extraRisks,
    technicalReports,
    attentionCount: risks.length + extraRisks.length,
    technicalCount: technicalReports.length,
  };
}

/**
 * Build the concise startup heading and tip shown after exporting or in the play guide.
 * @param {any} model
 * @param {WirePowerSummary | null} [wirePower]
 * @param {{ simDone?: boolean; verified?: boolean; simError?: string }} [simStatus]
 * @returns {{ start: string; tip: string }}
 */
export function exportGuidanceFor(model, wirePower = null, simStatus = null) {
  const cmd = Boolean(model?.cfg.commandPlayback);
  const separate = Boolean(model && !model.cfg.autoWire && !cmd);
  const btn = model?.button;
  const btnPos = btn ? '（相对坐标 ' + [btn.x, btn.y, btn.z].join(', ') + '）' : '';
  const tps = Number(model?.cfg.baseTps) || 20;
  const tpsNote = tps !== 20 ? ' 当前基准 TPS 为 ' + tps + '，播放前请先执行 /tick rate ' + tps + '。' : '';

  if (cmd) {
    return {
      start: '运行命令播放器',
      tip:
        '粘贴时保留方块数据并启用命令方块，按 Start / Restart 启动（maxCommandChainLength 需大于 ' +
        model.chain +
        '）。' +
        tpsNote,
    };
  }
  if (model && wirePower && !wirePower.hasNotes && wirePower.totalWires > 0) {
    if (wirePower.unpoweredWires > 0 && wirePower.poweredWires === 0) {
      return {
        start: '先接通电源并添加音符',
        tip: '当前只有线路，没有可播放的音符，且线路未接电源；按下起点按钮不会发声，请先连接电源并添加音符。',
      };
    }
    if (wirePower.unpoweredWires > 0) {
      return {
        start: '先添加音符并接通未供电线路',
        tip:
          '当前只有线路，没有可播放的音符，且有 ' +
          wirePower.unpoweredWires +
          ' 条线路未接电源；添加音符并接通电源后再启动。',
      };
    }
    return {
      start: '添加音符后再启动',
      tip:
        '当前只有线路，没有可播放的音符；线路已接通起点金块按钮' + btnPos + '，添加音符后再按按钮即可播放。',
    };
  }
  if (separate) {
    return {
      start: '连接各条线路',
      tip: '已关闭自动接线，请在电路起点给各入口同一刻供电。' + tpsNote,
    };
  }
  const unpoweredNoteWires =
    wirePower?.unpoweredNoteWires ??
    (wirePower?.unpoweredEmptyWires == null ? (wirePower?.unpoweredWires ?? 0) : 0);
  const unpoweredEmptyWires = wirePower?.unpoweredEmptyWires ?? 0;
  const simError = simStatus?.simError || '';
  if (model && wirePower && unpoweredNoteWires > 0) {
    return {
      start: '先补接未供电的线路',
      tip:
        '有 ' +
        unpoweredNoteWires +
        ' 条带音符的自绘红石线未接电源，按下起点按钮' +
        btnPos +
        '不会触发对应音符；请先接通电源后再播放。' +
        tpsNote,
    };
  }
  if (model && simError) {
    return {
      start: '先检查红石信号异常',
      tip:
        '本轮红石模拟发现异常（' +
        simError +
        '），按下起点金块按钮' +
        btnPos +
        '可能无法按预期触发全部音符；请先检查电路后再播放。' +
        (unpoweredEmptyWires > 0 ? ' 另有 ' + unpoweredEmptyWires + ' 条空红石线未接电源。' : '') +
        tpsNote,
    };
  }
  if (model && wirePower && unpoweredEmptyWires > 0) {
    return {
      start: '按下起点的金块按钮',
      tip:
        '金块启动按钮位于电路起点' +
        btnPos +
        '，按一次即可启动。另有 ' +
        unpoweredEmptyWires +
        ' 条空红石线未接电源，不影响现有音符播放。' +
        tpsNote,
    };
  }
  return {
    start: '按下起点的金块按钮',
    tip: '金块启动按钮位于电路起点' + btnPos + '，按一次即可启动。' + tpsNote,
  };
}

export function reviewEditTarget(model) {
  if (!model) return { isPrefs: true, focusId: null };
  if (model.dropped > 0) return { isPrefs: true, focusId: 'outOfRange' };
  if (model.outside > 0) return { isPrefs: false, focusId: 'instrumentMode' };
  if (model.pack) return { isPrefs: false, focusId: 'instrumentMode' };
  if (!model.cfg.autoWire && !model.cfg.commandPlayback) return { isPrefs: true, focusId: 'autoWire' };
  if (model.cfg.commandPlayback) return { isPrefs: true, focusId: 'commandChainBudget' };
  return { isPrefs: true, focusId: null };
}

/**
 * Interpret a wheel/trackpad event into either a smooth zoom factor, a horizontal pan delta, or a no-op.
 * Guarantees deltaY === 0 never triggers zooming, and keeps mouse wheel notches responsive while
 * making continuous trackpad scrolling smooth.
 */
export function wheelAction(e, scale, viewHeight = 460) {
  const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? viewHeight || 460 : 1;
  const dx = (e.deltaX || 0) * unit;
  const dy = (e.deltaY || 0) * unit;
  if (dy === 0) {
    if (dx !== 0 && !e.ctrlKey) return { kind: 'pan', dx };
    return { kind: 'none' };
  }
  if (!e.ctrlKey && Math.abs(dx) > Math.abs(dy) * 1.5) {
    return { kind: 'pan', dx };
  }
  const rate = e.ctrlKey ? 0.006 : 0.002;
  const clamped = Math.min(240, Math.max(-240, dy));
  return { kind: 'zoom', nextScale: scale * Math.exp(-clamped * rate) };
}

/** Unified local-slice preview predicate shared by pencil and drag previews. */
export function useLocalPreview(noteCount, customWires) {
  return !(customWires?.length > 0) && noteCount > penPreviewLimit;
}

/**
 * Collect the unique sample bank/key pairs required by the opening playback window so
 * playback can anchor its shared clock only after those samples decode, without blocking
 * on unrelated instruments.
 *
 * @template {{ t: number; key: string; original?: boolean }} T
 * @param {readonly T[]} notes
 * @param {{
 *   startIndex?: number;
 *   tps?: number;
 *   speed?: number;
 *   horizonSec?: number;
 *   usePiano?: boolean;
 *   hasPiano?: (key: string) => boolean;
 * }} [opts]
 * @returns {Array<{ bank: 'vanilla' | 'piano'; key: string }>}
 */
export function openingSampleKeys(
  notes,
  { startIndex = 0, tps = 20, speed = 1, horizonSec = 1.2, usePiano = false, hasPiano = () => false } = {},
) {
  if (!notes?.length || startIndex < 0 || startIndex >= notes.length) return [];
  const rate = Math.max(1e-6, (Number(tps) || 20) * (Number(speed) || 1));
  const firstTick = notes[startIndex].t;
  const maxTick = firstTick + Math.max(0, horizonSec) * rate;
  const seen = new Set();
  const out = [];
  for (let i = startIndex; i < notes.length; i++) {
    const n = notes[i];
    if (n.t > maxTick && n.t !== firstTick) break;
    const bank = !n.original && usePiano && hasPiano(n.key) ? 'piano' : 'vanilla';
    const id = bank + ':' + n.key;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ bank, key: n.key });
  }
  return out;
}

/**
 * Bounded lookahead scheduler for standalone auditions (mixer preview, track solo, selection).
 * Pre-schedules a finite window onto the audio clock so short UI stalls never drop notes,
 * shifts the timeline anchor forward if a severe stall exceeds lookahead so overdue ticks never
 * pile up at one instant, and always keeps simultaneous chord notes on the exact same timestamp.
 *
 * @template {{ t: number }} T
 * @param {readonly T[]} notes
 * @param {{
 *   tps?: number;
 *   now: () => number;
 *   schedule: (note: T, at: number) => void;
 *   leadIn?: number;
 *   lookahead?: number;
 *   maxAhead?: number;
 *   resumeLead?: number;
 *   tail?: number;
 * }} opts
 */
export function createSequenceScheduler(
  notes,
  { tps = 20, now, schedule, leadIn = 0.05, lookahead = 1.0, maxAhead = 96, resumeLead = 0.02, tail = 0.9 },
) {
  if (!notes?.length) {
    return {
      feed: () => true,
      stop: () => {},
      get finished() {
        return true;
      },
    };
  }
  let startAt = now() + leadIn - notes[0].t / tps;
  let index = 0;
  let stopped = false;
  const queuedUntil = [];

  const feed = () => {
    if (stopped) return true;
    const currentTime = now();
    while (queuedUntil.length && queuedUntil[0] <= currentTime) queuedUntil.shift();

    while (index < notes.length) {
      if (queuedUntil.length >= maxAhead) break;
      const tick = notes[index].t;
      let at = startAt + tick / tps;
      if (at < currentTime) {
        startAt += currentTime + resumeLead - at;
        at = startAt + tick / tps;
      }
      if (at > currentTime + lookahead) break;
      while (index < notes.length && notes[index].t === tick) {
        schedule(notes[index], at);
        queuedUntil.push(at);
        index++;
      }
    }

    if (index === notes.length && currentTime > startAt + notes[notes.length - 1].t / tps + tail) {
      stopped = true;
      return true;
    }
    return false;
  };

  return {
    feed,
    stop() {
      stopped = true;
      queuedUntil.length = 0;
    },
    get finished() {
      return stopped;
    },
  };
}

const AUDIO_EXTENSIONS = new Set(['mp3', 'flac', 'wav', 'm4a', 'ogg', 'ncm']);

export function classifyUnsupportedFile(filename, mimeType = '') {
  const name = String(filename || '').trim();
  const match = /\.([^.]+)$/.exec(name);
  const ext = match ? match[1].toLowerCase() : '';
  const upper = ext ? '.' + ext.toUpperCase() : '音频';
  const isAudio =
    AUDIO_EXTENSIONS.has(ext) ||
    (/^audio\//i.test(mimeType || '') && !/^audio\/(?:x-)?midi?$/i.test(mimeType || ''));

  if (isAudio) {
    return {
      kind: 'audio',
      title: '请使用 MIDI 乐谱，而不是音频文件',
      reason:
        upper +
        ' 是声音录音，音符盒需要记录音符的 MIDI 乐谱（.mid / .midi）。\n' +
        '常见区别：音频不可导入；.mid/.midi 为乐谱；.musicbox 为可编辑工程；.litematic 为游戏投影。',
      showTerms: true,
      note: '想听鼓点和伴奏，优先试试搜索「多轨」。',
    };
  }
  if (ext === 'nbs') {
    return {
      kind: 'nbs',
      title: '暂不支持直接导入 .nbs 文件',
      reason: '.nbs 是 Note Block Studio 工程，请先在软件中导出为 .mid 乐谱，或搜索同名 MIDI。',
      showTerms: true,
      note: '支持导入 .mid / .midi 乐谱与 .musicbox 工程。',
    };
  }
  if (ext === 'litematic') {
    return {
      kind: 'litematic',
      title: '.litematic 是放进游戏用的投影文件',
      reason:
        '请将 .litematic 放进游戏目录的 schematics 文件夹使用。如需继续编辑，请导入原始 .mid 或 .musicbox 工程。',
      showTerms: false,
      note: '.litematic 给游戏加载；.musicbox 给本软件继续编辑。',
    };
  }
  return {
    kind: 'other',
    title: '暂不支持这种文件格式',
    reason:
      '请导入 .mid / .midi 乐谱或 .musicbox 工程。\n' +
      '音频（MP3/FLAC/WAV 等）不能直接导入；.litematic 是放进游戏使用的成品投影。',
    showTerms: false,
    note: '支持拖入或点击选择 .mid、.midi 和 .musicbox 文件。',
  };
}
