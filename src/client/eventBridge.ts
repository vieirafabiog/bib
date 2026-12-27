import type { ClientToServerMessage } from '../protocol/index.js';

export interface MirrorEventBridgeHandle {
  /** Immediately sends any debounced `input` payload before an interactive action. */
  flushPendingInput: () => void;
  /** Removes all listeners and clears pending debounce timers. */
  detach: () => void;
}

function findBibTargetFromEvent(e: Event): { bibId: string | null; el: Element | null } {
  // Using composedPath() lets clicks and inputs inside open Shadow DOM resolve their exact data-bib-id
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
  for (let i = 0; i < path.length; i++) {
    const node = path[i] as Node | null;
    if (node && node.nodeType === 1) {
      const el = node as Element;
      const id = el.getAttribute('data-bib-id');
      if (id) return { bibId: id, el };
    }
  }
  const target = e.target as Element | null;
  return { bibId: null, el: target && target.nodeType === 1 ? target : null };
}

/**
 * Attaches capture-phase DOM listeners directly to the top-level mirrored
 * `<iframe>` document and forwards user interactions to the `bib/server` session.
 *
 * Debounced `input` events are automatically flushed right before `click`,
 * `dblclick`, `change`, and navigation `keydown` events so typing immediately
 * followed by clicking "Next" or pressing `Enter` never races.
 */
