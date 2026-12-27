import { studio } from './session.js';
import { $, clamp, on, toast } from './ui.js';
import { clearMulti, setMarquee, showClipboard, showMulti, stopAudition } from './selection.js';
import { pause } from './playback.js';
import { clearInk, setPen, syncPenPanel } from './pencil.js';
import { blankModel } from './sketch.js';
import { initModel } from './circuit.js';
import { GenerationJob } from './platform.js';
import { load, saveResult } from './files.js';
import { centerOn, request, setHand, setMode, updateCanvasCursor } from './viewport.js';
import { select } from './inspect.js';
import { renderTime } from './timeline.js';
import { INST_META } from './palette.js';
import { ding } from './audio.js';
import { editedScore } from './edits.js';
import { rememberCircuit, takeRecent } from './recent.js';
import { applyRepeaterOp, repeaterList } from './repeaters.js';
function laneDelayOf(lane, model = studio.model) {
  return model?.lanes?.[lane]?.[6] ?? model?.delay ?? 0;
}

function replayChange(op, direction, commit) {
  if (studio.saving || studio.pending || studio.reflow) return;
  const undo = direction === 1;
  let nextWires = [...(studio.customWires || [])];
  if (op.wireAdd) {
    if (undo) nextWires = nextWires.filter((w) => w.id !== op.wireAdd.id);
    else nextWires.push(op.wireAdd);
  }
  let score;
  let added = [];
  let removed = [];
  let restoreRepeaters = null;
  if (undo && op.prevRepeaters?.length && op.prevBaseScore) {
    score = new Map(op.prevBaseScore.map((n) => [n.uid, n]));
    removed = op.plus || [];
    added = op.minus || [];
    restoreRepeaters = op.prevRepeaters;
  } else {
    let change;
    try {
      change = editedScore(studio.events.map(noteData), op, undo);
    } catch (error) {
      return toast(error.message);
    }
    score = change.notes;
    added = change.added;
    removed = change.removed;
    if (!undo && studio.repeaterEdits.size && !op.prevRepeaters) {
      op.prevRepeaters = repeaterList();
      op.prevBaseScore = studio.events.map(baseNoteData);
    }
  }
  if (op.layout) score = new Map(studio.events.map(baseNoteData).map((note) => [note.uid, note]));
  stopAudition();
  pause();
  clearInk(true);
  const reset =
    !studio.sketch &&
    studio.catalog.layout === studio.layout &&
    !op.layout &&
    score.size === studio.originalNotes.size &&
    Array.from(score.values()).every((n) => {
      const orig = studio.originalNotes.get(n.uid);
      return orig?.tick === n.tick && orig?.line === n.line;
    });
  const tx = {
    score,
    selection: added.map((n) => n.uid),
    target: added.length ? added[0].tick / 20 : null,
    inserted: !!op.ink && !undo,
    single: !!op.single && !undo,
    preserveEdits: op.layout ? [...studio.edit] : undefined,
    view: {
      scale: studio.scale,
      ox: studio.ox,
      oy: studio.oy,
      mode: studio.mode,
      hand: studio.hand,
      marquee: studio.marquee,
      pen: studio.pen,
      wire: studio.wire,
      eraser: studio.eraser,
      at: studio.clock - (studio.model.delay || 0) / 20,
      started: studio.started,
    },
  };
  const scheme = op.layout ? op.layout[direction - 1] : studio.layout;
  const cached = takeRecent(op, direction);
  if (!score.size && !nextWires.length) {
    rememberCircuit(op, direction);
    studio.worker = null;
    const empty = blankModel(studio.model.cfg);
    empty.sources = studio.catalog.sources;
    empty.voices = studio.catalog.voices;
    empty.info = studio.model.info;
    commit();
    studio.model = empty;
    initModel(tx);
    if (!tx.view.eraser && !tx.view.wire) setPen();
    return;
  }
  const w = (studio.reflow = cached?.worker ?? new GenerationJob());
  const timer = setTimeout(() => {
    if (w === studio.reflow) $('busyEdit').showModal();
  }, 160);
  const fail = (msg) => {
    if (studio.reflow !== w) return;
    clearTimeout(timer);
    abortReflow();
    $('layout').value = studio.layout;
    toast(msg);
  };
  w.onerror = () => fail('无法重新布线，已保留原电路');
  w.onmessage = ({ data: d }) => {
    if (studio.reflow !== w) return;
    clearTimeout(timer);
    if (d.error) return fail(d.error);
    if (
      d.notes.length !== score.size ||
      d.notes.some((n, i) => score.get(n.uid ?? i)?.tick !== (n.baseTick ?? n.t - laneDelayOf(n.lane, d)))
    ) {
      fail('触发时间不一致，已保留原电路');
      return;
    }
    if (!reset && !cached) {
      d.reports = d.reports
        .filter((r) => !/RANGE|DRUM|INSTRUMENT/.test(r.code))
        .concat(studio.catalog.reports);
      for (const k of ['sources', 'voices', 'pack', 'dropped', 'outside']) d[k] = studio.catalog[k];
    }
    const delta = (d.delay || 0) - (studio.model.delay || 0);
    rememberCircuit(op, direction);
    studio.worker = w;
    w.onmessage = saveResult;
    w.onerror = null;
    studio.reflow = null;
    if (op.nextUid != null && !undo) studio.nextUid = Math.max(studio.nextUid, op.nextUid);
    studio.layout = scheme;
    d.cfg.redstoneLayout = scheme;
    commit();
    studio.model = d;
    $('busyEdit').close();
    initModel(tx, null, cached);
    if (op.ink && !undo && !delta) return;
    const message = undo
      ? '已撤销'
      : op.wireAdd
        ? op.wireAdd.lane
          ? '已扩出新主线（Z ' + op.wireAdd.lane.z + '），可用铅笔添加音符'
          : '已绘制红石线（' + op.wireAdd.cells.length + ' 格）'
        : op.layout
          ? '已切换布线'
          : op.name + ' · ' + (added.length || removed.length) + ' 个音符';
    toast(
      message +
        (delta ? '，启动' + (delta > 0 ? '推迟' : '提前') + (Math.abs(delta) / 20).toFixed(1) + ' 秒' : ''),
    );
  };
  if (cached) {
    w.verify()
      .then(() => {
        if (w === studio.reflow) w.onmessage({ data: cached.model });
      })
      .catch((e) => fail(e.message));
    return;
  }
  const layoutScore = op.layout ? studio.events.map(baseNoteData) : [...score.values()];
  const activeRepeaters = restoreRepeaters || (op.layout ? repeaterList() : undefined);
  w.postMessage({
    file: studio.file,
    cfg: studio.model.cfg,
    layout: scheme,
    score: reset ? null : layoutScore,
    laneNames: studio.laneNames,
    bpm: studio.model.info.baseBpm,
    repeaters: activeRepeaters,
    customWires: nextWires.length ? nextWires : undefined,
  });
}

