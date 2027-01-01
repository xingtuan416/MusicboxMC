import { auditionSelection, clearMulti, stopAudition } from './selection.js';
import { studio, tickLabel } from './session.js';
import {
  $,
  balloon,
  canvas,
  clamp,
  context,
  lift,
  on,
  pitchName,
  reduceMotion,
  renderKeys,
  side,
  stamp,
  toast,
} from './ui.js';
import { LEFT_AXIS_W, RULER_H, centerOn, locate, request, setMode, topOf } from './viewport.js';
import { pause, play, seek } from './playback.js';
import { ding } from './audio.js';
import { BLOCK_NAMES, INST_META, textureDataUrls } from './palette.js';
import { tile } from './blocks.js';
import { changeNote } from './history.js';
import {
  REPEATER_PROTECT_LABELS,
  openRepeaterPop,
  protectedReasonText,
  repeaterMeta,
  setRepeaterDelay,
} from './repeaters.js';
import { analyzePowerSources, customWireAt, isCustomWirePowered } from './wirePlan.js';
import { requestDeleteCustomWire } from './wire.js';
function projectView(clear = true) {
  if (clear) clearMulti();
  hidePop();
  if (clear) {
    studio.selected = null;
    studio.hover = null;
    $('coords').textContent = '';
    $('tip').hidden = true;
    request();
  }
  $('project').hidden = false;
  $('inspect').hidden = true;
  $('back').hidden = true;
  $('sideTitle').textContent = '投影概览';
}

let panelCollapsed = false;

function isStackedLayout() {
  return window.innerWidth <= 700 && !(window.innerHeight <= 500 && window.innerWidth >= 560);
}

function syncPanelLayout() {
  const stacked = isStackedLayout();
  if (stacked) {
    side.hidden = false;
    side.classList.toggle('collapsed', panelCollapsed);
  } else {
    side.classList.remove('collapsed');
    side.hidden = panelCollapsed;
  }
  const toggleBtn = $('mobileAsideToggle');
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-expanded', String(!panelCollapsed));
    toggleBtn.textContent = panelCollapsed ? '展开 ▴' : '收起 ▾';
  }
  const panelBtn = $('panelToggle');
  if (panelBtn) {
    panelBtn.title = panelCollapsed ? '展开右侧面板' : '收起右侧面板';
    panelBtn.setAttribute('aria-expanded', String(!panelCollapsed));
  }
  request();
}

function setPanelCollapsed(collapsed) {
  panelCollapsed = Boolean(collapsed);
  syncPanelLayout();
}

function openInspect(b) {
  setPanelCollapsed(false);
  $('inspect').hidden = false;
  $('project').hidden = true;
  $('back').hidden = false;
  $('sideTitle').textContent = '方块属性';
  $('loc2').textContent = 'X ' + b.col.x + '   Y ' + b.y + '   Z ' + b.col.z;
  $('inspect').scrollTop = 0;
}

function projectInfo() {
  $('piece').textContent = studio.file.name.replace(/\.midi?$/i, '');
  $('piece').title = studio.file.name;
  $('description').textContent =
    stamp(studio.duration) +
    '　·　' +
    Math.round(studio.model.info.baseBpm) +
    ' BPM　·　' +
    studio.events.length.toLocaleString() +
    ' 音';
  $('measure').textContent = [studio.model.size.x, studio.model.size.y, studio.model.size.z].join(' × ');
  $('blocks').textContent = studio.model.total.toLocaleString() + ' 个';
  $('delayRow').hidden = !studio.model.delay;
  $('delaySeconds').textContent = tickLabel(studio.model.delay || 0);
  $('laneNum').textContent = studio.model.lanes.length + ' 条主线';
  $('trackList').replaceChildren();

  const first = new Map();
  const counts = new Map();
  for (const n of studio.events) {
    if (!first.has(n.lane)) first.set(n.lane, n);
    counts.set(n.lane, (counts.get(n.lane) || 0) + 1);
  }
  const laneColors = ['#edc47c', '#91bfa8', '#e28476', '#baba8b'];
  for (const [i, l] of studio.model.lanes.entries()) {
    const n = first.get(i);
    if (!n) continue;
    const item = document.createElement('button');
    const track = studio.model.tracks.find((t) => t.index === l[1]);
    item.className = 'laneItem';
    item.innerHTML = '<i></i><span class="grow"></span><small></small>';
    item.firstChild.style.background = laneColors[i % 4];
    item.querySelector('span').textContent =
      String(i + 1).padStart(2, '0') + '　' + (l[7] || track?.name || '主线 ' + (i + 1));
    item.querySelector('small').textContent = counts.get(i) + ' 音  ›';
    item.onclick = () => {
      const target = studio.events.find((ev) => ev.lane === i && ev.t >= studio.clock * studio.tps) || n;
      pause();
      locate(target.cell);
      ding(target);
    };
    $('trackList').append(item);
  }
  projectView();
}

