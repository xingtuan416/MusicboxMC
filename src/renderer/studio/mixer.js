import { $, clamp, on, toast } from './ui.js';
import { defaults } from './settings.js';
import { studio } from './session.js';
import { pause } from './playback.js';
import { INSTRUMENT_KEYS, INST_META, instrumentName, textureDataUrls } from './palette.js';
import { GenerationJob } from './platform.js';
import { initAudio, startNoteSequence } from './audio.js';
import { saveResult } from './files.js';
import { initModel } from './circuit.js';
import { manualEditNotice } from './edits.js';
import {
  classifySoloTrack,
  copyLightSettings,
  hasLayoutSettingChanges,
  LIGHT_MIX_FIELDS,
  MIX_FIELDS,
  resolveSoloAudition,
  resolveSyncedSample,
} from './studioLogic.js';
const mixer = $('mixer');

function mixTab(isPrefs) {
  $('trackPane').hidden = isPrefs;
  $('prefPane').hidden = !isPrefs;
  $('tabTracks').classList.toggle('current', !isPrefs);
  $('tabPrefs').classList.toggle('current', isPrefs);
  $('tabTracks').setAttribute('aria-selected', String(!isPrefs));
  $('tabPrefs').setAttribute('aria-selected', String(isPrefs));
}

function stopMixAudio() {
  studio.soloJob?.terminate();
  studio.soloJob = null;
  studio.mixPlayer?.stop();
  studio.mixPlayer = null;
  if (studio.mixButton) {
    studio.mixButton.textContent =
      studio.mixButton === $('previewMix') ? '▶ 试听' : studio.mixButton.dataset.idleLabel || '▶';
    studio.mixButton = null;
  }
  studio.previewPack = undefined;
}

function clearDraftJobs() {
  clearTimeout(studio.recalcTimer);
  studio.mixJob?.terminate();
  studio.mixJob = null;
  stopMixAudio();
}

function focusMixControl(focusId) {
  if (!focusId) return;
  const el = $(focusId);
  if (!el) return;
  let parent = el.parentElement;
  while (parent && parent !== mixer) {
    if (parent.tagName === 'DETAILS') parent.open = true;
    parent = parent.parentElement;
  }
  const row = el.closest('.prefRow, .mixItem') || el;
  requestAnimationFrame(() => {
    row.scrollIntoView({ block: 'center', behavior: 'instant' });
    if (!el.disabled) el.focus({ preventScroll: true });
    row.classList.remove('focusFlash');
    void row.offsetWidth;
    row.classList.add('focusFlash');
    setTimeout(() => row.classList.remove('focusFlash'), 1800);
  });
}

function openMix(isPrefs, focusId = null) {
  if (studio.sketch) return;
  if (!studio.model || studio.saving || studio.pending || studio.reflow) return;
  pause();
  clearDraftJobs();
  studio.draft = structuredClone(studio.model.cfg);
  $('preset').value = studio.draft.preset ?? '';
  fillMixFields();
  buildMixRows();
  mixTab(isPrefs);
  showMixResult(studio.model, false);
  mixer.showModal();
  if (focusId) focusMixControl(focusId);
}

function fillMixFields() {
  for (const k of MIX_FIELDS) {
    const el = $(k);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = Boolean(studio.draft[k]);
    else el.value = String(studio.draft[k]);
  }
  updateMixVisibility();
}

function updateMixVisibility() {
  $('redPrefs').hidden = studio.draft.commandPlayback;
  $('cmdPrefs').hidden = !studio.draft.commandPlayback;
  $('wireHint').textContent = studio.draft.autoWire
    ? '自动连接独立入口，使用一个石质按钮启动。'
    : '各入口需自行供电，画布仅支持音乐试听。';
  $('laneShareSparseBelow').disabled = !studio.draft.laneSharing;
  $('leadTrackIndex').disabled = studio.draft.commandPlayback || !studio.draft.centerLead;
  const tpsNote = $('tpsWarning');
  if (tpsNote) {
    const tps = Number(studio.draft.baseTps) || 20;
    tpsNote.hidden = tps === 20;
    if (tps !== 20) {
      tpsNote.textContent =
        '非默认 TPS（' +
        tps +
        '）需要游戏支持调速并具备权限（如执行 /tick rate ' +
        tps +
        '），否则播放速度会偏离原曲。';
    }
  }
}