function applyScheme() {
  if (!studio.file) return;
  if (!studio.sketch && !studio.edit.size && !studio.repeaterEdits?.size && !studio.customWires?.length)
    return load(studio.file, $('layout').value);
  const op = { name: '布线', plus: [], minus: [], layout: [studio.layout, $('layout').value] };
  replayChange(op, 2, () => {
    studio.past.push(op);
    studio.future = [];
  });
}

function resetBatch(tx) {
  stopAudition();
  studio.boxDrag = null;
  clearMulti();
  studio.byUid.clear();
  if (!tx) {
    studio.originalNotes.clear();
    studio.clipboardNotes = [];
    studio.nextUid = 0;
    studio.laneNames = studio.model.lanes.map(
      ([, i], l) => studio.model.tracks?.find((t) => t.index === i)?.name || '主线 ' + (l + 1),
    );
    studio.catalog = {
      layout: studio.layout,
      sources: studio.model.sources,
      voices: studio.model.voices,
      pack: studio.model.pack,
      dropped: studio.model.dropped,
      outside: studio.model.outside,
      reports: studio.model.reports.filter((r) => /RANGE|DRUM|INSTRUMENT/.test(r.code)),
    };
  }
  showClipboard();
}

function baseNoteData(n) {
  return {
    uid: n.uid,
    key: n.key,
    n: n.n,
    line: n.line,
    tick: n.baseTick ?? n.t - laneDelayOf(n.lane),
    orig: n.orig,
  };
}

