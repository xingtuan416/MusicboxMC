import { initDevMode, setDevMode, isDevMode, registerDev, devLog } from '../devmode.js';
import {
  desktop,
  PACK_FILENAME,
  payload,
  decode,
  downloadBlob,
  readable,
  GenerationJob,
} from './platform.js';
import { $, on, toast } from './ui.js';
import { studio } from './session.js';
import { baseNoteData } from './history.js';
import { repeaterList } from './repeaters.js';

let lastCheck;
let checking;
function diagnostics() {
  const m = studio.model;
  return {
    state: {
      name: studio.file?.name,
      mode: studio.simple ? 'quick' : 'edit',
      options: m?.cfg,
      smart: m?.routing,
      changed: studio.edit.size,
      repeaterEdits: studio.repeaterEdits?.size || 0,
      customWires: studio.customWires?.length || 0,
      selected: studio.multi.size,
    },
    tracks: m?.sources?.map(({ i, name, count }) => ({ i, name, count })),
    result: m && {
      info: m.info,
      size: m.size,
      reports: m.reports,
      notes: studio.events.length,
      smartSelection: m.routing,
      simulated: studio.hitTotal,
      verified: studio.verified,
      simError: studio.simError,
      check: lastCheck?.model === m ? lastCheck.data : undefined,
    },
  };
}

function measure(smart = false) {
  return new Promise((resolve, reject) => {
    const model = studio.model;
    if (!model || !studio.events.length) return reject(new Error('请先导入乐谱或添加音符'));
    if (checking) return reject(new Error('正在检查'));
    const job = (checking = new GenerationJob());
    const finish = (data) => {
      job.terminate();
      checking = null;
      if (data.error) return reject(new Error(data.error));
      if (studio.model !== model) return reject(new Error('乐谱已更新，请重新检查'));
      lastCheck = {
        model,
        data: {
          ticks: data.ticks,
          size: data.size,
          notes: data.notes.length,
          smart: data.routing,
          reports: data.reports,
        },
      };
      devLog('check', lastCheck.data);
      resolve();
    };
    job.onerror = () => finish({ error: '检查失败' });
    job.onmessage = ({ data }) => finish(data);
    const edited =
      studio.sketch ||
      studio.edit.size > 0 ||
      (studio.repeaterEdits?.size || 0) > 0 ||
      (studio.customWires?.length || 0) > 0;
    const repeaters = repeaterList();
    job.postMessage({
      file: studio.file,
      cfg: { ...model.cfg, ...(smart && !edited ? { merge: 'auto' } : {}) },
      layout: studio.layout,
      score: studio.sketch || studio.edit.size > 0 ? studio.events.map(baseNoteData) : undefined,
      laneNames: studio.laneNames,
      bpm: model.info.baseBpm,
      repeaters: repeaters.length ? repeaters : undefined,
      customWires: studio.customWires?.length ? studio.customWires : undefined,
    });
  });
}

function setupDesktop() {
  document.body.classList.add('desktop');
  document.querySelector('.brand-icon').hidden = false;
  $('windowActions').hidden = false;
  for (const button of document.querySelectorAll('[data-window]')) {
    button.onclick = () => desktop.windowControl(button.dataset.window);
  }
  $('releases').textContent = '查看更新 ↗';
  for (const link of document.querySelectorAll('a[href^="https://"]')) {
    link.onclick = (e) => {
      e.preventDefault();
      desktop.open(link.href).catch((e) => toast(readable(e)));
    };
  }
  $('developerRow').hidden = false;
  registerDev({ snapshot: diagnostics, actions: { remeasure: () => measure(true), check: () => measure() } });
  initDevMode(desktop);
  on('btnDevMode', () => {
    $('preferences').close();
    setDevMode(!isDevMode(), { openPanel: true });
  });
  desktop.onLog((line) => devLog('main', { line }));
  window.addEventListener('error', (e) => devLog('error', { message: e.message, line: e.lineno }));
  window.addEventListener('unhandledrejection', (e) => devLog('error', { message: readable(e.reason) }));
  on('clearFolder', async () => {
    const prefs = await desktop.setPreferences({ lastOutputDir: null });
    if (prefs.persisted) $('lastFolder').hidden = true;
    else $('folderName').textContent = '无法保存设置，请检查文件权限。';
  });
}

async function openSettings() {
  $('preferences').showModal();
  if (desktop) {
    const [info, prefs] = await Promise.all([desktop.appInfo(), desktop.getPreferences()]);
    $('aboutVersion').textContent = info.version;
    $('aboutLicense').textContent = info.license;
    $('aboutAuthor').textContent = info.author;
    $('lastFolder').hidden = !prefs.lastOutputDir;
    $('folderName').textContent = prefs.lastOutputDir || '';
  }
}

