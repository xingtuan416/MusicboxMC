import { $, canvas, clamp, context, icon, on, pitchName, renderKeys, stamp, toast } from './ui.js';
import { studio, tickLabel } from './session.js';
import { changeStructure, noteData, recordVoices } from './history.js';
import { clearRuler, renderTime } from './timeline.js';
import { clearInk, leavePen } from './pencil.js';
import { leaveWire, requestDeleteCustomWire } from './wire.js';
import { customWireAt } from './wirePlan.js';
import { projectView, setPanelCollapsed, tuneBlock } from './inspect.js';
import { INSTRUMENT_KEYS, INST_META } from './palette.js';
import { LEFT_AXIS_W, RULER_H, colAt, request, topBlock, updateCanvasCursor } from './viewport.js';
import { pause } from './playback.js';
import { startNoteSequence } from './audio.js';
import { moveNotes, snappedTick, pasteNotes, pitchRange, canRemoveSelection } from './edits.js';
function copySelection(cut = false) {
  const notes = chosenNotes();
  if (!notes.length) return toast('请先选择音符盒');
  // Preserve audible spacing even when copying across different startup paths.
  studio.clipboardNotes = notes
    .map((n) => ({
      note: noteData(n),
      at: n.t,
      custom: studio.model.lanes[n.lane][4] != null,
    }))
    .sort((a, b) => a.at - b.at);
  showClipboard();
  if (cut) changeStructure('剪切', [], notes.map(noteData));
  else toast('已复制 ' + notes.length + ' 个音符，移动播放头后粘贴');
}

function pasteSelection() {
  if (!studio.clipboardNotes.length) return toast('请先复制音符');
  const target = snappedTick(studio.clock, 0, studio.tps);
  try {
    const { moved, times } = pasteNotes(
      studio.events.map(noteData),
      studio.clipboardNotes,
      target,
      studio.nextUid,
      studio.model,
    );
    changeStructure('粘贴', moved, [], times);
  } catch (error) {
    toast(error.message);
  }
}

function placeSelection(notes, delta, name, copy = false) {
  if (!notes.length) return;
  try {
    const moved = moveNotes(studio.events.map(noteData), notes, delta, copy ? studio.nextUid : undefined);
    changeStructure(name, moved, copy ? [] : notes);
  } catch (error) {
    toast(error.message);
  }
}
function duplicateSelection() {
  const notes = chosenNotes()
    .map(noteData)
    .sort((a, b) => a.tick - b.tick);
  if (!notes.length) return toast('请先选择音符盒');
  // Repeat the last rhythmic gap, falling back to the active pencil interval for one chord.
  const end = notes.at(-1).tick;
  const previous = notes.findLast((n) => n.tick < end)?.tick;
  const interval = previous == null ? studio.spacing * 2 : end - previous;
  placeSelection(notes, end - notes[0].tick + interval, '重复', true);
}
function nudge(delta) {
  placeSelection(chosenNotes().map(noteData), delta, '移动');
}

function deleteSelection() {
  const notes = chosenNotes();
  if (notes.length) {
    changeStructure('删除', [], notes.map(noteData));
    return;
  }
  if (studio.selected) {
    const cw = customWireAt(studio.selected.col.x, studio.selected.col.z, studio.customWires);
    if (cw) requestDeleteCustomWire(cw.id);
  }
}

function showClipboard() {
  const count = studio.clipboardNotes.length;
  $('pasteAt').hidden = $('pasteBatch').hidden = $('clipInfo').hidden = !count;
  $('clipInfo').textContent = count ? '已复制 ' + count + ' 个音符 · 保留原节奏' : '';
}

function chosenNotes() {
  if (studio.multi.size) return studio.visibleSelection;
  return studio.selected?.type === 'note_block' ? [studio.selected.col.note] : [];
}

function clearMulti() {
  stopAudition();
  const redraw = studio.multi.size > 0;
  studio.multi = new Set();
  studio.visibleSelection = [];
  $('batch').hidden = true;
  if (redraw) renderTime();
}

