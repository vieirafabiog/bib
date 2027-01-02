import { isSafeBibId, type SerializedStyleEntry } from '../protocol/index.js';

const canvasPaintSeq = new WeakMap<HTMLCanvasElement, number>();

/**
 * Incrementally reconciles `<head>` stylesheets by their stable `data-bib-sk` keys.
 *
 * Unlike replacing `head.innerHTML`, this preserves the exact DOM node identity
 * of unchanged `<style>` and `<link>` elements so the host browser never drops
 * and reparses active styles between snapshots (eliminating CSS FOUC).
 */
export function reconcileHeadStyles(head: HTMLHeadElement, styles: SerializedStyleEntry[]): void {
  const doc = head.ownerDocument;
  const existingByKey = new Map<string, Element>();
  const existingNodes = Array.from(head.querySelectorAll('[data-bib-sk]'));
  for (const el of existingNodes) {
    const key = el.getAttribute('data-bib-sk');
    if (key) existingByKey.set(key, el);
  }

  // Disambiguate duplicate stylesheet URLs cleanly without losing cascade order
  const seenKeys = new Map<string, number>();
  const resolvedEntries = styles.map((entry) => {
    const count = seenKeys.get(entry.key) ?? 0;
    seenKeys.set(entry.key, count + 1);
    return {
      ...entry,
      uniqueKey: count === 0 ? entry.key : `${entry.key}#${count}`,
    };
  });

  const nextKeySet = new Set(resolvedEntries.map((e) => e.uniqueKey));

  // Position insertion anchor right after non-style <head> metadata (e.g. <meta>)
  let anchor: Node | null = head.firstChild;
  while (anchor && !(anchor.nodeType === 1 && (anchor as Element).hasAttribute('data-bib-sk'))) {
    anchor = anchor.nextSibling;
  }

  for (const entry of resolvedEntries) {
    const expectedTag = entry.kind === 'link' ? 'LINK' : 'STYLE';
    const existing = existingByKey.get(entry.uniqueKey);

    if (existing && existing.tagName === expectedTag) {
      if (entry.kind === 'style') {
        if (existing.textContent !== entry.content) {
          existing.textContent = entry.content;
        }
      } else if (existing.getAttribute('href') !== entry.content) {
        existing.setAttribute('href', entry.content);
      }

      if (entry.media) {
        if (existing.getAttribute('media') !== entry.media) {
          existing.setAttribute('media', entry.media);
        }
      } else if (existing.hasAttribute('media')) {
        existing.removeAttribute('media');
      }

      // Advance without moving an already-in-order stylesheet (moving a <link> forces reload)
      if (anchor === existing) {
        anchor = existing.nextSibling;
      }
    } else {
      const created = doc.createElement(entry.kind === 'link' ? 'link' : 'style');
      created.setAttribute('data-bib-sk', entry.uniqueKey);
      if (entry.media) created.setAttribute('media', entry.media);
      if (entry.kind === 'link') {
        created.setAttribute('rel', 'stylesheet');
        created.setAttribute('href', entry.content);
      } else {
        created.textContent = entry.content;
      }
      head.insertBefore(created, anchor);
    }
  }

  // Remove obsolete stylesheets only after replacements are attached
  for (const el of existingNodes) {
    const key = el.getAttribute('data-bib-sk');
    if (key && !nextKeySet.has(key)) {
      el.remove();
    }
  }
}

/**
 * Draws a `<canvas data-bib-canvas-img>` snapshot onto its 2D context only when
 * the encoded image payload has changed.
 */
function hydrateCanvas(canvasEl: Element): void {
  if (canvasEl.tagName.toLowerCase() !== 'canvas') return;
  const src = canvasEl.getAttribute('data-bib-canvas-img');
  if (!src || canvasEl.getAttribute('data-bib-canvas-drawn') === src) return;

  canvasEl.setAttribute('data-bib-canvas-drawn', src);
  const canvas = canvasEl as HTMLCanvasElement;
  const seq = (canvasPaintSeq.get(canvas) ?? 0) + 1;
  canvasPaintSeq.set(canvas, seq);
  const img = new Image();
  img.onload = () => {
    if (canvasPaintSeq.get(canvas) !== seq) return;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    }
  };
  img.src = src;
}

