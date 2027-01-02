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

function getDeepActiveElement(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function isEditableContent(el: Element | null | undefined): boolean {
  if (!el) return false;
  const ce = el.getAttribute('contenteditable');
  if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  return Boolean((el as HTMLElement).isContentEditable);
}

function isNodeWithin(container: Element, target: Node | null): boolean {
  let cur: Node | null = target;
  while (cur) {
    if (cur === container || container.contains(cur)) return true;
    const root: Node = cur.getRootNode();
    if (root && 'host' in root && (root as ShadowRoot).host) {
      cur = (root as ShadowRoot).host;
    } else {
      break;
    }
  }
  return false;
}

const FORWARDED_KEYS = new Set<string>([
  'Enter',
  'Escape',
  'Tab',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Backspace',
  'Delete',
  'Home',
  'End',
  'PageUp',
  'PageDown',
]);

const MODIFIER_ONLY_KEYS = new Set<string>(['Control', 'Shift', 'Alt', 'Meta']);
const FLUSH_KEYS = new Set<string>(['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown']);
const NATIVE_CLIPBOARD_KEYS = new Set<string>(['c', 'v', 'x', 'a']);

/**
 * Attaches capture-phase DOM listeners directly to the top-level mirrored
 * `<iframe>` document (or a nested child `<iframe>` document) and forwards user
 * interactions to the `bib/server` session.
 *
 * Debounced `input` events are automatically flushed right before `click`,
 * `dblclick`, `change`, and navigation/shortcut `keydown` events so typing
 * immediately followed by clicking "Next" or pressing `Enter` never races.
 */
export function attachMirrorEventBridge(
  doc: Document,
  win: Window,
  send: (msg: ClientToServerMessage) => void,
  frameKey = 'f0'
): MirrorEventBridgeHandle {
  let pendingInput: { bibId: string; value: string; timer: ReturnType<typeof setTimeout> } | null = null;
  let lastHoverId: string | null = null;
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  let windowScrollTimer: ReturnType<typeof setTimeout> | null = null;
  const elementScrollTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let lastCanvasMoveAt = 0;
  let activeDownCanvas: { bibId: string | null; el: Element } | null = null;
  let isComposing = false;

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
    send({ type: 'input', bibId: current.bibId, frameKey, value: current.value });
  };

  const scheduleInput = (bibId: string, val: string) => {
    // Flush any pending input belonging to a DIFFERENT field before starting a new timer
    if (pendingInput && pendingInput.bibId !== bibId) {
      flushPendingInput();
    } else if (pendingInput) {
      clearTimeout(pendingInput.timer);
    }

    const timer = setTimeout(() => {
      pendingInput = null;
      send({ type: 'input', bibId, frameKey, value: val });
    }, 40);
    pendingInput = { bibId, value: val, timer };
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
      frameKey,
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
      frameKey,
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
      frameKey,
      relX,
      relY,
      x: e.clientX,
      y: e.clientY,
    });
  };

  const onTouchStart = (e: TouchEvent) => {
    const touch = e.touches[0] ?? e.changedTouches[0];
    if (!touch) return;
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
    const { relX, relY } = getRelCoords(hit.el, touch.clientX, touch.clientY);
    send({
      type: 'pointer',
      action: 'down',
      button: 0,
      bibId: hit.bibId,
      frameKey,
      relX,
      relY,
      x: touch.clientX,
      y: touch.clientY,
    });
  };

  const onTouchMove = (e: TouchEvent) => {
    const touch = e.touches[0] ?? e.changedTouches[0];
    if (!touch) return;
    const hit = findBibTargetFromEvent(e);
    const target = isCanvasEl(hit.el) ? { bibId: hit.bibId, el: hit.el } : activeDownCanvas;
    if (!target || !isCanvasEl(target.el)) return;
    e.preventDefault();
    const now = Date.now();
    if (now - lastCanvasMoveAt < 45) return;
    lastCanvasMoveAt = now;
    const { relX, relY } = getRelCoords(target.el, touch.clientX, touch.clientY);
    send({
      type: 'pointer',
      action: 'move',
      bibId: target.bibId,
      frameKey,
      relX,
      relY,
      x: touch.clientX,
      y: touch.clientY,
    });
  };

  const onTouchEnd = (e: TouchEvent) => {
    const touch = e.changedTouches[0] ?? e.touches[0];
    const hit = findBibTargetFromEvent(e);
    const target = isCanvasEl(hit.el) ? { bibId: hit.bibId, el: hit.el } : activeDownCanvas;
    if (!target || !isCanvasEl(target.el) || !touch) return;
    activeDownCanvas = null;
    const { relX, relY } = getRelCoords(target.el, touch.clientX, touch.clientY);
    send({
      type: 'pointer',
      action: 'up',
      button: 0,
      bibId: target.bibId,
      frameKey,
      relX,
      relY,
      x: touch.clientX,
      y: touch.clientY,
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
      frameKey,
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
    const isFileInput =
      tag === 'input' &&
      hit.el !== null &&
      ((hit.el as HTMLInputElement).type === 'file' ||
        hit.el.getAttribute('data-bib-file-input') === '1');
    if (
      isFileInput ||
      (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && tag !== 'option' && tag !== 'label')
    ) {
      e.preventDefault();
    }
    send({ type: 'click', bibId: hit.bibId, frameKey, x: e.clientX, y: e.clientY });
  };

  const onDblClick = (e: MouseEvent) => {
    flushPendingInput();
    const hit = findBibTargetFromEvent(e);
    send({ type: 'dblclick', bibId: hit.bibId, frameKey, x: e.clientX, y: e.clientY });
  };

  const onMouseOver = (e: MouseEvent) => {
    const hit = findBibTargetFromEvent(e);
    if (!hit.bibId || hit.bibId === lastHoverId) return;
    lastHoverId = hit.bibId;
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      send({ type: 'hover', bibId: hit.bibId, frameKey, x: e.clientX, y: e.clientY });
    }, 140);
  };

  const onMouseOut = (e: MouseEvent) => {
    if (!lastHoverId) return;
    const hit = findBibTargetFromEvent(e);
    if (hit.bibId !== lastHoverId || !hit.el) return;
    const related = e.relatedTarget as Node | null;
    if (related && isNodeWithin(hit.el, related)) return;
    lastHoverId = null;
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
  };

  const handleEditableTextEvent = (e: Event) => {
    const hit = findBibTargetFromEvent(e);
    if (!hit.bibId || !hit.el) return;
    const tag = hit.el.tagName ? hit.el.tagName.toLowerCase() : '';
    // <select> and checkbox/radio/file inputs are handled deterministically outside text input sync
    if (tag === 'select') return;
    const elAny = hit.el as HTMLInputElement & HTMLElement;
    if (
      tag === 'input' &&
      (elAny.type === 'checkbox' || elAny.type === 'radio' || elAny.type === 'file')
    ) {
      return;
    }

    const isEditable = isEditableContent(elAny);
    if (typeof elAny.value !== 'string' && !isEditable) return;
    const val = isEditable ? elAny.textContent ?? '' : elAny.value ?? '';
    scheduleInput(hit.bibId, val);
  };

  const onCompositionStart = () => {
    isComposing = true;
  };

  const onInput = (e: Event) => {
    if (isComposing || (e as InputEvent).isComposing) return;
    handleEditableTextEvent(e);
  };

  const onCompositionEnd = (e: Event) => {
    isComposing = false;
    handleEditableTextEvent(e);
  };

  const onChange = (e: Event) => {
    flushPendingInput();
    const hit = findBibTargetFromEvent(e);
    if (!hit.bibId || !hit.el) return;
    const elAny = hit.el as HTMLInputElement;
    const tag = hit.el.tagName ? hit.el.tagName.toLowerCase() : '';
    const isMultiSelect = tag === 'select' && (hit.el as HTMLSelectElement).multiple;
    const values = isMultiSelect
      ? Array.from((hit.el as HTMLSelectElement).selectedOptions).map((o) => o.value)
      : undefined;
    send({
      type: 'change',
      bibId: hit.bibId,
      frameKey,
      tag,
      value: typeof elAny.value === 'string' ? elAny.value : undefined,
      ...(values !== undefined ? { values } : {}),
      checked: typeof elAny.checked === 'boolean' ? elAny.checked : undefined,
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const hit = findBibTargetFromEvent(e);
    const activeEl = getDeepActiveElement(doc);
    if (isCanvasEl(activeEl) || isCanvasEl(hit.el)) {
      e.preventDefault();
      const canvasBibId =
        (isCanvasEl(activeEl) ? activeEl.getAttribute('data-bib-id') : null) || hit.bibId;
      send({
        type: 'keydown',
        bibId: canvasBibId,
        frameKey,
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

    const targetEl =
      activeEl && activeEl !== doc.body && activeEl !== doc.documentElement ? activeEl : hit.el;
    const targetTag = targetEl?.tagName ? targetEl.tagName.toLowerCase() : '';
    const isMultilineEditable =
      targetTag === 'textarea' || isEditableContent(targetEl) || isEditableContent(hit.el);
    const isTextEditable = targetTag === 'input' || isMultilineEditable;

    // Allow native copy/paste/cut/select-all inside mirror inputs and editable fields
    if (
      isTextEditable &&
      (e.ctrlKey || e.metaKey) &&
      !e.altKey &&
      NATIVE_CLIPBOARD_KEYS.has(e.key.toLowerCase())
    ) {
      return;
    }

    const hasModifierShortcut =
      (e.ctrlKey || e.metaKey || e.altKey) && !MODIFIER_ONLY_KEYS.has(e.key);

    if (FORWARDED_KEYS.has(e.key) || hasModifierShortcut) {
      if (FLUSH_KEYS.has(e.key) || hasModifierShortcut) {
        flushPendingInput();
      }
      if (e.key === 'Enter' && !isMultilineEditable) {
        e.preventDefault();
      }
      const elAny = hit.el as HTMLInputElement | null;
      send({
        type: 'keydown',
        bibId: hit.bibId,
        frameKey,
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        value: elAny && 'value' in elAny ? elAny.value : undefined,
      });
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    const hit = findBibTargetFromEvent(e);
    const activeEl = getDeepActiveElement(doc);
    if (isCanvasEl(activeEl) || isCanvasEl(hit.el)) {
      e.preventDefault();
      const canvasBibId =
        (isCanvasEl(activeEl) ? activeEl.getAttribute('data-bib-id') : null) || hit.bibId;
      send({
        type: 'keyup',
        bibId: canvasBibId,
        frameKey,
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
    if (windowScrollTimer !== null) clearTimeout(windowScrollTimer);
    windowScrollTimer = setTimeout(() => {
      windowScrollTimer = null;
      send({
        type: 'scroll',
        bibId: null,
        frameKey,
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
    const prevTimer = elementScrollTimers.get(bibId);
    if (prevTimer !== undefined) clearTimeout(prevTimer);
    const timer = setTimeout(() => {
      elementScrollTimers.delete(bibId);
      send({
        type: 'scroll',
        bibId,
        frameKey,
        scrollTop: el.scrollTop,
        scrollLeft: el.scrollLeft,
      });
    }, 140);
    elementScrollTimers.set(bibId, timer);
  };

  const onSubmit = (e: Event) => {
    e.preventDefault();
  };

  doc.addEventListener('mousedown', onMouseDown, true);
  doc.addEventListener('mouseup', onMouseUp, true);
  doc.addEventListener('mousemove', onMouseMove, true);
  doc.addEventListener('touchstart', onTouchStart, { capture: true, passive: false });
  doc.addEventListener('touchmove', onTouchMove, { capture: true, passive: false });
  doc.addEventListener('touchend', onTouchEnd, true);
  doc.addEventListener('touchcancel', onTouchEnd, true);
  doc.addEventListener('contextmenu', onContextMenu, true);
  doc.addEventListener('wheel', onWheel, { capture: true, passive: false });
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('dblclick', onDblClick, true);
  doc.addEventListener('mouseover', onMouseOver, true);
  doc.addEventListener('mouseout', onMouseOut, true);
  doc.addEventListener('compositionstart', onCompositionStart, true);
  doc.addEventListener('compositionend', onCompositionEnd, true);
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
      if (windowScrollTimer !== null) clearTimeout(windowScrollTimer);
      for (const timer of elementScrollTimers.values()) clearTimeout(timer);
      pendingInput = null;
      hoverTimer = null;
      windowScrollTimer = null;
      elementScrollTimers.clear();
      activeDownCanvas = null;
      lastHoverId = null;
      isComposing = false;

      doc.removeEventListener('mousedown', onMouseDown, true);
      doc.removeEventListener('mouseup', onMouseUp, true);
      doc.removeEventListener('mousemove', onMouseMove, true);
      doc.removeEventListener('touchstart', onTouchStart, true);
      doc.removeEventListener('touchmove', onTouchMove, true);
      doc.removeEventListener('touchend', onTouchEnd, true);
      doc.removeEventListener('touchcancel', onTouchEnd, true);
      doc.removeEventListener('contextmenu', onContextMenu, true);
      doc.removeEventListener('wheel', onWheel, true);
      doc.removeEventListener('click', onClick, true);
      doc.removeEventListener('dblclick', onDblClick, true);
      doc.removeEventListener('mouseover', onMouseOver, true);
      doc.removeEventListener('mouseout', onMouseOut, true);
      doc.removeEventListener('compositionstart', onCompositionStart, true);
      doc.removeEventListener('compositionend', onCompositionEnd, true);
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
