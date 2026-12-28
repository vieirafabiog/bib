import type { Frame } from 'playwright-core';
import type { SerializedStyleEntry } from '../protocol/index.js';

export interface SerializedFrameResult {
  title: string;
  url: string;
  readyState: string;
  htmlClass: string;
  htmlStyle: string;
  bodyClass: string;
  bodyStyle: string;
  styles: SerializedStyleEntry[];
  bodyHtml: string;
  /** Standalone HTML document used as `srcdoc` for nested child `<iframe>` elements. */
  fullDocumentHtml: string;
  nodeCount: number;
  /** `true` when this frame or any nested child frame contains a large `<canvas>` eligible for live streaming. */
  hasStreamCanvas: boolean;
  /** Primary large `<canvas>` locator (`frameKey` + `bibId`) when `hasStreamCanvas` is `true`. */
  primaryStreamCanvas?: { frameKey: string; bibId: string; width: number; height: number };
}

export interface SerializeFrameConfig {
  sessionId: string;
  assetPath: string;
  maxIframeDepth?: number;
  canvasQuality?: number;
}

/**
 * Serializes a Playwright `Frame`'s live DOM, active CSSOM (`styleSheets` +
 * `adoptedStyleSheets`), open Shadow DOM trees, `<canvas>` snapshots, live form
 * state, and nested child `<iframe>` documents.
 *
 * Key design choices:
 * - Assigns persistent monotonic `data-bib-id` attributes (`window.__bibNextId`)
 *   so existing DOM nodes keep stable keys across updates, enabling flicker-free
 *   keyed reconciliation on the client.
 * - Extracts all top-level stylesheets into a structured `styles[]` array rather
 *   than embedding `<style>` tags inside `bodyHtml`, allowing the client to diff
 *   `<head>` incrementally with zero FOUC.
 * - Strips `<script>`, `<noscript>`, CSP `<meta>`, inline `on*` handlers,
 *   `integrity`, and `nonce` attributes so the mirrored document renders purely
 *   as safe, static HTML/CSS in the host browser.
 */
