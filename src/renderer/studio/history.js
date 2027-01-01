import { studio, tickLabel } from './session.js';
import { $, clamp, on, toast } from './ui.js';
import { clearMulti, setMarquee, showClipboard, showMulti, stopAudition } from './selection.js';
import { pause } from './playback.js';
import { clearInk, setPen, syncPenPanel } from './pencil.js';
import { blankModel } from './sketch.js';
import { initModel } from './circuit.js';
import { GenerationJob } from './platform.js';
import { cancelPendingLayout, reloadLayout, saveResult, refreshExportControls } from './files.js';
import { centerOn, request, setHand, setMode, updateCanvasCursor } from './viewport.js';
import { select } from './inspect.js';
import { renderTime } from './timeline.js';
import { rebuildRailBins } from './playerView.js';
import { ding } from './audio.js';
import { editedScore } from './edits.js';
import { rememberCircuit, takeRecent } from './recent.js';
import { applyRepeaterOp, relocateRepeaters, repeaterList } from './repeaters.js';
import { copyLightSettings } from './studioLogic.js';

const MAX_HISTORY = 120;

export function pushHistory(op) {
  studio.past.push(op);
  while (studio.past.length > MAX_HISTORY) {
    studio.past.shift();
  }
  studio.future = [];
}

function laneDelayOf(lane, model = studio.model) {
  return model?.lanes?.[lane]?.[6] ?? model?.delay ?? 0;
}

// MIDI IDs follow the original block order. Changing chord geometry may
// permute simultaneous voices, even when the same notes are still present.
function matchSourceNotes(notes) {
  const groups = new Map();
  for (const { uid, line, tick, key, n } of studio.originalNotes.values()) {
    const id = [line, tick, key, n].join('/');
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(uid);
  }
  for (const ids of groups.values()) ids.reverse();
  return notes.every((note, i) => {
    const id = [note.lane, note.baseTick, note.key, note.n].join('/');
    const uid = groups.get(id)?.pop();
    if (uid == null) return false;
    note.sourceUid = note.uid ?? i;
    note.uid = uid;
    return true;
  });
}