export function attachMirrorEventBridge(
  doc: Document,
  win: Window,
  send: (msg: ClientToServerMessage) => void
): MirrorEventBridgeHandle {
  let pendingInput: { bibId: string; value: string; timer: ReturnType<typeof setTimeout> } | null = null;
  let lastHoverId: string | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollTimer: ReturnType<typeof setTimeout> | null = null;
  let lastCanvasMoveAt = 0;
  let activeDownCanvas: { bibId: string | null; el: Element } | null = null;

  const isCanvasEl = (el: Element | null | undefined): el is HTMLCanvasElement =>
    Boolean(el && el.tagName && el.tagName.toLowerCase() === 'canvas');

  const getRelCoords = (el: Element, clientX: number, clientY: number) => {
    const rect = el.getBoundingClientRect();
    return {
      relX: rect.width > 0 ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) : 0,
      relY: rect.height > 0 ? Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)) : 0,
    };
  };

  const flushPendingInput = () => {
    if (!pendingInput) return;
    clearTimeout(pendingInput.timer);
    const current = pendingInput;
    pendingInput = null;
    send({ type: 'input', bibId: current.bibId, frameKey: 'f0', value: current.value });
  };

  const onMouseDown = (e: MouseEvent) => {
    const hit = findBibTargetFromEvent(e);
    if (!isCanvasEl(hit.el)) return;
    flushPendingInput();
    e.preventDefault();
    try {
      (hit.el as HTMLElement).focus();
    } catch {
      // Ignore focus errors in headless environments
    }
    activeDownCanvas = { bibId: hit.bibId, el: hit.el };
    const { relX, relY } = getRelCoords(hit.el, e.clientX, e.clientY);
    send({
      type: 'pointer',
      action: 'down',
      button: e.button,
      bibId: hit.bibId,
      frameKey: 'f0',
      relX,
      relY,
      x: e.clientX,
      y: e.clientY,
    });
  };

  const onMouseUp = (e: MouseEvent) => {
    const hit = findBibTargetFromEvent(e);
    const target = isCanvasEl(hit.el) ? { bibId: hit.bibId, el: hit.el } : activeDownCanvas;
    if (!target || !isCanvasEl(target.el)) return;
    activeDownCanvas = null;
    const { relX, relY } = getRelCoords(target.el, e.clientX, e.clientY);
    send({
      type: 'pointer',
      action: 'up',
      button: e.button,
      bibId: target.bibId,
      frameKey: 'f0',
      relX,
      relY,
      x: e.clientX,
      y: e.clientY,
    });
  };

  const onMouseMove = (e: MouseEvent) => {
    const hit = findBibTargetFromEvent(e);
    const target = isCanvasEl(hit.el) ? { bibId: hit.bibId, el: hit.el } : activeDownCanvas;
    if (!target || !isCanvasEl(target.el)) return;
    const now = Date.now();
    if (now - lastCanvasMoveAt < 45) return;
    lastCanvasMoveAt = now;
    const { relX, relY } = getRelCoords(target.el, e.clientX, e.clientY);
    send({
      type: 'pointer',
      action: 'move',
      bibId: target.bibId,
      frameKey: 'f0',
      relX,
      relY,
      x: e.clientX,
      y: e.clientY,
    });
  };

  const onContextMenu = (e: MouseEvent) => {
    const hit = findBibTargetFromEvent(e);
    if (!isCanvasEl(hit.el)) return;
    // Suppress the host browser's context menu; mousedown/mouseup (button=2)
    // already deliver the native right-click + contextmenu event to the remote canvas.
    e.preventDefault();
  };

  const onWheel = (e: WheelEvent) => {
    const hit = findBibTargetFromEvent(e);
    if (!isCanvasEl(hit.el)) return;
    e.preventDefault();
    const { relX, relY } = getRelCoords(hit.el, e.clientX, e.clientY);
    send({
      type: 'wheel',
      bibId: hit.bibId,
      frameKey: 'f0',
      relX,
      relY,
      x: e.clientX,
      y: e.clientY,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  };

  const onClick = (e: MouseEvent) => {
    flushPendingInput();
    const hit = findBibTargetFromEvent(e);
    // Canvas clicks are already delivered natively via mousedown + mouseup pointer events
    if (isCanvasEl(hit.el)) {
      e.preventDefault();
      return;
    }
    const tag = hit.el?.tagName ? hit.el.tagName.toLowerCase() : '';
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && tag !== 'option' && tag !== 'label') {
      e.preventDefault();
    }
    send({ type: 'click', bibId: hit.bibId, frameKey: 'f0', x: e.clientX, y: e.clientY });
  };

  const onDblClick = (e: MouseEvent) => {
    flushPendingInput();
    const hit = findBibTargetFromEvent(e);
    send({ type: 'dblclick', bibId: hit.bibId, frameKey: 'f0', x: e.clientX, y: e.clientY });
  };

  const onMouseOver = (e: MouseEvent) => {
    const hit = findBibTargetFromEvent(e);
    if (!hit.bibId || hit.bibId === lastHoverId) return;
    lastHoverId = hit.bibId;
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      send({ type: 'hover', bibId: hit.bibId, frameKey: 'f0', x: e.clientX, y: e.clientY });
    }, 140);
  };

  const onInput = (e: Event) => {
    const hit = findBibTargetFromEvent(e);
    if (!hit.bibId || !hit.el) return;
    const tag = hit.el.tagName ? hit.el.tagName.toLowerCase() : '';
    // <select> and checkbox/radio inputs are handled deterministically by `onChange`
    if (tag === 'select') return;
    const elAny = hit.el as HTMLInputElement & HTMLElement;
    if (tag === 'input' && (elAny.type === 'checkbox' || elAny.type === 'radio')) return;

    const isEditable = Boolean(elAny.isContentEditable);
    if (typeof elAny.value !== 'string' && !isEditable) return;
    const val = isEditable ? elAny.textContent ?? '' : elAny.value ?? '';

    // Flush any pending input belonging to a DIFFERENT field before starting a new timer
    if (pendingInput && pendingInput.bibId !== hit.bibId) {
      flushPendingInput();
    } else if (pendingInput) {
      clearTimeout(pendingInput.timer);
    }

    const bibId = hit.bibId;
    const timer = setTimeout(() => {
      pendingInput = null;
      send({ type: 'input', bibId, frameKey: 'f0', value: val });
    }, 40);
    pendingInput = { bibId, value: val, timer };
  };

  const onChange = (e: Event) => {
    flushPendingInput();
    const hit = findBibTargetFromEvent(e);
    if (!hit.bibId || !hit.el) return;
    const elAny = hit.el as HTMLInputElement;
    const tag = hit.el.tagName ? hit.el.tagName.toLowerCase() : '';
    send({
      type: 'change',
      bibId: hit.bibId,
      frameKey: 'f0',
      tag,
      value: typeof elAny.value === 'string' ? elAny.value : undefined,
      checked: typeof elAny.checked === 'boolean' ? elAny.checked : undefined,
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const hit = findBibTargetFromEvent(e);
    const activeEl = doc.activeElement;
    if (isCanvasEl(activeEl) || isCanvasEl(hit.el)) {
      e.preventDefault();
      const canvasBibId =
        (isCanvasEl(activeEl) ? activeEl.getAttribute('data-bib-id') : null) || hit.bibId;
      send({
        type: 'keydown',
        bibId: canvasBibId,
        frameKey: 'f0',
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        isCanvas: true,
      });
      return;
    }

    if (
      e.key === 'Enter' ||
      e.key === 'Escape' ||
      e.key === 'Tab' ||
      e.key === 'ArrowDown' ||
      e.key === 'ArrowUp'
    ) {
      flushPendingInput();
      if (e.key === 'Enter') e.preventDefault();
      const elAny = hit.el as HTMLInputElement | null;
      send({
        type: 'keydown',
        bibId: hit.bibId,
        frameKey: 'f0',
        key: e.key,
        code: e.code,
        value: elAny && 'value' in elAny ? elAny.value : undefined,
      });
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    const hit = findBibTargetFromEvent(e);
    const activeEl = doc.activeElement;
    if (isCanvasEl(activeEl) || isCanvasEl(hit.el)) {
      e.preventDefault();
      const canvasBibId =
        (isCanvasEl(activeEl) ? activeEl.getAttribute('data-bib-id') : null) || hit.bibId;
      send({
        type: 'keyup',
        bibId: canvasBibId,
        frameKey: 'f0',
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
      });
    }
  };

  const onWindowScroll = () => {
    if (scrollTimer !== null) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      send({
        type: 'scroll',
        bibId: null,
        frameKey: 'f0',
        scrollTop: win.scrollY,
        scrollLeft: win.scrollX,
      });
    }, 140);
  };

  const onElementScroll = (e: Event) => {
    if (e.target === doc || e.target === win) return;
    const el = e.target as Element | null;
    const bibId = el && el.getAttribute ? el.getAttribute('data-bib-id') : null;
    if (!bibId || !el) return;
    if (scrollTimer !== null) clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      send({
        type: 'scroll',
        bibId,
        frameKey: 'f0',
        scrollTop: el.scrollTop,
        scrollLeft: el.scrollLeft,
      });
    }, 140);
  };

  const onSubmit = (e: Event) => {
    e.preventDefault();
  };

  doc.addEventListener('mousedown', onMouseDown, true);
  doc.addEventListener('mouseup', onMouseUp, true);
  doc.addEventListener('mousemove', onMouseMove, true);
  doc.addEventListener('contextmenu', onContextMenu, true);
  doc.addEventListener('wheel', onWheel, { capture: true, passive: false });
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('dblclick', onDblClick, true);
  doc.addEventListener('mouseover', onMouseOver, true);
  doc.addEventListener('input', onInput, true);
  doc.addEventListener('change', onChange, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('keyup', onKeyUp, true);
  doc.addEventListener('scroll', onElementScroll, true);
  doc.addEventListener('submit', onSubmit, true);
  win.addEventListener('scroll', onWindowScroll, { passive: true });

  return {
    flushPendingInput,
    detach: () => {
      if (pendingInput) clearTimeout(pendingInput.timer);
      if (hoverTimer !== null) clearTimeout(hoverTimer);
      if (scrollTimer !== null) clearTimeout(scrollTimer);
      pendingInput = null;
      hoverTimer = null;
      scrollTimer = null;
      activeDownCanvas = null;

      doc.removeEventListener('mousedown', onMouseDown, true);
      doc.removeEventListener('mouseup', onMouseUp, true);
      doc.removeEventListener('mousemove', onMouseMove, true);
      doc.removeEventListener('contextmenu', onContextMenu, true);
      doc.removeEventListener('wheel', onWheel, true);
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('dblclick', onDblClick, true);
      doc.removeEventListener('mouseover', onMouseOver, true);
      doc.removeEventListener('input', onInput, true);
      doc.removeEventListener('change', onChange, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('keyup', onKeyUp, true);
      doc.removeEventListener('scroll', onElementScroll, true);
      doc.removeEventListener('submit', onSubmit, true);
      win.removeEventListener('scroll', onWindowScroll);
    },
  };
}