function updateLeadOptions() {
  const lead = $('leadTrackIndex');
  lead.replaceChildren(new Option('自动识别', ''));
  for (const t of studio.model.sources) {
    if (!studio.draft.excludeTracks.includes(t.i)) lead.add(new Option(t.name, String(t.i)));
  }
  lead.value = studio.draft.leadTrackIndex != null ? String(studio.draft.leadTrackIndex) : '';
  if (!lead.value) delete studio.draft.leadTrackIndex;
  $('selectedCount').textContent =
    '已选 ' +
    (studio.model.sources.length - studio.draft.excludeTracks.length) +
    ' / ' +
    studio.model.sources.length +
    ' 轨';
}

function thumbForVoice(voiceKey) {
  if (voiceKey === 'piano') return textureDataUrls.note_block || textureDataUrls.dirt || '';
  if (voiceKey === 'drums') return textureDataUrls.stone || '';
  const base = INST_META[voiceKey]?.base;
  return (base && textureDataUrls[base]) || textureDataUrls.dirt || '';
}

function buildMixRows() {
  updateLeadOptions();
  $('mixRows').replaceChildren();
  const rowColors = ['#70917e', '#bc8862', '#768fab', '#a99870'];
  for (const t of studio.model.sources) {
    const row = document.createElement('div');
    row.className = 'mixtrack';
    row.id = 'mixrow' + t.i;
    row.innerHTML =
      '<label><input type="checkbox"><span style="min-width:0"><strong></strong><small></small></span></label>' +
      '<canvas width="252" height="52"></canvas>' +
      '<div class="voicePick"><img class="blockThumb" alt=""><select></select></div>' +
      '<button type="button" title="单轨试听">▶</button>';
    $('mixRows').append(row);

    const check = row.querySelector('input');
    const sel = row.querySelector('select');
    const thumb = row.querySelector('.blockThumb');
    const btn = row.querySelector('button');
    row.querySelector('strong').textContent = t.name;
    row.querySelector('strong').title = t.name;
    check.checked = !studio.draft.excludeTracks.includes(t.i);
    row.classList.toggle('off', !check.checked);
    sel.setAttribute('aria-label', t.name + ' 乐器');
    btn.setAttribute('aria-label', '试听 ' + t.name);

    sel.add(new Option('自动', ''));
    sel.add(new Option('扩展钢琴', 'piano'));
    INSTRUMENT_KEYS.forEach((key) => {
      sel.add(new Option(INST_META[key].name + ' · ' + INST_META[key].baseName, key));
    });
    sel.value = studio.draft.custom[t.i] || '';
    thumb.src = thumbForVoice(sel.value || 'harp');

    const g = row.querySelector('canvas').getContext('2d');
    const max = Math.max(...t.bars, 1);
    g.fillStyle = rowColors[t.i % 4];
    t.bars.forEach((cnt, idxBar) => {
      const h = cnt ? Math.sqrt(cnt / max) * 48 : 2;
      g.fillRect(idxBar * 6, 26 - h / 2, 4, h);
    });

    check.onchange = () => {
      row.classList.toggle('off', !check.checked);
      studio.draft.excludeTracks = check.checked
        ? studio.draft.excludeTracks.filter((i) => i !== t.i)
        : [...studio.draft.excludeTracks, t.i];
      updateLeadOptions();
      scheduleMix();
    };
    sel.onchange = () => {
      const prevVoice = studio.draft.custom[t.i] || '';
      if (sel.value) studio.draft.custom[t.i] = sel.value;
      else delete studio.draft.custom[t.i];
      if (sel.value === 'piano') {
        studio.draft.sampleAutoSync = true;
        studio.draft.sample = true;
        $('sample').checked = true;
      } else if (prevVoice === 'piano') {
        studio.draft.sampleAutoSync = true;
      }
      thumb.src = thumbForVoice(sel.value || 'harp');
      scheduleMix();
    };
    btn.onclick = () => listenMix(btn, t.i);
  }
}

function setMixStatus(msg, bad = false) {
  $('measureMix').textContent = msg;
  $('measureMix').classList.toggle('bad', bad);
  $('applyMix').disabled = $('previewMix').disabled = !studio.previewData;
}

