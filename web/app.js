import { configureWebAudition, setAudition } from '../src/renderer/audition.js';
import { instrumentName, trackDisplayName } from '../src/renderer/instruments.js';
import { warningText, warningTitle, warnSeverity } from '../src/renderer/warningText.js';
import { INSTRUMENTS } from '../src/core/palette/instruments';

const $ = (id) => document.getElementById(id);
const assets = JSON.parse($('assets').textContent);
const decode = (encoded) => Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
$('notices').textContent = new TextDecoder().decode(decode(assets.notices));
const workerUrl = URL.createObjectURL(new Blob([decode(assets.worker)], { type: 'text/javascript' }));
const demo = new File([decode(assets.demo)], '红石序曲.mid', { type: 'audio/midi' });
$('score').href = URL.createObjectURL(demo);
$('pack').href = URL.createObjectURL(new Blob([decode(assets.pack)], { type: 'application/zip' }));
const format = (n) => n.toLocaleString('zh-CN');
$('downloadSource').href = URL.createObjectURL(
  new Blob([decode(assets.source)], { type: 'application/gzip' }),
);
let source;
let active;
let timer;
let deadline;
let url;
let events = [];
let shownTracks = [];
let tps = 20;
let duration = 0;

configureWebAudition(assets.piano, (seconds, total) => {
  if (duration !== total) {
    duration = total;
    drawRoll();
  }
  $('cursor').style.left = (total ? (seconds / total) * 100 : 0) + '%';
  $('btnAudition').dataset.playing = String($('btnAudition').textContent === '暂停');
});