function showMulti(ids) {
  clearInk();
  const anchor = studio.multi.size && studio.linked;
  const keepOpen =
    anchor && ids.size === studio.multi.size && studio.visibleSelection.every((n) => ids.has(n.uid));
  if (!keepOpen) projectView();
  const list = studio.events.filter((n) => ids.has(n.uid));
  if (!list.length) return;
  studio.multi = ids;
  studio.visibleSelection = list;
  setPanelCollapsed(false);
  $('project').hidden = $('inspect').hidden = true;
  $('batch').hidden = $('back').hidden = false;
  $('sideTitle').textContent = '选区';
  $('batchCount').textContent = '已选 ' + list.length.toLocaleString() + ' 个音符';
  const a = list[0],
    b = list.at(-1);
  $('spanLabel').textContent =
    stamp(a.t / studio.tps) +
    ' – ' +
    stamp(b.t / studio.tps) +
    '  ·  ' +
    new Set(list.map((n) => n.lane)).size +
    ' 条主线';
  const sel = $('batchInst');
  sel.replaceChildren(new Option('多种乐器', ''));
  sel.firstChild.disabled = true;
  for (const k of INSTRUMENT_KEYS) sel.add(new Option(INST_META[k].name + ' · ' + INST_META[k].baseName, k));
  sel.value = list.every((n) => n.key === a.key) ? a.key : '';
  const limits = pitchRange(list);
  $('pitchLimits').textContent = limits.label;
  for (const el of document.querySelectorAll('#moves button, #popMoves button')) {
    const step = Number(el.dataset.move);
    el.disabled = step < limits.min || step > limits.max;
    el.title = el.disabled ? '超出音符盒音域' : step + ' 半音';
  }
  $('cutBatch').disabled = $('deleteBatch').disabled = !canRemoveSelection(list.length, studio.events.length);
  $('earlier').disabled = a.t - (studio.model.delay || 0) <= 2;
  const stepTime = tickLabel(2);
  $('earlier').textContent = '← ' + stepTime;
  $('later').textContent = stepTime + ' →';
  $('earlier').title = '提前 ' + stepTime + ' (Alt+←)';
  $('later').title = '延后 ' + stepTime + ' (Alt+→)';
  $('resetBatch').disabled = list.every((n) => n.key === n.orig[0] && n.n === n.orig[1]);
  $('allNotes').disabled = list.length === studio.events.length;
  if (keepOpen) refreshGroupPop(anchor);
  showClipboard();
  drawBatchMap();
  renderTime();
  request();
}

function setPitchMode(uniform) {
  $('shiftMode').setAttribute('aria-pressed', String(!uniform));
  $('levelMode').setAttribute('aria-pressed', String(uniform));
  $('popMoves').hidden = uniform;
  $('popLevel').hidden = $('popKeys').hidden = !uniform;
  $('popRange').textContent = uniform
    ? $('popLevel').selectedOptions[0].textContent
    : $('pitchLimits').textContent;
}

function setGroupLevel(level) {
  recordVoices(studio.visibleSelection, (n) => [n.key, level]);
}

function refreshGroupPop(anchor) {
  const list = studio.visibleSelection;
  const key = $('batchInst').value;
  $('popInst').value = key;
  $('popRevert').disabled = $('resetBatch').disabled;
  $('popDelete').disabled = $('deleteBatch').disabled;
  const levels = new Set(list.map((n) => n.n));
  const label = (i) => (key ? pitchName({ key, n: i }) + ' · ' : '') + '第 ' + i + ' 档';
  renderKeys($('popKeys'), levels, label, setGroupLevel);
  const select = $('popLevel');
  select.replaceChildren(new Option('多个档位', ''));
  select.firstChild.disabled = true;
  for (let i = 0; i <= 24; i++) select.add(new Option(label(i), String(i)));
  select.value = levels.size === 1 ? String(list[0].n) : '';
  setPitchMode($('popMoves').hidden);
  tuneBlock(anchor);
}

export function openGroupPop(x, y) {
  const list = studio.visibleSelection;
  if (!list.length || x < LEFT_AXIS_W || y < RULER_H) return;
  // A click in a gap between notes still belongs to the active selection.
  const col = (x - studio.ox) / studio.scale - 0.5;
  const row = (y - studio.oy) / studio.scale - 0.5;
  let nearest = list[0],
    distance = Infinity;
  for (const n of list) {
    const d = (n.x - col) ** 2 + (n.z - row) ** 2;
    if (d < distance) {
      nearest = n;
      distance = d;
    }
  }
  $('tip').hidden = true;
  $('popMoves').hidden = false;
  refreshGroupPop(nearest.cell);
  $('groupPitch').scrollTop = 0;
  request();
}

function drawBatchMap() {
  if (!studio.multi.size) return;
  const map = $('batchMap'),
    g = context(map),
    w = map.clientWidth,
    h = map.clientHeight;
  const t0 = studio.visibleSelection[0].t;
  const span = Math.max(4, studio.visibleSelection.at(-1).t - t0 + 2);
  for (const n of studio.visibleSelection) {
    g.fillStyle = INST_META[n.key].color;
    g.fillRect(
      8 + ((w - 16) * (n.t - t0)) / span,
      6 + ((h - 16) * (24 - n.n)) / 24,
      clamp(((w - 16) * 2) / span - 1, 2, 18),
      4,
    );
  }
}

