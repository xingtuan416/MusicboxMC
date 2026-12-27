import { stopAudition } from './selection.js';
import { studio } from './session.js';
import { currentHeadCol, headX, setFollow, viewClock } from './follow.js';
import { LEFT_AXIS_W, centerOn, home, request } from './viewport.js';
import { paintPlay, refreshLite } from './playerView.js';
import { $, clamp, on, toast } from './ui.js';
import { clearInk } from './pencil.js';
import { projectView } from './inspect.js';
import { ding, initAudio } from './audio.js';
import { renderTime } from './timeline.js';
function pause() {
  stopAudition();
  if (studio.playing && studio.ctx) {
    studio.clock = viewClock();
    if (
      !studio.simple &&
      studio.follow &&
      studio.journey.length &&
      !studio.drag &&
      !studio.boxDrag &&
      !studio.scrubbing
    ) {
      studio.ox = LEFT_AXIS_W + (studio.W - LEFT_AXIS_W) * 0.36 - currentHeadCol() * studio.scale;
    }
  }
  studio.playing = false;
  studio.waiting = false;
  clearInterval(studio.session);
  studio.session = null;
  if (studio.audio) {
    studio.audio.disconnect();
    studio.audio = null;
  }
  paintPlay($('play'), false);
  paintPlay($('quickPlay'), false);
  refreshLite();
  request();
}

function play() {
  if (!studio.events.length) return toast('先放置一个音符盒');
  clearInk();
  stopAudition();
  if (!studio.model || studio.pending || studio.playing) return;
  if (studio.linked) projectView();
  initAudio();
  if (studio.clock >= studio.duration - 0.04) studio.clock = 0;
  studio.started = true;
  studio.waiting = false;

  if (!studio.simple && !studio.simDone && !studio.simError && Math.floor(studio.clock * 20) > studio.ready) {
    studio.waiting = true;
    paintPlay($('play'), true);
    refreshLite();
    request();
    return;
  }

  const startPlayback = () => {
    if (!studio.model || studio.pending || studio.playing) return;
    studio.audio = studio.ctx.createGain();
    studio.audio.connect(studio.gain);
    studio.audioStart = studio.clock;
    studio.zero = studio.ctx.currentTime + 0.035 - studio.clock / studio.speed;
    studio.playing = true;
    studio.idx = studio.events.findIndex((n) => n.t >= studio.clock * 20 - 0.001);
    if (studio.idx < 0) studio.idx = studio.events.length;
    paintPlay($('play'), true);
    paintPlay($('quickPlay'), true);
    clearInterval(studio.session);
    studio.session = setInterval(pump, 30);
    pump();
  };

  if (studio.ctx.state === 'suspended') {
    studio.ctx.resume().then(startPlayback).catch(startPlayback);
  } else {
    startPlayback();
  }
}

function toggle() {
  if (!studio.model || studio.pending) return;
  if (studio.waiting) {
    studio.waiting = false;
    paintPlay($('play'), false);
    paintPlay($('quickPlay'), false);
    refreshLite();
    request();
    return;
  }
  if (studio.playing) pause();
  else play();
}

function pump() {
  if (!studio.playing || !studio.model) return;
  const nextClock = viewClock();
  if (!studio.simple && !studio.simDone && !studio.simError && Math.floor(nextClock * 20) > studio.ready) {
    pause();
    studio.waiting = true;
    paintPlay($('play'), true);
    refreshLite();
    request();
    return;
  }
  // Advance the editor clock with the viewport in the same animation frame.
  if (studio.simple) studio.clock = nextClock;
  if (nextClock >= studio.duration) {
    pause();
    studio.started = false;
    studio.clock = 0;
    renderTime();
    refreshLite();
    request();
    if (studio.loop) play();
    else if (studio.follow && !studio.simple)
      studio.ox = LEFT_AXIS_W + (studio.W - LEFT_AXIS_W) * 0.36 - currentHeadCol() * studio.scale;
    return;
  }
  while (
    studio.idx < studio.events.length &&
    studio.events[studio.idx].t / 20 <= nextClock + 0.12 * studio.speed
  ) {
    const n = studio.events[studio.idx++];
    const t = studio.zero + n.t / 20 / studio.speed;
    if (t >= studio.ctx.currentTime - 0.06) ding(n, Math.max(t, studio.ctx.currentTime), studio.audio);
  }

  renderTime();
  refreshLite();
  request();
}

function lastAt(tick) {
  let lo = 0,
    hi = studio.events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (studio.events[mid].t <= tick) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function seek(t, loc = true, preservePlay = true) {
  if (!studio.model) return;
  const was = preservePlay && (studio.playing || studio.waiting);
  if (was) pause();
  studio.clock = clamp(t, 0, studio.duration);
  studio.started = studio.clock > 0;
  studio.waiting = false;
  const n = studio.events[Math.max(0, lastAt(studio.clock * 20))];
  if (loc && n && !studio.simple && n.cell) {
    if (studio.linked) projectView();
    centerOn(n.cell, false);
    if (headX() < LEFT_AXIS_W || headX() > studio.W)
      studio.ox = LEFT_AXIS_W + (studio.W - LEFT_AXIS_W) * 0.36 - currentHeadCol() * studio.scale;
  }
  renderTime();
  refreshLite();
  request();
  if (was) play();
}

function skip(dir) {
  if (!studio.events.length) return;
  const i = dir < 0 ? lastAt(studio.clock * 20 - 0.02) : lastAt(studio.clock * 20 + 0.02) + 1;
  const n = studio.events[clamp(i, 0, studio.events.length - 1)];
  seek(n.t / 20, !studio.simple, true);
  if (!studio.playing && !studio.waiting) {
    for (const g of studio.groups.get(n.t) || [n]) ding(g);
  }
}

function pressButton() {
  if (!studio.events.length) return toast('先放置一个音符盒');
  if (!studio.model || studio.pending) return;
  pause();
  studio.clock = 0;
  studio.started = true;
  projectView();

  play();
}

export function bindPlayback() {
  on('play', toggle);
  on('quickPlay', toggle);
  on('stop', () => {
    studio.started = false;
    pause();
    if (studio.model) {
      if (!studio.simple) home();
      seek(0, false, false);
    }
  });
  on('prev', () => skip(-1));
  on('next', () => skip(1));
  on('follow', () => setFollow(!studio.follow));
  on('loop', () => {
    studio.loop = !studio.loop;
    $('loop').classList.toggle('on', studio.loop);
  });
  $('speed').onchange = (e) => {
    const was = studio.playing || studio.waiting;
    pause();
    studio.speed = parseFloat(e.target.value) || 1;
    if (was) play();
  };
}

export { lastAt, pause, play, pressButton, seek, skip, toggle };
