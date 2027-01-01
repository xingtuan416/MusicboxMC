import { studio, tickLabel } from './session.js';
import { noteData } from './history.js';
import { canDraw } from './pencil.js';
import { GenerationJob } from './platform.js';
import { $, canvas, clamp, keyOf } from './ui.js';
import { LEFT_AXIS_W, RULER_H, request } from './viewport.js';
import { tile } from './blocks.js';
import { useLocalPreview } from './studioLogic.js';

function previewInput(t) {
  const local = useLocalPreview(studio.events.length, studio.customWires);
  let source = studio.events,
    baseTick = 0,
    anchor = null;
  if (local) {
    const list = t.lane.groups;
    const chunk = list.slice(Math.max(0, t.index - 18), t.index + 19);
    source = chunk.flatMap((a) => a.notes);
    if (chunk.length && t.index > 18) baseTick = chunk[0].t - (studio.model.delay || 0) - 2;
    anchor = t.left?.first || t.near?.first;
  }
  const score = source.map((n) => {
    const item = noteData(n);
    if (t.shiftAt != null && item.tick >= t.shiftAt) item.tick += 2;
    item.tick -= baseTick;
    return item;
  });
  score.push({ ...t.entry, tick: t.entry.tick - baseTick });
  return { local, score, anchor };
}

function queuePreview() {
  if (!studio.penQueued || studio.penBusy || !studio.ink?.entry || !canDraw()) return;
  studio.penQueued = false;
  const token = studio.penEpoch,
    t = studio.ink;
  const { local, score, anchor } = previewInput(t);
  const w = (studio.penWorker ??= new GenerationJob());
  studio.penBusy = true;
  const finish = (d) => {
    if (token !== studio.penEpoch || w !== studio.penWorker) return;
    studio.penBusy = false;
    if (studio.ink?.id === t.id) {
      studio.penQueued = false;
      if (d.error) studio.ink.bad = d.error;
      else {
        try {
          studio.ink.plan = readPlan(d, t, local, anchor);
        } catch {
          studio.ink.bad = '这里暂时无法布线';
        }
      }
      canvas.classList.toggle('noPlace', !!studio.ink.bad);
    }
    request();
  };
  w.onerror = () => {
    finish({ error: '预览失败，请重新选择位置' });
    if (w === studio.penWorker) {
      w.terminate();
      studio.penWorker = null;
    }
  };
  w.onmessage = (e) => finish(e.data);
  w.postMessage({
    score,
    previewOnly: true,
    file: { name: studio.file.name },
    cfg: studio.model.cfg,
    layout: studio.layout,
    laneNames: studio.laneNames,
    bpm: studio.model.info.baseBpm,
    customWires: !local && studio.customWires?.length ? studio.customWires : undefined,
  });
}

function readPlan(d, t, local, anchor) {
  const added = d.notes.find((n) => n.uid === t.entry.uid);
  if (!added) throw Error('note');
  const old = anchor && d.notes.find((n) => n.uid === anchor.uid);
  const dx = old ? anchor.root - old.root : 0;
  const dz = local ? t.z - d.lanes[added.lane][0] : 0;
  const cells = new Map();
  const key = (x, z) => keyOf(x + dx, z + dz);
  for (let i = 0; i < d.cells.length; i += 4) {
    const x = d.cells[i],
      y = d.cells[i + 1],
      z = d.cells[i + 2];
    const k = key(x, z);
    let c = cells.get(k);
    if (!c) {
      c = { x: x + dx, z: z + dz, stack: [] };
      cells.set(k, c);
    }
    const [type, p] = d.palette[d.cells[i + 3]];
    c.stack.push({ type, p: p || {}, col: c, y });
  }
  for (const c of cells.values()) c.stack.sort((a, b) => b.y - a.y);
  for (const n of d.notes) cells.get(key(n.x, n.z)).note = n;
  const placed = cells.get(key(added.x, added.z));
  const before = t.left?.first;
  const prior = before && d.notes.find((n) => n.uid === before.uid);
  const next = t.right?.first;
  const later = next && d.notes.find((n) => n.uid === next.uid);
  const start = prior ? prior.root + dx + 1 : dx;
  const last = later ? later.root + dx : placed.x;
  const row = d.lanes[added.lane][0] + dz;
  const delays = [];
  for (let x = start; x <= last; x++) {
    const b = cells.get(keyOf(x, row))?.stack[0];
    if (b?.type === 'repeater') delays.push(Number(b.p.delay));
  }
  const zRadius = Math.min(
    3,
    Math.max(
      1,
      Math.floor(
        (Math.min(10, ...studio.penRows.filter((p) => p !== t.lane).map((p) => Math.abs(p.z - t.z))) - 1) / 2,
      ),
    ),
  );
  return {
    cells,
    placed,
    local,
    delays,
    start,
    last,
    row,
    zRadius,
    dx,
    dz,
    stop: Math.max(last + 8, placed.x + 12),
  };
}

