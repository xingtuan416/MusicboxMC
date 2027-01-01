import { studio } from './session.js';
import { $, clamp } from './ui.js';
import { LEFT_AXIS_W, request } from './viewport.js';
import { renderTime } from './timeline.js';
import { refreshLite } from './playerView.js';
function buildJourney() {
  studio.journey = [];
  if (studio.model.cfg.commandPlayback || !studio.events.length) return;
  const start = (studio.model.button?.x ?? studio.model.origin.x) + 0.5;
  studio.journey.push([0, start]);
  const add = (tick, x) => {
    const last = studio.journey.at(-1);
    if (tick > last[0] && x > last[1]) studio.journey.push([tick, x]);
  };
  // Give each lane one vote. Long lateral chords must not shift the viewport.
  for (const [t, chord] of studio.groups) {
    const fronts = new Map();
    for (const n of chord) fronts.set(n.lane, Math.min(fronts.get(n.lane) ?? Infinity, n.x));
    const xs = Array.from(fronts.values()).sort((a, b) => a - b);
    add(t, xs[Math.floor(xs.length / 2)] + 0.5);
  }
  const last = studio.journey.at(-1);
  add(
    studio.duration * studio.tps,
    last[1] + Math.max(1, Math.min(3, (studio.duration * studio.tps - last[0]) / 8)),
  );
}

function projectAxis(value, axis) {
  if (!studio.journey.length) return 0;
  const out = 1 - axis;
  if (value <= studio.journey[0][axis]) return studio.journey[0][out];
  if (value >= studio.journey.at(-1)[axis]) return studio.journey.at(-1)[out];
  let lo = 0,
    hi = studio.journey.length - 1;
  while (lo + 1 < hi) {
    const m = (lo + hi) >>> 1;
    if (studio.journey[m][axis] <= value) lo = m;
    else hi = m;
  }
  const a = studio.journey[lo],
    b = studio.journey[hi];
  return a[out] + ((value - a[axis]) * (b[out] - a[out])) / (b[axis] - a[axis]);
}

function currentHeadCol() {
  return studio.journey.length ? projectAxis(studio.clock * studio.tps, 0) : null;
}

function headX() {
  return studio.ox + currentHeadCol() * studio.scale;
}

function setFollow(enabled) {
  studio.follow = enabled;
  $('follow').classList.toggle('on', enabled);
  $('follow').setAttribute('aria-pressed', String(enabled));
  $('follow').title = enabled ? '固定播放头，线路随播放移动。点击关闭' : '点击固定播放头，让线路随播放移动';
  request();
}

function viewClock() {
  return clamp((studio.ctx.currentTime - studio.zero) * studio.speed, studio.audioStart, studio.duration);
}

function followFrame() {
  if (studio.playing) {
    const now = viewClock();
    if (studio.simDone || studio.simError || Math.floor(now * studio.tps) <= studio.ready) studio.clock = now;
    if (studio.follow && studio.journey.length && !studio.drag && !studio.boxDrag && !studio.scrubbing) {
      studio.ox = LEFT_AXIS_W + (studio.W - LEFT_AXIS_W) * 0.36 - currentHeadCol() * studio.scale;
    }
    request();
  }
  if (studio.rulerDirty) {
    studio.rulerDirty = false;
    renderTime();
    refreshLite();
  }
}

export { buildJourney, currentHeadCol, followFrame, headX, projectAxis, setFollow, viewClock };
