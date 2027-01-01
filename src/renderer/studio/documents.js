import { studio } from './session.js';
import { desktop, readMidiBytes, projectSource, readable, downloadBlob } from './platform.js';
import { parseProject, stringifyProject, projectLimit } from './projectFile.js';
import { blankModel } from './sketch.js';
import { baseNoteData } from './history.js';
import { repeaterList } from './repeaters.js';
import { $, on, toast } from './ui.js';
import { pause } from './playback.js';
import { refreshExportControls } from './files.js';

let saved = null;

function normalizedSettings(cfg) {
  const out = {};
  for (const key of Object.keys(cfg).sort()) {
    const val = cfg[key];
    if (val === undefined) continue;
    if (key === 'custom' && val && typeof val === 'object') {
      const custom = {};
      for (const k of Object.keys(val).sort((a, b) => Number(a) - Number(b))) custom[k] = val[k];
      out[key] = custom;
    } else if (key === 'excludeTracks' && Array.isArray(val)) {
      out[key] = [...val].sort((a, b) => a - b);
    } else {
      out[key] = val;
    }
  }
  return JSON.stringify(out);
}

// MIDI projects reopen in the selected layout's native block order, which
// can differ from the stable note IDs used by the current undo history.
function projectNote(n) {
  const note = baseNoteData(n);
  note.uid = n.sourceUid ?? n.uid;
  return note;
}

function scoreSnapshot() {
  if (!studio.sketch && !studio.edit.size) return null;
  const rows = studio.events
    .map((n) => {
      const b = projectNote(n);
      return [b.uid, b.line, b.tick, b.key, b.n];
    })
    .sort((a, b) => a[0] - b[0]);
  return JSON.stringify(rows);
}

function repeatersSnapshot() {
  const list = repeaterList().sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z);
  return JSON.stringify(list);
}

function wiresSnapshot() {
  const list = [...(studio.customWires || [])].sort((a, b) => a.id - b.id);
  return JSON.stringify(list);
}

function checkpoint() {
  const hasScore = studio.sketch || studio.edit.size > 0;
  return {
    docId: studio.docId,
    name: studio.file?.name || '',
    settings: normalizedSettings(studio.model.cfg),
    spacing: studio.spacing,
    bpm: studio.model.info?.baseBpm ?? 120,
    lanes: hasScore ? JSON.stringify((studio.laneNames || []).map((s) => s.slice(0, 240))) : null,
    score: scoreSnapshot(),
    repeaters: repeatersSnapshot(),
    wires: wiresSnapshot(),
  };
}

export function markSaved() {
  saved = checkpoint();
}

export function unsaved() {
  if (!studio.model) return false;
  if (!saved || saved.docId !== studio.docId) {
    return studio.edit.size > 0 || studio.repeaterEdits.size > 0 || (studio.customWires?.length || 0) > 0;
  }
  const now = checkpoint();
  return (
    saved.name !== now.name ||
    saved.settings !== now.settings ||
    saved.spacing !== now.spacing ||
    saved.bpm !== now.bpm ||
    saved.lanes !== now.lanes ||
    saved.score !== now.score ||
    saved.repeaters !== now.repeaters ||
    saved.wires !== now.wires
  );
}

async function saveProject() {
  if (!studio.model || studio.pending || studio.saving || studio.reflow) return;
  studio.saving = true;
  refreshExportControls();
  pause();
  $('saveProject').disabled = true;
  try {
    const name = studio.file.name;
    const filename = name.replace(/\.midi?$/i, '') + '.musicbox';
    const source = studio.sketch ? null : await readMidiBytes(studio.file);
    const repeaters = repeaterList();
    const wires = studio.customWires?.length ? studio.customWires : undefined;
    const content = stringifyProject({
      name,
      midi: source,
      cfg: studio.model.cfg,
      bpm: studio.model.info.baseBpm,
      spacing: studio.spacing,
      lanes: studio.laneNames,
      score: studio.sketch || studio.edit.size ? studio.events.map(projectNote) : null,
      repeaters: repeaters.length ? repeaters : undefined,
      wires,
    });
    const bytes = new TextEncoder().encode(content);
    if (bytes.length > projectLimit) throw Error('工程超过 80 MiB，请先分段。');
    if (desktop) {
      if (!(await desktop.saveProject(filename, bytes))) return;
    } else downloadBlob(new Blob([bytes], { type: 'application/octet-stream' }), filename);
    markSaved();
    toast(desktop ? '工程已保存' : '已开始下载工程');
  } catch (e) {
    toast(readable(e));
  } finally {
    studio.saving = false;
    refreshExportControls();
    $('saveProject').disabled = false;
  }
}