function markTimeline(g, w, h) {
  if (!studio.multi.size) return;
  g.save();
  g.fillStyle = '#277e5d21';
  const x = (studio.visibleSelection[0].t / studio.tps / studio.duration) * w;
  const length = Math.max(
    3,
    ((studio.visibleSelection.at(-1).t - studio.visibleSelection[0].t) / studio.tps / studio.duration) * w,
  );
  g.fillRect(x, 19, length, h - 19);
  g.fillStyle = '#257c59';
  g.fillRect(x, 18, length, 2);
  g.restore();
}

function drawSelection(g, x, y, s) {
  g.fillStyle = '#39b57c4d';
  g.fillRect(x, y, s, s);
  if (s < 6) return;
  g.lineWidth = 2;
  g.strokeStyle = '#0e8057';
  g.strokeRect(x + 1, y + 1, s - 2, s - 2);
  if (s >= 25) {
    g.fillStyle = '#12684a';
    g.fillRect(x + s - 13, y + 1, 12, 12);
    g.strokeStyle = '#fff';
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(x + s - 11, y + 7);
    g.lineTo(x + s - 8, y + 10);
    g.lineTo(x + s - 3, y + 4);
    g.stroke();
  }
}

function drawMarquee(g) {
  if (!studio.boxDrag) return;
  const { x, y, u, v } = studio.boxDrag;
  g.save();
  g.fillStyle = '#2a8b6120';
  g.fillRect(x, y, u - x, v - y);
  g.strokeStyle = '#1e7952';
  g.lineWidth = 1.5;
  g.setLineDash([5, 3]);
  g.strokeRect(x, y, u - x, v - y);
  g.restore();
}

function setMarquee(value) {
  leavePen();
  if (value) leaveWire();
  studio.eraser = false;
  studio.marquee = value;
  if (value) studio.hand = false;
  clearRuler();
  studio.boxDrag = null;
  updateCanvasCursor();
  request();
}

function beginMarquee(e) {
  if (
    studio.spacePan ||
    studio.hand ||
    studio.wire ||
    e.button !== 0 ||
    e.offsetX < LEFT_AXIS_W ||
    e.offsetY < RULER_H
  )
    return false;
  if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
    const block = topBlock(colAt(e));
    if (block?.type === 'stone_button' || (!studio.marquee && (block || studio.pen || studio.eraser)))
      return false;
  }
  pause();
  const ids = new Set(e.ctrlKey || e.metaKey || e.shiftKey ? chosenNotes().map((n) => n.uid) : []);
  projectView();
  studio.boxDrag = {
    plain: !e.shiftKey && !e.metaKey && !e.ctrlKey,
    id: e.pointerId,
    x: e.offsetX,
    y: e.offsetY,
    u: e.offsetX,
    v: e.offsetY,
    ids,
    toggle: e.ctrlKey || e.metaKey,
  };
  canvas.setPointerCapture(e.pointerId);
  $('tip').hidden = true;
  request();
  return true;
}

function moveMarquee(e) {
  if (!studio.boxDrag || e.pointerId !== studio.boxDrag.id) return false;
  studio.boxDrag.u = clamp(e.offsetX, LEFT_AXIS_W, studio.W);
  studio.boxDrag.v = clamp(e.offsetY, RULER_H, studio.H);
  request();
  return true;
}

function endMarquee(e, click) {
  if (!moveMarquee(e)) return false;
  const { ids, x, y, u, v, toggle, plain } = studio.boxDrag;
  studio.boxDrag = null;
  if (plain && Math.hypot(x - u, y - v) < 4) {
    click(topBlock(colAt(e)));
    return true;
  }
  const x0 = Math.floor((Math.min(x, u) - studio.ox) / studio.scale),
    x1 = Math.floor((Math.max(x, u) - studio.ox) / studio.scale);
  const z0 = Math.floor((Math.min(y, v) - studio.oy) / studio.scale),
    z1 = Math.floor((Math.max(y, v) - studio.oy) / studio.scale);
  for (const n of studio.events) {
    if (n.x < x0 || n.x > x1 || n.z < z0 || n.z > z1) continue;
    if (toggle && ids.has(n.uid)) ids.delete(n.uid);
    else ids.add(n.uid);
  }
  showMulti(ids);
  return true;
}

function selectSong() {
  if (!studio.events.length) return;
  pause();
  showMulti(new Set(studio.events.map((n) => n.uid)));
}