function findDocumentForFrameKey(rootDoc: Document, frameKey: string): Document | null {
  if (!frameKey || frameKey === 'f0') return rootDoc;
  const iframes = rootDoc.querySelectorAll('iframe[data-bib-frame-key]');
  for (let i = 0; i < iframes.length; i++) {
    const ifr = iframes[i] as HTMLIFrameElement;
    const key = ifr.getAttribute('data-bib-frame-key');
    const childDoc = ifr.contentDocument;
    if (!childDoc) continue;
    if (key === frameKey) return childDoc;
    const nested = findDocumentForFrameKey(childDoc, frameKey);
    if (nested) return nested;
  }
  return null;
}

const FORCE_DARK_ROOT_CSS =
  'html{filter:invert(0.92) hue-rotate(180deg)!important;background:#fff!important;}' +
  'img,video,picture,canvas{filter:invert(1) hue-rotate(180deg)!important;}';

const FORCE_DARK_NESTED_MEDIA_CSS =
  'img,video,picture,canvas{filter:invert(1) hue-rotate(180deg)!important;}';

function syncNestedForceDark(doc: Document, enabled: boolean): void {
  const iframes = doc.querySelectorAll('iframe[data-bib-frame-key]');
  for (let i = 0; i < iframes.length; i++) {
    const childDoc = (iframes[i] as HTMLIFrameElement).contentDocument;
    if (!childDoc || !childDoc.head) continue;
    const existing = childDoc.head.querySelector('style[data-bib-force-dark-media="1"]');
    if (enabled) {
      if (!existing) {
        const st = childDoc.createElement('style');
        st.setAttribute('data-bib-force-dark-media', '1');
        st.textContent = FORCE_DARK_NESTED_MEDIA_CSS;
        childDoc.head.appendChild(st);
      }
    } else if (existing) {
      existing.remove();
    }
    syncNestedForceDark(childDoc, enabled);
  }
}

/**
 * Toggles a zero-server-cost smart dark-mode CSS filter inside the mirrored
 * viewport document (and counter-inverts media inside nested iframes so photos,
 * videos, and `<canvas>` elements keep their natural colors).
 *
 * Uses `data-bib-force-dark` rather than `data-bib-sk` so `reconcileHeadStyles`
 * never removes it across live snapshots.
 */
export function applyForceDarkStyle(rootDoc: Document, enabled: boolean): void {
  if (!rootDoc.head) return;
  const existing = rootDoc.head.querySelector('style[data-bib-force-dark="1"]');
  if (enabled) {
    if (!existing) {
      const st = rootDoc.createElement('style');
      st.setAttribute('data-bib-force-dark', '1');
      st.textContent = FORCE_DARK_ROOT_CSS;
      rootDoc.head.appendChild(st);
    }
  } else if (existing) {
    existing.remove();
  }
  syncNestedForceDark(rootDoc, enabled);
}

/**
 * Locates a `<canvas>` by its `frameKey` and `data-bib-id` inside either the
 * top-level mirror document or a nested child `<iframe>`.
 */
export function findCanvasByFrameAndId(
  rootDoc: Document,
  frameKey: string,
  bibId: string
): HTMLCanvasElement | null {
  if (!isSafeBibId(bibId)) return null;
  const targetDoc = findDocumentForFrameKey(rootDoc, frameKey);
  if (!targetDoc) return null;
  return targetDoc.querySelector(`canvas[data-bib-id="${bibId}"]`) as HTMLCanvasElement | null;
}

/**
 * Paints a live streamed `canvas_frame` payload directly onto the target
 * `<canvas>` inside the mirror document (or a nested child `<iframe>`) without
 * triggering a full DOM snapshot or stylesheet diff.
 */
export function paintCanvasFrame(
  rootDoc: Document,
  frameKey: string,
  bibId: string,
  dataUrl: string,
  width?: number,
  height?: number
): boolean {
  const el = findCanvasByFrameAndId(rootDoc, frameKey, bibId);
  if (!el) return false;

  el.setAttribute('data-bib-canvas-img', dataUrl);
  el.setAttribute('data-bib-canvas-drawn', dataUrl);

  const seq = (canvasPaintSeq.get(el) ?? 0) + 1;
  canvasPaintSeq.set(el, seq);

  const img = new Image();
  img.onload = () => {
    if (canvasPaintSeq.get(el) !== seq) return;
    if (width && width > 0 && el.width !== width) el.width = width;
    if (height && height > 0 && el.height !== height) el.height = height;
    const ctx = el.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, el.width, el.height);
    }
  };
  img.src = dataUrl;
  return true;
}