export async function serializeFrameRecursive(
  frame: Frame,
  config: SerializeFrameConfig,
  frameIdMap: Map<string, Frame>,
  depth = 0,
  frameKey = 'f0'
): Promise<SerializedFrameResult> {
  const maxDepth = config.maxIframeDepth ?? 4;
  frameIdMap.set(frameKey, frame);

  // Serialize nested child iframes first so their `srcdoc` payloads are ready
  // when cloning the parent frame's <iframe> elements.
  const childSerialized = new Map<string, { html: string; frameKey: string }>();
  let childHasStreamCanvas = false;
  let childPrimaryStreamCanvas: { frameKey: string; bibId: string; width: number; height: number } | undefined;
  if (depth < maxDepth) {
    const children = frame.childFrames();
    for (let idx = 0; idx < children.length; idx++) {
      const child = children[idx];
      if (!child || child.isDetached()) continue;
      let elHandle: Awaited<ReturnType<Frame['frameElement']>> | null = null;
      try {
        const childUrl = child.url();
        if (!childUrl) continue;
        // Allow JS-populated `about:blank` frames (used by some micro-frontends and rich editors);
        // skip only truly empty `about:blank` placeholders.
        if (childUrl === 'about:blank') {
          const hasContent = await child
            .evaluate(() => Boolean(document.body && document.body.childNodes.length > 0))
            .catch(() => false);
          if (!hasContent) continue;
        }
        elHandle = await child.frameElement();
        const childKey = `${frameKey}_${idx}`;
        const marker = `bibframe_${childKey}`;
        await elHandle.evaluate(
          (el, m) => (el as Element).setAttribute('data-bib-child-frame', m),
          marker
        );
        const sub = await serializeFrameRecursive(child, config, frameIdMap, depth + 1, childKey);
        if (sub.hasStreamCanvas) {
          childHasStreamCanvas = true;
          if (!childPrimaryStreamCanvas && sub.primaryStreamCanvas) {
            childPrimaryStreamCanvas = sub.primaryStreamCanvas;
          }
        }
        childSerialized.set(marker, { html: sub.fullDocumentHtml, frameKey: childKey });
      } catch {
        // Child frame may be detached or mid-navigation; skip safely
      } finally {
        if (elHandle) {
          await elHandle.dispose().catch(() => {});
        }
      }
    }
  }

  const childObj = Object.fromEntries(childSerialized.entries());
  const quality = Math.max(0.1, Math.min(1, config.canvasQuality ?? 0.75));

  const res = await frame.evaluate(
    ({ frameKey: fKey, sid, assetPath, childMap, canvasQuality }) => {
      const baseUrl = window.location.href;
      const sidParam = sid ? `sid=${encodeURIComponent(sid)}&` : '';

      const toAsset = (raw: string | null): string => {
        if (!raw) return '';
        const t = raw.trim();
        if (
          !t ||
          t.startsWith('data:') ||
          t.startsWith('blob:') ||
          t.startsWith('#') ||
          t.startsWith('javascript:') ||
          t.startsWith(assetPath)
        ) {
          return raw;
        }
        try {
          const abs = new URL(t, baseUrl).href;
          return `${assetPath}?${sidParam}url=${encodeURIComponent(abs)}`;
        } catch {
          return raw;
        }
      };

      const rewriteCss = (css: string, cssBase: string): string => {
        const withUrls = css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, quote, rawUrl) => {
          const t = String(rawUrl).trim();
          if (!t || t.startsWith('data:') || t.startsWith('#') || t.startsWith(assetPath)) {
            return match;
          }
          try {
            const abs = new URL(t, cssBase).href;
            return `url(${quote}${assetPath}?${sidParam}url=${encodeURIComponent(abs)}${quote})`;
          } catch {
            return match;
          }
        });
        return withUrls.replace(/@import\s+(['"])([^'"]+)\1/gi, (match, quote, rawUrl) => {
          const t = String(rawUrl).trim();
          if (!t || t.startsWith('data:') || t.startsWith(assetPath)) return match;
          try {
            const abs = new URL(t, cssBase).href;
            return `@import ${quote}${assetPath}?${sidParam}url=${encodeURIComponent(abs)}${quote}`;
          } catch {
            return match;
          }
        });
      };

      // Persistent monotonic ID counter keeps `data-bib-id` stable across snapshots
      const winAny = window as unknown as { __bibNextId?: number };
      if (typeof winAny.__bibNextId !== 'number') {
        winAny.__bibNextId = 1;
      }

      const assignIdsInRoot = (root: Document | ShadowRoot): number => {
        let count = 0;
        const els = root.querySelectorAll('*');
        for (let i = 0; i < els.length; i++) {
          const el = els[i]!;
          count++;
          if (!el.getAttribute('data-bib-id')) {
            el.setAttribute('data-bib-id', `${fKey}_${winAny.__bibNextId!++}`);
          }
          if (el.shadowRoot) {
            count += assignIdsInRoot(el.shadowRoot);
          }
        }
        return count;
      };

      const nodeCount = assignIdsInRoot(document);
      let hasStreamCanvas = false;
      let primaryStreamCanvas: { frameKey: string; bibId: string; width: number; height: number } | undefined;

      // Extract active stylesheets in exact document cascade order
      const styles: Array<{ key: string; kind: 'style' | 'link'; content: string; media?: string }> = [];
      const sheets = Array.from(document.styleSheets);
      for (let i = 0; i < sheets.length; i++) {
        const sheet = sheets[i]!;
        if (sheet.disabled) continue;
        const media = sheet.media?.mediaText || undefined;
        try {
          const rules = sheet.cssRules;
          if (rules && rules.length > 0) {
            const sheetBase = sheet.href || baseUrl;
            const cssText = Array.from(rules)
              .map((r) => r.cssText)
              .join('\n');
            styles.push({
              key: sheet.href ? `href:${sheet.href}` : `inline:${i}`,
              kind: 'style',
              content: rewriteCss(cssText, sheetBase),
              media,
            });
          }
        } catch {
          // Cross-origin stylesheet without CORS headers: let the client load it
          // through `assetPath`, where the server rewrites nested CSS URLs.
          if (sheet.href) {
            styles.push({
              key: `link:${sheet.href}`,
              kind: 'link',
              content: toAsset(sheet.href),
              media,
            });
          }
        }
      }

      // Capture constructable stylesheets (used by Lit, Angular, Web Components)
      try {
        const docAdopted = (document as unknown as { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? [];
        for (let i = 0; i < docAdopted.length; i++) {
          const asheet = docAdopted[i];
          if (asheet?.cssRules && asheet.cssRules.length > 0) {
            const cssText = Array.from(asheet.cssRules)
              .map((r) => r.cssText)
              .join('\n');
            styles.push({
              key: `adopted:${i}`,
              kind: 'style',
              content: rewriteCss(cssText, baseUrl),
            });
          }
        }
      } catch {
        // Ignore restricted adoptedStyleSheets
      }

      const cloneAndSanitize = (sourceNode: Node, inShadow = false): Node | null => {
        if (sourceNode.nodeType === Node.TEXT_NODE) {
          return document.createTextNode(sourceNode.nodeValue ?? '');
        }
        if (sourceNode.nodeType !== Node.ELEMENT_NODE) {
          return null;
        }

        const srcEl = sourceNode as HTMLElement;
        const tag = srcEl.tagName.toLowerCase();
        if (tag === 'script' || tag === 'noscript') return null;
        if (tag === 'meta' && (srcEl.getAttribute('http-equiv') ?? '').toLowerCase() === 'content-security-policy') {
          return null;
        }
        // Top-level stylesheets inside <body> are already captured in `styles[]`
        if (!inShadow && tag === 'style') return null;
        if (!inShadow && tag === 'link' && (srcEl.getAttribute('rel') ?? '').toLowerCase().includes('stylesheet')) {
          return null;
        }

        const ns = srcEl.namespaceURI;
        const clone =
          !ns || ns === 'http://www.w3.org/1999/xhtml'
            ? document.createElement(tag)
            : document.createElementNS(ns, srcEl.localName || srcEl.tagName);

        for (let i = 0; i < srcEl.attributes.length; i++) {
          const attr = srcEl.attributes[i]!;
          const nameLower = attr.name.toLowerCase();
          if (nameLower.startsWith('on') || nameLower === 'integrity' || nameLower === 'nonce') continue;
          try {
            clone.setAttribute(attr.name, attr.value);
          } catch {
            // Skip attributes with invalid XML/HTML names
          }
        }

        if (inShadow && tag === 'style') {
          clone.textContent = rewriteCss(srcEl.textContent ?? '', baseUrl);
          return clone;
        }
        if (inShadow && tag === 'link' && (srcEl.getAttribute('rel') ?? '').toLowerCase().includes('stylesheet')) {
          const href = clone.getAttribute('href');
          if (href) clone.setAttribute('href', toAsset(href));
          return clone;
        }

        // Preserve live form control properties (DOM attributes do not track user edits)
        if (tag === 'input') {
          const inp = srcEl as HTMLInputElement;
          if (inp.type === 'checkbox' || inp.type === 'radio') {
            if (inp.checked) clone.setAttribute('checked', 'checked');
            else clone.removeAttribute('checked');
          } else {
            clone.setAttribute('value', inp.value ?? '');
          }
        } else if (tag === 'textarea') {
          clone.textContent = (srcEl as HTMLTextAreaElement).value ?? '';
        } else if (tag === 'select') {
          clone.setAttribute('data-bib-selected', (srcEl as HTMLSelectElement).value ?? '');
        }

        // Rewrite asset references and neutralize direct host navigation
        if (tag === 'img' || tag === 'source' || tag === 'video' || tag === 'audio') {
          const src = clone.getAttribute('src');
          if (src) clone.setAttribute('src', toAsset(src));
          const srcset = clone.getAttribute('srcset');
          if (srcset) {
            const rewrittenSrcset = srcset
              .split(',')
              .map((part) => {
                const p = part.trim().split(/\s+/);
                if (p[0]) p[0] = toAsset(p[0]);
                return p.join(' ');
              })
              .join(', ');
            clone.setAttribute('srcset', rewrittenSrcset);
          }
        } else if (tag === 'a') {
          const href = clone.getAttribute('href');
          if (href) {
            clone.setAttribute('data-bib-href', href);
            clone.setAttribute('href', 'javascript:void(0)');
          }
          const targetAttr = clone.getAttribute('target');
          if (targetAttr) {
            clone.setAttribute('data-bib-target', targetAttr);
            clone.removeAttribute('target');
          }
        } else if (tag === 'form') {
          clone.removeAttribute('action');
          const targetAttr = clone.getAttribute('target');
          if (targetAttr) {
            clone.setAttribute('data-bib-target', targetAttr);
            clone.removeAttribute('target');
          }
        } else if (tag === 'iframe') {
          const marker = clone.getAttribute('data-bib-child-frame');
          clone.removeAttribute('src');
          clone.removeAttribute('loading');
          clone.removeAttribute('csp');
          clone.removeAttribute('credentialless');
          clone.removeAttribute('referrerpolicy');
          // Normalize sandbox so mirrored srcdoc iframes can run our lightweight nestedBridge
          // and resolve relative `/__bib_asset__` URLs (all untrusted site scripts are stripped).
          clone.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
          if (marker && childMap[marker]) {
            clone.setAttribute('data-bib-frame-key', childMap[marker]!.frameKey);
            clone.setAttribute('srcdoc', childMap[marker]!.html);
          }
        } else if (tag === 'canvas') {
          if (!clone.hasAttribute('tabindex')) {
            clone.setAttribute('tabindex', '0');
          }
          const c = srcEl as HTMLCanvasElement;
          const cw = c.width || 0;
          const ch = c.height || 0;
          if (cw > 0 && ch > 0) {
            if ((cw >= 200 && ch >= 150) || cw * ch >= 30_000) {
              hasStreamCanvas = true;
              const bibId = srcEl.getAttribute('data-bib-id');
              if (
                bibId &&
                (!primaryStreamCanvas || cw * ch > primaryStreamCanvas.width * primaryStreamCanvas.height)
              ) {
                primaryStreamCanvas = { frameKey: fKey, bibId, width: cw, height: ch };
              }
            }
            try {
              const maxW = 1600;
              const maxH = 1000;
              let source: HTMLCanvasElement = c;
              if (cw > maxW || ch > maxH) {
                const scale = Math.min(maxW / cw, maxH / ch);
                const tmp = document.createElement('canvas');
                tmp.width = Math.max(1, Math.round(cw * scale));
                tmp.height = Math.max(1, Math.round(ch * scale));
                const tctx = tmp.getContext('2d');
                if (tctx) {
                  tctx.drawImage(c, 0, 0, tmp.width, tmp.height);
                  source = tmp;
                }
              }
              let dataUrl = source.toDataURL('image/webp', canvasQuality);
              if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
                dataUrl = source.toDataURL('image/jpeg', canvasQuality);
              }
              if (dataUrl && dataUrl.length < 750_000) {
                clone.setAttribute('data-bib-canvas-img', dataUrl);
              }
            } catch {
              // OffscreenCanvas or cross-origin tainted canvas: live canvas streamer handles fallback via Playwright screenshot
            }
          }
        }

        const inlineStyle = clone.getAttribute('style');
        if (inlineStyle && inlineStyle.includes('url(')) {
          clone.setAttribute('style', rewriteCss(inlineStyle, baseUrl));
        }

        // Serialize open Shadow DOM into a declarative `<template data-bib-shadow="open">`
        if (srcEl.shadowRoot) {
          const tpl = document.createElement('template');
          tpl.setAttribute('data-bib-shadow', 'open');
          const shadowCssParts: string[] = [];
          try {
            const adopted =
              (srcEl.shadowRoot as unknown as { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? [];
            for (const asheet of adopted) {
              if (asheet.cssRules) {
                shadowCssParts.push(
                  Array.from(asheet.cssRules)
                    .map((r) => r.cssText)
                    .join('\n')
                );
              }
            }
          } catch {
            // Ignore restricted shadow adoptedStyleSheets
          }
          if (shadowCssParts.length > 0) {
            const st = document.createElement('style');
            st.textContent = rewriteCss(shadowCssParts.join('\n'), baseUrl);
            tpl.content.appendChild(st);
          }
          for (let j = 0; j < srcEl.shadowRoot.childNodes.length; j++) {
            const sc = cloneAndSanitize(srcEl.shadowRoot.childNodes[j]!, true);
            if (sc) tpl.content.appendChild(sc);
          }
          clone.appendChild(tpl);
        }

        if (tag !== 'textarea') {
          for (let j = 0; j < srcEl.childNodes.length; j++) {
            const c = cloneAndSanitize(srcEl.childNodes[j]!, inShadow);
            if (c) {
              if (tag === 'select' && c.nodeType === Node.ELEMENT_NODE && (c as Element).tagName.toLowerCase() === 'option') {
                const opt = c as HTMLOptionElement;
                if (opt.value === (srcEl as HTMLSelectElement).value) {
                  opt.setAttribute('selected', 'selected');
                } else {
                  opt.removeAttribute('selected');
                }
              }
              clone.appendChild(c);
            }
          }
        }

        return clone;
      };

      const bodyWrapper = document.createElement('div');
      if (document.body) {
        for (let i = 0; i < document.body.childNodes.length; i++) {
          const cloned = cloneAndSanitize(document.body.childNodes[i]!, false);
          if (cloned) bodyWrapper.appendChild(cloned);
        }
      }

      const htmlClass = document.documentElement.className || '';
      const htmlStyle = document.documentElement.getAttribute('style') || '';
      const bodyClass = document.body?.className || '';
      const bodyStyle = document.body?.getAttribute('style') || '';
      const bodyHtml = bodyWrapper.innerHTML;

      // Full HTML document is only needed for nested child `<iframe>` srcdoc trees
      let fullDocumentHtml = '';
      if (fKey !== 'f0') {
        const headTags = styles
          .map((s) => {
            const mediaAttr = s.media ? ` media="${s.media.replace(/"/g, '&quot;')}"` : '';
            const keyAttr = ` data-bib-sk="${s.key.replace(/"/g, '&quot;')}"`;
            if (s.kind === 'link') {
              return `<link rel="stylesheet" href="${s.content.replace(/"/g, '&quot;')}"${mediaAttr}${keyAttr} />`;
            }
            return `<style${mediaAttr}${keyAttr}>${s.content.replace(/<\/style/gi, '<\\/style')}</style>`;
          })
          .join('\n');

        const safeTitle = (document.title || baseUrl).replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const nestedBridge = `<script>
(function(){
  if (window.__BIB_NESTED_BRIDGE__) return;
  window.__BIB_NESTED_BRIDGE__ = true;
  var FRAME_KEY = ${JSON.stringify(fKey)};
  var pendingInput = null;
  function emit(msg) {
    try { window.top.postMessage({ __bib_dom_ev: true, frameKey: FRAME_KEY, payload: msg }, '*'); } catch(e) {}
  }
  function flushInput() {
    if (!pendingInput) return;
    clearTimeout(pendingInput.t);
    var p = pendingInput;
    pendingInput = null;
    emit({ type: 'input', bibId: p.bibId, value: p.value });
  }
  function findHit(e) {
    var path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target];
    for (var i = 0; i < path.length; i++) {
      var n = path[i];
      if (n && n.nodeType === 1 && n.getAttribute) {
        var id = n.getAttribute('data-bib-id');
        if (id) return { bibId: id, el: n };
      }
    }
    return { bibId: null, el: e.target };
  }
  function hydrate(root) {
    var tpls = (root || document).querySelectorAll('template[data-bib-shadow="open"]');
    for (var i = 0; i < tpls.length; i++) {
      var tpl = tpls[i], host = tpl.parentElement;
      if (!host) continue;
      try {
        var sr = host.shadowRoot || host.attachShadow({ mode: 'open' });
        sr.innerHTML = '';
        sr.appendChild(tpl.content.cloneNode(true));
        tpl.remove();
        hydrate(sr);
      } catch(e) {}
      var canvases = (root || document).querySelectorAll('canvas[data-bib-canvas-img]');
      for (var cIdx = 0; cIdx < canvases.length; cIdx++) {
        (function(cv) {
          var src = cv.getAttribute('data-bib-canvas-img');
          if (!src || cv.getAttribute('data-bib-canvas-drawn') === src) return;
          cv.setAttribute('data-bib-canvas-drawn', src);
          var im = new Image();
          im.onload = function() {
            var cx = cv.getContext('2d');
            if (cx) cx.drawImage(im, 0, 0, cv.width, cv.height);
          };
          im.src = src;
        })(canvases[cIdx]);
      }
    }
  }
  function isCanvas(el) { return Boolean(el && el.tagName && el.tagName.toLowerCase() === 'canvas'); }
  function relCoords(el, cx, cy) {
    var r = el.getBoundingClientRect();
    return {
      relX: r.width > 0 ? Math.max(0, Math.min(1, (cx - r.left) / r.width)) : 0,
      relY: r.height > 0 ? Math.max(0, Math.min(1, (cy - r.top) / r.height)) : 0
    };
  }
  var lastMove = 0, downCanvas = null;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function(){ hydrate(document); });
  else hydrate(document);
  document.addEventListener('mousedown', function(e) {
    var hit = findHit(e);
    if (!isCanvas(hit.el)) return;
    e.preventDefault();
    try { hit.el.focus(); } catch(err) {}
    downCanvas = hit;
    var rc = relCoords(hit.el, e.clientX, e.clientY);
    emit({ type: 'pointer', action: 'down', button: e.button, bibId: hit.bibId, relX: rc.relX, relY: rc.relY, x: e.clientX, y: e.clientY });
  }, true);
  document.addEventListener('mouseup', function(e) {
    var hit = findHit(e);
    var target = isCanvas(hit.el) ? hit : downCanvas;
    if (!target || !isCanvas(target.el)) return;
    downCanvas = null;
    var rc = relCoords(target.el, e.clientX, e.clientY);
    emit({ type: 'pointer', action: 'up', button: e.button, bibId: target.bibId, relX: rc.relX, relY: rc.relY, x: e.clientX, y: e.clientY });
  }, true);
  document.addEventListener('mousemove', function(e) {
    var hit = findHit(e);
    var target = isCanvas(hit.el) ? hit : downCanvas;
    if (!target || !isCanvas(target.el)) return;
    var now = Date.now();
    if (now - lastMove < 45) return;
    lastMove = now;
    var rc = relCoords(target.el, e.clientX, e.clientY);
    emit({ type: 'pointer', action: 'move', bibId: target.bibId, relX: rc.relX, relY: rc.relY, x: e.clientX, y: e.clientY });
  }, true);
  document.addEventListener('contextmenu', function(e) {
    var hit = findHit(e);
    if (!isCanvas(hit.el)) return;
    e.preventDefault();
  }, true);
  document.addEventListener('wheel', function(e) {
    var hit = findHit(e);
    if (!isCanvas(hit.el)) return;
    e.preventDefault();
    var rc = relCoords(hit.el, e.clientX, e.clientY);
    emit({ type: 'wheel', bibId: hit.bibId, relX: rc.relX, relY: rc.relY, deltaX: e.deltaX, deltaY: e.deltaY });
  }, { capture: true, passive: false });
  document.addEventListener('click', function(e) {
    flushInput();
    var hit = findHit(e);
    if (isCanvas(hit.el)) { e.preventDefault(); return; }
    var tag = hit.el && hit.el.tagName ? hit.el.tagName.toLowerCase() : '';
    if (tag !== 'input' && tag !== 'textarea' && tag !== 'select' && tag !== 'option' && tag !== 'label') e.preventDefault();
    emit({ type: 'click', bibId: hit.bibId, x: e.clientX, y: e.clientY });
  }, true);
  document.addEventListener('input', function(e) {
    var hit = findHit(e);
    if (!hit.bibId || !hit.el) return;
    var val = hit.el.isContentEditable ? (hit.el.textContent || '') : hit.el.value;
    if (typeof val !== 'string') return;
    if (pendingInput) clearTimeout(pendingInput.t);
    pendingInput = { bibId: hit.bibId, value: val, t: setTimeout(function(){ var p = pendingInput; pendingInput = null; if (p) emit({ type: 'input', bibId: p.bibId, value: p.value }); }, 40) };
  }, true);
  document.addEventListener('change', function(e) {
    flushInput();
    var hit = findHit(e);
    if (!hit.bibId || !hit.el) return;
    emit({ type: 'change', bibId: hit.bibId, tag: (hit.el.tagName || '').toLowerCase(), value: hit.el.value, checked: typeof hit.el.checked === 'boolean' ? hit.el.checked : undefined });
  }, true);
  document.addEventListener('keydown', function(e) {
    var hit = findHit(e);
    var activeCanvas = isCanvas(document.activeElement) || isCanvas(hit.el);
    if (activeCanvas) {
      e.preventDefault();
      var cid = (document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-bib-id')) || hit.bibId;
      emit({ type: 'keydown', bibId: cid, key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, isCanvas: true });
      return;
    }
    if (e.key === 'Enter' || e.key === 'Escape' || e.key === 'Tab' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      flushInput();
      if (e.key === 'Enter') e.preventDefault();
      emit({ type: 'keydown', bibId: hit.bibId, key: e.key, code: e.code, value: hit.el && 'value' in hit.el ? hit.el.value : undefined });
    }
  }, true);
  document.addEventListener('keyup', function(e) {
    var hit = findHit(e);
    if (isCanvas(document.activeElement) || isCanvas(hit.el)) {
      e.preventDefault();
      var cid = (document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-bib-id')) || hit.bibId;
      emit({ type: 'keyup', bibId: cid, key: e.key, code: e.code, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey });
    }
  }, true);
  document.addEventListener('submit', function(e) { e.preventDefault(); }, true);
})();
</script>`;

        fullDocumentHtml = `<!doctype html>
<html data-bib-nested="1" data-bib-url="${baseUrl.replace(/"/g, '&quot;')}" class="${htmlClass.replace(/"/g, '&quot;')}" style="${htmlStyle.replace(/"/g, '&quot;')}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  ${headTags}
</head>
<body class="${bodyClass.replace(/"/g, '&quot;')}" style="${bodyStyle.replace(/"/g, '&quot;')}">
  ${bodyHtml}
  ${nestedBridge}
</body>
</html>`;
      }

      return {
        title: document.title || baseUrl,
        url: baseUrl,
        readyState: document.readyState || 'complete',
        htmlClass,
        htmlStyle,
        bodyClass,
        bodyStyle,
        styles,
        bodyHtml,
        fullDocumentHtml,
        nodeCount,
        hasStreamCanvas,
        primaryStreamCanvas,
      };
    },
    { frameKey, sid: config.sessionId, assetPath: config.assetPath, childMap: childObj, canvasQuality: quality }
  );

  return {
    ...res,
    hasStreamCanvas: res.hasStreamCanvas || childHasStreamCanvas,
    primaryStreamCanvas: res.primaryStreamCanvas ?? childPrimaryStreamCanvas,
  };
}