function select(b, listen = true, jump = true, edit = true) {
  clearMulti();
  if (!b) return;
  openInspect(b);
  studio.selected = b;
  const { x, z, note } = b.col;
  const n = b.type === 'note_block' ? note : null;
  if (jump && (n || b.col.t != null)) seek((n?.t ?? b.col.t) / studio.tps, false, false);
  if (n && listen) ding(n);

  $('coords').textContent = 'X ' + x + '  Y ' + b.y + '  Z ' + z;
  $('block').textContent = BLOCK_NAMES[b.type] || b.type;
  $('ident').textContent = n ? INST_META[n.key].name + '  /  ' + pitchName(n) : '';
  tile(context($('tile')), b, 0, 0, 49, studio.power[b.id] || 0);

  $('pitch').hidden = $('chord').hidden = !n;
  $('props').replaceChildren();
  $('nextnote').hidden = Boolean(n);

  const addField = (label, val) => {
    const row = document.createElement('div');
    row.className = 'field';
    row.innerHTML = '<span></span><b></b>';
    row.firstChild.textContent = label;
    row.lastChild.textContent = val;
    $('props').append(row);
  };

  if (n) {
    $('instrument').value = n.key;
    $('note').value = pitchName(n) + ' · ' + n.n;
    $('tune').textContent = '游戏内调音 ' + n.n + ' 次';
    $('revert').disabled = n.key === n.orig[0] && n.n === n.orig[1];
    $('down').disabled = n.n === 0;
    $('up').disabled = n.n === 24;

    renderKeys(
      $('keys'),
      new Set([n.n]),
      (i) => pitchName({ key: n.key, n: i }) + ' · ' + i,
      (i) => changeNote(n.key, i),
    );

    const chord = studio.groups.get(n.t) || [n];
    $('when').textContent = (n.t / studio.tps).toFixed(2) + ' s · ' + n.t + ' 刻';
    $('moment').textContent = '同刻发声 · ' + chord.length;
    $('group').replaceChildren();
    for (const other of chord.slice(0, 96)) {
      const btn = document.createElement('button');
      btn.textContent = pitchName(other);
      btn.style.background = INST_META[other.key].color;
      btn.title = INST_META[other.key].name + '　X ' + other.x + ' Z ' + other.z;
      if (n === other) btn.className = 'mark';
      btn.onclick = () => {
        select(other.cell);
        centerOn(other.cell, false);
      };
      $('group').append(btn);
    }
    $('root').textContent = '第 ' + (n.lane + 1) + ' 线 · 定位驱动 →';
    on('root', () => locate(topOf(n.root, studio.model.lanes[n.lane][0])));
    $('hint').textContent = '点琴键改音高。修改乐器会同时更换底座。';
  } else if (b.type === 'stone_button') {
    addField('用途', '启动整首投影');
    $('hint').textContent = '游戏中按一次即可启动。';
  } else if (b.type === 'repeater') {
    const delay = clamp(Number(b.p.delay) || 1, 1, 4);
    const meta = repeaterMeta(b);
    addField('延迟', delay + ' 档 · ' + delay * 2 + ' 游戏刻');
    addField(
      '输出方向',
      { west: '向东 →', east: '向西 ←', south: '向北 ↑', north: '向南 ↓' }[b.p.facing] || b.p.facing,
    );
    if (meta?.protectedReason) {
      const row = document.createElement('div');
      row.className = 'field';
      row.innerHTML = '<span>保护状态</span><b class="repProtect"></b>';
      row.lastChild.textContent = REPEATER_PROTECT_LABELS[meta.protectedReason] || '保护结构';
      $('props').append(row);
      $('hint').textContent = protectedReasonText(meta);
    } else if (meta) {
      const ctrl = document.createElement('div');
      ctrl.className = 'repRow mt10';
      ctrl.setAttribute('role', 'group');
      ctrl.setAttribute('aria-label', '中继器档位');
      for (let d = 1; d <= 4; d++) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = d + ' 档';
        btn.setAttribute('aria-pressed', String(d === delay));
        btn.onclick = () => setRepeaterDelay(b, d);
        ctrl.append(btn);
      }
      $('props').append(ctrl);
      $('hint').textContent = '右键切换档位，双击快速选档，仅改变本轨下游触发时间。';
    } else {
      $('hint').textContent = '中继器的档位由旋律节奏决定，这里可以检查时序。';
    }
  } else if (b.type === 'redstone_wire') {
    const dirs = Object.entries(b.p)
      .filter(([, v]) => v === 'side' || v === 'up')
      .map(([k]) => ({ west: '西', east: '东', north: '北', south: '南' })[k])
      .join(' · ');
    addField('连接', dirs || '点状');
    $('hint').textContent = '红石粉沿连接方向传递信号，不额外增加游戏刻。';
  } else {
    $('hint').textContent = note
      ? '这是音符盒的底座。点垂直结构中的音符盒更换乐器。'
      : '切换垂直结构可以检查同一格不同高度的方块。';
  }

  const customWire = customWireAt(x, z, studio.customWires);
  if (customWire) {
    addField(
      '线路类型',
      customWire.lane ? '自绘主线「' + customWire.lane.name + '」' : '自绘红石线 #' + customWire.id,
    );
    const { cells, palette, button } = studio.model;
    const powered = isCustomWirePowered(customWire, analyzePowerSources(cells, palette, button).powered);
    const pRow = document.createElement('div');
    pRow.className = 'field';
    pRow.innerHTML = '<span>电源状态</span><b></b>';
    pRow.lastChild.textContent = powered ? '已接通' : '未接电源（不会通电）';
    if (!powered) pRow.lastChild.className = 'repProtect';
    $('props').append(pRow);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.id = 'deleteCustomWire';
    delBtn.className = 'wide dangerBtn mt10';
    delBtn.textContent = '删除此自绘红石线';
    delBtn.onclick = () => requestDeleteCustomWire(customWire.id);
    $('props').append(delBtn);

    if (!powered) {
      $('hint').textContent = '这条红石线未接通电源，不会传递信号。可删除后从金块或亮起的红石线起笔重绘。';
    } else if (b.type !== 'repeater') {
      $('hint').textContent = '这是自绘红石线，点击上方按钮或按 Delete 可删除（支持 Ctrl+Z 撤销）。';
    }
  }

  const c = b.col;
  const t = c.note?.t ?? c.t;
  $('trace').hidden = c.slot == null;
  if (!$('trace').hidden) {
    $('trackId').textContent = '第 ' + (c.lane + 1) + ' 线';
    $('signal').textContent = t + ' 刻 · ' + (t / studio.tps).toFixed(2) + ' s';
    for (const [id, d] of [
      ['before', -1],
      ['after', 1],
    ]) {
      const pos = studio.trail[c.lane]?.[c.slot + d];
      $(id).disabled = !pos;
      on(id, () => {
        if (!pos) return;
        select(pos.stack[0], false, true);
        centerOn(pos.stack[0], false);
      });
    }
    on('goTime', () => {
      seek(t / studio.tps, false, false);
      if (!studio.playing) play();
    });
  }

  if (edit) {
    if (b.type === 'repeater') openRepeaterPop(b);
    else tuneBlock(b);
  } else hidePop();
  $('layers').replaceChildren();
  for (const layer of b.col.stack) {
    const row = document.createElement('div');
    row.className = 'field';
    const btn = document.createElement('button');
    btn.className = 'wide' + (layer === b ? ' on' : '');
    const texSrc = textureDataUrls[layer.type];
    if (texSrc) {
      const img = document.createElement('img');
      img.className = 'layerThumb';
      img.src = texSrc;
      img.alt = '';
      btn.append(img);
    }
    btn.append(document.createTextNode('Y ' + layer.y + '　' + (BLOCK_NAMES[layer.type] || layer.type)));
    btn.onclick = () => {
      if (layer.type === 'note_block') setMode('all');
      select(layer);
    };
    row.append(btn);
    $('layers').append(row);
  }
  request();
}

