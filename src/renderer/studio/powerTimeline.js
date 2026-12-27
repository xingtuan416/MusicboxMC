// The simulation sends monotonic batches of (tick, cell, strength) triples.
// Snapshot only the lit cells, not an entire oversized circuit, every few seconds.
// Seeking then replays at most one batch independent of song length.
export class PowerTimeline {
  constructor(size) {
    this.power = new Uint8Array(size);
    this.frames = [];
    this.position = -1;
    this.count = 0;
    this.active = new Map();
    this.snapshots = [];
    this.last = -1;
  }

  append(events, through) {
    const active = this.active;
    for (let j = 0; j < events.length; j += 3) {
      const tick = events[j],
        id = events[j + 1],
        value = events[j + 2];
      if (value) active.set(id, value);
      else active.delete(id);
      (this.frames[tick] ??= []).push(id, value);
    }
    if (through - this.last >= 60) {
      const cells = new Int32Array(active.size * 2);
      let i = 0;
      for (const [id, value] of active) {
        cells[i++] = id;
        cells[i++] = value;
      }
      this.snapshots.push({ tick: through, cells });
      this.last = through;
    }
  }

  seek(tick) {
    const target = Math.min(tick, this.frames.length - 1);
    if (target === this.position) return this.count;
    if (target < this.position || target - this.position > 80) {
      let lo = 0,
        hi = this.snapshots.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (this.snapshots[mid].tick <= target) lo = mid + 1;
        else hi = mid;
      }
      const snap = this.snapshots[lo - 1];
      if (target < this.position || (snap && snap.tick > this.position)) {
        this.power.fill(0);
        this.position = snap?.tick ?? -1;
        this.count = (snap?.cells.length ?? 0) / 2;
        if (snap)
          for (let i = 0; i < snap.cells.length; i += 2) this.power[snap.cells[i]] = snap.cells[i + 1];
      }
    }
    for (let i = this.position + 1; i <= target; i++) {
      const list = this.frames[i];
      if (!list) continue;
      for (let j = 0; j < list.length; j += 2) {
        const id = list[j],
          value = list[j + 1];
        this.count += Number(!!value) - Number(!!this.power[id]);
        this.power[id] = value;
      }
    }
    this.position = target;
    return this.count;
  }
}
