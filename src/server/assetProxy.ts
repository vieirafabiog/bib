import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable, Transform } from 'node:stream';
import type { BrowserContext } from 'playwright-core';

export const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const MAX_REDIRECTS = 5;
const DEFAULT_ASSET_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ASSET_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_CSS_BYTES = 5 * 1024 * 1024;

function shouldSkipCssUrl(trimmed: string, assetPath: string): boolean {
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(assetPath)) {
    return true;
  }
  const normalizedForScheme = trimmed.replace(/[\s\x00-\x1f]+/g, '');
  return /^(data|blob|javascript|vbscript):/i.test(normalizedForScheme);
}

function rewriteOneCssUrl(
  rawUrl: string,
  cssBase: string,
  assetPath: string,
  prefix: string
): string | null {
  const trimmed = rawUrl.trim();
  if (shouldSkipCssUrl(trimmed, assetPath)) {
    return null;
  }
  try {
    return `${prefix}${encodeURIComponent(new URL(trimmed, cssBase).href)}`;
  } catch {
    return null;
  }
}

function rewriteImageSetCalls(
  css: string,
  baseUrl: string,
  assetPath: string,
  prefix: string
): string {
  const marker = /(?:^|[^a-zA-Z0-9_-])((?:-webkit-)?image-set\s*\()/gi;
  let out = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = marker.exec(css)) !== null) {
    const openParenIdx = match.index + match[0].length - 1;
    let depth = 1;
    let i = openParenIdx + 1;
    let inQuote: '"' | "'" | null = null;

    while (i < css.length && depth > 0) {
      const ch = css[i];
      if (inQuote) {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === inQuote) inQuote = null;
      } else {
        if (ch === '"' || ch === "'") inQuote = ch;
        else if (ch === '(') depth++;
        else if (ch === ')') depth--;
      }
      i++;
    }

    if (depth !== 0) break;

    const bodyStart = openParenIdx + 1;
    const bodyEnd = i - 1;
    const body = css.slice(bodyStart, bodyEnd);
    const rewrittenBody = body.replace(
      /(url\(\s*(?:"[^"]*"|'[^']*'|[^)'"\s]+)\s*\)|type\(\s*(?:"[^"]*"|'[^']*')\s*\))|(['"])([^'"]+)\2/gi,
      (
        seg,
        ignoredCall: string | undefined,
        quote: string | undefined,
        rawUrl: string | undefined
      ) => {
        if (ignoredCall !== undefined) return ignoredCall;
        if (quote === undefined || rawUrl === undefined) return seg;
        const rewritten = rewriteOneCssUrl(rawUrl, baseUrl, assetPath, prefix);
        return rewritten ? `${quote}${rewritten}${quote}` : seg;
      }
    );

    out += css.slice(lastIndex, bodyStart) + rewrittenBody;
    lastIndex = bodyEnd;
    marker.lastIndex = bodyEnd;
  }

  return out + css.slice(lastIndex);
}

/**
 * Rewrites `url(...)`, `@import "..."`, `@import url(...)`, and `image-set(...)`
 * references inside a CSS document so fonts, background images, and imported
 * stylesheets route through the authenticated `assetPath` endpoint with the
 * active session ID (and optional asset token) attached.
 */