function hidePop() {
  studio.linked = null;
  studio.needsPop = false;
  $('repeaterPop').hidden = true;
  $('audNote').hidden = false;
  for (const el of [balloon, lift]) {
    el.getAnimations().forEach((a) => a.cancel());
    el.hidden = true;
  }
  $('inspect').classList.remove('noteView');
  if (studio.selected?.type === 'note_block')
    $('hint').textContent = '拖动已选音符可移动，Alt 拖动复制，Shift 锁轴；双击或右键调音。';
}

export function tuneBlock(b) {
  if (!b || b.type !== 'note_block') {
    hidePop();
    return;
  }
  $('tip').hidden = true;
  $('repeaterPop').hidden = true;
  $('audNote').hidden = false;
  const count = studio.multi.size;
  $('inspect').classList.toggle('noteView', !count);
  $('groupPitch').hidden = !count;
  $('pitch').hidden = Boolean(count);
  $('popTitle').textContent = count ? '已选 ' + count.toLocaleString() + ' 个音符盒' : '音符盒';
  balloon.setAttribute('aria-label', count ? $('popTitle').textContent : '调整音符盒');
  $('audNote').title = count ? (studio.listenPlayer ? '停止试听' : '试听选段') : '试听';
  $('audNote').setAttribute('aria-label', $('audNote').title);
  studio.needsPop = studio.linked !== b || balloon.hidden;
  studio.linked = b;
  $('popId').textContent = count ? '' : 'X ' + b.col.x + ' · Z ' + b.col.z;
  if (!count && studio.scale < 22) centerOn(b, true);
  attachPop(true);
}