function drawRoll() {
  const canvas = $('notes');
  const ctx = canvas.getContext('2d');
  const { clientWidth: w, clientHeight: h } = canvas;
  const scale = Math.min(devicePixelRatio, 2);
  canvas.width = w * scale;
  canvas.height = h * scale;
  ctx.scale(scale, scale);
  const steps = w > 490 ? 8 : 4;
  ctx.font = '11px Consolas, monospace';
  for (let i = 0; i < steps; i++) {
    const x = Math.round((w * i) / steps);
    ctx.fillStyle = '#494b41';
    ctx.fillRect(x, 0, 1, h - 19);
    ctx.fillStyle = '#bdc0ad';
    const sec = Math.floor((duration * i) / steps);
    if (events.length) ctx.fillText(Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'), x, h - 2);
  }
  ctx.fillStyle = '#373931';
  for (let i = 0; i <= 8; i++) ctx.fillRect(0, Math.round((i * (h - 20)) / 8), w, 1);
  if (!events.length || !duration) return;
  const pitch = ([, instrument, rate]) => {
    const anchor = INSTRUMENTS[instrument].anchorMidi;
    return anchor === null ? 24 : Math.round(anchor + 12 + 12 * Math.log2(rate));
  };
  let min = 128,
    max = 0;
  for (const note of events) {
    const midi = pitch(note);
    min = Math.min(min, midi);
    max = Math.max(max, midi);
  }
  const span = Math.max(12, max - min);
  const length = Math.max(2, Math.min(26, (w / duration) * 0.21));
  for (const note of events) {
    const height = (pitch(note) - (min + max) / 2) / span + 0.5;
    ctx.fillStyle = height > 0.56 ? '#ffa47e' : height > 0.25 ? '#ebc774' : '#98c8ac';
    ctx.fillRect(
      Math.floor((w * note[0]) / tps / duration),
      Math.round(5 + (1 - height) * (h - 35)),
      length,
      5,
    );
  }
}
new ResizeObserver(drawRoll).observe($('roll'));

function selected() {
  return Array.from($('trackList').querySelectorAll('input:not(:checked)'), (node) => Number(node.value));
}
function updateSelection() {
  const left = shownTracks.length - selected().length;
  $('selection').textContent = left + ' / ' + shownTracks.length;
  $('all').disabled = left === shownTracks.length;
}

function showTracks(tracks) {
  if (shownTracks.length) return;
  shownTracks = tracks.filter((t) => t.noteCount > 0);
  tracks = shownTracks;
  $('trackList').replaceChildren(
    ...tracks.map((track) => {
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.value = track.index;
      check.checked = true;
      const name = document.createElement('strong');
      name.textContent = track.name || trackDisplayName(track);
      name.title = trackDisplayName(track);
      const count = document.createElement('small');
      count.textContent = format(track.noteCount) + ' 音';
      label.append(check, name, count);
      return label;
    }),
  );
  $('sourceMeta').textContent =
    tracks.length + ' 条音轨 · ' + format(tracks.reduce((n, t) => n + t.noteCount, 0)) + ' 个音符';
  updateSelection();
}

function clearResult() {
  clearTimeout(timer);
  clearTimeout(deadline);
  active?.terminate();
  active = null;
  events = [];
  setAudition(null);
  duration = 0;
  drawRoll();
  $('cursor').hidden = true;
  $('export').hidden = true;
  $('tempo').textContent = '';
  if (url) URL.revokeObjectURL(url);
  url = null;
  $('save').removeAttribute('href');
  $('status').hidden = false;
  for (const [i, row] of Array.from($('trackList').children).entries()) {
    row.lastChild.textContent = row.firstChild.checked ? format(shownTracks[i].noteCount) + ' 音' : '已排除';
  }
}

function showResult(r) {
  $('status').hidden = true;
  $('cursor').hidden = false;
  $('tempo').textContent = Math.round(r.song.baseBpm) + ' BPM · ' + format(r.audition.notes.length) + ' 音';
  events = r.audition.notes;
  tps = r.audition.tps;
  setAudition(r);
  drawRoll();
  const command = r.commandPlayback;
  const inputs = r.startInputs ?? [];
  const wire = r.startWiring;
  $('readyTitle').textContent = command ? '命令播放器已就绪' : '红石投影已就绪';
  const { x, y, z } = r.size;
  const size = [x, y, z].map(format).join(' × ');
  $('dimensions').textContent =
    size +
    ' 格（长 × 高 × 宽） · ' +
    format(r.blocks) +
    ' 个方块 · ' +
    (command
      ? command.chainLength + ' 个链步骤'
      : wire
        ? '1 个按钮' + (wire.outputs.length > 1 ? ' · ' + wire.outputs.length + ' 路同步' : '')
        : inputs.length + ' 个供电点');
  const tpsHint = tps === 20 ? '' : ' 按原速播放需执行 /tick rate ' + tps + '。';
  const coords = inputs.map((p) => '(' + [p.x, p.y, p.z].join(', ') + ')').join('、');
  const power = wire
    ? '按下金块上的石质按钮启动。按钮相对投影原点位于 ' +
      coords +
      '。' +
      (wire.delayTicks ? ' 接线统一延迟 ' + wire.delayTicks + ' 游戏刻。' : '')
    : (inputs.length > 1 ? '各入口需在同一游戏刻通电。' : '在入口接上红石线和按钮。') +
      '相对投影原点的入口坐标为 ' +
      coords +
      '。';
  $('start').textContent =
    (command
      ? '启用命令方块，粘贴时保留方块实体数据。加载整个结构后按 Start / Restart。'
      : power + (x > 96 ? ' 沿 X 方向跟听，保持电路所在区块加载。' : '')) + tpsHint;
  $('packInfo').hidden = !r.resourcePackRecommended && $('auditionPackOption').hidden;
  $('score').hidden = source !== demo;
  $('issues').replaceChildren(
    ...r.warnings.map(({ warning, count }) => {
      const li = document.createElement('li');
      li.textContent =
        warningTitle(warning.code) +
        (count > 1 ? '（共 ' + format(count) + ' 条，首条如下）' : '') +
        ' · ' +
        warningText(r, warning);
      return li;
    }),
  );
  const adjusted = r.rangeShift.notes;
  const dropped = r.outOfRangeNotes - adjusted;
  $('reportTitle').textContent =
    '检查结果 · ' + adjusted + ' 音调整，' + dropped + ' 音因超域跳过 · ' + r.warnings.length + ' 类提示';
  $('report').open = r.warnings.some(({ warning }) => warnSeverity(warning) === 'warn');
  $('report').hidden = !r.warnings.length && !r.outOfRangeNotes;
  for (const row of $('trackList').children) {
    const selectedIndex = Number(row.firstChild.value);
    const info = r.trackInstruments.find((item) => item.trackIndex === selectedIndex);
    row.lastChild.textContent = info
      ? instrumentName(info.effective) +
        ' · ' +
        format(shownTracks.find((t) => t.index === selectedIndex).noteCount) +
        ' 音'
      : '已排除';
  }
  url = URL.createObjectURL(r.blob);
  $('save').download =
    source.name.replace(/\.midi?$/i, '').replace(/[\\/:*?"<>|]/g, '_') +
    (command ? '-命令' : '-红石') +
    '.litematic';
  $('save').href = url;
  $('export').hidden = false;
}

function refresh() {
  clearResult();
  const command = $('backend').value === 'command';
  for (const id of ['mergeField', 'layoutField', 'signField', 'autoWireField']) $(id).hidden = command;
  if (!source) return;
  const excludeTracks = selected();
  updateSelection();
  if (shownTracks.length && excludeTracks.length === shownTracks.length) {
    $('status').textContent = '请至少勾选一条音轨。';
    return;
  }
  if (!$('options').checkValidity() || !$('shift').value || !$('tps').value) {
    $('status').textContent = '移调请填 −48 到 48 之间的整数，基准 TPS 请填 1 到 100 之间的整数。';
    return;
  }
  $('status').textContent = '正在处理乐谱…';
  const merge = $('merge').value;
  const mode = $('mode').value;
  const options = {
    excludeTracks,
    commandPlayback: command,
    baseTps: Number($('tps').value),
    redstoneLayout: $('layout').value,
    transposeSemitones: Number($('shift').value),
    outOfRange: $('range').value,
    autoWire: $('autoWire').checked,
    annotateLanes: $('signs').value === 'yes',
    smartSelection: merge === 'auto',
    laneSharing: merge === 'auto',
    laneRide: merge === 'auto',
    mergeSameInstrument: merge === 'same',
    forceMergeSameInstrument: merge === 'force',
    autoInstrument: mode === 'auto',
    instrumentMode: mode,
  };
  timer = setTimeout(() => {
    const fail = (message) => {
      clearResult();
      $('status').textContent = message;
    };
    try {
      const job = new Worker(workerUrl);
      active = job;
      deadline = setTimeout(() => fail('这首曲子计算时间过长。请减少音轨、分段或改用桌面版。'), 60000);
      job.onmessage = ({ data }) => {
        if (active !== job) return;
        clearTimeout(deadline);
        job.terminate();
        active = null;
        if (data.tracks) showTracks(data.tracks);
        if (data.error) fail(data.error);
        else showResult(data);
      };
      job.onerror = () => {
        if (active === job) fail('计算中断，请使用新版浏览器重试，或缩短曲目。');
      };
      job.postMessage({ file: source, options });
    } catch {
      fail('无法启动本地计算，请在新版浏览器中打开。');
    }
  }, 120);
}

function load(file) {
  if (!file) return;
  clearResult();
  $('source').textContent = file.name;
  $('sourceMeta').textContent = '';
  $('demoTag').hidden = file !== demo;
  $('trackList').replaceChildren();
  shownTracks = [];
  updateSelection();
  source = null;
  if (!/\.midi?$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
    $('status').textContent = '请选择不超过 5 MiB 的 .mid 或 .midi 文件。';
    return;
  }
  if (typeof CompressionStream === 'undefined') {
    $('status').textContent = '此浏览器缺少 gzip 压缩功能，请更新浏览器或使用桌面版。';
    return;
  }
  source = file;
  $('options').reset();
  refresh();
}

$('pick').onclick = () => $('file').click();
$('file').onchange = () => {
  load($('file').files[0]);
  $('file').value = '';
};
$('demo').onclick = () => load(demo);
$('trackList').onchange = refresh;
$('all').onclick = () => {
  for (const input of $('trackList').querySelectorAll('input')) input.checked = true;
  refresh();
};
$('reset').onclick = () => {
  $('options').reset();
  refresh();
};
$('options').oninput = refresh;
$('options').onsubmit = (event) => event.preventDefault();
document.ondragover = (event) => {
  event.preventDefault();
  document.body.classList.add('drag');
};
document.ondragleave = (event) => {
  if (!event.relatedTarget) document.body.classList.remove('drag');
};
document.ondrop = (event) => {
  event.preventDefault();
  document.body.classList.remove('drag');
  load(event.dataTransfer.files[0]);
};
for (const [button, id] of [
  ['help', 'instructions'],
  ['credits', 'licenses'],
]) {
  $(button).onclick = () => $(id).showModal();
  $(id).querySelector('button').onclick = () => $(id).close();
}
load(demo);
