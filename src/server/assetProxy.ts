import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { BrowserContext } from 'playwright-core';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Rewrites `url(...)` and `@import "..."` references inside a CSS document so
 * fonts, background images, and imported stylesheets route through the
 * authenticated `assetPath` endpoint with the active session ID attached.
 */
export function rewriteCssUrls(
  css: string,
  baseUrl: string,
  assetPath: string,
  sessionId: string
): string {
  const sidParam = sessionId ? `sid=${encodeURIComponent(sessionId)}&` : '';

  const rewrittenUrls = css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (match, quote, rawUrl) => {
    const trimmed = String(rawUrl).trim();
    if (
      !trimmed ||
      trimmed.startsWith('data:') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith(assetPath)
    ) {
      return match;
    }
    try {
      const abs = new URL(trimmed, baseUrl).href;
      return `url(${quote}${assetPath}?${sidParam}url=${encodeURIComponent(abs)}${quote})`;
    } catch {
      return match;
    }
  });

  return rewrittenUrls.replace(/@import\s+(['"])([^'"]+)\1/gi, (match, quote, rawUrl) => {
    const trimmed = String(rawUrl).trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith(assetPath)) {
      return match;
    }
    try {
      const abs = new URL(trimmed, baseUrl).href;
      return `@import ${quote}${assetPath}?${sidParam}url=${encodeURIComponent(abs)}${quote}`;
    } catch {
      return match;
    }
  });
}

export interface AssetSessionLookup {
  context: BrowserContext;
  lastUrl: string;
  destroyed: boolean;
}

export interface AssetProxyConfig {
  assetPath: string;
  userAgent: string;
  validateUrl?: (url: string, sessionId: string) => boolean | Promise<boolean>;
  getSession: (sessionId: string) => AssetSessionLookup | undefined;
}

/**
 * Streams images, fonts, SVGs, stylesheets, and media referenced by a mirrored
 * DOM document directly to the client browser.
 *
 * When a `sid` query parameter matches a live session, the proxy attaches that
 * session's real cookies and `Referer` header so private assets behind SSO or
 * corporate portals render seamlessly without exposing session cookies to the
 * host page's cookie jar.
 */
export async function handleAssetRequest(
  req: IncomingMessage,
  res: ServerResponse,
  config: AssetProxyConfig
): Promise<boolean> {
  if (!req.url) return false;
  const pathname = req.url.split('?')[0];
  if (pathname !== config.assetPath) return false;

  const parsed = new URL(req.url, 'http://localhost');
  const target = parsed.searchParams.get('url');
  const sid = parsed.searchParams.get('sid') ?? '';

  if (!target || (!target.startsWith('http://') && !target.startsWith('https://'))) {
    res.statusCode = 400;
    res.end('Invalid asset URL');
    return true;
  }

  if (config.validateUrl) {
    const allowed = await Promise.resolve(config.validateUrl(target, sid)).catch(() => false);
    if (!allowed) {
      res.statusCode = 403;
      res.end('Asset URL blocked by server policy');
      return true;
    }
  }

  try {
    const headers: Record<string, string> = {
      'user-agent': config.userAgent,
      accept: typeof req.headers['accept'] === 'string' ? req.headers['accept'] : '*/*',
    };

    if (typeof req.headers['range'] === 'string') {
      headers['range'] = req.headers['range'];
    }

    let hasSessionCookies = false;
    const session = sid ? config.getSession(sid) : undefined;
    if (session && !session.destroyed) {
      try {
        const cookies = await session.context.cookies(target);
        if (cookies.length > 0) {
          headers['cookie'] = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
          hasSessionCookies = true;
        }
        if (session.lastUrl && session.lastUrl.startsWith('http')) {
          headers['referer'] = session.lastUrl;
        }
      } catch {
        // Context may be closing concurrently; proceed without session cookies
      }
    }

    const upstream = await fetch(target, { headers, redirect: 'follow' });

    res.statusCode = upstream.status;
    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    res.setHeader('Content-Type', contentType);

    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    const acceptRanges = upstream.headers.get('accept-ranges');
    if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

    res.setHeader('Access-Control-Allow-Origin', '*');
    // Never publicly cache responses fetched with private user session cookies
    res.setHeader('Cache-Control', hasSessionCookies ? 'private, max-age=60' : 'public, max-age=300');

    if (!upstream.body) {
      res.end();
      return true;
    }

    if (contentType.toLowerCase().includes('text/css')) {
      const cssText = await upstream.text();
      res.end(rewriteCssUrls(cssText, target, config.assetPath, sid));
      return true;
    }

    const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    nodeStream.pipe(res);
    return true;
  } catch {
    res.statusCode = 502;
    res.end();
    return true;
  }
}