function showMixResult(d, fromCalc = false) {
  studio.previewData = d;
  if (fromCalc) {
    const nextSample = resolveSyncedSample(studio.draft.sample, d.pack, studio.draft.sampleAutoSync);
    if (nextSample !== studio.draft.sample) {
      studio.draft.sample = nextSample;
      $('sample').checked = nextSample;
      if (studio.mixButton) studio.previewPack = nextSample;
    }
  }
  if (d.cfg && d !== studio.model) copyLightSettings(d.cfg, studio.draft);
  const s = d.size;
  const lines = [
    [s.x, s.y, s.z].join(' × ') +
      ' 格　·　' +
      d.total.toLocaleString() +
      ' 方块　·　' +
      d.notes.length.toLocaleString() +
      ' 音' +
      (d.chain ? '　·　命令链 ' + d.chain : ''),
  ];
  if (d.outside > 0) lines.push('超出音域 ' + d.outside + ' 音');
  if (d.pack) lines.push('建议搭配钢琴资源包');
  setMixStatus(lines.join('\n'), d.outside > 0);

  for (const t of studio.model.sources) {
    const row = $('mixrow' + t.i);
    if (!row) continue;
    const v = d.voices?.find((item) => item.trackIndex === t.i);
    const effective = studio.draft.custom[t.i] || v?.effective || 'harp';
    const sel = row.querySelector('select');
    const autoVoice = studio.draft.custom[t.i] ? null : v?.effective;
    sel.options[0].textContent = '自动' + (autoVoice ? ' · ' + instrumentName(autoVoice) : '');
    const thumb = row.querySelector('.blockThumb');
    thumb.src = thumbForVoice(effective);

    const small = row.querySelector('small');
    const parts = [t.count.toLocaleString() + ' 音'];
    if (v?.outsideNotes) parts.push('超域 ' + v.outsideNotes);
    if (v?.octaveOffset) parts.push((v.octaveOffset > 0 ? '+' : '') + v.octaveOffset + ' 八度');
    small.textContent = parts.join(' · ');
    small.classList.toggle('hasWarn', Boolean(v?.outsideNotes));

    const soloBtn = row.querySelector('button');
    if (soloBtn) {
      const mergedLive =
        d === studio.model &&
        !hasLayoutSettingChanges(studio.model.cfg, studio.draft) &&
        classifySoloTrack(studio.model, t.i).kind === 'merged';
      soloBtn.classList.toggle('origSolo', mergedLive);
      soloBtn.dataset.idleLabel = mergedLive ? '▶ 原轨试听' : '▶';
      soloBtn.title = mergedLive ? '该轨已与其他轨合并，按原 MIDI 试听' : '单轨试听';
      soloBtn.setAttribute('aria-label', (mergedLive ? '原轨试听 ' : '试听 ') + t.name);
      if (studio.mixButton !== soloBtn) soloBtn.textContent = soloBtn.dataset.idleLabel;
    }
  }
}

function calculateMix(cfg, solo, done) {
  const w = new GenerationJob();
  if (solo) studio.soloJob = w;
  else studio.mixJob = w;
  w.onerror = () => {
    if (w === (solo ? studio.soloJob : studio.mixJob)) done({ error: '生成中断，请重试' });
  };
  w.onmessage = (e) => {
    if (w === (solo ? studio.soloJob : studio.mixJob)) done(e.data);
  };
  w.postMessage({ file: studio.file, cfg, layout: cfg.redstoneLayout });
}

function scheduleMix(keepPreset = false) {
  clearDraftJobs();
  studio.previewData = null;
  if (!keepPreset) $('preset').value = '';
  studio.draft.preset = $('preset').value;
  updateMixVisibility();

  if (studio.draft.excludeTracks.length === studio.model.sources.length) {
    return setMixStatus('至少选择一条音轨', true);
  }
  for (const k of MIX_FIELDS) {
    const el = $(k);
    if (
      el &&
      el.type === 'number' &&
      !el.disabled &&
      !(studio.draft.commandPlayback && el.closest('#redPrefs')) &&
      !(!studio.draft.commandPlayback && el.closest('#cmdPrefs')) &&
      (!el.value || !el.validity.valid)
    ) {
      return setMixStatus('请填写 ' + el.min + ' 到 ' + el.max + ' 的整数', true);
    }
  }
  if (studio.model && !hasLayoutSettingChanges(studio.model.cfg, studio.draft)) {
    showMixResult(studio.model, false);
    return;
  }
  setMixStatus('正在计算投影…');
  studio.recalcTimer = setTimeout(() => {
    calculateMix(studio.draft, false, (d) => {
      if (d.error || !d.notes?.length) return setMixStatus(d.error || '当前设置没有可播放的音符', true);
      showMixResult(d, true);
    });
  }, 200);
}