export function bindShell() {
  const keys = [
    ['选择 / 铅笔 / 框选 / 抓手', 'V / B / M / H'],
    ['红石线 / 橡皮擦', 'W / E'],
    ['保存工程', 'Ctrl S'],
    ['铅笔间隔 / 中继器档位', '1 – 4'],
    ['调音 / 快捷菜单', '双击 / 右键'],
    ['中继器切档 / 选档', '右键 / 双击'],
    ['播放或暂停', '空格'],
    ['平移画布', '空格或中键 + 拖动'],
    ['收起面板 / 取消操作', 'Esc'],
    ['上一组 / 下一组', '← / →'],
    ['加选 / 反选', 'Shift / Ctrl + 框选'],
    ['拖动已选音符 / 复制 / 锁轴', '拖动 / Alt / Shift'],
    ['插入时间', 'Alt + 铅笔'],
    ['全选音符', 'Ctrl A'],
    ['剪切 / 复制 / 粘贴', 'Ctrl X / C / V'],
    ['紧接选段重复', 'Ctrl D'],
    ['移动 2 游戏刻', 'Alt + ← / →'],
    ['删除音符或自绘红石线', 'Delete'],
    ['撤销 / 重做', 'Ctrl Z / Y'],
  ];
  for (const [name, key] of keys) {
    const label = document.createElement('span'),
      kbd = document.createElement('kbd');
    label.textContent = name;
    kbd.textContent = key;
    $('keyList').append(label, kbd);
  }
  const packActionText = (id) =>
    desktop
      ? id === 'settingsPack'
        ? '保存资源包'
        : '保存钢琴资源包'
      : id === 'settingsPack'
        ? '下载资源包'
        : '下载钢琴资源包';
  for (const id of ['pack', 'reviewPack', 'settingsPack', 'stepsPack']) {
    const el = $(id);
    if (!el) continue;
    el.download = PACK_FILENAME;
    const textNode = [...el.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
    if (textNode) textNode.textContent = packActionText(id);
    if (desktop) {
      el.href = '#';
      el.onclick = async (e) => {
        e.preventDefault();
        try {
          const path = await desktop.saveResourcePack();
          if (path) await desktop.reveal(path);
        } catch (err) {
          toast(readable(err));
        }
      };
    } else if (payload.pack) {
      el.href = '#';
      el.onclick = (e) => {
        e.preventDefault();
        downloadBlob(new Blob([decode(payload.pack)], { type: 'application/zip' }), PACK_FILENAME);
      };
    } else {
      el.href = './piano.zip';
    }
  }
  on('btnOpenSettings', () => openSettings().catch((err) => toast(readable(err))));
  on('closeSettings', () => $('preferences').close());
  const shortcuts = $('shortcuts');
  const pane = shortcuts.closest('.mixscroll');
  // Reveal user-expanded options without moving the dialog or jumping to initially open warnings.
  for (const body of document.querySelectorAll('dialog .mixscroll')) {
    body.addEventListener(
      'toggle',
      ({ target }) => {
        if (!target.matches('details[open]:focus-within')) return;
        const section = target.getBoundingClientRect();
        const viewport = body.getBoundingClientRect();
        if (section.bottom > viewport.bottom) body.scrollTop += Math.max(0, section.top - viewport.top);
      },
      true,
    );
  }
  $('preferences').addEventListener('close', () => {
    shortcuts.open = false;
    pane.scrollTop = 0;
  });
  if (desktop) {
    setupDesktop();
    return;
  }
  $('aboutVersion').textContent = payload.version || '预览';
  if (!payload.source) return;
  $('downloadSource').hidden = false;
  $('downloadSource').href = '#';
  $('downloadSource').onclick = (e) => {
    e.preventDefault();
    downloadBlob(
      new Blob([decode(payload.source)], { type: 'application/gzip' }),
      'MusicboxMC-web-source.tar.gz',
    );
  };
  $('score').hidden = false;
  $('score').href = '#';
  $('score').onclick = (e) => {
    e.preventDefault();
    downloadBlob(new Blob([decode(payload.demo)], { type: 'audio/midi' }), 'redstone-overture.mid');
  };
  $('thirdParty').hidden = false;
  on('thirdParty', () => {
    if (!$('notices').textContent && payload.notices) {
      $('notices').textContent = new TextDecoder().decode(decode(payload.notices));
    }
    $('licenses').showModal();
  });
  on('closeNotices', () => $('licenses').close());
}