/**
 * Synchronizes scroll offsets pushed from the server onto either the mirror
 * document viewport or a specific scrollable element identified by `bibId`.
 */
export function syncDocumentScroll(
  rootDoc: Document,
  frameKey: string,
  bibId: string | null | undefined,
  scrollTop: number,
  scrollLeft: number
): void {
  const targetDoc = findDocumentForFrameKey(rootDoc, frameKey);
  if (!targetDoc) return;
  if (bibId) {
    if (!isSafeBibId(bibId)) return;
    const el = targetDoc.querySelector(`[data-bib-id="${bibId}"]`);
    if (el) {
      el.scrollTop = scrollTop;
      el.scrollLeft = scrollLeft;
    }
    return;
  }
  try {
    targetDoc.defaultView?.scrollTo(scrollLeft, scrollTop);
  } catch {
    // Non-browser test environments (e.g. jsdom) do not implement window.scrollTo
  }
}

/**
 * Hydrates `<template data-bib-shadow="open">` and `<canvas data-bib-canvas-img>`
 * inside any newly inserted DOM subtree.
 */
export function hydrateNewSubtree(root: Node, doc: Document): void {
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  const container = root as Element | DocumentFragment;

  const templates = Array.from(container.querySelectorAll('template[data-bib-shadow="open"]'));
  for (const tpl of templates) {
    const host = tpl.parentElement;
    if (!host) continue;
    try {
      const sr = host.shadowRoot || host.attachShadow({ mode: 'open' });
      sr.innerHTML = '';
      sr.appendChild(doc.importNode((tpl as HTMLTemplateElement).content, true));
      tpl.remove();
      hydrateNewSubtree(sr, doc);
    } catch {
      // Some built-in elements do not support attachShadow
    }
  }

  if (root.nodeType === Node.ELEMENT_NODE) {
    hydrateCanvas(root as Element);
  }
  const canvases = container.querySelectorAll('canvas[data-bib-canvas-img]');
  for (let i = 0; i < canvases.length; i++) {
    const canvas = canvases[i];
    if (canvas) hydrateCanvas(canvas);
  }
}

function getDeepActiveElement(doc: Document): Element | null {
  let active: Element | null = doc.activeElement;
  while (active && active.shadowRoot && active.shadowRoot.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  return active;
}

function nodeContainsActive(node: Node, activeEl: Element | null): boolean {
  if (!activeEl) return false;
  if (node === activeEl || node.contains(activeEl)) return true;

  // Walk up through open ShadowRoot boundaries to detect focused elements inside web components
  let cur: Node | null = activeEl;
  while (cur) {
    const root: Node = cur.getRootNode();
    if (root && 'host' in root && (root as ShadowRoot).host) {
      const host: Element = (root as ShadowRoot).host;
      if (host === node || node.contains(host)) return true;
      cur = host;
    } else {
      break;
    }
  }
  return false;
}

function findDirectShadowTemplate(el: Element): HTMLTemplateElement | null {
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (
      child &&
      child.nodeType === Node.ELEMENT_NODE &&
      (child as Element).tagName === 'TEMPLATE' &&
      (child as Element).getAttribute('data-bib-shadow') === 'open'
    ) {
      return child as HTMLTemplateElement;
    }
  }
  return null;
}

function getNodeKey(node: Node): string | null {
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  return (node as Element).getAttribute('data-bib-id');
}

/**
 * Reconciles `parent`'s children against `incomingParent` using persistent
 * `data-bib-id` keys from the server serializer.
 *
 * Preserves exact DOM object identity across sibling insertions and deletions
 * so images do not flicker, iframes do not reload, and focused inputs keep
 * both focus and cursor position while the rest of the page updates live.
 */