function attachPop(initial = false) {
  if (!studio.linked) return;
  const b = studio.linked;
  const ar = $('area');
  const w = ar.clientWidth;
  const h = ar.clientHeight;
  let x = studio.ox + (b.col.x + 0.5) * studio.scale;
  let y = studio.oy + (b.col.z + 0.5) * studio.scale;
  const group = studio.multi.size > 0;
  if (initial && (x < LEFT_AXIS_W || y < RULER_H || x > w - 4 || y > h - 4)) {
    centerOn(b, !group);
    x = studio.ox + (b.col.x + 0.5) * studio.scale;
    y = studio.oy + (b.col.z + 0.5) * studio.scale;
  }
  if (x < LEFT_AXIS_W - 2 || y < RULER_H - 2 || x > w || y > h || (!studio.multi.size && studio.scale < 13)) {
    lift.hidden = balloon.hidden = true;
    return;
  }
  const wasHidden = balloon.hidden;
  balloon.hidden = lift.hidden = false;
  balloon.style.setProperty('--area-height', h + 'px');
  balloon.classList.toggle('short', h < (group ? 610 : 380) || w < 540);
  balloon.classList.toggle('micro', h < 235);
  const bw = balloon.offsetWidth;
  let bh = balloon.offsetHeight;
  const pad = studio.scale / 2 + 24;
  let bx, by, tx, ty, turn;
  const fitsLeft = x - pad - bw >= LEFT_AXIS_W + 6;
  const fitsRight = x + pad + bw + 10 <= w;
  const fitsAbove = y - pad - bh >= RULER_H + 4;
  const fitsBelow = y + pad + bh <= h - 9;
  // Leave the rest of a selected row visible whenever there is room above or below it.
  const floating = !fitsLeft && !fitsRight && !fitsAbove && !fitsBelow;
  $('arrow').hidden = floating;
  if (floating) {
    bx = clamp(x - bw / 2, 8, w - bw - 8);
    by = (h + RULER_H - bh) / 2;
    tx = bw / 2;
    ty = bh / 2;
    turn = 0;
  } else if (!(group && (fitsAbove || fitsBelow)) && (fitsLeft || (!studio.pen && fitsRight))) {
    const rightSide = (!studio.pen || !fitsLeft) && fitsRight;
    bx = rightSide ? x + pad : x - pad - bw;
    by = clamp(y - bh * 0.37, RULER_H + 4, h - bh - 8);
    tx = rightSide ? 0 : bw - 2;
    ty = clamp(y - by, 18, bh - 18);
    turn = rightSide ? -45 : 135;
  } else {
    const below = group ? fitsBelow && (!fitsAbove || y < h / 2) : y < h / 2;
    bx = clamp(x - bw / 2, 8, w - bw - 8);
    tx = clamp(x - bx, 21, bw - 21);
    if (h < bh + pad + studio.scale / 2 + 42) {
      balloon.classList.add('short', 'micro');
      bh = balloon.offsetHeight;
    }
    const bound = below ? h - bh - pad - 9 : bh + pad + RULER_H + 4;
    if ((below && y > bound) || (!below && y < bound)) {
      if (!initial && studio.drag) {
        balloon.hidden = lift.hidden = true;
        return;
      }
      studio.oy += bound - y;
      y = bound;
    }
    by = below ? y + pad : y - pad - bh;
    ty = below ? 0 : bh - 2;
    turn = below ? 45 : 225;
  }
  balloon.style.left = bx + 'px';
  balloon.style.top = by + 'px';
  balloon.style.setProperty('--ax', tx + 'px');
  balloon.style.setProperty('--ay', ty + 'px');
  balloon.style.setProperty('--turn', turn + 'deg');
  Object.assign(lift.style, {
    width: studio.scale + 'px',
    height: studio.scale + 'px',
    left: x - studio.scale / 2 + 'px',
    top: y - studio.scale / 2 + 'px',
  });
  if (initial || wasHidden || lift.dataset.s !== String(studio.scale)) {
    lift.dataset.s = String(studio.scale);
    tile(context(lift), b, 0, 0, studio.scale);
    tile(context($('blockIcon')), b, 0, 0, 27);
  }
  if (studio.needsPop && !reduceMotion.matches) {
    for (const el of [balloon, lift]) el.getAnimations().forEach((a) => a.cancel());
    lift.animate(
      [
        { transform: 'scale(1)' },
        { transform: 'scale(.87)', offset: 0.17 },
        { transform: 'scale(1.17) translateY(-2px)', offset: 0.48 },
        { transform: 'scale(.98)', offset: 0.8 },
        { transform: 'scale(1)' },
      ],
      { duration: 300, easing: 'ease-out' },
    );
    balloon.animate(
      [
        { opacity: 0, transform: 'scale(.58)' },
        { opacity: 1, transform: 'scale(1.04)', offset: 0.56 },
        { opacity: 1, transform: 'scale(.987)', offset: 0.81 },
        { opacity: 1, transform: 'scale(1)' },
      ],
      { duration: 290, delay: 55, fill: 'backwards', easing: 'cubic-bezier(.18,.64,.33,1)' },
    );
  }
  studio.needsPop = false;
}