function noteData(n) {
  return {
    uid: n.uid,
    key: n.key,
    n: n.n,
    line: n.line,
    tick: n.t - laneDelayOf(n.lane),
    orig: n.orig,
  };
}

function indexNote(n, i, tx) {
  n.uid = n.uid ?? i;
  n.baseTick = n.baseTick ?? n.t - laneDelayOf(n.lane);
  const prev = tx?.score.get(n.uid);
  if (prev) {
    n.n = prev.n;
    n.key = prev.key;
  }
  n.line = prev?.line ?? studio.model.lanes?.[n.lane]?.[4] ?? n.lane;
  n.orig = prev?.orig || [n.key, n.n];
  studio.byUid.set(n.uid, n);
  if (!tx) {
    studio.originalNotes.set(n.uid, baseNoteData(n));
    studio.nextUid = i + 1;
  }
}

function finishIndex(tx) {
  if (!tx) return;
  for (const uid of studio.originalNotes.keys()) if (!studio.byUid.has(uid)) studio.edit.add(uid);
  for (const n of studio.events) writeVoice(n, n.key, n.n);
}

function restoreView(tx) {
  const view = tx.view;
  if (tx.preserveEdits) {
    studio.edit.clear();
    for (const uid of tx.preserveEdits) studio.edit.add(uid);
  }
  studio.scale = view.scale;
  studio.ox = view.ox;
  studio.oy = view.oy;
  setMode(view.mode);
  if (view.marquee) setMarquee(true);
  else if (view.hand) setHand(true);
  else if (view.pen) {
    studio.pen = true;
    syncPenPanel();
    updateCanvasCursor();
  } else if (view.wire) {
    studio.wire = true;
    updateCanvasCursor();
  } else if (view.eraser) {
    studio.eraser = true;
    updateCanvasCursor();
  }
  const chosen = tx.selection.filter((id) => studio.byUid.has(id));
  const target = studio.byUid.get(chosen[0]);
  studio.clock =
    tx.target == null && !view.started
      ? 0
      : clamp((tx.target ?? view.at) + (studio.model.delay || 0) / 20, 0, studio.duration);
  studio.started = studio.clock > 0;
  if (target) {
    centerOn(target.cell, false);
    if (tx.inserted) select(target.cell, true, false);
    else if (tx.single && chosen.length === 1) select(target.cell, false, false, false);
    else showMulti(new Set(chosen));
  }
  historyUI();
  renderTime();
  request();
}

function abortReflow() {
  if (!studio.reflow) return;
  studio.reflow.terminate();
  studio.reflow = null;
  $('busyEdit').close();
  historyUI();
}

function reroute(op, direction, commit) {
  replayChange(op, direction, commit);
}

function changeStructure(name, plus, minus) {
  const op = {
    name,
    plus,
    minus,
    nextUid: plus.length && !minus.length ? studio.nextUid + plus.length : undefined,
  };
  reroute(op, 2, () => {
    studio.past.push(op);
    studio.future = [];
  });
}

function historyUI() {
  $('undo').disabled = !studio.past.length;
  $('redo').disabled = !studio.future.length;
  $('undo').title = studio.past.length
    ? '撤销' + (studio.past.at(-1).name || '音符修改') + ' (Ctrl+Z)'
    : '撤销 (Ctrl+Z)';
  $('redo').title = studio.future.length
    ? '重做' + (studio.future.at(-1).name || '音符修改') + ' (Ctrl+Y)'
    : '重做 (Ctrl+Y)';
  const parts = [];
  if (studio.edit.size) parts.push((studio.sketch ? '' : '已改 ') + studio.edit.size + ' 音');
  if (studio.repeaterEdits.size) parts.push(studio.repeaterEdits.size + ' 处中继器');
  if (studio.customWires.length) parts.push(studio.customWires.length + ' 条红石线');
  $('dirty').textContent = parts.join(' · ');
}

