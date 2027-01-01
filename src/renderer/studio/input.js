import { pause, pressButton, skip, toggle } from './playback.js';
import { studio } from './session.js';
import { hidePop, projectView, select } from './inspect.js';
import { $, canvas, clamp, keyOf, pitchName } from './ui.js';
import { clearRuler } from './timeline.js';
import {
  LEFT_AXIS_W,
  RULER_H,
  colAt,
  request,
  setHand,
  setMode,
  topBlock,
  updateCanvasCursor,
} from './viewport.js';
import { batchKey, beginMarquee, endMarquee, moveMarquee, openGroupPop } from './selection.js';
import { setFollow } from './follow.js';
import { BLOCK_NAMES } from './palette.js';
import { changeStructure, noteData } from './history.js';
import { penModeKey } from './pencil.js';
import { walkStroke } from './eraser.js';
import {
  activateNoteDrag,
  armNoteDrag,
  canStartNoteDrag,
  cancelNoteDrag,
  commitNoteDrag,
  isNoteSelected,
  updateNoteDrag,
} from './drag.js';
import { cycleRepeater, repeaterMeta } from './repeaters.js';
import { beginWireDrag, cancelWireDrag, endWireDrag, leaveWire, moveWireDrag, setWire } from './wire.js';
import { customWireAt } from './wirePlan.js';

function setEraser() {
  if (
    !studio.model ||
    studio.simple ||
    studio.pending ||
    studio.reflow ||
    studio.saving ||
    studio.drag ||
    studio.boxDrag ||
    studio.scrubbing
  )
    return;
  pause();
  projectView();
  leaveWire();
  setHand(false);
  if (studio.mode === 'base') setMode('all');
  studio.eraser = true;
  updateCanvasCursor();
}

function extendStroke(drag, e) {
  const next = { x: e.clientX - drag.bounds.left, y: e.clientY - drag.bounds.top };
  const count = drag.erase.size;
  walkStroke(drag.view, drag.last, next, (x, z) => {
    const block = topBlock(studio.columns.get(keyOf(x, z)));
    if (block?.type === 'note_block' && block.col.note) drag.erase.add(block.col.note.uid);
  });
  drag.last = next;
  if (drag.erase.size !== count) {
    $('coords').textContent = '将擦除 ' + drag.erase.size.toLocaleString() + ' 个音符盒';
    request();
  }
}

function showContext(d, e) {
  if (d.x < LEFT_AXIS_W || d.y < RULER_H) return;
  if (d.group) return openGroupPop(d.x, d.y);
  if (d.b?.type === 'repeater' && cycleRepeater(d.b)) return;
  if (d.b?.type === 'note_block') {
    select(d.b, false, false);
    return;
  }
  if (d.b) select(d.b, false, false, false);
  else projectView();
  const menu = $('canvasMenu');
  $('menuPaste').disabled = !studio.clipboardNotes.length;
  $('menuAll').disabled = !studio.events.length;
  const cw = d.b ? customWireAt(d.b.col.x, d.b.col.z, studio.customWires) : null;
  const delWireItem = $('menuDeleteWire');
  if (delWireItem) delWireItem.hidden = !cw;
  menu.showPopover();
  menu.style.left = clamp(e.clientX, 6, innerWidth - menu.offsetWidth - 6) + 'px';
  menu.style.top = clamp(e.clientY, 6, innerHeight - menu.offsetHeight - 6) + 'px';
}

function cancelPointer() {
  if (studio.drag?.erase) $('coords').textContent = '';
  cancelNoteDrag();
  cancelWireDrag();
  studio.drag = null;
  studio.boxDrag = null;
  clearRuler();
  updateCanvasCursor();
  request();
}

