// Commands use stable note ids and musical ticks. Coordinates and start-bus
// latency can both change after a reflow and must never be stored in a command.
export const maxNotes = 100000;
export const gridTick = 2;
export const maxTick = 24 * 3600 * 20;

export function editedScore(source, op, undo = false) {
  const removed = undo ? op.plus : op.minus;
  const added = undo ? op.minus : op.plus;
  if (source.length - removed.length + added.length > maxNotes) throw Error('编辑后不能超过 10 万个音符');
  const notes = new Map(source.map((n) => [n.uid, n]));
  for (const n of removed) {
    if (!notes.delete(n.uid)) throw Error('音符已变化，请重新选择');
  }
  if (op.shiftAt != null) {
    const threshold = op.shiftAt + (undo ? gridTick : 0);
    for (const [id, n] of notes) {
      if (n.tick < threshold) continue;
      const tick = n.tick + (undo ? -gridTick : gridTick);
      if (tick > maxTick || tick < gridTick) throw Error('超出乐谱时长');
      notes.set(id, { ...n, tick });
    }
  }
  for (const n of added) {
    if (notes.has(n.uid)) throw Error('重复的音符编号');
    notes.set(n.uid, n);
  }
  return { notes, added, removed };
}

function slot(n) {
  return [n.line, n.tick, n.key, n.n].join('/');
}
/**
 * @typedef {{uid:number,line:number,tick:number,key:string,n:number,orig?:(string|number)[]}} Note
 * @param {Note[]} existing
 * @param {Note[]} notes
 * @param {number} offset
 * @param {number|undefined} firstId
 * @param {Map<number,number>|((note:Note)=>{line:number,tick?:number}|number|null|undefined)|undefined} [lineMap]
 * @returns {Note[]}
 */
export function moveNotes(existing, notes, offset, firstId, lineMap) {
  const duplicate = firstId != null;
  if (!notes.length) throw Error('请先选择音符盒');
  if (duplicate && existing.length + notes.length > maxNotes) throw Error('编辑后不能超过 10 万个音符');
  const moving = duplicate ? new Set() : new Set(notes.map((n) => n.uid));
  const occupied = new Set();
  for (const n of existing) if (!moving.has(n.uid)) occupied.add(slot(n));
  const seen = new Set();
  return notes.map((n, i) => {
    let line = n.line;
    let tick = n.tick + offset;
    if (lineMap) {
      const mapped = typeof lineMap === 'function' ? lineMap(n) : lineMap.get(n.line);
      if (mapped == null) throw Error('超出已有主线范围');
      if (typeof mapped === 'object') {
        line = mapped.line;
        if (mapped.tick != null) tick = mapped.tick;
      } else {
        line = mapped;
      }
    }
    if (tick < gridTick) throw Error('已到乐谱开头');
    if (tick > maxTick) throw Error('超出乐谱时长');
    const moved = { ...n, line, tick };
    const key = slot(moved);
    if (occupied.has(key) || seen.has(key)) throw Error('这里已有相同音符，请换个位置');
    seen.add(key);
    if (duplicate) {
      moved.uid = firstId + i;
      moved.orig = [n.key, n.n];
    }
    return moved;
  });
}

export function pitchRange(list) {
  let low = 24,
    high = 0;
  for (const n of list) {
    low = Math.min(low, n.n);
    high = Math.max(high, n.n);
  }
  const min = low === 0 ? 0 : -low,
    max = 24 - high;
  const label =
    min === 0 && max === 0
      ? '已跨满 25 档'
      : min === 0
        ? '可升 ' + max + ' 个半音'
        : max === 0
          ? '可降 ' + low + ' 个半音'
          : '可降 ' + low + ' 或升 ' + max + ' 个半音';
  return { min, max, label };
}

export function snappedTick(seconds, delay, tps = 20) {
  return Math.max(gridTick, Math.round((seconds * tps - delay) / gridTick) * gridTick);
}

// Clipboard times include startup and repeater delays. Only the target lane's
// current startup delay is subtracted when converting back to score ticks.
export function pasteNotes(existing, clipboard, target, firstId, model) {
  const delays = new Map();
  for (const lane of model.lanes) {
    if (lane[4] != null) delays.set(lane[4], lane[6] ?? model.delay);
  }
  const times = new Map();
  const notes = clipboard.map(({ note, at, custom }, i) => {
    if (custom && !delays.has(note.line)) throw Error('原自绘主线已删除，请重新复制');
    const time = target + at - clipboard[0].at;
    const tick = time - (delays.get(note.line) ?? model.delay ?? 0);
    if (tick < gridTick) throw Error('主线尚未启动，请将播放头后移');
    times.set(firstId + i, time);
    return { ...note, tick };
  });
  return { moved: moveNotes(existing, notes, 0, firstId), times };
}

export function splitTick(begin, end, ratio, push) {
  if (!push && end - begin < gridTick * 2) return null;
  const step = gridTick * Math.round(((end - begin) * ratio) / gridTick);
  return Math.max(begin + gridTick, Math.min(end - (push ? 0 : gridTick), begin + step));
}

export function canRemoveSelection(selected, total) {
  return selected > 0 && selected <= total;
}

/**
 * Build the confirmation prompt before regenerating from the original MIDI so
 * note edits, repeater edits and custom drawn wires are never silently lost.
 * @param {number} editCount
 * @param {number} repeaterCount
 * @param {number} wireCount
 * @returns {string}
 */
export function manualEditNotice(editCount, repeaterCount, wireCount) {
  const parts = [];
  if (editCount > 0) parts.push(editCount + ' 处音符修改');
  if (repeaterCount > 0) parts.push(repeaterCount + ' 处中继器修改');
  if (wireCount > 0) parts.push(wireCount + ' 条自绘红石线');
  if (!parts.length) return '';
  return '应用设置将从原始 MIDI 重新生成，丢失 ' + parts.join('、') + '。继续吗？';
}
