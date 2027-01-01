import { $, dialog, mm, on, toast } from './ui.js';
import { studio } from './session.js';
import { demo, GenerationJob, saveFile, revokeDownload, readable } from './platform.js';
import { showAudioHint, showSteps } from './help.js';
import { mixer } from './mixer.js';
import { pause, play, seek } from './playback.js';
import { clearInk } from './pencil.js';
import { defaults } from './settings.js';
import { initModel } from './circuit.js';
import { openReview, riskMessages } from './review.js';
import { applyScheme } from './history.js';
import { readDocument, markSaved, unsaved } from './documents.js';
import { repeaterList } from './repeaters.js';

function exportReady() {
  return (
    studio.model &&
    studio.worker &&
    studio.simDone &&
    (studio.events.length > 0 || studio.customWires.length > 0) &&
    !studio.pending &&
    !studio.saving &&
    !studio.reflow
  );
}

export function refreshExportControls() {
  const disabled = !exportReady();
  for (const id of ['export', 'quickExport', 'reviewSave']) $(id).disabled = disabled;
}

function disableQuick(busy) {
  $('loadNote').hidden = true;
  $('cancelBuild').hidden = !busy;
  $('newScore').disabled = busy;
  for (const id of ['quickPlay', 'advanced', 'tracksBtn', 'prefsBtn', 'mixTop']) {
    const el = $(id);
    if (el) el.disabled = busy || !studio.model || (id === 'quickPlay' && !studio.events.length);
  }
  refreshExportControls();
  $('emptyPick').querySelector('b').textContent = busy ? '正在生成投影…' : '点击选择乐谱';
  if (busy) {
    $('subline').textContent = '正在生成投影…';
  } else if (studio.model) {
    updateSongLabel();
  }
}

function updateSongLabel() {
  if (!studio.model || !studio.file) return;
  $('songLabel').textContent = studio.file.name.replace(/\.midi?$/i, '');
  $('demoFlag').hidden = studio.file !== demo;
  $('subline').textContent =
    studio.sketch && !studio.events.length && studio.customWires?.length
      ? '空白工程 · ' + studio.customWires.length + ' 条自绘红石线'
      : mm(studio.duration) +
        ' · ' +
        (studio.model.cfg.commandPlayback
          ? '命令方块'
          : studio.model.cfg.autoWire
            ? '红石音乐 · 一键启动'
            : '红石音乐 · 独立启动');
  $('silence').hidden = !(studio.events[0]?.t >= 1.5 * studio.tps);
  $('advanced').hidden = studio.model.cfg.commandPlayback;
  $('cmdNote').hidden = !studio.model.cfg.commandPlayback;
}

function load(f, scheme = null, force = false, regenerate = false) {
  if (studio.reflow) return;
  if (!f) return;
  const project = !regenerate && /\.musicbox$/i.test(f.name);
  if (!regenerate && !project && !/\.midi?$/i.test(f.name)) {
    return showAudioHint(f.name, f.type);
  }
  if ($('audioHint').open) $('audioHint').close();
  if (mixer.open) return;
  if (!regenerate && unsaved() && !force) {
    $('layout').value = studio.pendingKind === 'layout' ? studio.pendingLayout : studio.layout;
    return dialog(
      '放弃未保存的修改？',
      '打开新乐谱会丢失当前修改。可以先关闭提示，按 Ctrl+S 保存工程。',
      '放弃修改并打开',
      () => load(f, scheme, true, false),
    );
  }
  if (studio.saving) return;
  studio.waiting = false;
  pause();
  revokeDownload();
  studio.pending?.terminate();
  clearInk(true);

  const baseCfg = regenerate && studio.model ? structuredClone(studio.model.cfg) : defaults();
  const useLayout = scheme || baseCfg.redstoneLayout || 'conveyor';
  baseCfg.redstoneLayout = useLayout;
  if (!regenerate) baseCfg.preset = 'native';

  const w = (studio.pending = new GenerationJob());
  studio.pendingKind = regenerate ? 'layout' : 'load';
  studio.pendingLayout = regenerate ? useLayout : null;
  disableQuick(true);
  $('state').textContent = '正在生成电路…';

  const fail = (msg) => {
    if (w !== studio.pending) return;
    studio.pending = null;
    studio.pendingKind = null;
    studio.pendingLayout = null;
    w.terminate();
    disableQuick(false);
    if (studio.model) $('layout').value = studio.layout;
    $('state').textContent = studio.model ? '已保留当前电路' : '导入失败';
    importProblem(msg);
  };
  w.onerror = () => fail('计算中断，请换一份 MIDI 重试');
  const receive = (d, doc) => {
    if (w !== studio.pending) return;
    if (d.error) return fail(d.error);
    studio.pending = null;
    studio.pendingKind = null;
    studio.pendingLayout = null;
    studio.worker?.terminate();
    studio.worker = w;
    if (!regenerate) {
      studio.sketch = doc?.sketch ?? false;
      studio.spacing = doc?.spacing ?? 1;
      studio.penKind = 'snap';
      studio.docId++;
      studio.file = doc?.file ?? f;
    }
    studio.worker.onmessage = saveResult;
    studio.model = d;
    studio.layout = doc?.layout ?? useLayout;
    $('layout').value = studio.layout;
    initModel(null, doc?.state);
    if (!regenerate) markSaved();
    if (doc && !d.cfg.commandPlayback) {
      if (studio.simple) $('advanced').click();
      if (!d.notes.length) $('pencil').click();
    }
  };
  if (project) return readDocument(w, f, receive, fail);
  w.onmessage = ({ data }) => receive(data);
  w.postMessage({ file: f, layout: useLayout, cfg: baseCfg });
}