export function bindInput() {
  $('eraser').onclick = setEraser;
  // Only completed taps participate in the system's native double-click interval.
  let clickTarget;
  let lastClick;
  const queueClick = (b) => {
    clickTarget = b ?? null;
  };
  canvas.onclick = (e) => {
    const b = clickTarget;
    clickTarget = undefined;
    if (b === undefined || e.button !== 0) return;
    const edit = e.detail === 2 && b === lastClick && (b?.type === 'note_block' || b?.type === 'repeater');
    lastClick = b;
    if (b?.type === 'stone_button') pressButton();
    else if (b) select(b, !edit, true, edit);
    else projectView();
  };
  canvas.onpointerdown = (e) => {
    clickTarget = undefined;
    if (
      studio.scrubbing ||
      studio.boxDrag ||
      studio.drag ||
      !studio.model ||
      studio.pending ||
      studio.saving ||
      studio.reflow ||
      e.button > 2
    )
      return;
    e.preventDefault();
    canvas.focus({ preventScroll: true });
    clearRuler();
    const b = topBlock(colAt(e));
    const right = e.button === 2;
    const group =
      right &&
      studio.multi.size > 0 &&
      (b?.type !== 'note_block' || studio.multi.has(b.col.note?.uid)) &&
      (b?.type !== 'repeater' || studio.scale < 14);
    const pan = e.button === 1 || (!right && (studio.hand || studio.spacePan));
    if (studio.spacePan) studio.spacePanned = true;
    if (right && studio.spacePan) return;
    if (studio.eraser && !pan && !right) {
      if (e.offsetX < LEFT_AXIS_W || e.offsetY < RULER_H) return;
      const bounds = canvas.getBoundingClientRect();
      pause();
      projectView();
      studio.drag = {
        id: e.pointerId,
        erase: new Set(),
        bounds,
        last: { x: e.clientX - bounds.left, y: e.clientY - bounds.top },
        view: {
          left: LEFT_AXIS_W,
          top: RULER_H,
          width: canvas.clientWidth,
          height: canvas.clientHeight,
          scale: studio.scale,
          ox: studio.ox,
          oy: studio.oy,
        },
      };
      canvas.setPointerCapture(e.pointerId);
      extendStroke(studio.drag, e);
      return;
    }
    if (studio.wire && !pan && !right) {
      if (beginWireDrag(e)) return;
    }
    if (canStartNoteDrag(e, b)) {
      const arm = armNoteDrag(e, b);
      if (arm) {
        if (studio.playing || studio.waiting) pause();
        studio.drag = {
          id: e.pointerId,
          button: e.button,
          pan: false,
          right: false,
          group: false,
          b,
          x: e.offsetX,
          y: e.offsetY,
          ox: studio.ox,
          oy: studio.oy,
          moved: false,
          noteDragArm: arm,
        };
        canvas.setPointerCapture(e.pointerId);
        $('tip').hidden = true;
        updateCanvasCursor();
        return;
      }
    }
    if (!right && !pan && beginMarquee(e)) return;
    if ((right || (!pan && b && b.type !== 'stone_button')) && (studio.playing || studio.waiting)) pause();
    studio.drag = {
      id: e.pointerId,
      button: e.button,
      pan,
      right,
      group,
      b,
      x: e.offsetX,
      y: e.offsetY,
      ox: studio.ox,
      oy: studio.oy,
      moved: false,
    };
    canvas.setPointerCapture(e.pointerId);
    $('tip').hidden = true;
    updateCanvasCursor();
  };
  canvas.onpointermove = (e) => {
    if (moveWireDrag(e) || moveMarquee(e) || studio.scrubbing) return;
    if (studio.drag) {
      if (studio.drag.id !== e.pointerId) return;
      if (studio.drag.erase) {
        for (const sample of e.getCoalescedEvents?.() || []) extendStroke(studio.drag, sample);
        extendStroke(studio.drag, e);
        return;
      }
      const dx = e.offsetX - studio.drag.x,
        dy = e.offsetY - studio.drag.y;
      if (Math.hypot(dx, dy) > 4) studio.drag.moved = true;
      if (studio.drag.noteDragArm) {
        const arm = studio.drag.noteDragArm;
        arm.lastX = e.offsetX;
        arm.lastY = e.offsetY;
        arm.shiftKey = e.shiftKey;
        arm.altKey = e.altKey;
        if (studio.drag.moved) {
          if (!studio.noteDrag?.active) activateNoteDrag(arm);
          else updateNoteDrag(e.offsetX, e.offsetY, e.shiftKey, e.altKey);
          updateCanvasCursor();
        }
        return;
      }
      if (studio.drag.moved && studio.drag.pan) {
        if (studio.spacePan) studio.spacePanned = true;
        if (studio.linked) hidePop();
        if (studio.playing && studio.follow) setFollow(false);
        studio.ox = studio.drag.ox + dx;
        studio.oy = studio.drag.oy + dy;
        studio.hover = null;
        updateCanvasCursor();
        request();
      }
      return;
    }
    studio.hover = studio.hand || studio.spacePan ? null : colAt(e);
    const b = topBlock(studio.hover);
    if (studio.eraser && !studio.spacePan) {
      if (b?.type !== 'note_block') studio.hover = null;
      $('tip').hidden = true;
      request();
      return;
    }
    if (studio.wire && !studio.spacePan && !studio.hand) {
      canvas.classList.remove('moveReady');
      canvas.classList.toggle('aim', Boolean(b && (b.type === 'gold_block' || b.type === 'redstone_wire')));
      if (b) {
        const wireStart =
          b.type === 'gold_block'
            ? '　可从此拖动拉出新红石线'
            : b.type === 'redstone_wire'
              ? '　可从此分支拉出新红石线'
              : b.type === 'stone_button'
                ? '　请从右侧金块起笔'
                : '　已有方块（需留出 1 格空隙）';
        $('tip').textContent =
          (BLOCK_NAMES[b.type] || b.type) +
          wireStart +
          '　' +
          [studio.hover.x, b.y, studio.hover.z].join(', ');
        $('tip').hidden = false;
        $('tip').style.left = clamp(e.offsetX + 14, 8, Math.max(8, studio.W - 260)) + 'px';
        $('tip').style.top = clamp(e.offsetY + 16, RULER_H + 6, studio.H - 36) + 'px';
      } else {
        $('tip').hidden = true;
      }
      request();
      return;
    }
    const canDragHover =
      !studio.hand &&
      !studio.spacePan &&
      !studio.pen &&
      !studio.eraser &&
      !studio.wire &&
      b?.type === 'note_block' &&
      isNoteSelected(b.col.note);
    canvas.classList.toggle('moveReady', Boolean(canDragHover));
    canvas.classList.toggle('aim', Boolean(b && !canDragHover));
    $('tip').hidden = !b;
    if (b) {
      const cw = customWireAt(studio.hover.x, studio.hover.z, studio.customWires);
      $('tip').textContent =
        (BLOCK_NAMES[b.type] || b.type) +
        (b.type === 'note_block'
          ? ' · ' +
            pitchName(studio.hover.note) +
            (canDragHover
              ? studio.multi.has(studio.hover.note.uid)
                ? '　拖动移动 / Alt 复制 / 右键编辑'
                : '　拖动移动 / Alt 复制 / 双击调音'
              : studio.multi.has(studio.hover.note.uid)
                ? '　右键编辑选区'
                : '　选中可拖动 / 双击或右键调音')
          : b.type === 'repeater'
            ? ' · ' +
              b.p.delay +
              ' 档' +
              (repeaterMeta(b)?.protectedReason ? '（同步保护）' : '　右键切档 / 双击选档') +
              (cw ? ' · 自绘线路' : '')
            : cw
              ? '　自绘线路（点击可删除）'
              : '') +
        '　' +
        [studio.hover.x, b.y, studio.hover.z].join(', ');
      $('tip').style.left = clamp(e.offsetX + 14, 8, Math.max(8, studio.W - 260)) + 'px';
      $('tip').style.top = clamp(e.offsetY + 16, RULER_H + 6, studio.H - 36) + 'px';
    }
    request();
  };
  canvas.onpointerleave = () => {
    studio.hover = null;
    $('tip').hidden = true;
    canvas.classList.remove('aim', 'moveReady');
    request();
  };
  canvas.onpointerup = (e) => {
    if (endWireDrag(e) || endMarquee(e, queueClick)) return;
    if (!studio.drag || studio.drag.id !== e.pointerId) return;
    const d = studio.drag;
    studio.drag = null;
    if (studio.noteDrag?.active) {
      updateNoteDrag(e.offsetX, e.offsetY, e.shiftKey, e.altKey);
      commitNoteDrag();
      return;
    }
    updateCanvasCursor();
    if (d.erase) {
      const commit = e.button === 0 && studio.eraser;
      if (commit) extendStroke(d, e);
      $('coords').textContent = '';
      request();
      if (commit && d.erase.size)
        changeStructure('擦除', [], studio.events.filter((n) => d.erase.has(n.uid)).map(noteData));
      return;
    }
    if (d.moved || Math.hypot(e.offsetX - d.x, e.offsetY - d.y) > 4) return;
    if (d.right) {
      if (e.button === 2) showContext(d, e);
    } else if (!d.pan && !studio.spacePan) queueClick(d.b);
  };
  canvas.onpointercancel = cancelPointer;
  canvas.addEventListener('lostpointercapture', (e) => {
    if (
      studio.drag?.id === e.pointerId ||
      studio.boxDrag?.id === e.pointerId ||
      studio.wireDrag?.id === e.pointerId
    )
      cancelPointer();
  });
  canvas.oncontextmenu = (e) => e.preventDefault();
  window.addEventListener(
    'keydown',
    (e) => {
      if ($('canvasMenu').matches(':popover-open') && (e.ctrlKey || e.metaKey) && !e.altKey) {
        const item = { a: 'menuAll', v: 'menuPaste' }[e.key.toLowerCase()];
        if (item) {
          e.preventDefault();
          $(item).click();
          return;
        }
      }
      const hasModal =
        Boolean(document.querySelector('dialog[open], :popover-open')) || e.target.closest('#helpToggle');
      const typing = e.target?.matches?.('textarea,select,input:not([type=range]),[contenteditable]');

      if (!hasModal && studio.linked && e.key === 'Escape' && !studio.drag && !studio.boxDrag) {
        e.preventDefault();
        $('closePop').click();
        return;
      }
      if (e.target.closest('#balloon') && (typing || e.code === 'Space' || e.key.startsWith('Arrow'))) return;

      if (e.code === 'Space') {
        if (!studio.model || hasModal || typing || e.ctrlKey || e.altKey || e.metaKey) return;
        e.preventDefault();
        if (e.repeat) return;
        if (studio.simple) {
          toggle();
        } else {
          if (studio.boxDrag || studio.drag || studio.scrubbing) return;
          studio.spaceDownAt = performance.now();
          studio.spacePan = true;
          studio.spacePanned = false;
          updateCanvasCursor();
        }
        return;
      }

      if (!studio.model || hasModal || typing) return;
      if (!studio.simple && (studio.drag || studio.boxDrag || studio.wireDrag || studio.scrubbing)) {
        if (e.key === 'Escape' && !studio.scrubbing) {
          cancelPointer();
          e.preventDefault();
        }
        return;
      }
      if (!studio.simple && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'w') {
        if (!e.repeat) setWire();
        e.preventDefault();
        return;
      }
      if (!studio.simple && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'e') {
        if (!e.repeat) setEraser();
        e.preventDefault();
        return;
      }
      if (penModeKey(e)) return;
      if (!studio.simple && batchKey(e)) return;
      if (e.key === 'Escape') {
        if ((studio.eraser || studio.wire) && !studio.multi.size && !studio.selected) setHand(false);
        projectView();
        return;
      }
      if (studio.simple) return;
      if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        $(e.key.toLowerCase() === 'z' && !e.shiftKey ? 'undo' : 'redo').click();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        skip(e.key === 'ArrowRight' ? 1 : -1);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'v') {
        setHand(false);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'h') {
        setHand(true);
      }
    },
    true,
  );
  window.addEventListener(
    'keyup',
    (e) => {
      if (e.code === 'Space' && studio.spacePan) {
        e.preventDefault();
        const didPan = studio.spacePanned || performance.now() - studio.spaceDownAt >= 330;
        studio.spacePan = false;
        studio.spacePanned = false;
        updateCanvasCursor();
        if (!didPan && studio.model && !document.querySelector('dialog[open]')) {
          toggle();
        }
      }
    },
    true,
  );
  window.addEventListener('blur', () => {
    cancelPointer();
    if (studio.spacePan) {
      studio.spacePan = false;
      studio.spacePanned = false;
      updateCanvasCursor();
    }
  });
}
