import { $, dialog, on } from './ui.js';
import { studio } from './session.js';
import { load } from './files.js';
import { demo, desktop } from './platform.js';
function showSteps(name, path) {
  $('showSaved').hidden = !path;
  $('showSaved').onclick = () => path && desktop?.reveal(path);
  $('stepsTitle').textContent = name ? '投影已生成' : '在游戏里播放';
  $('stepName').textContent = name || '需要 Minecraft Java 版和 Litematica 投影模组。';
  const cmd = studio.model?.cfg.commandPlayback,
    separate = studio.model && !studio.model.cfg.autoWire && !cmd;
  $('stepStart').textContent = cmd ? '运行命令播放器' : separate ? '连接各条线路' : '按下金块上的石质按钮';
  $('stepTip').textContent = cmd
    ? '粘贴时保留方块数据，并启用命令方块。世界的命令链上限要大于 ' + studio.model.chain + '。'
    : separate
      ? '你已关闭自动接线，需要同时给各个入口供电。'
      : '长曲播放时跟着亮起的红石走，让前面的区块保持加载。';
  $('stepPack').hidden = !studio.model?.pack;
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
    '哪里能找到 MIDI 乐谱？',
    'MIDI 是记录音符和节奏的电子乐谱。\n\n在浏览器搜「歌名 MIDI」，或到 MidiShow 搜歌名。想听鼓点和伴奏，可以搜「歌名 MIDI 多轨」。\n\n下载后，选择 .mid 或 .midi 文件就能试听。',
    '试试样曲',
    () => load(demo),
  );
}

function showAudioHint(filename) {
  const hint = $('audioHint');
  $('loadNote').hidden = true;
  const title =
    filename
      .replace(/\.[^.]+$/, '')
      .replace(/[_\s]+/g, ' ')
      .trim() || '歌名';
  const list = $('scoreTerms');
  list.replaceChildren();
  $('copyStatus').textContent = '想听鼓点和伴奏，优先试试「多轨」。';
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