function reloadLayout(scheme) {
  if (!studio.file || !studio.model) return;
  load(studio.file, scheme, true, true);
}

function cancelPendingLayout() {
  if (!studio.pending || studio.pendingKind !== 'layout') return false;
  studio.pending.terminate();
  studio.pending = null;
  studio.pendingKind = null;
  studio.pendingLayout = null;
  disableQuick(false);
  $('state').textContent = studio.model ? '● 电路就绪' : '已取消';
  $('layout').value = studio.layout;
  return true;
}

function saveDirect() {
  if (!exportReady()) return;
  studio.saving = true;
  refreshExportControls();
  $('state').textContent = '正在导出…';
  studio.worker.onerror = () => saveResult({ data: { error: '导出中断，当前乐谱已保留。请重新生成电路。' } });
  studio.worker.postMessage({
    name: studio.sketch ? studio.file.name.replace(/\.mid$/i, '') : undefined,
    author: studio.model.cfg.author,
    save: studio.events.map((n) => [n.id, n.key, n.n]),
    repeaters: repeaterList(),
  });
}

async function saveResult({ data }) {
  if (!studio.saving) return;
  try {
    if (!data.blob) throw new Error(data.error || '导出失败');
    const name =
      studio.file.name.replace(/\.midi?$/i, '') +
      (studio.model.cfg.commandPlayback ? '-命令' : '-红石') +
      '.litematic';
    const saved = await saveFile(studio.file, studio.sketch, data.blob, name);
    if (saved) showSteps(saved.name, saved.path);
  } catch (error) {
    toast(readable(error));
  } finally {
    studio.saving = false;
    refreshExportControls();
    $('state').textContent = '● 电路就绪';
  }
}

function importProblem(msg) {
  if (!/[一-龥]/.test(msg)) msg = '无法读取这份乐谱，文件可能损坏或格式不正确。';
  if (!studio.simple) return toast(msg);
  $('loadNote').hidden = false;
  $('loadNote').querySelector('span').textContent = msg + (studio.model ? ' 当前仍是上一首。' : '');
}

function triggerExport() {
  if (!exportReady()) return;
  if (riskMessages().length || studio.model.reports.some((r) => r.risk)) openReview(true);
  else saveDirect();
}

export function bindFiles() {
  on('export', triggerExport);
  on('quickExport', triggerExport);
  on('import', () => $('file').click());
  on('quickImport', () => $('file').click());
  on('emptyPick', () => $('file').click());
  $('file').onchange = (e) => {
    if (e.target.files[0]) load(e.target.files[0]);
    e.target.value = '';
  };
  on('demo', () => load(demo));
  $('layout').onchange = applyScheme;
  window.ondragover = (e) => {
    e.preventDefault();
    document.body.classList.add('drop');
  };
  window.ondragleave = (e) => {
    if (!e.relatedTarget) document.body.classList.remove('drop');
  };
  window.ondrop = (e) => {
    e.preventDefault();
    document.body.classList.remove('drop');
    if (e.dataTransfer.files[0]) load(e.dataTransfer.files[0]);
  };
  on('cancelBuild', () => {
    if (!studio.pending) return;
    studio.pending.terminate();
    studio.pending = null;
    studio.pendingKind = null;
    studio.pendingLayout = null;
    disableQuick(false);
    $('state').textContent = studio.model ? '已保留当前电路' : '已取消';
    $('layout').value = studio.layout;
  });
  on('retry', () => $('file').click());
  on('firstSound', () => {
    if (!studio.events.length || studio.pending) return;
    pause();
    seek(Math.max(0, studio.events[0].t / studio.tps - 0.15), false, false);
    play();
  });
}

export { cancelPendingLayout, disableQuick, load, reloadLayout, saveDirect, saveResult, updateSongLabel };
