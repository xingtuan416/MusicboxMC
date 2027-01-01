import { $, dialog, on } from './ui.js';
import { studio } from './session.js';
import { load } from './files.js';
import { demo, desktop } from './platform.js';
import { classifyUnsupportedFile, exportGuidanceFor, summarizeWirePower } from './studioLogic.js';

function showSteps(name, path) {
  $('showSaved').hidden = !path;
  $('showSaved').onclick = () => path && desktop?.reveal(path);
  $('stepsTitle').textContent = name ? '投影已生成' : '在游戏里播放';
  $('stepName').textContent = name || '需要 Minecraft Java 版，并安装 Litematica 与前置模组 MaLiLib。';
  const fileVerb = desktop ? '保存的' : '下载的';
  const placeEl = $('stepPlace');
  if (placeEl) {
    placeEl.innerHTML =
      '把' +
      fileVerb +
      ' <code>.litematic</code> 放进游戏目录的 <code>schematics</code> 文件夹；开启版本隔离时，放到对应版本目录（如 <code>.minecraft/versions/&lt;版本&gt;/schematics</code>）。';
  }
  const guidance = exportGuidanceFor(
    studio.model,
    summarizeWirePower(studio.model, studio.customWires, studio.events),
    { simDone: studio.simDone, verified: studio.verified, simError: studio.simError },
  );
  $('stepStart').textContent = guidance.start;
  $('stepTip').textContent = guidance.tip;
  const needsPack = Boolean(studio.model?.pack);
  $('stepPack').hidden = !needsPack;
  const stepsPackBtn = $('stepsPack');
  if (stepsPackBtn) stepsPackBtn.hidden = !needsPack && Boolean(name);
  const details = $('stepDetails');
  if (details) details.open = false;
  $('steps').showModal();
}

function explainMidi() {
  if ($('helpPanel').matches(':popover-open')) $('helpPanel').hidePopover();
  $('pickScore').hidden = false;
  $('ok').classList.replace('gold', 'bare');
  $('box').addEventListener(
    'close',
    () => {
      $('pickScore').hidden = true;
      $('ok').classList.replace('bare', 'gold');
    },
    { once: true },
  );
  dialog(
    '什么是 MIDI 乐谱？',
    'MIDI（.mid / .midi）是记录音符、音高和节奏的电子乐谱，不是 MP3 录音，因此不能直接导入音频文件。\n\n在浏览器搜「歌名 MIDI」，或到 MidiShow 搜歌名；想听鼓点和伴奏，优先搜「歌名 MIDI 多轨」。\n\n也可以打开之前保存的 .musicbox 工程继续编辑。',
    '试试样曲',
    () => load(demo),
  );
}

function showAudioHint(filename, mimeType = '') {
  const hint = $('audioHint');
  $('loadNote').hidden = true;
  const info = classifyUnsupportedFile(filename, mimeType);
  $('audioTitle').textContent = info.title;
  $('audioReason').textContent = info.reason;
  const searchWrap = $('audioSearchWrap');
  if (searchWrap) searchWrap.hidden = !info.showTerms;
  const title =
    String(filename || '')
      .replace(/\.[^.]+$/, '')
      .replace(/[_\s]+/g, ' ')
      .trim() || '歌名';
  const list = $('scoreTerms');
  list.replaceChildren();
  $('copyStatus').textContent = info.note;
  if (info.showTerms) {
    for (const suffix of ['MIDI', 'MIDI 多轨', 'MIDI 扒谱', 'piano MIDI']) {
      const line = document.createElement('div');
      const term = document.createElement('span');
      term.className = 'term';
      const song = document.createElement('span');
      song.textContent = title;
      term.append(song, ' ' + suffix);
      term.title = term.textContent;
      const copy = document.createElement('button');
      copy.className = 'bare';
      copy.textContent = '复制';
      copy.setAttribute('aria-label', '复制 ' + term.textContent);
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(term.textContent);
          if (!line.isConnected) return;
          copy.textContent = '已复制';
          setTimeout(() => {
            copy.textContent = '复制';
          }, 1600);
        } catch {
          if (!line.isConnected) return;
          const range = document.createRange();
          range.selectNodeContents(term);
          const selection = window.getSelection();
          selection.removeAllRanges();
          selection.addRange(range);
          $('copyStatus').textContent = '已选中关键词，请手动复制。';
        }
      };
      line.append(term, copy);
      list.append(line);
    }
  }
  if (!hint.open) hint.showModal();
}

export function bindHelp() {
  on('how', () => {
    $('helpPanel').hidePopover();
    showSteps();
  });
  on('stepsClose', () => $('steps').close());
  on('stepsDone', () => $('steps').close());
  on('midiHelp', explainMidi);
  on('findScore', explainMidi);
  on('pickScore', () => {
    $('box').close();
    $('file').click();
  });
  on('audioClose', () => $('audioHint').close());
  on('audioBack', () => $('audioHint').close());
  on('pickMidiInstead', () => $('midiOnly').click());
  $('midiOnly').onchange = (e) => {
    const score = e.target.files[0];
    e.target.value = '';
    if (score) load(score);
  };
}

export { showAudioHint, showSteps };
