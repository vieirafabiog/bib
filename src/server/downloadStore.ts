import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Readable } from 'node:stream';
import type { Download } from 'playwright-core';

export interface DownloadStoreOptions {
  /** HTTP route path used to serve registered downloads (e.g. `'/__bib_download__'`). */
  downloadPath: string;
  /** Time-to-live (in ms) before registered downloads expire and are deleted. Defaults to `300_000` (5 min). */
  ttlMs?: number;
  /** Maximum number of concurrent entries kept in the store before evicting the oldest. Defaults to `50`. */
  maxEntries?: number;
}

export interface DownloadRequestOptions {
  /** Optional allowlist of CORS origins allowed to read download responses. */
  allowedOrigins?: string[];
  /** Optional authorization hook invoked before serving a download request. */
  authorizeAssetRequest?: (req: IncomingMessage) => boolean | Promise<boolean>;
}

interface DownloadEntry {
  sessionId: string;
  assetToken: string;
  download: Download;
  filename: string;
  createdAt: number;
}

function tokensEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sanitizeFilename(raw: string): string {
  const cleaned = raw.replace(/[\r\n"'\\/\x00-\x1f\x7f]/g, '').trim();
  return cleaned || 'download';
}

function applyDownloadCors(
  req: IncomingMessage,
  res: ServerResponse,
  allowedOrigins?: string[]
): void {
  if (!allowedOrigins || allowedOrigins.length === 0) return;
  const origin = typeof req.headers['origin'] === 'string' ? req.headers['origin'] : undefined;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
}

/**
 * Tracks Playwright `Download` handles with per-session token gating, TTL
 * expiry, bounded eviction, and safe streaming HTTP delivery.
 */
export class DownloadStore {
  private readonly downloadPath: string;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly entries = new Map<string, DownloadEntry>();
  private readonly cleanupTimer: ReturnType<typeof setInterval>;

  constructor(options: DownloadStoreOptions) {
    this.downloadPath = options.downloadPath;
    this.ttlMs = options.ttlMs ?? 300_000;
    this.maxEntries = options.maxEntries ?? 50;

    const cleanupIntervalMs = Math.max(10_000, Math.min(60_000, Math.floor(this.ttlMs / 2)));
    this.cleanupTimer = setInterval(() => {
      this.pruneExpired();
    }, cleanupIntervalMs);
    this.cleanupTimer.unref();
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, entry] of this.entries) {
      if (now - entry.createdAt > this.ttlMs) {
        this.entries.delete(id);
        void entry.download.delete().catch(() => {});
      }
    }
  }

  register(
    sessionId: string,
    assetToken: string,
    download: Download
  ): { downloadId: string; filename: string; downloadUrl: string } {
    while (this.entries.size >= this.maxEntries && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (oldest) {
        void oldest.download.delete().catch(() => {});
      }
    }

    const downloadId = crypto.randomBytes(16).toString('hex');
    const filename = sanitizeFilename(download.suggestedFilename() || 'download');
    const downloadUrl = `${this.downloadPath}?id=${downloadId}&tok=${encodeURIComponent(assetToken)}`;

    this.entries.set(downloadId, {
      sessionId,
      assetToken,
      download,
      filename,
      createdAt: Date.now(),
    });

    return { downloadId, filename, downloadUrl };
  }

  cleanupSession(sessionId: string): void {
    for (const [id, entry] of this.entries) {
      if (entry.sessionId === sessionId) {
        this.entries.delete(id);
        void entry.download.delete().catch(() => {});
      }
    }
  }

  close(): void {
    clearInterval(this.cleanupTimer);
    for (const entry of this.entries.values()) {
      void entry.download.delete().catch(() => {});
    }
    this.entries.clear();
  }

  async handleRequest(
    req: IncomingMessage,
    res: ServerResponse,
    options: DownloadRequestOptions = {}
  ): Promise<boolean> {
    if (!req.url) return false;
    const pathname = req.url.split('?')[0];
    if (pathname !== this.downloadPath) return false;

    if (options.authorizeAssetRequest) {
      const authorized = await Promise.resolve(options.authorizeAssetRequest(req)).catch(() => false);
      if (!authorized) {
        res.statusCode = 401;
        res.end('Unauthorized');
        return true;
      }
    }

    const parsed = new URL(req.url, 'http://localhost');
    const id = parsed.searchParams.get('id') ?? '';
    const tok = parsed.searchParams.get('tok') ?? '';

    const entry = id ? this.entries.get(id) : undefined;
    if (!entry || Date.now() - entry.createdAt > this.ttlMs) {
      if (entry) {
        this.entries.delete(id);
        void entry.download.delete().catch(() => {});
      }
      res.statusCode = 404;
      res.end('Download not found or expired');
      return true;
    }

    if (!tok || !tokensEqual(tok, entry.assetToken)) {
      res.statusCode = 403;
      res.end('Invalid download token');
      return true;
    }

    let stream: Readable | null = null;
    try {
      stream = await entry.download.createReadStream();
    } catch {
      stream = null;
    }
    if (!stream) {
      try {
        const filePath = await entry.download.path();
        if (filePath) {
          stream = fs.createReadStream(filePath);
        }
      } catch {
        stream = null;
      }
    }
    if (!stream) {
      if (!res.headersSent) {
        res.statusCode = 404;
        res.end('Download stream unavailable');
      }
      return true;
    }

    const safe = entry.filename;
    const asciiFallback = safe.replace(/[^\x20-\x7e]/g, '_');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(safe)}`
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    applyDownloadCors(req, res, options.allowedOrigins);

    const activeStream = stream;
    activeStream.on('error', () => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Failed to read download');
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
    res.on('close', () => {
      if (!res.writableEnded && !activeStream.destroyed) {
        activeStream.destroy();
      }
    });
    activeStream.pipe(res);
    return true;
  }
}
