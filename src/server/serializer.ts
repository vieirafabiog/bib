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
  scrollTop: number;
  scrollLeft: number;
}

export interface SerializeFrameConfig {
  sessionId: string;
  assetPath: string;
  assetToken?: string;
  allowMirrorScripts?: boolean;
  maxIframeDepth?: number;
  canvasQuality?: number;
}

const isSafeFrameKey = (key: string): boolean => /^[a-zA-Z0-9_-]{1,64}$/.test(key);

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
        const stableId = await elHandle.evaluate((el) => {
          const domEl = el as Element;
          const existing = domEl.getAttribute('data-bib-frame-id');
          if (existing && /^\d+$/.test(existing)) return existing;
          const ownerWin = (domEl.ownerDocument?.defaultView || window) as unknown as { __bibNextFrameId?: number };
          if (typeof ownerWin.__bibNextFrameId !== 'number') ownerWin.__bibNextFrameId = 1;
          const next = String(ownerWin.__bibNextFrameId++);
          domEl.setAttribute('data-bib-frame-id', next);
          return next;
        });
        const childKey = `${frameKey}_f${stableId}`;
        if (!isSafeFrameKey(childKey)) continue;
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
    ({ frameKey: fKey, sid, assetPath, assetToken, allowMirrorScripts, childMap, canvasQuality }) => {
      const baseUrl = window.location.href;
      const sidParam = sid ? `sid=${encodeURIComponent(sid)}&` : '';
      const tokParam = assetToken ? `tok=${encodeURIComponent(assetToken)}&` : '';
      const assetQueryPrefix = `${assetPath}?${sidParam}${tokParam}url=`;

      const escapeHtmlAttr = (s: string): string =>
        s
          .replace(/&/g, '&amp;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;');
      const escapeHtmlText = (s: string): string =>
        s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

      const isUnsafeUri = (raw: string): boolean => {
        const cleaned = raw.replace(/[\x00-\x20]+/g, '');
        return /^(?:(?:javascript|vbscript):|data:(?:text\/html|application\/xhtml\+xml)(?:[:;,]|$))/i.test(cleaned);
      };

      const BLOCKED_TAGS = new Set(['script', 'noscript', 'object', 'embed', 'applet', 'base']);
      const URI_ATTRS = new Set(['href', 'xlink:href', 'src', 'poster', 'data', 'action', 'background']);

      const toAsset = (raw: string | null): string => {
        if (!raw) return '';
        const t = raw.trim();
        if (!t || isUnsafeUri(t)) return '';
        const cleaned = t.replace(/[\x00-\x20]+/g, '').toLowerCase();
        if (
          cleaned.startsWith('data:') ||
          cleaned.startsWith('blob:') ||
          cleaned.startsWith('#') ||
          t.startsWith(assetPath)
        ) {
          return raw;
        }
        try {
          const abs = new URL(t, baseUrl).href;
          return `${assetQueryPrefix}${encodeURIComponent(abs)}`;
        } catch {
          return raw;
        }
      };

      const toAssetPreservingFragment = (raw: string): string => {
        const t = raw.trim();
        if (!t) return '';
        const cleaned = t.replace(/[\x00-\x20]+/g, '').toLowerCase();
        if (cleaned.startsWith('#') || cleaned.startsWith('data:') || cleaned.startsWith('blob:')) {
          return isUnsafeUri(t) ? '' : raw;
        }
        if (isUnsafeUri(t)) return '';
        const hashIdx = t.indexOf('#');
        if (hashIdx > 0) {
          const basePart = t.slice(0, hashIdx);
          const frag = t.slice(hashIdx);
          const rewritten = toAsset(basePart);
          return rewritten ? `${rewritten}${frag}` : '';
        }
        return toAsset(t);
      };

      const shouldIgnoreCssUrl = (rawUrl: string): boolean => {
        const t = rawUrl.trim();
        if (!t) return true;
        const cleaned = t.replace(/[\x00-\x20]+/g, '').toLowerCase();
        return (
          cleaned.startsWith('data:') ||
          cleaned.startsWith('blob:') ||
          cleaned.startsWith('javascript:') ||
          cleaned.startsWith('vbscript:') ||
          cleaned.startsWith('#') ||
          t.startsWith(assetPath)
        );
      };

      const rewriteSingleCssUrl = (rawUrl: string, cssBase: string): string | null => {
        const t = rawUrl.trim();
        if (shouldIgnoreCssUrl(t)) return null;
        try {
          const abs = new URL(t, cssBase).href;
          return `${assetQueryPrefix}${encodeURIComponent(abs)}`;
        } catch {
          return null;
        }
      };

      const rewriteImageSets = (input: string, cssBase: string): string => {
        const re = /(?:-webkit-)?image-set\(/gi;
        let out = '';
        let lastIdx = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(input)) !== null) {
          const start = m.index;
          const prev = start > 0 ? input[start - 1]! : '';
          if (prev && /[a-zA-Z0-9_-]/.test(prev)) {
            continue;
          }
          const openEnd = start + m[0].length;
          let depth = 1;
          let pos = openEnd;
          let inQuote: string | null = null;
          while (pos < input.length && depth > 0) {
            const ch = input[pos]!;
            if (inQuote) {
              if (ch === '\\') {
                pos += 2;
                continue;
              }
              if (ch === inQuote) inQuote = null;
            } else {
              if (ch === '"' || ch === "'") inQuote = ch;
              else if (ch === '(') depth++;
              else if (ch === ')') depth--;
            }
            pos++;
          }
          if (depth !== 0) break;
          const body = input.slice(openEnd, pos - 1);
          // Rewrite standalone quoted URLs inside image-set() while leaving url(...) and type(...) untouched.
          let rewrittenBody = '';
          let bPos = 0;
          while (bPos < body.length) {
            const bPrev = bPos > 0 ? body[bPos - 1]! : '';
            const fnMatch =
              !bPrev || !/[a-zA-Z0-9_-]/.test(bPrev) ? /^(?:url|type)\(/i.exec(body.slice(bPos)) : null;
            if (fnMatch) {
              let fDepth = 1;
              let fPos = bPos + fnMatch[0].length;
              let fQuote: string | null = null;
              while (fPos < body.length && fDepth > 0) {
                const ch = body[fPos]!;
                if (fQuote) {
                  if (ch === '\\') {
                    fPos += 2;
                    continue;
                  }
                  if (ch === fQuote) fQuote = null;
                } else {
                  if (ch === '"' || ch === "'") fQuote = ch;
                  else if (ch === '(') fDepth++;
                  else if (ch === ')') fDepth--;
                }
                fPos++;
              }
              rewrittenBody += body.slice(bPos, fPos);
              bPos = fPos;
              continue;
            }
            const ch = body[bPos]!;
            if (ch === '"' || ch === "'") {
              const q = ch;
              let endQ = bPos + 1;
              while (endQ < body.length) {
                const qc = body[endQ]!;
                if (qc === '\\') {
                  endQ += 2;
                  continue;
                }
                if (qc === q) break;
                endQ++;
              }
              if (endQ < body.length) {
                const rawUrl = body.slice(bPos + 1, endQ);
                const rewritten = rewriteSingleCssUrl(rawUrl, cssBase);
                rewrittenBody += rewritten ? `${q}${rewritten}${q}` : body.slice(bPos, endQ + 1);
                bPos = endQ + 1;
                continue;
              }
            }
            rewrittenBody += ch;
            bPos++;
          }
          out += input.slice(lastIdx, openEnd) + rewrittenBody + ')';
          lastIdx = pos;
          re.lastIndex = pos;
        }
        return out + input.slice(lastIdx);
      };

      const rewriteCss = (css: string, cssBase: string): string => {
        const withUrls = css.replace(
          /url\(\s*(?:'([^']+)'|"([^"]+)"|([^)'"]+))\s*\)/gi,
          (match, sq: string | undefined, dq: string | undefined, uq: string | undefined) => {
            const rawUrl = sq ?? dq ?? uq ?? '';
            const quote = sq !== undefined ? "'" : dq !== undefined ? '"' : '';
            const rewritten = rewriteSingleCssUrl(rawUrl, cssBase);
            return rewritten ? `url(${quote}${rewritten}${quote})` : match;
          }
        );
        const withImports = withUrls.replace(
          /@import\s+(['"])([^'"]+)\1/gi,
          (match, quote: string, rawUrl: string) => {
            const rewritten = rewriteSingleCssUrl(rawUrl, cssBase);
            return rewritten ? `@import ${quote}${rewritten}${quote}` : match;
          }
        );
        return rewriteImageSets(withImports, cssBase);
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
        if (BLOCKED_TAGS.has(tag)) return null;
        if (tag === 'meta') {
          const httpEquiv = (srcEl.getAttribute('http-equiv') ?? '').trim().toLowerCase();
          if (httpEquiv === 'content-security-policy' || httpEquiv === 'refresh') {
            return null;
          }
        }
        if (tag === 'animate' || tag === 'set' || tag === 'animatetransform') {
          const attrName = (srcEl.getAttribute('attributeName') ?? '').trim().toLowerCase();
          if (attrName === 'href' || attrName === 'xlink:href' || attrName === 'src' || attrName.startsWith('on')) {
            return null;
          }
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
          if (
            nameLower.startsWith('on') ||
            nameLower === 'integrity' ||
            nameLower === 'nonce' ||
            nameLower === 'formaction' ||
            nameLower === 'srcdoc'
          ) {
            continue;
          }
          if (URI_ATTRS.has(nameLower) && isUnsafeUri(attr.value)) {
            continue;
          }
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
          if (href) {
            const nextHref = toAsset(href);
            if (nextHref) clone.setAttribute('href', nextHref);
            else clone.removeAttribute('href');
          }
          return clone;
        }

        // Preserve live form control properties (DOM attributes do not track user edits)
        if (tag === 'input') {
          const inp = srcEl as HTMLInputElement;
          const inputType = (inp.type || '').toLowerCase();
          if (inputType === 'file') {
            clone.setAttribute('data-bib-file-input', '1');
            clone.removeAttribute('value');
          } else if (inputType === 'checkbox' || inputType === 'radio') {
            if (inp.checked) clone.setAttribute('checked', 'checked');
            else clone.removeAttribute('checked');
          } else {
            clone.setAttribute('value', inp.value ?? '');
          }
        } else if (tag === 'textarea') {
          clone.textContent = (srcEl as HTMLTextAreaElement).value ?? '';
        } else if (tag === 'select') {
          const sel = srcEl as HTMLSelectElement;
          if (sel.multiple) {
            clone.setAttribute('data-bib-multiple', '1');
            clone.setAttribute(
              'data-bib-selected',
              JSON.stringify(Array.from(sel.selectedOptions).map((o) => o.value))
            );
          } else {
            clone.setAttribute('data-bib-selected', sel.value ?? '');
          }
        } else if (tag === 'option') {
          const srcOpt = srcEl as HTMLOptionElement;
          if (srcOpt.selected) clone.setAttribute('selected', 'selected');
          else clone.removeAttribute('selected');
        }

        // Rewrite asset references and neutralize direct host navigation
        if (tag === 'img' || tag === 'source' || tag === 'video' || tag === 'audio') {
          const src = clone.getAttribute('src');
          if (src) {
            const nextSrc = toAsset(src);
            if (nextSrc) clone.setAttribute('src', nextSrc);
            else clone.removeAttribute('src');
          }
          if (tag === 'video') {
            const poster = clone.getAttribute('poster');
            if (poster) {
              const nextPoster = toAsset(poster);
              if (nextPoster) clone.setAttribute('poster', nextPoster);
              else clone.removeAttribute('poster');
            }
          }
          const srcset = clone.getAttribute('srcset');
          if (srcset) {
            const rewrittenSrcset = srcset
              .split(',')
              .map((part) => part.trim())
              .filter(Boolean)
              .map((part) => {
                const p = part.split(/\s+/);
                if (!p[0] || isUnsafeUri(p[0])) return '';
                const next = toAsset(p[0]);
                if (!next) return '';
                p[0] = next;
                return p.join(' ');
              })
              .filter(Boolean)
              .join(', ');
            if (rewrittenSrcset) clone.setAttribute('srcset', rewrittenSrcset);
            else clone.removeAttribute('srcset');
          }
        } else if (tag === 'image' || tag === 'use') {
          const href = clone.getAttribute('href');
          if (href) {
            const next = toAssetPreservingFragment(href);
            if (next) clone.setAttribute('href', next);
            else clone.removeAttribute('href');
          }
          const xlinkHref = clone.getAttribute('xlink:href');
          if (xlinkHref) {
            const next = toAssetPreservingFragment(xlinkHref);
            if (next) clone.setAttribute('xlink:href', next);
            else clone.removeAttribute('xlink:href');
          }
        } else if (tag === 'a') {
          const rawHref = clone.getAttribute('href') || clone.getAttribute('xlink:href');
          if (rawHref && !isUnsafeUri(rawHref)) {
            clone.setAttribute('data-bib-href', rawHref);
            clone.setAttribute('href', '#');
          } else if (clone.hasAttribute('href')) {
            clone.removeAttribute('href');
          }
          if (clone.hasAttribute('xlink:href')) {
            clone.removeAttribute('xlink:href');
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
          // `allow-scripts` is required by the HTML Living Standard so Chromium renders `<canvas>`
          // as a replaced element with its bitmap instead of collapsing it to 0x0/blank. Script
          // execution remains blocked by default via the `<meta http-equiv="Content-Security-Policy"
          // content="script-src 'none'; object-src 'none'; base-uri 'none';" />` tag in `fullDocumentHtml`
          // unless `allowMirrorScripts: true`.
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

        const bgAttr = clone.getAttribute('background');
        if (bgAttr) {
          const nextBg = toAsset(bgAttr);
          if (nextBg) clone.setAttribute('background', nextBg);
          else clone.removeAttribute('background');
        }

        const inlineStyle = clone.getAttribute('style');
        if (inlineStyle && /url\(|image-set\(/i.test(inlineStyle)) {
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
            if (c) clone.appendChild(c);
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
            const mediaAttr = s.media ? ` media="${escapeHtmlAttr(s.media)}"` : '';
            const keyAttr = ` data-bib-sk="${escapeHtmlAttr(s.key)}"`;
            if (s.kind === 'link') {
              return `<link rel="stylesheet" href="${escapeHtmlAttr(s.content)}"${mediaAttr}${keyAttr} />`;
            }
            return `<style${mediaAttr}${keyAttr}>${s.content.replace(/<\/style/gi, '<\\/style')}</style>`;
          })
          .join('\n');

        const safeTitle = escapeHtmlText(document.title || baseUrl);
        const cspMeta = allowMirrorScripts
          ? ''
          : `\n  <meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none';" />`;

        fullDocumentHtml = `<!doctype html>
<html data-bib-nested="1" data-bib-url="${escapeHtmlAttr(baseUrl)}" class="${escapeHtmlAttr(htmlClass)}" style="${escapeHtmlAttr(htmlStyle)}">
<head>
  <meta charset="utf-8" />${cspMeta}
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  ${headTags}
</head>
<body class="${escapeHtmlAttr(bodyClass)}" style="${escapeHtmlAttr(bodyStyle)}">
  ${bodyHtml}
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
        scrollTop: window.scrollY || 0,
        scrollLeft: window.scrollX || 0,
      };
    },
    {
      frameKey,
      sid: config.sessionId,
      assetPath: config.assetPath,
      assetToken: config.assetToken ?? '',
      allowMirrorScripts: Boolean(config.allowMirrorScripts),
      childMap: childObj,
      canvasQuality: quality,
    }
  );

  return {
    ...res,
    hasStreamCanvas: res.hasStreamCanvas || childHasStreamCanvas,
    primaryStreamCanvas: res.primaryStreamCanvas ?? childPrimaryStreamCanvas,
  };
}
