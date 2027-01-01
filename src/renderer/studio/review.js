import { studio } from './session.js';
import { $, icon, on } from './ui.js';
import { clearInk } from './pencil.js';
import { pause } from './playback.js';
import { simpleMode } from './playerView.js';
import { locate, topOf } from './viewport.js';
import { openMix } from './mixer.js';
import { refreshExportControls, saveDirect } from './files.js';
import { reviewCounts, reviewEditTarget, riskMessagesFor, summarizeWirePower } from './studioLogic.js';

function currentWirePower() {
  return summarizeWirePower(studio.model, studio.customWires, studio.events);
}

function riskMessages() {
  return riskMessagesFor(studio.model, studio.simError, currentWirePower());
}

function updateReportsUI() {
  if (!studio.model) return;
  refreshExportControls();
  const checking = !studio.simDone;
  const status = checking
    ? '检查中…'
    : studio.verified
      ? '检查通过'
      : studio.model.cfg.commandPlayback
        ? '命令播放'
        : !studio.events.length
          ? '暂无音符'
          : '独立入口';
  const power = currentWirePower();
  const { risks, extraRisks, attentionCount, technicalCount } = reviewCounts(
    studio.model,
    studio.simError,
    power,
  );
  const hasWarn = attentionCount > 0;

  const fallback = hasWarn
    ? risks[0] || extraRisks[0].title
    : status + (technicalCount ? ' · ' + technicalCount + ' 类技术说明' : '');

  const friendly = friendlyReport(fallback, hasWarn, power);
  const quickText = checking
    ? status + (hasWarn ? ' · ' + attentionCount + ' 项提醒' : '')
    : hasWarn
      ? attentionCount > 1
        ? friendly + '（共 ' + attentionCount + ' 项提醒）'
        : '1 项提醒 · ' + friendly
      : technicalCount
        ? friendly + ' · ' + technicalCount + ' 类技术说明'
        : friendly;

  $('reportBtn').classList.toggle('warn', hasWarn);
  const symbol = hasWarn ? 'warn' : studio.verified ? 'check' : 'info';
  $('reportIcon').innerHTML = icon(technicalCount && !hasWarn ? 'info' : symbol);
  $('reportLabel').textContent = quickText;

  const sideBtn = $('sideReport');
  sideBtn.classList.toggle('warn', hasWarn);
  sideBtn.replaceChildren();
  const ico = document.createElement('span');
  ico.className = 'reportIco';
  ico.innerHTML = icon(symbol);
  const textSpan = document.createElement('span');
  textSpan.className = 'grow';
  textSpan.textContent = checking ? status : hasWarn ? attentionCount + ' 项提醒 · ' + fallback : fallback;
  const chev = document.createElement('span');
  chev.className = 'chev';
  chev.textContent = '›';
  sideBtn.append(ico, textSpan, chev);

  const ed = $('editorReport');
  ed.hidden = false;
  ed.classList.toggle('warn', hasWarn);
  const label = checking || !hasWarn ? status : attentionCount + ' 项提醒';
  ed.title = label + (technicalCount ? ' · ' + technicalCount + ' 类技术说明' : '');
  ed.replaceChildren();
  ed.insertAdjacentHTML('afterbegin', icon(symbol));
  const edText = document.createElement('span');
  edText.textContent = label;
  ed.append(edText);

  $('packChip').hidden = !studio.model.pack;
  if ($('review').open) renderReview($('review').dataset.mode === 'export');
}

function buildReportDetails(item, open) {
  const det = document.createElement('details');
  det.className = item.risk ? 'isRisk' : '';
  det.open = open;
  const s = document.createElement('summary');
  const titleSpan = document.createElement('span');
  titleSpan.textContent = (item.risk ? '⚠ ' : 'ⓘ ') + item.title + ' · ' + item.count + ' 项';
  s.append(titleSpan);
  if (item.firstCell && !studio.model.cfg.commandPlayback) {
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'locJump';
    jump.textContent = '定位';
    jump.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      $('review').close();
      if (studio.simple) simpleMode(false);
      setTimeout(() => {
        const b = topOf(item.firstCell.x, item.firstCell.z);
        if (b) locate(b);
      }, 60);
    };
    s.append(jump);
  }
  det.append(s);
  for (const line of item.details) {
    const p = document.createElement('p');
    p.textContent = line;
    det.append(p);
  }
  if (item.count > item.details.length) {
    const more = document.createElement('p');
    more.textContent = '仅列出前 ' + item.details.length + ' 项。';
    det.append(more);
  }
  return det;
}

function openReview(forExport = true) {
  if (!studio.events.length && !studio.customWires?.length) return;
  clearInk();
  if (!studio.model || studio.pending || studio.saving || studio.reflow) return;
  pause();
  $('review').dataset.mode = forExport ? 'export' : 'inspect';
  renderReview(forExport);
  $('review').showModal();
}