export function morphChildren(
  parent: ParentNode,
  incomingParent: ParentNode,
  doc: Document,
  activeEl: Element | null = getDeepActiveElement(doc)
): void {
  const incomingList = Array.from(incomingParent.childNodes).filter((n) => {
    // Declarative shadow templates are reconciled into `host.shadowRoot`, not light DOM
    if (
      n.nodeType === Node.ELEMENT_NODE &&
      (n as Element).tagName === 'TEMPLATE' &&
      (n as Element).getAttribute('data-bib-shadow') === 'open'
    ) {
      return false;
    }
    return true;
  });

  const incomingKeySet = new Set<string>();
  for (const node of incomingList) {
    const key = getNodeKey(node);
    if (key) incomingKeySet.add(key);
  }

  const oldKeyed = new Map<string, Element>();
  for (let i = 0; i < parent.childNodes.length; i++) {
    const child = parent.childNodes[i];
    if (!child) continue;
    const key = getNodeKey(child);
    if (key && !oldKeyed.has(key)) {
      oldKeyed.set(key, child as Element);
    }
  }

  const usedNodes = new Set<Node>();
  let cursor: ChildNode | null = parent.firstChild;

  for (const incoming of incomingList) {
    // Remove obsolete keyed cursor nodes before matching so surviving siblings
    // below them stay in place instead of being moved (moving blurs focused elements).
    while (cursor) {
      const ck = getNodeKey(cursor);
      if (ck && !incomingKeySet.has(ck) && !usedNodes.has(cursor)) {
        const dead = cursor;
        cursor = cursor.nextSibling;
        dead.parentNode?.removeChild(dead);
      } else {
        break;
      }
    }

    const inKey = getNodeKey(incoming);

    if (inKey && oldKeyed.has(inKey)) {
      const matched = oldKeyed.get(inKey)!;
      if (
        matched.tagName === (incoming as Element).tagName &&
        matched.namespaceURI === (incoming as Element).namespaceURI
      ) {
        oldKeyed.delete(inKey);

        if (matched === cursor) {
          cursor = cursor.nextSibling;
        } else if (!nodeContainsActive(matched, activeEl)) {
          parent.insertBefore(matched, cursor);
        }
        const liveNode = morphNode(matched, incoming, doc, activeEl);
        usedNodes.add(liveNode);
        continue;
      }
      // Same key but different tag/namespace (e.g. fresh page navigation resetting __bibNextId):
      // do not reuse the old element — fall through to insert the new element cleanly.
      oldKeyed.delete(inKey);
    }

    if (cursor && !usedNodes.has(cursor) && cursor.nodeType === incoming.nodeType) {
      const cursorKey = getNodeKey(cursor);
      const cursorReserved = Boolean(cursorKey && incomingKeySet.has(cursorKey));
      const sameTag =
        cursor.nodeType !== Node.ELEMENT_NODE ||
        (cursor as Element).tagName === (incoming as Element).tagName;

      if (!cursorReserved && sameTag) {
        const target = cursor;
        cursor = cursor.nextSibling;
        const liveNode = morphNode(target, incoming, doc, activeEl);
        usedNodes.add(liveNode);
        continue;
      }
    }

    const imported = doc.importNode(incoming, true);
    parent.insertBefore(imported, cursor);
    usedNodes.add(imported);
    hydrateNewSubtree(imported, doc);
  }

  // Remove any remaining unmatched nodes
  for (const child of Array.from(parent.childNodes)) {
    if (!usedNodes.has(child)) {
      child.parentNode?.removeChild(child);
    }
  }
}

function isEditableContent(el: Element): boolean {
  const ce = el.getAttribute('contenteditable');
  if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
  return Boolean((el as HTMLElement).isContentEditable);
}

/**
 * Incrementally patches an existing DOM node in place to match `incoming`,
 * returning the live node now residing in the document (either `existing` or
 * its replacement when nodeType/tagName/namespace changed).
 */
