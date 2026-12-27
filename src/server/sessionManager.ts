import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import type { BrowserContext, Frame, Page } from 'playwright-core';
import {
  BIB_PROTOCOL_VERSION,
  isClientMessage,
  isValidPortableContext,
  type BibPopupPolicy,
  type ClientToServerMessage,
  type PortableUserContext,
  type ServerToClientMessage,
} from '../protocol/index.js';
import { DEFAULT_USER_AGENT, type AssetSessionLookup } from './assetProxy.js';
import { BrowserPool } from './browserPool.js';
import { serializeFrameRecursive } from './serializer.js';
import type { BibServerOptions, BibServerStats, BibSessionLifecycleEvent } from './types.js';
import { WS_OPCODE, computeAcceptKey, createWsFrameDecoder, encodeWsFrame, sendWsJson } from './wsFrame.js';

/**
 * 68-byte 1x1 transparent PNG returned to server Chromium when `blockServerMedia`
 * is enabled so `<img>` `onload` handlers fire normally without decoding real
 * images on the server. The client browser loads the real image via `assetPath`.
 */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

interface LiveSession {
  id: string;
  context: BrowserContext;
  page: Page;
  /** Stack of open pages (opener -> adopted popups) so self-closing OAuth popups and Back() work cleanly. */
  pages: Page[];
  viewport: { width: number; height: number };
  socket: Duplex | null;
  graceTimer: NodeJS.Timeout | null;
  fallbackTimer: NodeJS.Timeout | null;
  mutationDebounceTimer: NodeJS.Timeout | null;
  snapshotInFlight: boolean;
  pendingSnapshotForce: boolean;
  lastSnapshotHash: string;
  lastUrl: string;
  lastSentUrl: string;
  lastActivityAt: number;
  historyUrls: string[];
  historyIndex: number;
  pendingHistoryMove: 'back' | 'forward' | null;
  actionQueue: Promise<void>;
  frameIdMap: Map<string, Frame>;
  sessionStorageByOrigin: Record<string, Record<string, string>>;
  blockServerMedia: boolean;
  popupPolicy: BibPopupPolicy;
  mediaBlockedCount: number;
  destroyed: boolean;
}

export interface ResolvedServerConfig {
  wsPath: string;
  assetPath: string;
  defaultViewport: { width: number; height: number };
  locale: string;
  userAgent: string;
  blockServerMedia: boolean;
  popupPolicy: BibPopupPolicy;
  disconnectGraceMs: number;
  idleTimeoutMs: number;
  maxSessions: number;
  fallbackPollMs: number;
  maxWsPayloadBytes: number;
  authorizeUpgrade?: BibServerOptions['authorizeUpgrade'];
  validateUrl?: BibServerOptions['validateUrl'];
  resolveInitialContext?: BibServerOptions['resolveInitialContext'];
  onPopup?: BibServerOptions['onPopup'];
  onSessionEvent?: BibServerOptions['onSessionEvent'];
}

function writeHttpRejection(socket: Duplex, statusCode: number, reason: string): void {
  if (socket.destroyed) return;
  const body = reason || 'Rejected';
  socket.write(
    `HTTP/1.1 ${statusCode} ${reason}\r\n` +
      'Content-Type: text/plain; charset=utf-8\r\n' +
      `Content-Length: ${Buffer.byteLength(body)}\r\n` +
      'Connection: close\r\n\r\n' +
      body
  );
  socket.end();
}

/**
 * Owns all live isolated `BrowserContext` sessions, WebSocket lifecycles,
 * real-time DOM snapshot streaming, FIFO action execution, and context export/import.
 */