function writeVoice(n, key, value) {
  n.key = key;
  n.n = value;
  const base = n.cell.col.stack.find((b) => b.y === n.y - 1);
  base.type = studio.model.defs[key].baseBlock.slice(10);
  n.cell.p = { ...n.cell.p, instrument: key, note: String(value) };
  const start = studio.originalNotes.get(n.uid);
  if (
    start &&
    start.key === key &&
    start.n === value &&
    start.tick === (n.baseTick ?? n.t - laneDelayOf(n.lane)) &&
    start.line === n.line
  )
    studio.edit.delete(n.uid);
  else studio.edit.add(n.uid);
}

function applyVoices(op, direction) {
  clearInk(true);
  stopAudition();
  pause();
  for (const row of op.rows) {
    const n = studio.byUid.get(row[0]);
    writeVoice(n, ...row[direction]);
  }
  studio.stripKey = '';
  historyUI();
  for (const bin of studio.railBins) bin.count = 0;
  for (const n of studio.events) {
    const bin =
      studio.railBins[
        clamp(
          Math.floor((n.t / 20 / studio.duration) * studio.railBins.length),
          0,
          studio.railBins.length - 1,
        )
      ];
    bin.count++;
    bin.color = INST_META[n.key].color;
  }
  if (op.batch) {
    showMulti(new Set(op.ids));
    const anchor = studio.byUid.get(op.rows[0][0]);
    ding(anchor);
  } else {
    const n = studio.byUid.get(op.rows[0][0]);
    if (studio.mode === 'base') setMode('all');
    select(n.cell, true, false);
    centerOn(n.cell, false);
  }
  renderTime();
  request();
}

function recordVoices(notes, update, batch = true) {
  if (!notes.length || studio.pending || studio.reflow || studio.saving) return;
  const rows = [];
  for (const n of notes) {
    const [key, v] = update(n);
    if (!studio.model.defs[key] || !Number.isInteger(v) || v < 0 || v > 24) {
      toast('有音符超出 0–24 档，未更改选区');
      return;
    }
    if (key !== n.key || v !== n.n) rows.push([n.uid, [n.key, n.n], [key, v]]);
  }
  if (!rows.length) {
    if (!batch) ding(notes[0]);
    return;
  }
  const op = { rows, batch, ids: notes.map((n) => n.uid) };
  studio.past.push(op);
  studio.future = [];
  applyVoices(op, 2);
}

function changeNote(k, v) {
  const n = studio.selected?.col.note;
  if (n) recordVoices([n], () => [k, v], false);
}

function stepHistory(from, to, idxVal) {
  if (!from.length || studio.saving || studio.pending || studio.reflow) return;
  const op = from.at(-1);
  const commit = () => {
    from.pop();
    to.push(op);
  };
  if (op.rows) {
    commit();
    applyVoices(op, idxVal);
  } else if (op.repeater) {
    if (applyRepeaterOp(op, idxVal)) {
      commit();
      historyUI();
    }
  } else reroute(op, idxVal, commit);
}

export function bindHistory() {
  on('abortEdit', abortReflow);
  $('busyEdit').oncancel = (e) => {
    e.preventDefault();
    abortReflow();
  };
  on('undo', () => stepHistory(studio.past, studio.future, 1));
  on('redo', () => stepHistory(studio.future, studio.past, 2));
  $('instrument').onchange = (e) => {
    if (studio.selected?.col.note) changeNote(e.target.value, studio.selected.col.note.n);
  };
  on('revert', () => {
    if (studio.selected?.col.note) changeNote(...studio.selected.col.note.orig);
  });
  on('up', () => {
    if (studio.selected?.col.note) changeNote(studio.selected.col.note.key, studio.selected.col.note.n + 1);
  });
  on('down', () => {
    if (studio.selected?.col.note) changeNote(studio.selected.col.note.key, studio.selected.col.note.n - 1);
  });
  on('hear', () => {
    if (!studio.selected?.col.note) return;
    for (const n of studio.groups.get(studio.selected.col.note.t) || [studio.selected.col.note]) ding(n);
  });
}

export {
  applyScheme,
  baseNoteData,
  changeNote,
  changeStructure,
  finishIndex,
  historyUI,
  indexNote,
  noteData,
  recordVoices,
  replayChange,
  resetBatch,
  restoreView,
};
