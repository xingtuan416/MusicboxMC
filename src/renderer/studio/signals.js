import { studio } from './session.js';
import { disableQuick } from './files.js';
import { simUrl } from './platform.js';
import { updateReportsUI } from './review.js';
import { refreshLite } from './playerView.js';
import { request } from './viewport.js';
import { play } from './playback.js';
import { $ } from './ui.js';
import { PowerTimeline } from './powerTimeline.js';
function beginSim(cached = null) {
  const status = $('pulseInfo');
  delete status.dataset.verified;
  delete status.dataset.hits;
  status.title = '';
  studio.sim?.terminate();
  studio.sim = null;
  studio.waiting = false;
  studio.started = false;
  studio.verified = false;
  studio.simDone = false;
  studio.simError = '';
  studio.hitTotal = 0;
  studio.ready = -1;
  studio.litCount = 0;
  studio.log = cached ?? new PowerTimeline(studio.model.cells.length / 4);
  studio.power = studio.log.power;
  if (cached) {
    studio.verified = studio.simDone = true;
    studio.ready = Infinity;
    studio.hitTotal = studio.events.length;
    signalStatus();
    return;
  }
  disableQuick(false);

  if (!studio.events.length || studio.model.cfg.commandPlayback || !studio.model.button) {
    studio.ready = Infinity;
    studio.simDone = true;
    updatePower();
    return;
  }

  const workerSim = (studio.sim = new Worker(simUrl));
  const end = Math.ceil(studio.duration * 20) + 4;
  const onErr = (msg) => {
    if (studio.sim !== workerSim) return;
    studio.simError = msg;
    signalStatus();
    studio.simDone = true;
    studio.ready = Infinity;
    studio.waiting = false;
    updateReportsUI();
    refreshLite();
    request();
    workerSim.terminate();
  };
  workerSim.onerror = (e) => onErr(e.message || '模拟中断');
  workerSim.onmessage = ({ data: d }) => {
    if (studio.sim !== workerSim) return;
    if (d.error) return onErr(d.error);
    if (d.pack) {
      studio.log.append(d.pack, d.tick);
      studio.ready = Math.max(studio.ready, d.tick);
      if (studio.waiting && studio.ready >= Math.floor(studio.clock * 20)) {
        studio.waiting = false;
        play();
      }
      refreshLite();
      request();
    }
    if (d.done) {
      studio.simDone = true;
      studio.ready = Infinity;
      if (d.hits) {
        const expected = new Set(studio.events.map((n) => [n.t, n.x, n.y, n.z].join(',')));
        studio.hitTotal = d.hits.length;
        studio.verified = d.hits.every((h) => expected.delete(h.join(','))) && !expected.size;
        if (!studio.verified) {
          studio.simError = '信号与乐谱有差异';
          updateReportsUI();
        }
      }
      signalStatus();
      if (studio.waiting) {
        studio.waiting = false;
        play();
      }
      refreshLite();
      request();
      workerSim.terminate();
    }
  };
  workerSim.postMessage({
    cells: studio.model.cells,
    palette: studio.model.palette,
    button: studio.model.button,
    end,
  });
}

function signalStatus() {
  const status = $('pulseInfo');
  status.dataset.verified = String(studio.verified);
  status.dataset.hits = String(studio.hitTotal);
  status.title = studio.verified
    ? '已核对 ' + studio.hitTotal.toLocaleString() + ' 个音符的触发位置和时刻'
    : studio.simError;
}

function updatePower() {
  const info = $('pulseInfo');
  if (!studio.events.length) {
    info.textContent = '等待第一个音符';
    info.classList.remove('live');
    return;
  }
  if (!studio.model || !studio.model.button) {
    info.textContent = '独立入口 · 仅试听';
    info.classList.remove('live');
    return;
  }
  const t = studio.started ? Math.floor(studio.clock * 20 + 1e-6) : -1;
  const target = !studio.simDone && t > studio.ready ? -1 : t;
  studio.litCount = studio.log.seek(target);
  info.textContent = studio.simError
    ? '模拟异常 · ' + studio.simError
    : !studio.simDone && t > studio.ready
      ? '计算信号 · ' + Math.max(0, Math.floor((studio.ready / Math.max(t, 1)) * 100)) + '%'
      : !studio.started
        ? '○ 待机 · 点击石质按钮启动'
        : (studio.playing ? '播放' : '暂停') +
          '  ·  ' +
          Math.max(0, t) +
          ' 刻  ·  ' +
          studio.litCount +
          ' 格通电';
  info.classList.toggle('live', studio.litCount > 0);
}

export { beginSim, updatePower };