export function rewriteCssUrls(
  css: string,
  baseUrl: string,
  assetPath: string,
  sessionId: string,
  assetToken?: string
): string {
  const sidPart = sessionId ? `sid=${encodeURIComponent(sessionId)}&` : '';
  const tokPart = assetToken ? `tok=${encodeURIComponent(assetToken)}&` : '';
  const prefix = `${assetPath}?${sidPart}${tokPart}url=`;

  let rewritten = css.replace(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"\s]+))\s*\)/gi,
    (match, dq: string | undefined, sq: string | undefined, uq: string | undefined) => {
      const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '';
      const rawUrl = dq ?? sq ?? uq ?? '';
      const target = rewriteOneCssUrl(rawUrl, baseUrl, assetPath, prefix);
      return target ? `url(${quote}${target}${quote})` : match;
    }
  );

  rewritten = rewritten.replace(/@import\s+(['"])([^'"]+)\1/gi, (match, quote: string, rawUrl: string) => {
    const target = rewriteOneCssUrl(rawUrl, baseUrl, assetPath, prefix);
    return target ? `@import ${quote}${target}${quote}` : match;
  });

  return rewriteImageSetCalls(rewritten, baseUrl, assetPath, prefix);
}

export interface AssetSessionLookup {
  context: BrowserContext;
  lastUrl: string;
  assetToken: string;
  destroyed: boolean;
}

export interface AssetProxyConfig {
  assetPath: string;
  userAgent: string;
  validateUrl?: (url: string, sessionId: string) => boolean | Promise<boolean>;
  getSession: (sessionId: string) => AssetSessionLookup | undefined;
  allowedOrigins?: string[];
  authorizeAssetRequest?: (req: IncomingMessage) => boolean | Promise<boolean>;
  assetTimeoutMs?: number;
  maxAssetBytes?: number;
  maxCssBytes?: number;
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function applyCorsHeaders(
  req: IncomingMessage,
  res: ServerResponse,
  hasSessionCookies: boolean,
  allowedOrigins?: string[]
): void {
  const origin = typeof req.headers['origin'] === 'string' ? req.headers['origin'] : undefined;
  if (allowedOrigins !== undefined) {
    if (origin && allowedOrigins.includes(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    return;
  }

  if (hasSessionCookies) {
    if (origin) {
      try {
        if (new URL(origin).host === req.headers.host) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
        }
      } catch {
        // Ignore malformed Origin header
      }
    }
    return;
  }

  res.setHeader('Access-Control-Allow-Origin', '*');
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Streams images, fonts, SVGs, stylesheets, and media referenced by a mirrored
 * DOM document directly to the client browser.
 *
 * When a `sid` query parameter matches a live session (and its `tok` matches
 * `session.assetToken`), the proxy attaches cookies scoped to each hop URL and
 * `Referer` header so private assets behind SSO or corporate portals render
 * seamlessly without exposing session cookies to the host page's cookie jar.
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
  const tok = parsed.searchParams.get('tok') ?? '';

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

  if (config.authorizeAssetRequest) {
    const authorized = await Promise.resolve(config.authorizeAssetRequest(req)).catch(() => false);
    if (!authorized) {
      res.statusCode = 401;
      res.end('Unauthorized');
      return true;
    }
  }

  const session = sid ? config.getSession(sid) : undefined;
  if (session && !session.destroyed) {
    if (!tok || !tokensEqual(tok, session.assetToken)) {
      res.statusCode = 403;
      res.end('Invalid asset token');
      return true;
    }
  }

  const timeoutMs = config.assetTimeoutMs ?? DEFAULT_ASSET_TIMEOUT_MS;
  const maxAssetBytes = config.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES;
  const maxCssBytes = config.maxCssBytes ?? DEFAULT_MAX_CSS_BYTES;

  try {
    let currentUrl = target;
    let hasSessionCookies = false;
    let upstream: Response;

    for (let redirects = 0; ; redirects++) {
      const headers: Record<string, string> = {
        'user-agent': config.userAgent,
        accept: typeof req.headers['accept'] === 'string' ? req.headers['accept'] : '*/*',
      };

      for (const name of ['range', 'if-none-match', 'if-modified-since'] as const) {
        const value = req.headers[name];
        if (typeof value === 'string') {
          headers[name] = value;
        }
      }

      if (session && !session.destroyed) {
        try {
          const cookies = await session.context.cookies(currentUrl);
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

      const response = await fetch(currentUrl, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });

      const location = response.headers.get('location');
      if (isRedirectStatus(response.status) && location) {
        await response.body?.cancel().catch(() => {});
        if (redirects >= MAX_REDIRECTS) {
          res.statusCode = 502;
          res.end('Too many redirects');
          return true;
        }

        let nextUrl: string;
        try {
          nextUrl = new URL(location, currentUrl).href;
        } catch {
          res.statusCode = 403;
          res.end('Invalid asset redirect URL');
          return true;
        }

        if (!nextUrl.startsWith('http://') && !nextUrl.startsWith('https://')) {
          res.statusCode = 403;
          res.end('Asset redirect blocked by server policy');
          return true;
        }

        if (config.validateUrl) {
          const allowedRedirect = await Promise.resolve(config.validateUrl(nextUrl, sid)).catch(
            () => false
          );
          if (!allowedRedirect) {
            res.statusCode = 403;
            res.end('Asset redirect blocked by server policy');
            return true;
          }
        }

        currentUrl = nextUrl;
        continue;
      }

      upstream = response;
      break;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const isCss = contentType.toLowerCase().includes('text/css');
    const sizeLimit = isCss ? maxCssBytes : maxAssetBytes;

    const contentLengthHeader = upstream.headers.get('content-length');
    if (contentLengthHeader !== null) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(contentLength) && contentLength > sizeLimit) {
        await upstream.body?.cancel().catch(() => {});
        res.statusCode = 413;
        res.end('Asset too large');
        return true;
      }
    }

    const writeHeaders = (): void => {
      res.statusCode = upstream.status;
      res.setHeader('Content-Type', contentType);

      const contentRange = upstream.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);

      const acceptRanges = upstream.headers.get('accept-ranges');
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);

      const etag = upstream.headers.get('etag');
      if (etag) res.setHeader('ETag', etag);

      const lastModified = upstream.headers.get('last-modified');
      if (lastModified) res.setHeader('Last-Modified', lastModified);

      res.setHeader('X-Content-Type-Options', 'nosniff');
      applyCorsHeaders(req, res, hasSessionCookies, config.allowedOrigins);
      // Never publicly cache responses fetched with private user session cookies
      res.setHeader(
        'Cache-Control',
        hasSessionCookies ? 'private, max-age=60' : 'public, max-age=300'
      );
    };

    if (upstream.status === 304 || !upstream.body) {
      await upstream.body?.cancel().catch(() => {});
      writeHeaders();
      res.end();
      return true;
    }

    if (isCss) {
      const reader = upstream.body.getReader();
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > maxCssBytes) {
            await reader.cancel().catch(() => {});
            res.statusCode = 413;
            res.end('Asset too large');
            return true;
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }

      const cssText = Buffer.concat(chunks, totalBytes).toString('utf8');
      writeHeaders();
      res.end(rewriteCssUrls(cssText, currentUrl, config.assetPath, sid, tok || undefined));
      return true;
    }

    writeHeaders();
    const nodeStream = Readable.fromWeb(upstream.body as Parameters<typeof Readable.fromWeb>[0]);
    let bytesSent = 0;
    const limiter = new Transform({
      transform(chunk: Buffer | Uint8Array | string, encoding, callback) {
        bytesSent +=
          typeof chunk === 'string' ? Buffer.byteLength(chunk, encoding) : chunk.byteLength;
        if (bytesSent > maxAssetBytes) {
          callback(new Error('Asset exceeds maximum allowed size'));
          return;
        }
        callback(null, chunk);
      },
    });

    nodeStream.on('error', () => {
      limiter.destroy();
      if (!res.writableEnded) res.destroy();
    });
    limiter.on('error', () => {
      nodeStream.destroy();
      if (!res.writableEnded) res.destroy();
    });
    res.on('close', () => {
      if (!res.writableEnded) {
        nodeStream.destroy();
        limiter.destroy();
      }
    });
    nodeStream.pipe(limiter).pipe(res);
    return true;
  } catch {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.end();
    } else if (!res.writableEnded) {
      res.destroy();
    }
    return true;
  }
}