function paintPlan(g, s, left, right, up, down) {
  const p = studio.ink.plan;
  const region = (x, z) => !p.local || (x >= p.start - 1 && x <= p.stop && Math.abs(z - p.row) <= p.zRadius);
  for (let i = left; i <= right; i++)
    for (let j = up; j <= down; j++) {
      const k = keyOf(i, j),
        a = studio.columns.get(k),
        c = region(i, j) ? p.cells.get(k) : a;
      if (!c) continue;
      const b = c.stack[0],
        prev = a?.stack[0];
      const added = c === p.placed;
      const changed =
        added || prev?.type !== b.type || prev?.p.delay !== b.p.delay || a?.note?.uid !== c.note?.uid;
      const x = studio.ox + i * s,
        y = studio.oy + j * s;
      g.save();
      g.globalAlpha = added ? 0.65 : changed ? 0.84 : 1;
      tile(g, b, x, y, s);
      g.restore();
      if (added || (changed && b.type === 'repeater')) {
        g.save();
        g.lineWidth = added ? 2.5 : 1.7;
        g.strokeStyle = added ? '#08774e' : '#429878';
        g.fillStyle = added ? '#18a36921' : '#39be8a10';
        g.fillRect(x + 1, y + 1, s - 2, s - 2);
        if (added) g.setLineDash([6, 2]);
        g.strokeRect(x + 1, y + 1, s - 2, s - 2);
        if (!added && s < 26) {
          g.fillStyle = '#21503a';
          g.fillRect(x + s - 12, y + s - 13, 12, 13);
          g.fillStyle = '#fff';
          g.font = 'bold 11px monospace';
          g.textAlign = 'center';
          g.fillText(b.p.delay, x + s - 6, y + s - 2);
        }
        g.restore();
      }
    }
}

function drawInk(g, s) {
  if (!canDraw()) {
    $('inkTip').hidden = true;
    return;
  }
  queuePreview();
  g.save();
  g.beginPath();
  g.rect(LEFT_AXIS_W, RULER_H, studio.W - LEFT_AXIS_W, studio.H - RULER_H);
  g.clip();
  if (!studio.ink?.plan && s >= 17) {
    for (const row of studio.penRows) {
      const y = studio.oy + (row.z + 0.5) * s;
      if (y < 0 || y > studio.H) continue;
      const end = row.groups.at(-1)?.end;
      const startX = row.startX ?? 0;
      const start = studio.ox + (end == null ? startX + 1.5 : end + 2) * s;
      if (start > studio.W) continue;
      if (!row.groups.length) {
        g.strokeStyle = '#75948399';
        g.setLineDash([5, 5]);
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(Math.max(LEFT_AXIS_W, studio.ox + startX * s), y);
        g.lineTo(studio.W, y);
        g.stroke();
        g.setLineDash([]);
      }
      for (let x = Math.max(0, Math.floor((LEFT_AXIS_W - start) / s)) * s + start; x < studio.W; x += s) {
        const first = x === start;
        g.fillStyle = first ? '#dcebe1' : '#a7bdaf';
        g.beginPath();
        g.arc(x, y, first ? Math.min(12, s * 0.32) : 2.3, 0, Math.PI * 2);
        g.fill();
        if (first) {
          g.strokeStyle = '#48795f';
          g.lineWidth = 1.5;
          g.stroke();
          g.beginPath();
          g.moveTo(x - 4, y);
          g.lineTo(x + 4, y);
          g.moveTo(x, y - 4);
          g.lineTo(x, y + 4);
          g.stroke();
          if (!studio.events.length && row.lane === 0) {
            g.fillStyle = '#456753';
            g.textAlign = 'left';
            g.font = '13px system-ui';
            g.fillText('放下第一个音符盒', x - 13, y - 24);
          } else if (!row.groups.length && startX > 0) {
            g.fillStyle = '#456753';
            g.textAlign = 'left';
            g.font = '13px system-ui';
            g.fillText('在新主线添加音符', x - 13, y - 24);
          }
        }
      }
    }
  }
  if (!studio.ink) {
    g.restore();
    $('inkTip').hidden = true;
    return;
  }
  const p = studio.ink.plan;
  const x = studio.ox + (p ? p.placed.x + 0.5 : studio.ink.x) * s;
  const y = studio.oy + ((p ? p.placed.z : studio.ink.z) + 0.5) * s;
  if (!p) {
    g.fillStyle = studio.ink.bad ? '#927b6825' : '#26785324';
    g.strokeStyle = studio.ink.bad ? '#96755b' : '#38805c';
    g.setLineDash([4, 3]);
    g.fillRect(x - s / 2, y - s / 2, s, s);
    g.strokeRect(x - s / 2, y - s / 2, s, s);
  }
  const tip = $('inkTip');
  let text = studio.ink.bad || '计算布线…';
  if (p) {
    const desc =
      studio.ink.kind === 'push'
        ? '插入 ' + tickLabel(2)
        : studio.ink.kind === 'chord'
          ? '同步和弦'
          : studio.ink.kind === 'tail'
            ? '续写'
            : '插入';
    const d = p.delays;
    const ticks =
      d.length && d.length <= 5 && studio.ink.kind !== 'chord' ? '  ·  ' + d.join(' + ') + ' 档' : '';
    text = (p.local ? '局部 · ' : '') + desc + '  ' + tickLabel(studio.ink.entry.tick) + ticks;
    const markX = studio.ox + studio.ink.x * s;
    if (Math.abs(markX - x) > s * 0.6) {
      g.beginPath();
      g.setLineDash([3, 4]);
      g.lineWidth = 1.35;
      g.strokeStyle = '#31825b';
      g.moveTo(markX, studio.oy + (studio.ink.z + 0.5) * s - s * 0.55);
      g.lineTo(x, y - s * 0.55);
      g.stroke();
    }
  }
  g.restore();
  tip.textContent = text;
  tip.hidden = false;
  tip.className = studio.ink.bad ? 'bad' : p ? '' : 'wait';
  const width = tip.offsetWidth;
  tip.style.left = clamp(x - width / 2, LEFT_AXIS_W + 4, Math.max(5, studio.W - width - 6)) + 'px';
  const top = Math.min(y, studio.oy + ((p?.row ?? studio.ink.z) + 0.5) * s) - s * 0.5 - 43;
  tip.style.top = clamp(top > RULER_H ? top : y + s / 2 + 10, RULER_H + 3, studio.H - 38) + 'px';
}

export { drawInk, paintPlan };