export function bindInspect() {
  on('back', () => projectView());
  on('mobileAsideToggle', () => setPanelCollapsed(!panelCollapsed));
  on('panelToggle', () => setPanelCollapsed(!panelCollapsed));
  window.addEventListener('resize', syncPanelLayout);
  syncPanelLayout();
  on('nextnote', () => {
    if (!studio.selected) return;
    const c = studio.selected.col;
    const n = studio.events.find(
      (ev) => ev.x >= c.x && (c.lane == null || ev.lane === c.lane) && ev.t >= (c.t || 0),
    );
    if (n?.cell) locate(n.cell);
    else toast('后面没有更多音符');
  });
  on('closePop', () => {
    stopAudition();
    hidePop();
    canvas.focus({ preventScroll: true });
  });
  on('audNote', () => {
    if (studio.multi.size) auditionSelection();
    else if (studio.linked) ding(studio.linked.col.note);
  });
  on('editCurrent', () => {
    if (studio.selected?.col.note) {
      centerOn(studio.selected.col.note.cell, true);
      select(studio.selected.col.note.cell, true, false);
    }
  });
  balloon.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT') return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (studio.multi.size)
        $('popMoves')
          .querySelector(e.key === 'ArrowUp' ? '[data-move="1"]' : '[data-move="-1"]')
          .click();
      else $(e.key === 'ArrowUp' ? 'up' : 'down').click();
    }
    if (e.key === ' ' && e.target.tagName === 'BUTTON') e.stopPropagation();
  });
}

export { attachPop, hidePop, projectInfo, projectView, select, setPanelCollapsed, syncPanelLayout };