function batchKey(e) {
  const key = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (studio.boxDrag || studio.pending || studio.reflow || studio.saving) return false;
  if (e.altKey && !mod && ['arrowleft', 'arrowright'].includes(key) && chosenNotes().length) {
    if (!e.repeat) nudge(key === 'arrowleft' ? -2 : 2);
  } else if (e.altKey) return false;
  else if (mod && key === 'd' && chosenNotes().length) {
    if (!e.repeat) duplicateSelection();
  } else if (mod && ['c', 'x', 'v', 'a'].includes(key)) {
    if (key === 'a') selectSong();
    else if (key === 'v') pasteSelection();
    else copySelection(key === 'x');
  } else if (key === 'delete' || key === 'backspace') {
    if (!e.repeat) deleteSelection();
  } else if (!mod && key === 'm') {
    setMarquee(true);
  } else if (key === 'escape' && studio.marquee) {
    projectView();
    setMarquee(false);
  } else return false;
  e.preventDefault();
  return true;
}

function stopAudition() {
  studio.listenPlayer?.stop();
  studio.listenPlayer = null;
  $('batchListen').textContent = '试听选段';
  $('batchListen').classList.remove('active');
  if ($('audNote').getAttribute('aria-pressed') === 'true') {
    $('audNote').innerHTML = icon('sound');
    $('audNote').removeAttribute('aria-pressed');
    $('audNote').title = '试听选段';
    $('audNote').setAttribute('aria-label', '试听选段');
  }
}

export function auditionSelection() {
  if (studio.listenPlayer) {
    stopAudition();
    return;
  }
  const notes = chosenNotes();
  if (!notes.length) return;
  pause();
  $('batchListen').textContent = '停止试听';
  $('batchListen').classList.add('active');
  $('audNote').innerHTML = icon('stop');
  $('audNote').setAttribute('aria-pressed', 'true');
  $('audNote').title = '停止试听';
  $('audNote').setAttribute('aria-label', '停止试听');
  studio.listenPlayer = startNoteSequence(notes, {
    leadIn: 0.05,
    tail: 2,
    onEnd: stopAudition,
  });
}

export function bindSelection() {
  on('marquee', () => setMarquee(true));
  new ResizeObserver(() => {
    if (studio.multi.size) requestAnimationFrame(drawBatchMap);
  }).observe($('batchMap'));
  on('allNotes', selectSong);
  on('batchListen', auditionSelection);
  on('resetBatch', () => recordVoices(chosenNotes(), (n) => n.orig));
  on('copyBatch', () => copySelection());
  on('copyOne', () => copySelection());
  on('popCopyOne', () => copySelection());
  on('popDeleteOne', deleteSelection);
  on('menuPaste', () => {
    $('canvasMenu').hidePopover();
    pasteSelection();
  });
  on('menuAll', () => {
    $('canvasMenu').hidePopover();
    selectSong();
  });
  on('menuDeleteWire', () => {
    $('canvasMenu').hidePopover();
    if (!studio.selected) return;
    const cw = customWireAt(studio.selected.col.x, studio.selected.col.z, studio.customWires);
    if (cw) requestDeleteCustomWire(cw.id);
  });
  on('cutBatch', () => copySelection(true));
  on('deleteBatch', deleteSelection);
  on('repeatBatch', duplicateSelection);
  on('earlier', () => nudge(-2));
  on('later', () => nudge(2));
  on('removeOne', deleteSelection);
  on('pasteBatch', pasteSelection);
  on('pasteAt', pasteSelection);
  const instrument = $('popInst');
  instrument.add(new Option('多种乐器', ''));
  instrument.firstChild.disabled = true;
  for (const key of INSTRUMENT_KEYS) instrument.add(new Option(INST_META[key].name, key));
  on('popRevert', () => $('resetBatch').click());
  on('popCopy', () => copySelection());
  on('popDelete', deleteSelection);
  on('shiftMode', () => setPitchMode(false));
  on('levelMode', () => setPitchMode(true));
  $('popLevel').onchange = (e) => {
    e.target.blur();
    setGroupLevel(Number(e.target.value));
  };
  instrument.onchange = $('batchInst').onchange = (e) => {
    const key = e.target.value;
    e.target.blur();
    recordVoices(chosenNotes(), (n) => [key, n.n]);
  };
  for (const el of Array.from($('moves').children)) {
    const button = el.cloneNode(true);
    $('popMoves').append(button);
    button.onclick = el.onclick = () =>
      recordVoices(studio.visibleSelection, (n) => [n.key, n.n + Number(el.dataset.move)]);
  }
}

export {
  batchKey,
  beginMarquee,
  chosenNotes,
  clearMulti,
  drawMarquee,
  drawSelection,
  endMarquee,
  markTimeline,
  moveMarquee,
  setMarquee,
  showClipboard,
  showMulti,
  stopAudition,
};