function renderReview(forExport) {
  const power = currentWirePower();
  const { risks, extraRisks, technicalReports, attentionCount, technicalCount } = reviewCounts(
    studio.model,
    studio.simError,
    power,
  );
  const hasWarn = attentionCount > 0;
  $('reviewTitle').textContent = forExport
    ? hasWarn
      ? '导出前看一眼 · ' + attentionCount + ' 项提醒'
      : '导出前看一眼'
    : hasWarn
      ? '生成检查 · ' + attentionCount + ' 项提醒'
      : '生成检查';
  $('reviewSave').textContent = '导出投影';
  $('reviewBadge').innerHTML = icon(hasWarn ? 'warn' : studio.verified ? 'check' : 'info');
  $('reviewBadge').classList.toggle('warn', hasWarn);
  $('reviewPack').hidden = !studio.model.pack;

  const area = $('issues');
  area.replaceChildren();

  const sum = document.createElement('div');
  sum.className = 'reviewSummary';
  const editParts = [];
  if (studio.edit.size) editParts.push('已改 ' + studio.edit.size + ' 音');
  if (studio.repeaterEdits?.size) editParts.push(studio.repeaterEdits.size + ' 处中继器');
  if (studio.customWires?.length) editParts.push(studio.customWires.length + ' 条红石线');
  const sumName = document.createElement('b');
  sumName.textContent = studio.file.name;
  sum.append(
    sumName,
    document.createElement('br'),
    document.createTextNode(
      (studio.model.cfg.commandPlayback ? '命令方块' : '红石电路') +
        ' · ' +
        studio.events.length.toLocaleString() +
        ' 音 · ' +
        studio.model.total.toLocaleString() +
        ' 方块 · ' +
        [studio.model.size.x, studio.model.size.y, studio.model.size.z].join(' × ') +
        ' 格' +
        (editParts.length ? ' · ' + editParts.join(' · ') : ''),
    ),
  );
  area.append(sum);

  if (!studio.simDone) {
    const pending = document.createElement('div');
    pending.className = 'plainNote';
    pending.textContent = '正在检查红石信号…';
    area.append(pending);
  } else if (!hasWarn) {
    const ok = document.createElement('div');
    ok.className = 'issueCard ok';
    ok.textContent = technicalCount ? '未发现需要处理的问题，可直接导出。' : '未发现异常，可直接导出。';
    area.append(ok);
  }

  for (let i = 0; i < risks.length; i++) {
    const msg = risks[i];
    const card = document.createElement('div');
    if (i === 0 && studio.model.outside > 0) {
      card.className = 'plainNote';
      card.textContent =
        friendlyReport('', true) +
        '。' +
        (studio.model.dropped
          ? '点「调整设置」将「超出音域」改为「按八度移回」可保留这些音。'
          : '试听满意即可直接导出。');
    } else {
      card.className = 'issueCard warn';
      card.textContent = '⚠ ' + msg;
    }
    area.append(card);
  }

  for (const item of extraRisks) {
    area.append(buildReportDetails(item, true));
  }

  if (technicalCount > 0) {
    const extra = document.createElement('details');
    const heading = document.createElement('summary');
    heading.textContent = '查看技术细节（' + technicalCount + ' 类说明）';
    extra.append(heading);
    for (const item of technicalReports) {
      extra.append(buildReportDetails(item, false));
    }
    area.append(extra);
  }
}

function friendlyReport(fallback, warn, power = currentWirePower()) {
  if (studio.simError && !studio.model.cfg.commandPlayback) return '电路模拟有异常，建议先检查';
  if (studio.model.dropped) return studio.model.dropped + ' 个音超出音域，已跳过';
  if (studio.model.outside)
    return (
      studio.model.outside +
      ' 个音超出音域，' +
      (studio.model.cfg.outOfRange === 'clamp' ? '已改为相近音高' : '已自动调整音高')
    );
  if (studio.model.pack) return '建议搭配钢琴资源包';
  if (!studio.model.cfg.commandPlayback && !studio.model.cfg.autoWire) return '各条线路需要手动连接';
  if (studio.model.cfg.commandPlayback) return '在游戏中需要命令方块权限';
  if (!studio.events.length && studio.customWires?.length) {
    return power?.unpoweredWires
      ? '当前只有线路，没有可播放的音符（未接电源）'
      : '当前只有线路，没有可播放的音符';
  }
  return warn ? fallback : '已生成，可以试听';
}

export function bindReview() {
  on('reportBtn', () => openReview(false));
  on('sideReport', () => openReview(false));
  on('editorReport', () => openReview(false));
  on('reviewCancel', () => $('review').close());
  on('reviewClose', () => $('review').close());
  on('reviewEdit', () => {
    $('review').close();
    const { isPrefs, focusId } = reviewEditTarget(studio.model);
    openMix(isPrefs, focusId);
  });
  on('reviewSave', () => {
    if (!studio.simDone) return;
    $('review').close();
    saveDirect();
  });
}

export { openReview, riskMessages, updateReportsUI };