function applyPreset(p) {
  if (!p) return;
  const { excludeTracks, author } = studio.draft;
  studio.draft = { ...defaults(), excludeTracks, author, preset: p };
  if (p === 'native') Object.assign(studio.draft, { instrumentMode: 'native', sample: false });
  if (p === 'auto') Object.assign(studio.draft, { instrumentMode: 'auto', sample: false });
  if (p === 'piano') {
    Object.assign(studio.draft, { instrumentMode: 'extended', sample: true });
    for (const t of studio.model.sources) studio.draft.custom[t.i] = 'piano';
  }
  if (p === 'compact') studio.draft.merge = 'force';
  if (p === 'show')
    Object.assign(studio.draft, {
      merge: 'off',
      laneSharing: false,
      laneRide: false,
      annotateLanes: true,
      redstoneLayout: 'lateral',
    });
  fillMixFields();
  buildMixRows();
  scheduleMix(true);
}

function listenMix(btn, trackId) {
  const same = studio.mixButton === btn;
  stopMixAudio();
  if (same) return;
  initAudio();
  studio.mixButton = btn;
  btn.textContent = btn === $('previewMix') ? '■' : btn.classList.contains('origSolo') ? '■ 原轨试听' : '■';
  studio.previewPack = studio.draft.sample;

  const run = (d) => {
    if (studio.mixButton !== btn) return;
    if (!d?.notes?.length) {
      stopMixAudio();
      return setMixStatus(d?.error || '没有可试听的音符', true);
    }
    studio.mixPlayer = startNoteSequence(d.notes, {
      tps: d.cfg.baseTps,
      leadIn: 0.05,
      tail: 0.9,
      onEnd: stopMixAudio,
    });
  };

  if (trackId == null) {
    const useLive =
      studio.previewData === studio.model && !hasLayoutSettingChanges(studio.model.cfg, studio.draft);
    return run(useLive ? { notes: studio.events, cfg: studio.model.cfg } : studio.previewData);
  }
  const plan = resolveSoloAudition(studio.model, studio.draft, studio.previewData, studio.events, trackId);
  if (plan.mode === 'notes') {
    if (!plan.notes.length) {
      stopMixAudio();
      return setMixStatus('该音轨当前没有可试听的音符', true);
    }
    return run({ notes: plan.notes, cfg: { baseTps: plan.tps } });
  }
  const chosen = studio.previewData?.voices?.find((v) => v.trackIndex === trackId)?.effective;
  const custom = { ...studio.draft.custom };
  if (chosen && chosen !== 'drums') custom[trackId] = chosen;
  calculateMix(
    {
      ...studio.draft,
      custom,
      excludeTracks: studio.model.sources.map((t) => t.i).filter((i) => i !== trackId),
      leadTrackIndex: trackId,
    },
    true,
    run,
  );
}

const HELP_TEXT = {
  instrumentMode: '原版乐器无需资源包；扩展钢琴会借用其他乐器音域，需搭配钢琴资源包。',
  sample: '试听时模拟启用钢琴资源包的效果，不会改动导出的方块。',
  autoWire: '将独立主线连接到同一个启动按钮并同步延迟。',
  laneSharing: '让音符较少的轨道共用线路以减小宽度。',
  laneRide: '从相邻主线的红石粉取电以减少方块数。',
  dMax: '单列横向分支的最大延伸格数（上限 14）。',
  outOfRange: '单个原版音符盒只有 25 档音高，超出时按所选方式处理。',
  baseTps: '游戏默认每秒 20 刻；改为非默认值后，需在游戏内调整运行速度。',
  commandChainBudget: '每刻允许执行的命令链步数上限。',
};