function replayChange(op, direction, commit, kind = 'edit') {
  if (studio.saving || studio.pending || studio.reflow) return;
  const undo = direction === 1;
  let nextWires = [...(studio.customWires || [])];
  if (op.wireAdd) {
    if (undo) nextWires = nextWires.filter((w) => w.id !== op.wireAdd.id);
    else nextWires.push(op.wireAdd);
  }
  if (op.wireRemove?.length) {
    if (undo) {
      const existing = new Set(nextWires.map((w) => w.id));
      for (const w of op.wireRemove) if (!existing.has(w.id)) nextWires.push(w);
      nextWires.sort((a, b) => a.id - b.id);
    } else {
      const drop = new Set(op.wireRemove.map((w) => w.id));
      nextWires = nextWires.filter((w) => !drop.has(w.id));
    }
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
  if (op.layout && !restoreRepeaters && !op.useSoundingTicks)
    score = new Map(studio.events.map(baseNoteData).map((note) => [note.uid, note]));
  stopAudition();
  pause();
  clearInk(true);
  let fromSource =
    !studio.sketch &&
    !nextWires.length &&
    (undo || !op.useSoundingTicks) &&
    (op.layout || studio.catalog.layout === studio.layout) &&
    score.size === studio.originalNotes.size &&
    Array.from(score.values()).every((n) => {
      const orig = studio.originalNotes.get(n.uid);
      return orig?.tick === n.tick && orig?.line === n.line;
    });
  const tx = {
    score,
    selection: added.map((n) => n.uid),
    target: added.length ? added[0].tick / studio.tps : null,
    paste: !undo && !!op.pasteTimes,
    inserted: !!op.ink && !undo,
    single: !!op.single && !undo,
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
      at: studio.clock - (studio.model.delay || 0) / studio.tps,
      started: studio.started,
    },
  };
  const scheme = op.layout ? op.layout[direction - 1] : studio.layout;
  const cached = takeRecent(op, direction);
  if (!score.size && !nextWires.length) {
    rememberCircuit(op, direction);
    studio.worker = null;
    const empty = blankModel(studio.model.cfg);
    empty.cfg.redstoneLayout = scheme;
    empty.sources = studio.catalog.sources;
    empty.voices = studio.catalog.voices;
    empty.laneSources = studio.catalog.laneSources;
    empty.info = studio.model.info;
    studio.layout = scheme;
    commit();
    studio.model = empty;
    initModel(tx);
    if (!tx.view.eraser && !tx.view.wire) setPen();
    return;
  }
  const w = (studio.reflow = cached?.worker ?? new GenerationJob());
  studio.reflowKind = kind;
  studio.reflowLayout = kind === 'layout' ? scheme : null;
  refreshExportControls();
  let locating = op.layout && !undo && !cached && !op.useSoundingTicks && op.prevRepeaters?.length;
  const generate = (repeaters) =>
    w.postMessage({
      file: studio.file,
      cfg: studio.model.cfg,
      layout: scheme,
      score: fromSource ? null : [...score.values()],
      laneNames: studio.laneNames,
      bpm: studio.model.info.baseBpm,
      repeaters,
      customWires: nextWires.length ? nextWires : undefined,
    });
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
    if (d.error) return fail(d.error);
    if (op.layout && fromSource && !cached && !matchSourceNotes(d.notes))
      return fail('布线会改变音符，已保留原电路');
    for (const wire of nextWires) {
      const parent = studio.model.wireParents?.[wire.id];
      if (parent != null && d.wireParents?.[wire.id] !== parent)
        return fail('操作会断开自绘支线，请先删除支线');
    }
    let unresolved = false;
    if (locating) {
      locating = false;
      const moved = relocateRepeaters(op.prevRepeaters, studio.model, d);
      if (moved?.length) return generate(moved);
      unresolved = !moved;
    }
    // Only the common startup latency may change. Matching the stored base
    // score alone would miss a repeater that now drives a different chord.
    const delta = (d.delay || 0) - (studio.model.delay || 0);
    if (
      op.layout &&
      (unresolved || d.notes.some((n, i) => studio.byUid.get(n.uid ?? i)?.t !== n.t - delta))
    ) {
      if (cached || undo || !op.prevRepeaters || op.useSoundingTicks)
        return fail('触发时间不一致，已保留原电路');
      // Parallel chord banks have no editable individual driver. Regenerate
      // from the sounding score and retain the original overrides for undo.
      op.useSoundingTicks = true;
      fromSource = false;
      score = tx.score = new Map(studio.events.map((n) => [n.uid, noteData(n)]));
      return generate();
    }
    clearTimeout(timer);
    if (
      tx.paste &&
      d.notes.some((n, i) => {
        const time = op.pasteTimes.get(n.uid ?? i);
        return time != null && time !== n.t;
      })
    )
      return fail('布线会改变粘贴位置，已保留原电路');
    if (
      d.notes.length !== score.size ||
      d.notes.some((n, i) => score.get(n.uid ?? i)?.tick !== (n.baseTick ?? n.t - laneDelayOf(n.lane, d)))
    ) {
      fail('触发时间不一致，已保留原电路');
      return;
    }
    if (!fromSource && !cached) {
      d.reports = d.reports
        .filter((r) => !/RANGE|DRUM|INSTRUMENT/.test(r.code))
        .concat(studio.catalog.reports);
      for (const k of ['sources', 'voices', 'pack', 'dropped', 'outside', 'laneSources'])
        d[k] = studio.catalog[k];
    }
    rememberCircuit(op, direction);
    studio.worker = w;
    w.onmessage = saveResult;
    w.onerror = null;
    studio.reflow = null;
    studio.reflowKind = null;
    studio.reflowLayout = null;
    if (op.nextUid != null && !undo) studio.nextUid = Math.max(studio.nextUid, op.nextUid);
    studio.layout = scheme;
    // History owns the circuit, while the active project owns its audition and author settings.
    copyLightSettings(d.cfg, studio.model.cfg);
    d.cfg.redstoneLayout = scheme;
    commit();
    studio.model = d;
    $('busyEdit').close();
    initModel(tx, null, cached);
    if (op.ink && !undo && !delta) return;
    const message = undo
      ? '已撤销'
      : op.wireRemove?.length
        ? '已删除 ' +
          op.wireRemove.length +
          ' 条自绘红石线' +
          (removed.length ? '及 ' + removed.length + ' 个依赖音符' : '')
        : op.wireAdd
          ? op.wireAdd.lane
            ? '已扩出新主线（Z ' + op.wireAdd.lane.z + '），可用铅笔添加音符'
            : op.unpowered
              ? '已绘制未接电源的红石线（不会通电，点击可删除）'
              : '已绘制红石线（' + op.wireAdd.cells.length + ' 格）'
          : op.layout
            ? op.useSoundingTicks
              ? '已切换布线，改档已计入音符时间'
              : '已切换布线'
            : op.name + ' · ' + (added.length || removed.length) + ' 个音符';
    toast(message + (delta ? '，启动' + (delta > 0 ? '推迟' : '提前') + tickLabel(Math.abs(delta)) : ''));
  };
  if (cached) {
    w.verify()
      .then(() => {
        if (w === studio.reflow) w.onmessage({ data: cached.model });
      })
      .catch((e) => fail(e.message));
    return;
  }
  generate(restoreRepeaters ?? undefined);
}

function applyScheme() {
  if (!studio.file || !studio.model) return;
  const next = $('layout').value;
  if (studio.saving) {
    $('layout').value = studio.layout;
    return;
  }
  if (studio.pending) {
    if (studio.pendingKind !== 'layout') {
      $('layout').value = studio.layout;
      return;
    }
    if (next === studio.pendingLayout) return;
    if (next === studio.layout) {
      cancelPendingLayout();
      return;
    }
    return reloadLayout(next);
  }
  if (studio.reflow) {
    if (studio.reflowKind !== 'layout') {
      $('layout').value = studio.layout;
      return;
    }
    if (next === studio.reflowLayout) return;
    abortReflow();
    if (next === studio.layout) return;
    $('layout').value = next;
  }
  if (next === studio.layout) return;
  if (!studio.sketch && !studio.edit.size && !studio.repeaterEdits?.size && !studio.customWires?.length)
    return reloadLayout(next);
  const op = { name: '布线', plus: [], minus: [], layout: [studio.layout, next] };
  replayChange(
    op,
    2,
    () => {
      pushHistory(op);
    },
    'layout',
  );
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
      laneSources: studio.model.laneSources ?? null,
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
    tx.paste && target
      ? target.t / studio.tps
      : tx.target == null && !view.started
        ? 0
        : clamp((tx.target ?? view.at) + (studio.model.delay || 0) / studio.tps, 0, studio.duration);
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
  studio.reflowKind = null;
  studio.reflowLayout = null;
  $('busyEdit').close();
  $('layout').value = studio.layout;
  refreshExportControls();
  historyUI();
}

function changeStructure(name, plus, minus, pasteTimes = undefined) {
  const op = {
    name,
    plus,
    minus,
    pasteTimes,
    nextUid: plus.length && !minus.length ? studio.nextUid + plus.length : undefined,
  };
  replayChange(op, 2, () => {
    pushHistory(op);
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
  rebuildRailBins();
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
  pushHistory(op);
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
  } else replayChange(op, idxVal, commit);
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