export class BibSessionManager {
  private readonly sessions = new Map<string, LiveSession>();
  private readonly idleReaperTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly pool: BrowserPool,
    private readonly config: ResolvedServerConfig
  ) {
    if (this.config.idleTimeoutMs > 0) {
      const checkInterval = Math.max(10_000, Math.min(60_000, Math.floor(this.config.idleTimeoutMs / 4)));
      this.idleReaperTimer = setInterval(() => {
        const now = Date.now();
        for (const session of this.sessions.values()) {
          if (now - session.lastActivityAt > this.config.idleTimeoutMs) {
            this.destroySessionInternal(session, 'idle');
          }
        }
      }, checkInterval);
      // Allow the Node process to exit naturally even if the reaper interval is active
      this.idleReaperTimer.unref();
    }
  }

  getAssetSession(sessionId: string): AssetSessionLookup | undefined {
    const s = this.sessions.get(sessionId);
    if (!s || s.destroyed) return undefined;
    return s;
  }

  getStats(): BibServerStats {
    let connected = 0;
    let disconnectedGrace = 0;
    for (const s of this.sessions.values()) {
      if (s.socket && !s.socket.destroyed) connected++;
      else disconnectedGrace++;
    }
    return {
      activeSessions: this.sessions.size,
      connectedSessions: connected,
      disconnectedGraceSessions: disconnectedGrace,
      browserConnected: this.pool.isConnected(),
    };
  }

  async exportSessionContext(sessionId: string): Promise<PortableUserContext | null> {
    const session = this.sessions.get(sessionId);
    if (!session || session.destroyed) return null;
    return this.buildPortableContext(session);
  }

  destroySession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.destroySessionInternal(session, 'api');
    return true;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.idleReaperTimer) {
      clearInterval(this.idleReaperTimer);
    }
    for (const session of Array.from(this.sessions.values())) {
      this.destroySessionInternal(session, 'shutdown');
    }
    await this.pool.close();
  }

  /**
   * Handles a WebSocket HTTP upgrade request if it targets `config.wsPath`.
   * Returns `true` when claimed by `bib`, `false` otherwise.
   */
  handleUpgrade(req: IncomingMessage, socket: Duplex): boolean {
    if (!req.url) return false;
    const pathname = req.url.split('?')[0];
    if (pathname !== this.config.wsPath) return false;

    if (this.closed) {
      writeHttpRejection(socket, 503, 'Server closing');
      return true;
    }

    const secKey = req.headers['sec-websocket-key'];
    if (typeof secKey !== 'string' || !secKey) {
      writeHttpRejection(socket, 400, 'Missing Sec-WebSocket-Key');
      return true;
    }

    void this.acceptUpgrade(req, socket, secKey);
    return true;
  }

  private emitLifecycle(event: BibSessionLifecycleEvent): void {
    try {
      this.config.onSessionEvent?.(event);
    } catch {
      // Never allow observer errors to break session execution
    }
  }

  private async isUrlAllowed(url: string, sessionId: string): Promise<boolean> {
    if (!this.config.validateUrl) return true;
    try {
      return Boolean(await Promise.resolve(this.config.validateUrl(url, sessionId)));
    } catch {
      return false;
    }
  }

  private async acceptUpgrade(req: IncomingMessage, socket: Duplex, secKey: string): Promise<void> {
    let forcedSessionId: string | undefined;

    if (this.config.authorizeUpgrade) {
      try {
        const verdict = await Promise.resolve(this.config.authorizeUpgrade(req));
        if (typeof verdict === 'boolean') {
          if (!verdict) {
            writeHttpRejection(socket, 401, 'Unauthorized');
            return;
          }
        } else if (!verdict.allowed) {
          writeHttpRejection(socket, verdict.statusCode ?? 401, verdict.reason ?? 'Unauthorized');
          return;
        } else if (verdict.sessionId) {
          forcedSessionId = verdict.sessionId;
        }
      } catch {
        writeHttpRejection(socket, 500, 'Authorization hook failed');
        return;
      }
    }

    if (socket.destroyed) return;

    const parsedReq = new URL(req.url ?? this.config.wsPath, 'http://localhost');
    const requestedSid = forcedSessionId ?? (parsedReq.searchParams.get('sid') || '');
    const isResuming = Boolean(requestedSid && this.sessions.has(requestedSid));

    if (!isResuming && this.sessions.size >= this.config.maxSessions) {
      writeHttpRejection(socket, 503, 'Maximum concurrent sessions reached');
      return;
    }

    const accept = computeAcceptKey(secKey);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    let session: LiveSession | null = null;
    let socketClosed = false;

    const send = (msg: ServerToClientMessage) => sendWsJson(socket, msg);

    const onSocketDisconnect = () => {
      if (socketClosed) return;
      socketClosed = true;
      if (session && !session.destroyed && session.socket === socket) {
        session.socket = null;
        this.emitLifecycle({
          type: 'disconnected',
          sessionId: session.id,
          graceMs: this.config.disconnectGraceMs,
        });
        const detached = session;
        if (this.config.disconnectGraceMs <= 0) {
          this.destroySessionInternal(detached, 'grace_expired');
        } else {
          detached.graceTimer = setTimeout(() => {
            if (!detached.destroyed && !detached.socket) {
              this.destroySessionInternal(detached, 'grace_expired');
            }
          }, this.config.disconnectGraceMs);
        }
      }
      if (!socket.destroyed) socket.end();
    };

    const dispatch = (msg: ClientToServerMessage) => {
      if (!session || session.destroyed) return;
      session.lastActivityAt = Date.now();

      // Control messages bypass the FIFO action queue so heartbeats and
      // clean teardown remain responsive even during heavy page navigations.
      if (
        msg.type === 'ping' ||
        msg.type === 'destroy' ||
        msg.type === 'set_options' ||
        msg.type === 'resize'
      ) {
        void this.handleClientMessage(session, req, msg);
        return;
      }

      const target = session;
      target.actionQueue = target.actionQueue
        .then(() => this.handleClientMessage(target, req, msg))
        .catch(() => {});
    };

    const decode = createWsFrameDecoder(
      {
        onText: (text) => {
          try {
            const parsed: unknown = JSON.parse(text);
            if (isClientMessage(parsed)) {
              dispatch(parsed);
            }
          } catch {
            // Ignore malformed JSON frames
          }
        },
        onPing: (payload) => {
          if (!socket.destroyed) {
            socket.write(encodeWsFrame(payload, WS_OPCODE.PONG));
          }
        },
        onClose: onSocketDisconnect,
        onProtocolError: (reason) => {
          send({ type: 'error', code: 'WS_PROTOCOL_ERROR', message: reason });
        },
      },
      this.config.maxWsPayloadBytes
    );

    socket.on('data', decode);
    socket.on('close', onSocketDisconnect);
    socket.on('error', onSocketDisconnect);

    try {
      // 1. Reattach transparently if the requested session is alive inside its grace window
      const existing = requestedSid ? this.sessions.get(requestedSid) : undefined;
      if (existing && !existing.destroyed) {
        if (existing.graceTimer) {
          clearTimeout(existing.graceTimer);
          existing.graceTimer = null;
        }
        if (existing.socket && existing.socket !== socket && !existing.socket.destroyed) {
          existing.socket.end();
        }
        existing.socket = socket;
        existing.lastActivityAt = Date.now();
        session = existing;

        this.emitLifecycle({ type: 'resumed', sessionId: existing.id });

        send({
          type: 'ready',
          protocolVersion: BIB_PROTOCOL_VERSION,
          sessionId: existing.id,
          resumed: true,
          url: existing.lastUrl || undefined,
          canGoBack: existing.historyIndex > 0 || existing.pages.length > 1,
          canGoForward: existing.historyIndex < existing.historyUrls.length - 1,
          blockServerMedia: existing.blockServerMedia,
          popupPolicy: existing.popupPolicy,
        });
        await this.pushSnapshot(existing, true);
        return;
      }

      // 2. Boot a fresh isolated BrowserContext
      const newId = requestedSid || `bib_${crypto.randomBytes(6).toString('hex')}`;
      let initialContext: PortableUserContext | undefined;
      if (this.config.resolveInitialContext) {
        const resolved = await Promise.resolve(this.config.resolveInitialContext(req, newId)).catch(() => null);
        if (resolved && isValidPortableContext(resolved)) {
          initialContext = resolved;
        }
      }

      const { context, page, mediaBlockedCounter } = await this.createBrowserContext(
        newId,
        initialContext,
        this.config.blockServerMedia
      );

      if (socketClosed || this.closed) {
        void context.close().catch(() => {});
        return;
      }

      const live: LiveSession = {
        id: newId,
        context,
        page,
        pages: [page],
        viewport: { ...this.config.defaultViewport },
        socket,
        graceTimer: null,
        fallbackTimer: null,
        mutationDebounceTimer: null,
        snapshotInFlight: false,
        pendingSnapshotForce: false,
        lastSnapshotHash: '',
        lastUrl: '',
        lastSentUrl: '',
        lastActivityAt: Date.now(),
        historyUrls: [],
        historyIndex: -1,
        pendingHistoryMove: null,
        actionQueue: Promise.resolve(),
        frameIdMap: new Map(),
        sessionStorageByOrigin: initialContext ? { ...initialContext.sessionStorageByOrigin } : {},
        blockServerMedia: this.config.blockServerMedia,
        popupPolicy: this.config.popupPolicy,
        mediaBlockedCount: mediaBlockedCounter.count,
        destroyed: false,
      };

      this.sessions.set(newId, live);
      session = live;

      this.attachPopupHandler(live, context);
      await this.attachPageHooks(live, page);

      if (this.config.fallbackPollMs > 0) {
        live.fallbackTimer = setInterval(() => {
          if (live.socket && !live.socket.destroyed) {
            void this.pushSnapshot(live, false);
          }
        }, this.config.fallbackPollMs);
      }

      this.emitLifecycle({ type: 'created', sessionId: newId });

      send({
        type: 'ready',
        protocolVersion: BIB_PROTOCOL_VERSION,
        sessionId: newId,
        resumed: false,
        canGoBack: false,
        canGoForward: false,
        blockServerMedia: live.blockServerMedia,
        popupPolicy: live.popupPolicy,
      });
    } catch (err) {
      send({
        type: 'error',
        code: 'SESSION_INIT_FAILED',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async createBrowserContext(
    sessionId: string,
    initialContext: PortableUserContext | undefined,
    blockServerMedia: boolean
  ): Promise<{ context: BrowserContext; page: Page; mediaBlockedCounter: { count: number } }> {
    const browser = await this.pool.acquire();
    const context = await browser.newContext({
      viewport: this.config.defaultViewport,
      locale: this.config.locale,
      userAgent: this.config.userAgent,
      ...(initialContext?.storageState ? { storageState: initialContext.storageState } : {}),
    });

    // Inject saved sessionStorage entries per origin before any page script executes
    if (initialContext?.sessionStorageByOrigin && Object.keys(initialContext.sessionStorageByOrigin).length > 0) {
      const ssMap = initialContext.sessionStorageByOrigin;
      await context.addInitScript((savedMap: Record<string, Record<string, string>>) => {
        try {
          const entries = savedMap[window.location.origin];
          if (entries) {
            for (const [k, v] of Object.entries(entries)) {
              if (window.sessionStorage.getItem(k) === null) {
                window.sessionStorage.setItem(k, v);
              }
            }
          }
        } catch {
          // Opaque/sandboxed origins do not expose sessionStorage
        }
      }, ssMap);
    }

    const page = await context.newPage();
    const mediaBlockedCounter = { count: 0 };

    await context.route('**/*', async (route) => {
      try {
        const r = route.request();
        const rType = r.resourceType();
        const reqUrl = r.url();

        // Enforce optional server URL policy on document navigations (e.g. SSRF protection)
        if (rType === 'document' && (reqUrl.startsWith('http://') || reqUrl.startsWith('https://'))) {
          const allowed = await this.isUrlAllowed(reqUrl, sessionId);
          if (!allowed) {
            await route.abort('blockedbyclient').catch(() => {});
            return;
          }
        }

        // Safely inspect frame: Playwright throws if a popup/SW navigation fires before a frame attaches
        let reqFrame: Frame | null = null;
        try {
          reqFrame = r.frame();
        } catch {
          reqFrame = null;
        }

        // Strip framing blockers on nested subframe documents across ALL pages in this context
        if (rType === 'document' && reqFrame && reqFrame.parentFrame() !== null) {
          try {
            const resp = await route.fetch();
            const headers: Record<string, string> = { ...resp.headers() };
            delete headers['x-frame-options'];
            if (headers['content-security-policy']) {
              headers['content-security-policy'] = headers['content-security-policy'].replace(
                /frame-ancestors[^;]*(;|$)/gi,
                ''
              );
            }
            await route.fulfill({ response: resp, headers });
            return;
          } catch {
            // Fall through to standard continuation if route.fetch fails
          }
        }

        const liveSess = this.sessions.get(sessionId);
        const shouldBlock = liveSess ? liveSess.blockServerMedia : blockServerMedia;
        if (shouldBlock) {
          if (rType === 'font' || rType === 'media') {
            mediaBlockedCounter.count++;
            if (liveSess) liveSess.mediaBlockedCount++;
            await route.abort().catch(() => {});
            return;
          }
          if (rType === 'image' && !reqUrl.startsWith('data:')) {
            mediaBlockedCounter.count++;
            if (liveSess) liveSess.mediaBlockedCount++;
            await route
              .fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
              .catch(() => {});
            return;
          }
        }

        await route.continue().catch(() => {});
      } catch {
        await route.continue().catch(() => {});
      }
    });

    return { context, page, mediaBlockedCounter };
  }

  private attachPopupHandler(session: LiveSession, context: BrowserContext): void {
    context.on('page', async (popup) => {
      if (session.destroyed) {
        await popup.close().catch(() => {});
        return;
      }

      try {
        // Wait briefly if the popup starts at about:blank (common for window.open + JS/POST redirect)
        let popupUrl = popup.url();
        if (!popupUrl || popupUrl === 'about:blank') {
          await popup
            .waitForURL((u) => u.href !== 'about:blank', { timeout: 350 })
            .catch(() => {});
          popupUrl = popup.isClosed() ? popupUrl : popup.url();
        }

        // If an ultra-fast OAuth popup already messaged window.opener and closed itself, refresh opener
        if (session.destroyed) return;
        if (popup.isClosed()) {
          this.scheduleSnapshotPush(session, true, 80);
          return;
        }

        let effectivePolicy: BibPopupPolicy = session.popupPolicy;
        if (this.config.onPopup) {
          const override = await Promise.resolve(
            this.config.onPopup({ sessionId: session.id, url: popupUrl, policy: effectivePolicy })
          ).catch(() => undefined);
          if (override === 'same-page' || override === 'notify-only' || override === 'block') {
            effectivePolicy = override;
          }
        }

        if (session.destroyed || popup.isClosed()) {
          if (!session.destroyed) this.scheduleSnapshotPush(session, true, 80);
          return;
        }

        if (effectivePolicy === 'block' || effectivePolicy === 'notify-only') {
          await popup.close().catch(() => {});
          this.emitLifecycle({
            type: 'popup',
            sessionId: session.id,
            url: popupUrl,
            policy: effectivePolicy,
            adopted: false,
          });
          sendWsJson(session.socket, {
            type: 'popup',
            url: popupUrl,
            policy: effectivePolicy,
            adopted: false,
          });
          return;
        }

        // Policy: 'same-page' — adopt the new tab directly as the active page so POST
        // payloads, delayed about:blank redirects, and window.opener handshakes all survive!
        if (popupUrl && popupUrl.startsWith('http') && !(await this.isUrlAllowed(popupUrl, session.id))) {
          await popup.close().catch(() => {});
          sendWsJson(session.socket, {
            type: 'error',
            code: 'URL_BLOCKED',
            message: `Popup URL blocked by server policy: ${popupUrl}`,
          });
          return;
        }

        session.pages.push(popup);
        // Keep the page stack bounded (max 3 pages) so memory never grows unbounded
        while (session.pages.length > 3) {
          const oldest = session.pages.shift();
          if (oldest && oldest !== popup && !oldest.isClosed()) {
            void oldest.close().catch(() => {});
          }
        }

        session.page = popup;
        session.lastSnapshotHash = '';

        await popup.setViewportSize(session.viewport).catch(() => {});
        await this.attachPageHooks(session, popup);

        // If a self-closing OAuth popup calls window.close(), automatically restore its opener page!
        popup.on('close', () => {
          const idx = session.pages.indexOf(popup);
          if (idx !== -1) session.pages.splice(idx, 1);
          if (!session.destroyed && session.page === popup) {
            const fallback = session.pages[session.pages.length - 1];
            if (fallback && !fallback.isClosed()) {
              session.page = fallback;
              const fallbackUrl = fallback.url();
              if (session.historyIndex > 0 && session.historyUrls[session.historyIndex - 1] === fallbackUrl) {
                session.historyIndex--;
              }
              session.lastUrl = fallbackUrl;
              session.lastSentUrl = '';
              session.lastSnapshotHash = '';
              void fallback.setViewportSize(session.viewport).catch(() => {});
              void this.pushSnapshot(session, true);
            }
          }
        });

        if (popupUrl && popupUrl !== 'about:blank') {
          if (session.historyUrls[session.historyIndex] !== popupUrl) {
            session.historyUrls = session.historyUrls.slice(0, session.historyIndex + 1);
            session.historyUrls.push(popupUrl);
            session.historyIndex = session.historyUrls.length - 1;
          }
          session.lastUrl = popupUrl;
          sendWsJson(session.socket, { type: 'navigating', url: popupUrl });
        }

        this.emitLifecycle({
          type: 'popup',
          sessionId: session.id,
          url: popupUrl,
          policy: 'same-page',
          adopted: true,
        });
        sendWsJson(session.socket, {
          type: 'popup',
          url: popupUrl,
          policy: 'same-page',
          adopted: true,
        });

        await popup.waitForLoadState('domcontentloaded', { timeout: 6000 }).catch(() => {});
        if (!session.destroyed && session.page === popup && !popup.isClosed()) {
          // Ensure MutationObserver is also running if the popup already finished loading before hooks attached
          await this.installObserverNow(popup);
          await this.pushSnapshot(session, true);
        }
      } catch {
        // Ignore transient popup teardown errors
      }
    });
  }

  private async installObserverNow(page: Page): Promise<void> {
    await page
      .evaluate(() => {
        const winAny = window as unknown as {
          __bibObserverInstalled?: boolean;
          __bibMutationPing?: () => void;
        };
        if (winAny.__bibObserverInstalled) return;
        winAny.__bibObserverInstalled = true;

        let timer: ReturnType<typeof setTimeout> | null = null;
        const notify = () => {
          if (timer) return;
          timer = setTimeout(() => {
            timer = null;
            if (typeof winAny.__bibMutationPing === 'function') {
              try {
                winAny.__bibMutationPing();
              } catch {}
            }
          }, 65);
        };

        const target = document.documentElement || document;
        if (!target) return;
        const obs = new MutationObserver((mutations) => {
          for (let i = 0; i < mutations.length; i++) {
            const m = mutations[i]!;
            if (m.type === 'attributes' && m.attributeName && m.attributeName.startsWith('data-bib-')) {
              continue;
            }
            notify();
            break;
          }
        });
        obs.observe(target, { subtree: true, childList: true, attributes: true, characterData: true });
      })
      .catch(() => {});
  }

  private async attachPageHooks(session: LiveSession, page: Page): Promise<void> {
    try {
      await page.exposeFunction('__bibMutationPing', () => {
        if (session.destroyed || session.page !== page) return;
        this.scheduleSnapshotPush(session, false, 65);
      });
    } catch {
      // Already exposed on this page
    }

    await page.addInitScript(() => {
      const winAny = window as unknown as {
        __bibObserverInstalled?: boolean;
        __bibMutationPing?: () => void;
      };
      if (winAny.__bibObserverInstalled) return;
      winAny.__bibObserverInstalled = true;

      let timer: ReturnType<typeof setTimeout> | null = null;
      const notify = () => {
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          if (typeof winAny.__bibMutationPing === 'function') {
            try {
              winAny.__bibMutationPing();
            } catch {
              // Ignore closed binding
            }
          }
        }, 65);
      };

      const startObserver = () => {
        const target = document.documentElement || document;
        if (!target) return;
        const obs = new MutationObserver((mutations) => {
          for (let i = 0; i < mutations.length; i++) {
            const m = mutations[i]!;
            // Ignore our own serialization marker attributes to prevent feedback loops
            if (m.type === 'attributes' && m.attributeName && m.attributeName.startsWith('data-bib-')) {
              continue;
            }
            notify();
            break;
          }
        });
        obs.observe(target, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
      };

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startObserver);
      } else {
        startObserver();
      }
    });

    page.on('domcontentloaded', () => {
      if (session.destroyed || session.page !== page) return;
      void this.captureSessionStorage(session);
      this.scheduleSnapshotPush(session, false, 80);
    });

    page.on('load', () => {
      if (session.destroyed || session.page !== page) return;
      void this.captureSessionStorage(session);
      void this.pushSnapshot(session, false);
    });

    page.on('framenavigated', (fr) => {
      if (session.destroyed || session.page !== page) return;
      if (fr === page.mainFrame()) {
        const newUrl = fr.url();
        if (newUrl && newUrl !== 'about:blank') {
          if (session.pendingHistoryMove === 'back' || session.pendingHistoryMove === 'forward') {
            session.pendingHistoryMove = null;
            if (session.historyIndex >= 0 && session.historyIndex < session.historyUrls.length) {
              session.historyUrls[session.historyIndex] = newUrl;
            }
          } else if (session.historyUrls[session.historyIndex] !== newUrl) {
            session.historyUrls = session.historyUrls.slice(0, session.historyIndex + 1);
            session.historyUrls.push(newUrl);
            session.historyIndex = session.historyUrls.length - 1;
          }
          session.lastUrl = newUrl;
          this.emitLifecycle({ type: 'navigated', sessionId: session.id, url: newUrl });
          sendWsJson(session.socket, { type: 'navigating', url: newUrl });
          void this.captureSessionStorage(session);
        }
      } else {
        // Child iframe finished navigating; stream updated nested srcdoc quickly
        this.scheduleSnapshotPush(session, false, 180);
      }
    });

    page.on('download', (download) => {
      if (session.destroyed || session.page !== page) return;
      sendWsJson(session.socket, {
        type: 'download',
        filename: download.suggestedFilename(),
        url: download.url(),
      });
    });
  }

  private async captureSessionStorage(session: LiveSession): Promise<void> {
    if (session.destroyed) return;
    try {
      const data = await session.page.evaluate(() => {
        const origin = window.location.origin;
        if (!origin || origin === 'null') return null;
        const entries: Record<string, string> = {};
        for (let i = 0; i < window.sessionStorage.length; i++) {
          const k = window.sessionStorage.key(i);
          if (k !== null) entries[k] = window.sessionStorage.getItem(k) ?? '';
        }
        return { origin, entries };
      });
      if (data && Object.keys(data.entries).length > 0) {
        session.sessionStorageByOrigin[data.origin] = data.entries;
      }
    } catch {
      // Ignore about:blank or mid-navigation execution context destruction
    }
  }

  private async buildPortableContext(session: LiveSession): Promise<PortableUserContext> {
    await this.captureSessionStorage(session);
    const storageState = await session.context.storageState();
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      ...(session.lastUrl && session.lastUrl.startsWith('http') ? { lastUrl: session.lastUrl } : {}),
      storageState: {
        cookies: storageState.cookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expires,
          httpOnly: c.httpOnly,
          secure: c.secure,
          sameSite: c.sameSite,
        })),
        origins: storageState.origins.map((o) => ({
          origin: o.origin,
          localStorage: o.localStorage.map((item) => ({ name: item.name, value: item.value })),
        })),
      },
      sessionStorageByOrigin: { ...session.sessionStorageByOrigin },
    };
  }

  private scheduleSnapshotPush(session: LiveSession, force: boolean, delayMs: number): void {
    if (session.destroyed || !session.socket || session.socket.destroyed) return;
    if (force) session.pendingSnapshotForce = true;
    if (session.mutationDebounceTimer) return;
    session.mutationDebounceTimer = setTimeout(() => {
      session.mutationDebounceTimer = null;
      const shouldForce = session.pendingSnapshotForce;
      session.pendingSnapshotForce = false;
      void this.pushSnapshot(session, shouldForce);
    }, delayMs);
  }

  private async pushSnapshot(session: LiveSession, force = false): Promise<void> {
    if (session.destroyed || !session.socket || session.socket.destroyed) return;
    if (session.snapshotInFlight) {
      if (force) session.pendingSnapshotForce = true;
      return;
    }

    session.snapshotInFlight = true;
    const t0 = performance.now();

    try {
      session.frameIdMap.clear();
      const snap = await serializeFrameRecursive(
        session.page.mainFrame(),
        { sessionId: session.id, assetPath: this.config.assetPath },
        session.frameIdMap,
        0,
        'f0'
      );

      // Avoid wiping the client viewport with an empty body while a new page or about:blank popup is still loading
      if ((snap.readyState === 'loading' || snap.url === 'about:blank') && snap.bodyHtml.trim().length < 20) {
        return;
      }

      const styleHashInput = snap.styles.map((s) => `${s.key}|${s.media ?? ''}|${s.content}`).join('\n');
      const hash = crypto
        .createHash('md5')
        .update(`${snap.url}\n${snap.htmlClass}\n${snap.bodyClass}\n${styleHashInput}\n${snap.bodyHtml}`)
        .digest('hex');

      const isNavigation = snap.url !== session.lastSentUrl;

      if (force || isNavigation || hash !== session.lastSnapshotHash) {
        session.lastSnapshotHash = hash;
        session.lastUrl = snap.url;
        session.lastSentUrl = snap.url;

        const bytes = Buffer.byteLength(snap.bodyHtml, 'utf8') + Buffer.byteLength(styleHashInput, 'utf8');
        sendWsJson(session.socket, {
          type: 'snapshot',
          isNavigation,
          url: snap.url,
          title: snap.title,
          canGoBack: session.historyIndex > 0 || session.pages.length > 1,
          canGoForward: session.historyIndex < session.historyUrls.length - 1,
          htmlClass: snap.htmlClass,
          htmlStyle: snap.htmlStyle,
          bodyClass: snap.bodyClass,
          bodyStyle: snap.bodyStyle,
          styles: snap.styles,
          bodyHtml: snap.bodyHtml,
          frameKey: 'f0',
          nodeCount: snap.nodeCount,
          bytes,
          serializeMs: Math.round(performance.now() - t0),
          mediaBlockedCount: session.mediaBlockedCount,
        });
      }
    } catch {
      // Transient error while page is navigating; next load or mutation event will resync
    } finally {
      session.snapshotInFlight = false;
      if (session.pendingSnapshotForce && !session.destroyed) {
        session.pendingSnapshotForce = false;
        setTimeout(() => void this.pushSnapshot(session, true), 80);
      }
    }
  }

  private destroySessionInternal(
    session: LiveSession,
    reason: Extract<BibSessionLifecycleEvent, { type: 'destroyed' }>['reason']
  ): void {
    if (session.destroyed) return;
    session.destroyed = true;
    this.sessions.delete(session.id);

    if (session.graceTimer) clearTimeout(session.graceTimer);
    if (session.fallbackTimer) clearInterval(session.fallbackTimer);
    if (session.mutationDebounceTimer) clearTimeout(session.mutationDebounceTimer);

    void session.context.close().catch(() => {});
    if (session.socket && !session.socket.destroyed) {
      session.socket.end();
    }

    this.emitLifecycle({ type: 'destroyed', sessionId: session.id, reason });
  }

  private async handleClientMessage(
    s: LiveSession,
    req: IncomingMessage,
    msg: ClientToServerMessage
  ): Promise<void> {
    if (s.destroyed) return;

    try {
      switch (msg.type) {
        case 'ping': {
          sendWsJson(s.socket, { type: 'pong', ts: msg.ts });
          return;
        }
        case 'destroy': {
          this.destroySessionInternal(s, 'client');
          return;
        }
        case 'set_options': {
          if (typeof msg.blockServerMedia === 'boolean') {
            s.blockServerMedia = msg.blockServerMedia;
          }
          if (msg.popupPolicy === 'same-page' || msg.popupPolicy === 'notify-only' || msg.popupPolicy === 'block') {
            s.popupPolicy = msg.popupPolicy;
          }
          return;
        }
        case 'resize': {
          if (msg.width && msg.height) {
            s.viewport = {
              width: Math.max(320, Math.min(1920, Math.round(msg.width))),
              height: Math.max(240, Math.min(1200, Math.round(msg.height))),
            };
            await s.page.setViewportSize(s.viewport);
          }
          return;
        }
        case 'export_context': {
          const exported = await this.buildPortableContext(s);
          const cookieCount = exported.storageState.cookies.length;
          const originCount = exported.storageState.origins.length;
          this.emitLifecycle({ type: 'context_exported', sessionId: s.id, cookieCount, originCount });
          sendWsJson(s.socket, {
            type: 'context_exported',
            requestId: msg.requestId,
            context: exported,
            cookieCount,
            originCount,
          });
          return;
        }
        case 'import_context': {
          if (!isValidPortableContext(msg.context)) {
            sendWsJson(s.socket, {
              type: 'context_imported',
              requestId: msg.requestId,
              ok: false,
              cookieCount: 0,
              originCount: 0,
            });
            sendWsJson(s.socket, {
              type: 'error',
              code: 'INVALID_CONTEXT',
              message: 'Rejected invalid PortableUserContext payload.',
            });
            return;
          }

          const oldCtx = s.context;
          const { context: newCtx, page: newPage } = await this.createBrowserContext(
            s.id,
            msg.context,
            s.blockServerMedia
          );
          s.context = newCtx;
          s.page = newPage;
          s.pages = [newPage];
          s.sessionStorageByOrigin = { ...msg.context.sessionStorageByOrigin };
          s.lastSnapshotHash = '';
          s.lastUrl = '';
          s.lastSentUrl = '';
          s.historyUrls = [];
          s.historyIndex = -1;
          s.pendingHistoryMove = null;

          this.attachPopupHandler(s, newCtx);
          await this.attachPageHooks(s, newPage);
          void oldCtx.close().catch(() => {});

          const cookieCount = msg.context.storageState.cookies.length;
          const originCount = msg.context.storageState.origins.length;
          let targetAfterImport =
            msg.navigateToLastUrl !== false && msg.context.lastUrl ? msg.context.lastUrl : undefined;

          if (targetAfterImport && !(await this.isUrlAllowed(targetAfterImport, s.id))) {
            targetAfterImport = undefined;
          }

          this.emitLifecycle({ type: 'context_imported', sessionId: s.id, cookieCount, originCount });
          sendWsJson(s.socket, {
            type: 'context_imported',
            requestId: msg.requestId,
            ok: true,
            cookieCount,
            originCount,
            url: targetAfterImport,
          });

          if (targetAfterImport) {
            await newPage.goto(targetAfterImport, { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => {});
            await newPage.waitForTimeout(350);
            await this.pushSnapshot(s, true);
          }
          return;
        }
        case 'navigate': {
          let target = msg.url.trim();
          if (target.startsWith('/')) {
            target = `http://${req.headers.host || 'localhost'}${target}`;
          } else if (!target.startsWith('http://') && !target.startsWith('https://')) {
            target = `https://${target}`;
          }

          if (!(await this.isUrlAllowed(target, s.id))) {
            sendWsJson(s.socket, {
              type: 'error',
              code: 'URL_BLOCKED',
              message: `Navigation URL blocked by server policy: ${target}`,
            });
            return;
          }

          sendWsJson(s.socket, { type: 'navigating', url: target });
          await s.page.goto(target, { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => {});
          await s.page.waitForTimeout(300);
          await this.pushSnapshot(s, false);
          return;
        }
        case 'back': {
          if (s.historyIndex > 0) {
            s.historyIndex--;
            s.pendingHistoryMove = 'back';
          }
          const wentBack = await s.page.goBack({ waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => null);
          s.pendingHistoryMove = null;
          // If the active page was an adopted popup with no earlier tab history, return to its opener page!
          if (!wentBack && s.pages.length > 1) {
            const popped = s.pages.pop();
            const opener = s.pages[s.pages.length - 1];
            if (opener && !opener.isClosed()) {
              s.page = opener;
              s.lastUrl = opener.url();
              s.lastSentUrl = '';
              s.lastSnapshotHash = '';
              await opener.setViewportSize(s.viewport).catch(() => {});
              if (popped && !popped.isClosed()) {
                void popped.close().catch(() => {});
              }
            }
          }
          await s.page.waitForTimeout(200);
          await this.pushSnapshot(s, true);
          return;
        }
        case 'forward': {
          const targetUrl = s.historyIndex < s.historyUrls.length - 1 ? s.historyUrls[s.historyIndex + 1] : undefined;
          if (s.historyIndex < s.historyUrls.length - 1) {
            s.historyIndex++;
            s.pendingHistoryMove = 'forward';
          }
          const wentForward = await s.page
            .goForward({ waitUntil: 'domcontentloaded', timeout: 10_000 })
            .catch(() => null);
          // If the forward entry came from an adopted popup that was closed on Back, re-open its URL cleanly
          if (
            !wentForward &&
            targetUrl &&
            targetUrl !== s.page.url() &&
            (targetUrl.startsWith('http://') || targetUrl.startsWith('https://')) &&
            (await this.isUrlAllowed(targetUrl, s.id))
          ) {
            await s.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => {});
          }
          s.pendingHistoryMove = null;
          await s.page.waitForTimeout(200);
          await this.pushSnapshot(s, true);
          return;
        }
        case 'reload': {
          await s.page.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
          await s.page.waitForTimeout(200);
          await this.pushSnapshot(s, true);
          return;
        }
        case 'click':
        case 'dblclick': {
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          const clickOpts = { timeout: 3000 };
          if (msg.bibId) {
            const loc = targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first();
            const act = msg.type === 'dblclick' ? () => loc.dblclick(clickOpts) : () => loc.click(clickOpts);
            await act().catch(async () => {
              await loc.click({ force: true, timeout: 1500 }).catch(async () => {
                if (typeof msg.x === 'number' && typeof msg.y === 'number') {
                  await s.page.mouse.click(msg.x, msg.y);
                }
              });
            });
          } else if (typeof msg.x === 'number' && typeof msg.y === 'number') {
            await s.page.mouse.click(msg.x, msg.y);
          }
          await s.page.waitForTimeout(250);
          await this.pushSnapshot(s, false);
          return;
        }
        case 'hover': {
          if (!msg.bibId) return;
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          await targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first().hover({ timeout: 1500 }).catch(() => {});
          this.scheduleSnapshotPush(s, false, 120);
          return;
        }
        case 'input': {
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          const loc = targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first();
          const value = String(msg.value ?? '');
          await loc.fill(value, { timeout: 3000 }).catch(async () => {
            await loc.evaluate((el: Element, v: string) => {
              const target = el as HTMLElement & { value?: string };
              if (target.isContentEditable) {
                target.textContent = v;
              } else {
                target.value = v;
              }
              target.dispatchEvent(new Event('input', { bubbles: true }));
              target.dispatchEvent(new Event('change', { bubbles: true }));
            }, value);
          });
          this.scheduleSnapshotPush(s, false, 180);
          return;
        }
        case 'change': {
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          const loc = targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first();
          if (msg.tag === 'select' && typeof msg.value === 'string') {
            await loc.selectOption(msg.value, { timeout: 3000 }).catch(() => {});
          } else if (typeof msg.checked === 'boolean') {
            await loc.setChecked(msg.checked, { timeout: 3000 }).catch(() => {});
          }
          await s.page.waitForTimeout(100);
          await this.pushSnapshot(s, false);
          return;
        }
        case 'keydown': {
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          let pressedViaLocator = false;
          if (msg.bibId) {
            const loc = targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first();
            if (typeof msg.value === 'string') {
              await loc.fill(msg.value, { timeout: 2000 }).catch(() => {});
            }
            await loc
              .press(String(msg.key), { timeout: 2000 })
              .then(() => {
                pressedViaLocator = true;
              })
              .catch(() => {});
          }
          if (!pressedViaLocator) {
            await s.page.keyboard.press(String(msg.key)).catch(() => {});
          }
          await s.page.waitForTimeout(450);
          await this.pushSnapshot(s, false);
          return;
        }
        case 'scroll': {
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          if (msg.bibId) {
            await targetFrame
              .locator(`[data-bib-id="${msg.bibId}"]`)
              .first()
              .evaluate(
                (el: Element, pos: { t: number; l: number }) => {
                  el.scrollTop = pos.t;
                  el.scrollLeft = pos.l;
                },
                { t: msg.scrollTop, l: msg.scrollLeft }
              )
              .catch(() => {});
          } else {
            await targetFrame
              .evaluate(
                (pos: { t: number; l: number }) => {
                  window.scrollTo(pos.l, pos.t);
                },
                { t: msg.scrollTop, l: msg.scrollLeft }
              )
              .catch(() => {});
          }
          return;
        }
      }
    } catch (err) {
      sendWsJson(s.socket, {
        type: 'log',
        level: 'warn',
        message: `Action "${msg.type}" warning: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
}

export function resolveServerConfig(options: BibServerOptions): ResolvedServerConfig {
  const normalizePath = (p: string | undefined, fallback: string): string => {
    const raw = (p ?? fallback).trim();
    return raw.startsWith('/') ? raw : `/${raw}`;
  };

  return {
    wsPath: normalizePath(options.wsPath, '/__bib_ws__'),
    assetPath: normalizePath(options.assetPath, '/__bib_asset__'),
    defaultViewport: options.defaultViewport ?? { width: 1280, height: 800 },
    locale: options.locale ?? 'en-US',
    userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
    blockServerMedia: options.blockServerMedia ?? true,
    popupPolicy: options.popupPolicy ?? 'same-page',
    disconnectGraceMs: options.disconnectGraceMs ?? 120_000,
    idleTimeoutMs: options.idleTimeoutMs ?? 1_800_000,
    maxSessions: options.maxSessions ?? 50,
    fallbackPollMs: options.fallbackPollMs ?? 3_000,
    maxWsPayloadBytes: options.maxWsPayloadBytes ?? 16 * 1024 * 1024,
    authorizeUpgrade: options.authorizeUpgrade,
    validateUrl: options.validateUrl,
    resolveInitialContext: options.resolveInitialContext,
    onPopup: options.onPopup,
    onSessionEvent: options.onSessionEvent,
  };
}
