import { clearInk, leavePen } from './pencil.js';
import { cancelNoteDrag } from './drag.js';
import { cancelWireDrag, leaveWire } from './wire.js';
import { studio } from './session.js';
import { finishIndex, historyUI, indexNote, resetBatch, restoreView } from './history.js';
import { pause } from './playback.js';
import { hidePop, projectInfo } from './inspect.js';
import { $, clamp, keyOf, stamp } from './ui.js';
import { INSTRUMENT_KEYS, INST_META } from './palette.js';
import { buildJourney } from './follow.js';
import { updateReportsUI } from './review.js';
import { beginSim } from './signals.js';
import { renderTime } from './timeline.js';
import { refreshLite, simpleMode } from './playerView.js';
import { home, setHand, setMode } from './viewport.js';
import { syncSketch } from './sketch.js';
import { disableQuick } from './files.js';
import { discardRecent } from './recent.js';
import { repeaterKey } from './repeaters.js';
function initModel(transaction = null, restored = null, cached = null) {
  if (!transaction) discardRecent();
  cancelNoteDrag();
  cancelWireDrag();
  clearInk(true);
  leavePen();
  leaveWire();
  document.body.classList.toggle('sketch', studio.sketch);
  document.body.classList.remove('noNotes');
  resetBatch(transaction);
  document.body.classList.remove('empty');
  pause();
  studio.columns = cached?.columns ?? new Map();
  studio.groups = cached?.groups ?? new Map();
  if (!transaction) {
    studio.past = [];
    studio.future = [];
  }
  studio.edit.clear();
  studio.repeaterEdits = cached?.repeaterEdits
    ? new Map(cached.repeaterEdits)
    : new Map((studio.model.repeaterEdits || []).map((r) => [repeaterKey(r.x, r.y, r.z), r.delay]));
  studio.customWires = cached?.customWires ? [...cached.customWires] : [...(studio.model.customWires || [])];
  studio.clock = 0;
  studio.started = false;
  studio.waiting = false;
  studio.genID++;
  studio.selected = null;
  studio.hover = null;
  hidePop();

  studio.events = studio.model.notes || [];
  if (restored) {
    studio.laneNames = restored.lanes;
    for (const n of restored.originals) {
      studio.originalNotes.set(n.uid, n);
      studio.nextUid = Math.max(studio.nextUid, n.uid + 1);
    }
    for (const n of restored.positions.values()) {
      n.orig = studio.originalNotes.get(n.uid)?.orig || [n.key, n.n];
      studio.nextUid = Math.max(studio.nextUid, n.uid + 1);
    }
  }
  const indexTransaction = restored ? { score: restored.positions } : transaction;
  studio.duration = Math.max(0.5, (studio.model.ticks || 20) / 20 + 1.0);

  if (cached) {
    studio.trail = cached.trail;
  } else {
    const c = studio.model.cells;
    for (let i = 0; i < c.length; i += 4) {
      const x = c[i],
        y = c[i + 1],
        z = c[i + 2];
      const k = keyOf(x, z);
      let col = studio.columns.get(k);
      if (!col) {
        col = { x, z, stack: [] };
        studio.columns.set(k, col);
      }
      const [type, p] = studio.model.palette[c[i + 3]];
      col.stack.push({ type, p: p || {}, y, col, id: i / 4 });
    }
    for (const col of studio.columns.values()) col.stack.sort((a, b) => b.y - a.y);

    studio.trail = studio.model.lanes.map(() => []);
    for (const [x, z, t, lane] of studio.model.lines) {
      const col = studio.columns.get(keyOf(x, z));
      if (col) {
        col.t = t;
        col.lane = lane;
      }
    }
  }
  $('instrument').replaceChildren();
  INSTRUMENT_KEYS.forEach((k) => {
    $('instrument').add(new Option(INST_META[k].name, k));
  });

  if (!studio.model.cfg.commandPlayback) {
    studio.events.forEach((n, i) => {
      n.id = i;
      indexNote(n, i, indexTransaction);
      if (cached) return;
      const col = studio.columns.get(keyOf(n.x, n.z));
      if (col) {
        n.cell = col.stack.find((b) => b.type === 'note_block');
        col.note = n;
      }
      if (!studio.groups.has(n.t)) studio.groups.set(n.t, []);
      studio.groups.get(n.t).push(n);
    });

    if (!cached)
      for (const [i, [z]] of studio.model.lanes.entries()) {
        const line = studio.trail[i];
        let tick = 0;
        for (let x = studio.model.origin.x; x < studio.model.origin.x + studio.model.size.x; x++) {
          const col = studio.columns.get(keyOf(x, z));
          if (!col) continue;
          if (col.t == null && col.note == null && !line.length) continue;
          tick = col.note?.t ?? col.t ?? tick;
          col.t = tick;
          col.lane = i;
          col.slot = line.length;
          line.push(col);
        }
      }
  } else {
    studio.events.forEach((n, i) => {
      n.id = i;
      n.orig = [n.key, n.n];
      if (!studio.groups.has(n.t)) studio.groups.set(n.t, []);
      studio.groups.get(n.t).push(n);
    });
  }

  if (!studio.model.cfg.commandPlayback) finishIndex(indexTransaction);
  if (cached) studio.journey = cached.journey;
  else buildJourney();
  const binCount = 64;
  studio.railBins = Array.from({ length: binCount }, () => ({ count: 0, color: '#c47d43' }));
  for (const n of studio.events) {
    const bi = clamp(Math.floor((n.t / 20 / studio.duration) * binCount), 0, binCount - 1);
    const b = studio.railBins[bi];
    b.count++;
    b.color = INST_META[n.key]?.color || b.color;
  }

  $('title').textContent = studio.file.name;
  $('stats').textContent =
    studio.events.length.toLocaleString() + ' 音符盒　·　' + studio.model.lanes.length + ' 条主线';
  $('total').textContent =
    studio.model.total.toLocaleString() +
    ' 方块　·　' +
    [studio.model.size.x, studio.model.size.y, studio.model.size.z].join(' × ') +
    ' 格';
  $('bpm').textContent = Math.round(studio.model.info.baseBpm) + ' BPM';
  $('duration').textContent = '/ ' + stamp(studio.duration);
  $('state').textContent = '● 电路就绪';
  $('play').disabled = false;
  $('export').disabled = false;

  setupMode();
  beginSim(cached?.log);
  updateReportsUI();

  if (studio.model.cfg.commandPlayback) {
    renderTime();
    refreshLite();
    return;
  }

  setMode('all');
  setHand(false);
  historyUI();
  home();
  projectInfo();
  renderTime();
  refreshLite();
  if (transaction) restoreView(transaction);
  syncSketch(cached?.penRows);
}

function setupMode() {
  const cmd = studio.model.cfg.commandPlayback;
  studio.previewData = null;
  if (cmd && !studio.simple) simpleMode(true);
  $('mixBrief').textContent =
    (cmd ? '命令方块' : '红石') +
    ' · ' +
    (studio.model.sources.length - studio.model.cfg.excludeTracks.length) +
    ' 轨';
  $('launchMode').textContent = studio.model.button ? '单按钮' : '独立入口';
  $('jumpStart').hidden = $('start').hidden = !studio.model.button;
  $('layout').value = studio.model.cfg.redstoneLayout;
  disableQuick(false);
}

export { initModel };
