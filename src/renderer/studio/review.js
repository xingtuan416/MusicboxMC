import { studio } from './session.js';
import { $, icon, on } from './ui.js';
import { clearInk } from './pencil.js';
import { pause } from './playback.js';
import { simpleMode } from './playerView.js';
import { locate, topOf } from './viewport.js';
import { openMix } from './mixer.js';
import { saveDirect } from './files.js';
function riskMessages() {
  if (!studio.model) return [];
  const list = [];
  if (studio.model.outside > 0) {
    const policy =
      { warn: '按八度移回', clamp: '取最近音高', drop: '已跳过' }[studio.model.cfg.outOfRange] ||
      studio.model.cfg.outOfRange;
    list.push(studio.model.outside + ' 个音超出音域（' + policy + '）');
  }
  if (studio.model.pack) list.push('扩展钢琴建议搭配资源包');
  if (!studio.model.cfg.autoWire && !studio.model.cfg.commandPlayback) list.push('未接线，需手动同步启动');
  if (studio.simError && !studio.model.cfg.commandPlayback) list.push('模拟异常：' + studio.simError);
  return list;
}

function updateReportsUI() {
  if (!studio.model) return;
  const risks = riskMessages();
  const reportRisks = (studio.model.reports || []).filter((r) => r.risk);
  const hasWarn = risks.length > 0 || reportRisks.length > 0;
  const totalGroups = (studio.model.reports || []).length;

  const summary = hasWarn
    ? risks[0] || reportRisks[0].title
    : totalGroups
      ? '生成检查 · ' + totalGroups + ' 类说明'
      : '检查通过';

  $('reportBtn').classList.toggle('warn', hasWarn);
  $('reportIcon').innerHTML = icon(hasWarn ? 'warn' : totalGroups ? 'info' : 'check');
  $('reportLabel').textContent = friendlyReport(summary, hasWarn);

  $('sideReport').classList.toggle('warn', hasWarn);
  $('sideReport').innerHTML =
    '<span class="reportIco">' +
    icon(hasWarn ? 'warn' : 'check') +
    '</span>' +
    '<span class="grow">' +
    summary +
    '</span>' +
    '<span class="chev">›</span>';

  const ed = $('editorReport');
  ed.hidden = false;
  ed.classList.toggle('warn', hasWarn);
  ed.innerHTML =
    icon(hasWarn ? 'warn' : 'check') +
    '<span>' +
    (hasWarn ? risks.length + reportRisks.length + ' 项提醒' : '检查通过') +
    '</span>';

  $('packChip').hidden = !studio.model.pack;
}

function escapeHtml(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

function openReview(forExport = true) {
  if (!studio.events.length && !studio.customWires?.length) return;
  clearInk();
  if (!studio.model || studio.pending || studio.saving) return;
  pause();
  $('reviewTitle').textContent = forExport ? '导出前看一眼' : '这首曲子的变化';
  $('reviewSave').textContent = '导出投影';
  const risks = riskMessages();
  const reportRisks = (studio.model.reports || []).filter((r) => r.risk);
  const hasWarn = risks.length > 0 || reportRisks.length > 0;
  $('reviewBadge').innerHTML = icon(hasWarn ? 'warn' : 'check');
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
  sum.innerHTML =
    '<b>' +
    escapeHtml(studio.file.name) +
    '</b><br>' +
    (studio.model.cfg.commandPlayback ? '命令方块' : '红石电路') +
    ' · ' +
    studio.events.length.toLocaleString() +
    ' 音 · ' +
    studio.model.total.toLocaleString() +
    ' 方块 · ' +
    [studio.model.size.x, studio.model.size.y, studio.model.size.z].join(' × ') +
    ' 格' +
    (editParts.length ? ' · ' + editParts.join(' · ') : '');
  area.append(sum);

  if (!hasWarn && !(studio.model.reports || []).length) {
    const ok = document.createElement('div');
    ok.className = 'issueCard ok';
    ok.textContent = '未发现异常。';
    area.append(ok);
  }

  for (const msg of risks) {
    const card = document.createElement('div');
    card.className = 'issueCard warn';
    card.textContent = '⚠ ' + msg;
    area.append(card);
  }

  const sorted = [...(studio.model.reports || [])].sort((a, b) => Number(b.risk) - Number(a.risk));
  for (const item of sorted) {
    const det = document.createElement('details');
    det.className = item.risk ? 'isRisk' : '';
    det.open = item.risk;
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
    area.append(det);
  }

  simplifyReview(area, hasWarn);
  $('review').showModal();
}

function friendlyReport(fallback, warn) {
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
  return warn ? fallback : '已生成，可以试听';
}

function simplifyReview(area, hasWarn) {
  const extra = document.createElement('details'),
    heading = document.createElement('summary');
  heading.textContent = '查看技术细节';
  extra.append(heading);
  for (const item of Array.from(area.querySelectorAll(':scope > details'))) {
    const text = item.querySelector('summary').textContent;
    if (
      !item.classList.contains('isRisk') ||
      studio.model.reports.some((r) => r.code === 'OUT_OF_RANGE' && text.includes(r.title))
    ) {
      item.open = false;
      extra.append(item);
    }
  }
  if (extra.children.length > 1) area.append(extra);
  if (studio.model.outside) {
    const el = area.querySelector('.issueCard.warn');
    if (el) {
      el.className = 'plainNote';
      el.textContent =
        friendlyReport('', true) +
        '。' +
        (studio.model.dropped
          ? '想保留这些音？在「生成设置」里把超出音域改为「按八度移回」。'
          : '这几个音听起来会比原曲高或低。试听满意就可以导出。');
    }
  }
  if (!hasWarn && !studio.model.outside && area.children.length === 1) area.append('可以直接导出。');
}

export function bindReview() {
  on('reportBtn', () => openReview(false));
  on('sideReport', () => openReview(false));
  on('editorReport', () => openReview(false));
  on('reviewCancel', () => $('review').close());
  on('reviewClose', () => $('review').close());
  on('reviewEdit', () => {
    $('review').close();
    openMix(studio.model.outside > 0 ? false : true);
  });
  on('reviewSave', () => {
    $('review').close();
    saveDirect();
  });
}

export { openReview, riskMessages, updateReportsUI };
