import { defaults } from './settings.js';
import { studio } from './session.js';
import { pause } from './playback.js';
import { simpleMode } from './playerView.js';
import { initModel } from './circuit.js';
import { setPen, syncPenPanel } from './pencil.js';
import { $, dialog, on } from './ui.js';
import { updateSongLabel } from './files.js';
import { markSaved, unsaved } from './documents.js';
import { revokeDownload } from './platform.js';
function blankModel(cfg = defaults()) {
  return {
    cfg,
    button: { x: -2, y: 1, z: 0 },
    origin: { x: -2, z: 0 },
    size: { x: 2, y: 2, z: 1 },
    total: 3,
    cells: new Int32Array([-2, 1, 0, 0, -1, 1, 0, 1, -1, 0, 0, 2]),
    palette: [
      ['stone_button', { facing: 'west' }],
      ['gold_block', {}],
      ['stone', {}],
    ],
    info: { baseBpm: 120 },
    tracks: [{ index: 0, name: '主线 1' }],
    lanes: [[0, 0]],
    lines: [],
    defs: {},
    sources: [],
    reports: [],
    voices: [],
    pack: false,
    dropped: 0,
    outside: 0,
    notes: [],
    ticks: 0,
    delay: 0,
  };
}

function newSketch() {
  if (studio.pending || studio.reflow || studio.saving) return;
  const create = () => {
    pause();
    revokeDownload();
    studio.worker?.terminate();
    studio.worker = null;
    studio.sketch = true;
    studio.layout = 'conveyor';
    studio.penKind = 'snap';
    studio.spacing = 1;
    studio.customWires = [];
    studio.repeaterEdits = new Map();
    studio.file = new File([], '未命名乐谱.mid');
    studio.model = blankModel();
    simpleMode(false);
    initModel();
    markSaved();
    setPen();
  };
  if (unsaved())
    dialog('新建空白乐谱？', '当前修改会丢失。可以先关闭提示，按 Ctrl+S 保存工程。', '新建', create);
  else create();
}

function syncSketch(penRows) {
  const empty = !studio.events.length;
  document.body.classList.toggle('sketch', studio.sketch);
  document.body.classList.toggle('noNotes', empty);
  $('title').title = studio.sketch ? '点击重命名' : studio.file.name;
  if (studio.sketch) $('title').textContent = studio.file.name.replace(/\.mid$/i, '');
  $('newScore').disabled = false;
  if (empty) {
    const canExport = Boolean(studio.customWires?.length && studio.worker);
    $('play').disabled = true;
    $('export').disabled = $('quickExport').disabled = !canExport;
    $('state').textContent = canExport ? '已绘制红石线 · 等待音符' : '空白乐谱';
    $('time').textContent = '00:00.0';
    $('duration').textContent = '';
    $('description').textContent = '0 个音符盒';
    $('layout').value = studio.layout;
  }
  if (penRows) {
    studio.penRows = penRows;
    syncPenPanel();
    return;
  }
  studio.penRows = studio.model.lanes.map(([z, , , , lineId, startX, laneDelay], lane) => ({
    lane,
    z,
    line: lineId ?? lane,
    startX: startX ?? 0,
    baseDelay: laneDelay ?? (studio.model.delay || 0),
    groups: [],
  }));
  for (const n of studio.events) {
    const row = studio.penRows[n.lane];
    if (!row) continue;
    let a = row.groups.at(-1);
    if (!a || a.t !== n.t) {
      a = { x: n.x + 0.5, end: n.x + 0.5, t: n.t, root: n.root, first: n, notes: [] };
      row.groups.push(a);
    }
    a.notes.push(n);
    a.x = Math.min(a.x, n.x + 0.5);
    a.end = Math.max(a.end, n.x + 0.5);
  }
  syncPenPanel();
}

export function bindSketch() {
  on('newScore', newSketch);
  on('title', () => {
    if (!studio.sketch || studio.pending || studio.saving || studio.reflow) return;
    $('nameInput').value = studio.file.name.replace(/\.mid$/i, '');
    $('naming').showModal();
    $('nameInput').select();
  });
  on('cancelName', () => $('naming').close());
  $('nameForm').onsubmit = (e) => {
    e.preventDefault();
    const name = $('nameInput')
      .value.trim()
      .replace(/\.midi?$/i, '')
      .replace(/[\\/:*?"<>|\p{Cc}]/gu, '')
      .trim();
    if (!name) return;
    studio.file = new File([], name + '.mid');
    $('title').textContent = name;
    $('piece').textContent = name;
    updateSongLabel();
    $('naming').close();
  };
}

export { blankModel, syncSketch };