export function bindDocuments() {
  on('saveProject', saveProject);
  on('saveQuickProject', saveProject);
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's' || !studio.model) return;
    e.preventDefault();
    if (!e.repeat && !document.querySelector('dialog[open]')) void saveProject();
  });
  if (desktop?.onCloseRequest) {
    // Desktop handles window closing through one main-process dialog so we never prompt twice.
    desktop.onCloseRequest(() => {
      desktop.replyClose(unsaved() ? 'ask' : 'close');
    });
  } else {
    window.addEventListener('beforeunload', (e) => {
      if (!unsaved()) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }
}

function sourceNotes(model) {
  return model.notes.map(({ key, n, t, baseTick, lane }, uid) => ({
    uid,
    n,
    key,
    tick: baseTick ?? t - model.delay,
    line: lane,
    orig: [key, n],
  }));
}

// Resolve the original first, so a restored project retains the MIDI track controls.
// A bad project must not replace the active worker, selection or undo stack.
export async function readDocument(job, projectFile, receive, fail) {
  try {
    if (projectFile.size > projectLimit) throw Error('工程超过 80 MiB，请先分段。');
    const doc = parseProject(await projectFile.text());
    if (studio.pending !== job) return;
    const { cfg, score, midi, lanes, bpm, repeaters, wires } = doc;
    const sketch = midi === null;
    const file = projectSource(doc.name, midi);
    const layout = cfg.redstoneLayout;
    const restore = (model, source) => {
      if (job !== studio.pending) return;
      if (model.error) return fail(model.error);
      let state = null;
      if (score !== null) {
        const originals = source ? sourceNotes(source) : [];
        const positions = new Map(score.map((n) => [n.uid, n]));
        const laneDelay = (lane) => model.lanes?.[lane]?.[6] ?? model.delay ?? 0;
        if (
          model.notes.length !== score.length ||
          model.notes.some(
            (n, i) => positions.get(n.uid ?? i)?.tick !== (n.baseTick ?? n.t - laneDelay(n.lane)),
          )
        ) {
          return fail('工程与原曲的触发时间不一致，已保留当前乐谱。');
        }
        state = { originals, positions, lanes };
        if (source && source !== model) {
          for (const k of ['sources', 'voices', 'pack', 'dropped', 'outside', 'routing', 'laneSources'])
            model[k] = source[k];
          model.reports = model.reports
            .filter((r) => !/RANGE|DRUM|INSTRUMENT/.test(r.code))
            .concat(source.reports.filter((r) => /RANGE|DRUM|INSTRUMENT/.test(r.code)));
        }
      }
      receive(model, { file, sketch, layout, spacing: doc.spacing, state });
    };
    const place = (source = null) => {
      if (source?.error) return fail(source.error);
      if (score === null) return restore(source, source);
      if (!score.length && !wires?.length) {
        const model = blankModel(cfg);
        model.info = { baseBpm: bpm };
        return restore(model, source);
      }
      // Use the original physical circuit for voice-only or repeater-only edits, even for a forced MIDI merge.
      if (
        !wires?.length &&
        source &&
        source.notes.length === score.length &&
        score.every((n) => {
          const before = source.notes[n.uid];
          return before && (before.baseTick ?? before.t - source.delay) === n.tick && before.lane === n.line;
        })
      ) {
        if (!repeaters?.length) return restore(source, source);
        job.onmessage = ({ data }) => restore(data, source);
        job.postMessage({ file, cfg, layout, repeaters });
        return;
      }
      job.onmessage = ({ data }) => restore(data, source);
      job.postMessage({ file, cfg, score, laneNames: lanes, bpm, layout, repeaters, customWires: wires });
    };
    if (sketch) place();
    else {
      job.onmessage = ({ data }) => place(data);
      job.postMessage({
        file,
        cfg,
        layout,
        repeaters: score === null ? repeaters : undefined,
        customWires: score === null ? wires : undefined,
      });
    }
  } catch (e) {
    fail(readable(e));
  }
}