export function bindMixer() {
  on('tracksBtn', () => openMix(false));
  on('prefsBtn', () => openMix(true));
  on('mixTop', () => openMix(false));
  on('tabTracks', () => mixTab(false));
  on('tabPrefs', () => mixTab(true));
  on('cancelMix', () => {
    clearDraftJobs();
    mixer.close();
  });
  on('dismiss', () => {
    clearDraftJobs();
    mixer.close();
  });
  mixer.onclose = () => {
    clearDraftJobs();
    studio.previewData = null;
  };
  mixer.addEventListener('keydown', (e) => e.stopPropagation());
  for (const k of MIX_FIELDS) {
    const el = $(k);
    if (!el) continue;
    el.oninput = () => {
      studio.draft[k] =
        el.type === 'checkbox'
          ? el.checked
          : el.type === 'number'
            ? +el.value
            : k === 'commandPlayback'
              ? el.value === 'true'
              : el.value;
      if (LIGHT_MIX_FIELDS.has(k)) {
        if (k === 'sample') {
          studio.draft.sampleAutoSync = false;
          if (studio.mixButton) studio.previewPack = studio.draft.sample;
        }
        if (studio.previewData?.cfg && studio.previewData !== studio.model) {
          copyLightSettings(studio.previewData.cfg, studio.draft);
        }
        return;
      }
      if (k === 'instrumentMode') {
        studio.draft.sampleAutoSync = true;
        if (el.value === 'extended' || el.value === 'native') {
          studio.draft.sample = el.value === 'extended';
          $('sample').checked = studio.draft.sample;
        }
      }
      scheduleMix();
    };
  }
  document.querySelectorAll('.stepBtn').forEach((btn) => {
    btn.onclick = () => {
      const delta = Number(btn.dataset.shift || 0);
      const next = clamp((Number(studio.draft.transposeSemitones) || 0) + delta, -48, 48);
      studio.draft.transposeSemitones = next;
      $('transposeSemitones').value = String(next);
      scheduleMix();
    };
  });
  $('leadTrackIndex').onchange = (e) => {
    if (e.target.value === '') delete studio.draft.leadTrackIndex;
    else studio.draft.leadTrackIndex = +e.target.value;
    scheduleMix();
  };
  on('allTracks', () => {
    studio.draft.excludeTracks = [];
    buildMixRows();
    scheduleMix();
  });
  on('invertTracks', () => {
    studio.draft.excludeTracks = studio.model.sources
      .map((t) => t.i)
      .filter((i) => !studio.draft.excludeTracks.includes(i));
    buildMixRows();
    scheduleMix();
  });
  on('clearVoices', () => {
    studio.draft.sampleAutoSync = true;
    studio.draft.custom = {};
    studio.draft.instrumentMode = 'native';
    studio.draft.sample = false;
    delete studio.draft.leadTrackIndex;
    studio.draft.transposeSemitones = 0;
    fillMixFields();
    buildMixRows();
    scheduleMix();
  });
  $('preset').onchange = (e) => applyPreset(e.target.value);
  on('resetPrefs', () => {
    $('preset').value = 'native';
    applyPreset('native');
  });
  on('previewMix', () => listenMix($('previewMix')));
  on('applyMix', () => {
    if (!studio.previewData) return;
    const layoutChanged = hasLayoutSettingChanges(studio.model.cfg, studio.draft);
    if (!layoutChanged) {
      stopMixAudio();
      if (copyLightSettings(studio.model.cfg, studio.draft)) toast('已更新设置');
      mixer.close();
      return;
    }
    if (studio.previewData === studio.model) {
      mixer.close();
      return;
    }
    const warning = manualEditNotice(
      studio.edit.size,
      studio.repeaterEdits?.size || 0,
      studio.customWires?.length || 0,
    );
    if (warning && !confirm(warning)) return;
    stopMixAudio();
    studio.worker?.terminate();
    studio.worker = studio.mixJob;
    studio.mixJob = null;
    if (studio.worker) studio.worker.onmessage = saveResult;
    copyLightSettings(studio.previewData.cfg, studio.draft);
    studio.model = studio.previewData;
    studio.layout = studio.model.cfg.redstoneLayout;
    mixer.close();
    initModel();
    toast('已应用设置');
  });
  for (const [id, text] of Object.entries(HELP_TEXT)) {
    const input = $(id);
    const label = document.querySelector('label[for="' + id + '"]');
    if (!input || !label) continue;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hintDot';
    btn.textContent = '?';
    btn.title = text;
    btn.setAttribute('aria-label', text);
    btn.setAttribute('aria-expanded', 'false');

    const msg = document.createElement('div');
    msg.className = 'hintMsg';
    msg.textContent = text;
    msg.hidden = true;

    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const open = msg.hidden;
      msg.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    };
    label.append(btn);
    const host = label.closest('.prefRow, .mixfield') || label;
    host.append(msg);
  }
}

export { mixer, openMix };
