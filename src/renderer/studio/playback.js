import { stopAudition } from './selection.js';
import { studio } from './session.js';
import { currentHeadCol, headX, setFollow, viewClock } from './follow.js';
import { LEFT_AXIS_W, centerOn, home, request } from './viewport.js';
import { paintPlay, refreshLite } from './playerView.js';
import { $, clamp, on, toast } from './ui.js';
import { clearInk } from './pencil.js';
import { projectView } from './inspect.js';
import {
  createAudioBus,
  ding,
  initAudio,
  notifySampleError,
  prepareOpeningSamples,
  scheduleNoteWindow,
} from './audio.js';
import { renderTime } from './timeline.js';

let playEpoch = 0;

function pause() {
  playEpoch++;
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
  studio.awaitingAudio = false;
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
  if (!studio.model || studio.pending || studio.playing || studio.awaitingAudio) return;
  if (studio.linked) projectView();
  initAudio();
  if (studio.clock >= studio.duration - 0.04) studio.clock = 0;
  studio.started = true;
  studio.waiting = false;

  if (
    !studio.simple &&
    !studio.simDone &&
    !studio.simError &&
    Math.floor(studio.clock * studio.tps) > studio.ready
  ) {
    studio.waiting = true;
    paintPlay($('play'), true);
    refreshLite();
    request();
    return;
  }

  const epoch = ++playEpoch;
  const docId = studio.docId;
  const genID = studio.genID;
  const startIdx = studio.events.findIndex((n) => n.t >= studio.clock * studio.tps - 0.001);
  const prep = prepareOpeningSamples(studio.events, {
    startIndex: startIdx < 0 ? studio.events.length : startIdx,
    tps: studio.tps,
    speed: studio.speed,
    horizonSec: 1.2,
  });

  const startPlayback = () => {
    if (
      epoch !== playEpoch ||
      docId !== studio.docId ||
      genID !== studio.genID ||
      !studio.model ||
      studio.pending ||
      studio.playing
    )
      return;
    studio.awaitingAudio = false;
    studio.audio = createAudioBus();
    studio.audioStart = studio.clock;
    studio.zero = studio.ctx.currentTime + 0.035 - studio.clock / studio.speed;
    studio.playing = true;
    studio.idx = studio.events.findIndex((n) => n.t >= studio.clock * studio.tps - 0.001);
    if (studio.idx < 0) studio.idx = studio.events.length;
    paintPlay($('play'), true);
    paintPlay($('quickPlay'), true);
    clearInterval(studio.session);
    studio.session = setInterval(pump, 30);
    pump();
  };

  if (prep.sync && !prep.ok) {
    notifySampleError(true);
    pause();
    return;
  }
  if (studio.ctx.state !== 'suspended' && prep.sync) {
    startPlayback();
  } else {
    studio.awaitingAudio = true;
    paintPlay($('play'), true);
    paintPlay($('quickPlay'), true);
    void Promise.all([
      studio.ctx.state === 'suspended' ? studio.ctx.resume().catch(() => {}) : null,
      prep.sync ? true : prep.promise,
    ]).then(([, ok]) => {
      if (epoch !== playEpoch || docId !== studio.docId || genID !== studio.genID) return;
      studio.awaitingAudio = false;
      if (!ok) {
        notifySampleError(true);
        pause();
        return;
      }
      startPlayback();
    });
  }
}

function toggle() {
  if (!studio.model || studio.pending) return;
  if (studio.waiting || studio.awaitingAudio) {
    pause();
    return;
  }
  if (studio.playing) pause();
  else play();
}

function pump() {
  if (!studio.playing || !studio.model) return;
  const nextClock = viewClock();
  if (
    !studio.simple &&
    !studio.simDone &&
    !studio.simError &&
    Math.floor(nextClock * studio.tps) > studio.ready
  ) {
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
  studio.idx = scheduleNoteWindow(
    studio.events,
    studio.idx,
    studio.zero,
    studio.speed,
    0.12,
    studio.audio,
    nextClock,
  );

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
  const was = preservePlay && (studio.playing || studio.waiting || studio.awaitingAudio);
  if (was) pause();
  studio.clock = clamp(t, 0, studio.duration);
  studio.started = studio.clock > 0;
  studio.waiting = false;
  const n = studio.events[Math.max(0, lastAt(studio.clock * studio.tps))];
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
  const i = dir < 0 ? lastAt(studio.clock * studio.tps - 0.02) : lastAt(studio.clock * studio.tps + 0.02) + 1;
  const n = studio.events[clamp(i, 0, studio.events.length - 1)];
  seek(n.t / studio.tps, !studio.simple, true);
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
    const was = studio.playing || studio.waiting || studio.awaitingAudio;
    pause();
    studio.speed = parseFloat(e.target.value) || 1;
    if (was) play();
  };
}

export { lastAt, pause, play, pressButton, seek, skip, toggle };