export function morphNode(
  existing: Node,
  incoming: Node,
  doc: Document,
  activeEl: Element | null = getDeepActiveElement(doc)
): Node {
  if (existing.nodeType !== incoming.nodeType) {
    const imported = doc.importNode(incoming, true);
    existing.parentNode?.replaceChild(imported, existing);
    hydrateNewSubtree(imported, doc);
    return imported;
  }

  if (existing.nodeType === Node.TEXT_NODE || existing.nodeType === Node.COMMENT_NODE) {
    if (existing.nodeValue !== incoming.nodeValue) {
      existing.nodeValue = incoming.nodeValue;
    }
    return existing;
  }

  if (existing.nodeType !== Node.ELEMENT_NODE) return existing;

  const oldEl = existing as Element;
  const newEl = incoming as Element;

  if (oldEl.tagName !== newEl.tagName || oldEl.namespaceURI !== newEl.namespaceURI) {
    const imported = doc.importNode(newEl, true);
    oldEl.parentNode?.replaceChild(imported, oldEl);
    hydrateNewSubtree(imported, doc);
    return imported;
  }

  const tagLower = oldEl.tagName.toLowerCase();
  const isFocusedEditable =
    (oldEl === activeEl &&
      (tagLower === 'input' || tagLower === 'textarea' || isEditableContent(oldEl))) ||
    (isEditableContent(oldEl) && activeEl !== null && nodeContainsActive(oldEl, activeEl));

  // Nested `<iframe>` updates: morph the child document in-place once booted so
  // nested SPAs/micro-frontends never flash blank or reset scroll on every DOM change.
  if (tagLower === 'iframe') {
    const prevFrameKey = oldEl.getAttribute('data-bib-frame-key');
    const nextFrameKey = newEl.getAttribute('data-bib-frame-key');
    const nextSrcdoc = newEl.getAttribute('srcdoc');

    const newAttrs = newEl.attributes;
    for (let i = 0; i < newAttrs.length; i++) {
      const attr = newAttrs[i];
      if (!attr || attr.name === 'srcdoc') continue;
      if (oldEl.getAttribute(attr.name) !== attr.value) {
        oldEl.setAttribute(attr.name, attr.value);
      }
    }
    for (const attr of Array.from(oldEl.attributes)) {
      if (
        attr.name === 'srcdoc' ||
        attr.name === 'data-bib-last-srcdoc' ||
        attr.name === 'data-bib-load-bound'
      ) {
        continue;
      }
      if (!newEl.hasAttribute(attr.name)) {
        oldEl.removeAttribute(attr.name);
      }
    }

    if (!nextSrcdoc) {
      if (oldEl.hasAttribute('srcdoc')) oldEl.removeAttribute('srcdoc');
      oldEl.removeAttribute('data-bib-last-srcdoc');
      return oldEl;
    }

    if (oldEl.getAttribute('data-bib-last-srcdoc') === nextSrcdoc) {
      return oldEl;
    }

    const oldIframe = oldEl as HTMLIFrameElement;
    const childDoc = oldIframe.contentDocument;
    const canMorphInPlace = Boolean(
      childDoc &&
        childDoc.head &&
        childDoc.body &&
        childDoc.documentElement?.getAttribute('data-bib-nested') === '1' &&
        prevFrameKey &&
        prevFrameKey === nextFrameKey &&
        typeof DOMParser !== 'undefined'
    );

    if (canMorphInPlace && childDoc) {
      try {
        const parsed = new DOMParser().parseFromString(nextSrcdoc, 'text/html');
        const parsedStyles: SerializedStyleEntry[] = [];
        const styleNodes = parsed.head.querySelectorAll('[data-bib-sk]');
        for (let i = 0; i < styleNodes.length; i++) {
          const sn = styleNodes[i]!;
          const key = sn.getAttribute('data-bib-sk') || `nested:${i}`;
          const media = sn.getAttribute('media') || undefined;
          if (sn.tagName === 'LINK') {
            parsedStyles.push({ key, kind: 'link', content: sn.getAttribute('href') || '', media });
          } else {
            parsedStyles.push({ key, kind: 'style', content: sn.textContent || '', media });
          }
        }
        reconcileHeadStyles(childDoc.head, parsedStyles);

        const prevUrl = childDoc.documentElement.getAttribute('data-bib-url') || '';
        const nextUrl = parsed.documentElement.getAttribute('data-bib-url') || '';
        if (nextUrl && nextUrl !== prevUrl) {
          childDoc.documentElement.setAttribute('data-bib-url', nextUrl);
        }

        const nextHtmlClass = parsed.documentElement.className || '';
        if (childDoc.documentElement.className !== nextHtmlClass) {
          childDoc.documentElement.className = nextHtmlClass;
        }
        const nextHtmlStyle = parsed.documentElement.getAttribute('style') || '';
        if ((childDoc.documentElement.getAttribute('style') ?? '') !== nextHtmlStyle) {
          if (nextHtmlStyle) childDoc.documentElement.setAttribute('style', nextHtmlStyle);
          else childDoc.documentElement.removeAttribute('style');
        }
        const nextBodyClass = parsed.body.className || '';
        if (childDoc.body.className !== nextBodyClass) {
          childDoc.body.className = nextBodyClass;
        }
        const nextBodyStyle = parsed.body.getAttribute('style') || '';
        if ((childDoc.body.getAttribute('style') ?? '') !== nextBodyStyle) {
          if (nextBodyStyle) childDoc.body.setAttribute('style', nextBodyStyle);
          else childDoc.body.removeAttribute('style');
        }

        // Remove any serialized <script> tags before morphing (nested frames are driven directly by the parent)
        for (const sc of Array.from(parsed.body.querySelectorAll('script'))) {
          sc.remove();
        }
        morphChildren(childDoc.body, parsed.body, childDoc);

        if (nextUrl && prevUrl && nextUrl !== prevUrl) {
          try {
            oldIframe.contentWindow?.scrollTo(0, 0);
          } catch {
            // Ignore in non-browser environments
          }
        }

        oldEl.setAttribute('data-bib-last-srcdoc', nextSrcdoc);
        return oldEl;
      } catch {
        // Fall back to replacing srcdoc if DOMParser fails
      }
    }

    oldEl.setAttribute('data-bib-last-srcdoc', nextSrcdoc);
    oldEl.setAttribute('srcdoc', nextSrcdoc);
    return oldEl;
  }

  const isFileInput =
    tagLower === 'input' &&
    (oldEl.getAttribute('type')?.toLowerCase() === 'file' ||
      newEl.getAttribute('type')?.toLowerCase() === 'file');

  // Patch attributes without touching unchanged ones
  const newAttrs = newEl.attributes;
  for (let i = 0; i < newAttrs.length; i++) {
    const attr = newAttrs[i];
    if (!attr) continue;
    if ((isFocusedEditable || isFileInput) && attr.name === 'value') continue;
    if (oldEl.getAttribute(attr.name) !== attr.value) {
      oldEl.setAttribute(attr.name, attr.value);
    }
  }
  for (const attr of Array.from(oldEl.attributes)) {
    if (
      attr.name === 'data-bib-canvas-drawn' ||
      attr.name === 'data-bib-last-srcdoc' ||
      attr.name.startsWith('data-darkreader-')
    ) {
      continue;
    }
    if (!newEl.hasAttribute(attr.name)) {
      oldEl.removeAttribute(attr.name);
    }
  }

  if (tagLower === 'input') {
    const inp = oldEl as HTMLInputElement;
    if (isFileInput || inp.type === 'file') {
      return oldEl;
    }
    if (inp.type === 'checkbox' || inp.type === 'radio') {
      const nextChecked = newEl.hasAttribute('checked');
      if (inp.checked !== nextChecked) inp.checked = nextChecked;
    } else if (!isFocusedEditable) {
      const nextVal = newEl.getAttribute('value') ?? '';
      if (inp.value !== nextVal) inp.value = nextVal;
    }
    return oldEl;
  }

  if (tagLower === 'textarea') {
    if (!isFocusedEditable) {
      const nextVal = newEl.textContent ?? '';
      if ((oldEl as HTMLTextAreaElement).value !== nextVal) {
        (oldEl as HTMLTextAreaElement).value = nextVal;
      }
    }
    return oldEl;
  }

  if (tagLower === 'canvas') {
    hydrateCanvas(oldEl);
    return oldEl;
  }

  // Nested <iframe> updates are handled solely via their `srcdoc` attribute diff
  if (tagLower === 'iframe' || isFocusedEditable) return oldEl;

  const shadowTpl = findDirectShadowTemplate(newEl);
  if (shadowTpl) {
    try {
      const sr = oldEl.shadowRoot || oldEl.attachShadow({ mode: 'open' });
      morphChildren(sr, shadowTpl.content, doc, activeEl);
    } catch {
      // Ignore elements that disallow shadow roots
    }
  }

  morphChildren(oldEl, newEl, doc, activeEl);

  if (tagLower === 'select' && oldEl !== activeEl) {
    const sel = oldEl as HTMLSelectElement;
    if (sel.multiple || newEl.hasAttribute('data-bib-multiple')) {
      const rawSelected = newEl.getAttribute('data-bib-selected');
      if (rawSelected !== null) {
        let selectedValues: string[] = [];
        try {
          const parsed: unknown = JSON.parse(rawSelected);
          if (Array.isArray(parsed)) {
            selectedValues = parsed.filter((v): v is string => typeof v === 'string');
          }
        } catch {
          // Ignore malformed data-bib-selected payloads
        }
        const selectedSet = new Set<string>(selectedValues);
        const options = sel.querySelectorAll('option');
        for (let i = 0; i < options.length; i++) {
          const opt = options[i]!;
          const shouldSelect = selectedSet.has(opt.value);
          if (opt.selected !== shouldSelect) {
            opt.selected = shouldSelect;
          }
        }
      }
    } else {
      const selVal = newEl.getAttribute('data-bib-selected');
      if (selVal !== null && sel.value !== selVal) {
        sel.value = selVal;
      }
    }
  }

  return oldEl;
}
