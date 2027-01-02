import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { BrowserContext, CDPSession, Dialog, FileChooser, Frame, Page } from 'playwright-core';
import {
  BIB_PROTOCOL_VERSION,
  isClientMessage,
  isSafeBibId,
  isValidPortableContext,
  type BibActiveStreamMode,
  type BibColorScheme,
  type BibDialogType,
  type BibIceServer,
  type BibPopupPolicy,
  type BibStreamModePreference,
  type ClientToServerMessage,
  type PortableUserContext,
  type ServerToClientMessage,
} from '../protocol/index.js';
import { DEFAULT_USER_AGENT, type AssetSessionLookup } from './assetProxy.js';
import { BrowserPool } from './browserPool.js';
import { DownloadStore } from './downloadStore.js';
import { serializeFrameRecursive } from './serializer.js';
import type { BibLogger, BibServerOptions, BibServerStats, BibSessionLifecycleEvent } from './types.js';
import {
  WS_OPCODE,
  computeAcceptKey,
  createWsFrameDecoder,
  encodeWsCloseFrame,
  encodeWsFrame,
  sendWsJson,
  validateUpgradeHeaders,
} from './wsFrame.js';

/**
 * 68-byte 1x1 transparent PNG returned to server Chromium when `blockServerMedia`
 * is enabled so `<img>` `onload` handlers fire normally without decoding real
 * images on the server. The client browser loads the real image via `assetPath`.
 */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

const HTTP_STATUS_PHRASES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  426: 'Upgrade Required',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

/**
 * Self-contained DOM + open Shadow DOM MutationObserver injected into pages and
 * frames via Playwright's `addInitScript` / `evaluate`. MUST NOT capture any
 * outer module-scope variables because Playwright serializes `.toString()`.
 */
function installDomMutationObserver(): void {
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

  const observedRoots = new WeakSet<Node>();
  const obsOptions: MutationObserverInit = {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  };

  let obs: MutationObserver | null = null;

  const observeRoot = (root: Node | null | undefined) => {
    if (!root || !obs || observedRoots.has(root)) return;
    observedRoots.add(root);
    try {
      obs.observe(root, obsOptions);
    } catch {
      // Ignore detached or non-observable nodes
    }
    if ('querySelectorAll' in root && typeof (root as ParentNode).querySelectorAll === 'function') {
      try {
        const all = (root as ParentNode).querySelectorAll('*');
        for (let i = 0; i < all.length; i++) {
          const sr = all[i]?.shadowRoot;
          if (sr) observeRoot(sr);
        }
      } catch {
        // Ignore shadow traversal errors
      }
    }
  };

  obs = new MutationObserver((mutations) => {
    let shouldNotify = false;
    for (let i = 0; i < mutations.length; i++) {
      const m = mutations[i];
      if (!m) continue;
      if (m.type === 'childList' && m.addedNodes.length > 0) {
        for (let j = 0; j < m.addedNodes.length; j++) {
          const node = m.addedNodes[j];
          if (node && node.nodeType === 1) {
            const el = node as Element;
            if (el.shadowRoot) observeRoot(el.shadowRoot);
            try {
              const descendants = el.querySelectorAll('*');
              for (let k = 0; k < descendants.length; k++) {
                const sr = descendants[k]?.shadowRoot;
                if (sr) observeRoot(sr);
              }
            } catch {
              // Ignore shadow traversal errors
            }
          }
        }
      }
      // Ignore our own serialization marker attributes to prevent feedback loops
      if (m.type === 'attributes' && m.attributeName && m.attributeName.startsWith('data-bib-')) {
        continue;
      }
      shouldNotify = true;
    }
    if (shouldNotify) notify();
  });

  const proto = Element.prototype as Element & {
    attachShadow: (init: ShadowRootInit) => ShadowRoot;
  };
  const origAttachShadow = proto.attachShadow as typeof proto.attachShadow & {
    __bibShadowWrapped?: boolean;
  };
  if (origAttachShadow && !origAttachShadow.__bibShadowWrapped) {
    const wrappedAttachShadow = function (this: Element, init: ShadowRootInit): ShadowRoot {
      const root = origAttachShadow.call(this, init);
      if (init && init.mode === 'open' && root) {
        observeRoot(root);
      }
      return root;
    };
    (wrappedAttachShadow as unknown as { __bibShadowWrapped?: boolean }).__bibShadowWrapped = true;
    proto.attachShadow = wrappedAttachShadow;
  }

  const startObserver = () => {
    const target = document.documentElement || document;
    if (!target) return;
    observeRoot(target);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver);
  } else {
    startObserver();
  }
}

interface LiveSession {
  id: string;
  assetToken: string;
  ownerId?: string;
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
  lastStylesHash: string;
  lastUrl: string;
  lastSentUrl: string;
  lastActivityAt: number;
  historyUrls: string[];
  historyIndex: number;
  pendingHistoryMove: 'back' | 'forward' | null;
  actionQueue: Promise<void>;
  canvasInputQueue: Promise<void>;
  frameIdMap: Map<string, Frame>;
  cdpSessions: Map<Page, CDPSession>;
  pendingDialogs: Map<string, { dialog: Dialog; timer: NodeJS.Timeout }>;
  pendingFileChoosers: Map<string, { chooser: FileChooser; timer: NodeJS.Timeout }>;
  lastMutationPingAt: number;
  mutationPingCount: number;
  sessionStorageByOrigin: Record<string, Record<string, string>>;
  blockServerMedia: boolean;
  popupPolicy: BibPopupPolicy;
  streamMode: BibStreamModePreference;
  activeStreamMode: BibActiveStreamMode;
  colorScheme?: BibColorScheme;
  canvasStreamFps: number;
  canvasQuality: number;
  activeCanvasStreaming: boolean;
  mainDocEmbedBlocked: boolean;
  failedOffloadUrl: string;
  failedWebRtcKey: string;
  activeRtc: { streamId: string; frameKey: string; bibId: string; frame: Frame } | null;
  lastPrimaryCanvas?: { frameKey: string; bibId: string; width: number; height: number };
  canvasStreamTimer: NodeJS.Timeout | null;
  canvasStreamInFlight: boolean;
  lastCanvasChangeAt: number;
  lastCanvasHashes: Map<string, string>;
  mediaBlockedCount: number;
  destroyed: boolean;
}

export interface ResolvedServerConfig {
  wsPath: string;
  assetPath: string;
  downloadPath: string;
  sandbox: boolean;
  allowMirrorScripts: boolean;
  allowClientContextExport: boolean;
  allowedOrigins?: string[];
  authorizeAssetRequest?: BibServerOptions['authorizeAssetRequest'];
  validateSubresources: boolean;
  assetTimeoutMs: number;
  maxAssetBytes: number;
  maxUploadBytes: number;
  maxViewport: { width: number; height: number };
  ignoreHTTPSErrors: boolean;
  proxy?: BibServerOptions['proxy'];
  httpCredentials?: BibServerOptions['httpCredentials'];
  timezoneId?: string;
  extraHTTPHeaders?: Record<string, string>;
  deviceScaleFactor?: number;
  preserveWebGLDrawingBuffer: boolean;
  onDialog?: BibServerOptions['onDialog'];
  logger?: BibLogger;
  defaultViewport: { width: number; height: number };
  locale: string;
  colorScheme?: BibColorScheme;
  userAgent: string;
  blockServerMedia: boolean;
  popupPolicy: BibPopupPolicy;
  streamMode: BibStreamModePreference;
  streamIceServers: BibIceServer[];
  canvasStreamFps: number;
  canvasQuality: number;
  disconnectGraceMs: number;
  idleTimeoutMs: number;
  maxSessions: number;
  fallbackPollMs: number;
  maxWsPayloadBytes: number;
  authorizeUpgrade?: BibServerOptions['authorizeUpgrade'];
  validateUrl?: BibServerOptions['validateUrl'];
  resolveInitialContext?: BibServerOptions['resolveInitialContext'];
  onPopup?: BibServerOptions['onPopup'];
  shouldOffloadStream?: BibServerOptions['shouldOffloadStream'];
  onSessionEvent?: BibServerOptions['onSessionEvent'];
}

function writeHttpRejection(socket: Duplex, statusCode: number, reason: string): void {
  if (socket.destroyed) return;
  const body = (reason || 'Rejected').replace(/[\r\n]+/g, ' ').trim() || 'Rejected';
  const phrase = HTTP_STATUS_PHRASES[statusCode] ?? 'Error';
  socket.write(
    `HTTP/1.1 ${statusCode} ${phrase}\r\n` +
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
  private readonly downloadStore: DownloadStore;
  private pendingSessions = 0;
  private closed = false;

  constructor(
    private readonly pool: BrowserPool,
    private readonly config: ResolvedServerConfig,
    downloadStore?: DownloadStore
  ) {
    this.downloadStore = downloadStore ?? new DownloadStore({ downloadPath: this.config.downloadPath });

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

  handleBrowserDisconnect(): void {
    this.config.logger?.error?.('Chromium process disconnected unexpectedly');
    for (const session of Array.from(this.sessions.values())) {
      if (session.socket && !session.socket.destroyed) {
        sendWsJson(session.socket, {
          type: 'error',
          code: 'BROWSER_CRASHED',
          message: 'Chromium process disconnected unexpectedly.',
        });
      }
      this.destroySessionInternal(session, 'browser_crash', { code: 1011, reason: 'Browser crashed' });
    }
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
    this.downloadStore.close();
    await this.pool.close();
  }

  /**
   * Handles a WebSocket HTTP upgrade request if it targets `config.wsPath`.
   * Returns `true` when claimed by `bib`, `false` otherwise.
   */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head?: Buffer): boolean {
    if (!req.url) return false;
    const pathname = req.url.split('?')[0];
    if (pathname !== this.config.wsPath) return false;

    if (this.closed) {
      writeHttpRejection(socket, 503, 'Server closing');
      return true;
    }

    const headerCheck = validateUpgradeHeaders(req);
    if (!headerCheck.ok) {
      writeHttpRejection(socket, headerCheck.statusCode, headerCheck.reason);
      return true;
    }

    // Check Origin allowlist when present (non-browser CLI/test clients may omit Origin).
    if (this.config.allowedOrigins) {
      const origin = req.headers.origin;
      if (typeof origin === 'string' && !this.config.allowedOrigins.includes(origin)) {
        writeHttpRejection(socket, 403, 'Origin not allowed');
        return true;
      }
    }

    void this.acceptUpgrade(req, socket, headerCheck.key, head);
    return true;
  }

  private emitLifecycle(event: BibSessionLifecycleEvent): void {
    try {
      this.config.onSessionEvent?.(event);
    } catch (err) {
      this.config.logger?.warn?.('onSessionEvent observer threw an error', {
        eventType: event.type,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async isUrlAllowed(url: string, sessionId: string): Promise<boolean> {
    if (!this.config.validateUrl) return true;
    try {
      return Boolean(await Promise.resolve(this.config.validateUrl(url, sessionId)));
    } catch (err) {
      this.config.logger?.warn?.('validateUrl hook threw an error; blocking URL', {
        sessionId,
        url,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  private attachSocketHandlers(
    session: LiveSession,
    req: IncomingMessage,
    socket: Duplex,
    head?: Buffer
  ): void {
    let socketClosed = false;

    const send = (msg: ServerToClientMessage) => sendWsJson(socket, msg);

    const onSocketDisconnect = () => {
      if (socketClosed) return;
      socketClosed = true;
      if (!session.destroyed && session.socket === socket) {
        session.socket = null;
        this.emitLifecycle({
          type: 'disconnected',
          sessionId: session.id,
          graceMs: this.config.disconnectGraceMs,
        });
        if (this.config.disconnectGraceMs <= 0) {
          this.destroySessionInternal(session, 'grace_expired');
        } else {
          session.graceTimer = setTimeout(() => {
            if (!session.destroyed && !session.socket) {
              this.destroySessionInternal(session, 'grace_expired');
            }
          }, this.config.disconnectGraceMs);
        }
      }
      if (!socket.destroyed) socket.end();
    };

    const dispatch = (msg: ClientToServerMessage) => {
      if (session.destroyed) return;
      session.lastActivityAt = Date.now();

      // Control messages bypass the FIFO action queue so heartbeats, WebRTC
      // signaling, dialog/file-chooser replies, and teardown never deadlock.
      if (
        msg.type === 'ping' ||
        msg.type === 'destroy' ||
        msg.type === 'set_options' ||
        msg.type === 'resize' ||
        msg.type === 'rtc_answer' ||
        msg.type === 'rtc_ice' ||
        msg.type === 'stream_fallback' ||
        msg.type === 'dialog_response' ||
        msg.type === 'file_chooser_response'
      ) {
        void this.handleClientMessage(session, req, msg);
        return;
      }

      // High-frequency canvas pointer/wheel/key events run on a dedicated
      // low-latency ordered queue so mouse movement and typing inside remote
      // desktop streams (RDP/VNC/Guacamole) never stall behind DOM snapshots.
      if (
        msg.type === 'pointer' ||
        msg.type === 'wheel' ||
        msg.type === 'keyup' ||
        (msg.type === 'keydown' && msg.isCanvas)
      ) {
        session.canvasInputQueue = session.canvasInputQueue
          .then(() => this.handleCanvasInput(session, msg))
          .catch(() => {});
        return;
      }

      session.actionQueue = session.actionQueue
        .then(() => this.handleClientMessage(session, req, msg))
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
      this.config.maxWsPayloadBytes,
      { requireMask: true }
    );

    socket.on('data', decode);
    socket.on('close', onSocketDisconnect);
    socket.on('error', onSocketDisconnect);

    if (head && head.length > 0) {
      decode(head);
    }
  }

  private writeHandshakeSuccess(socket: Duplex, secKey: string): void {
    const accept = computeAcceptKey(secKey);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
  }

  private async acceptUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    secKey: string,
    head?: Buffer
  ): Promise<void> {
    let forcedSessionId: string | undefined;
    let authOwnerId: string | undefined;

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
        } else {
          if (verdict.sessionId) forcedSessionId = verdict.sessionId;
          if (verdict.ownerId) authOwnerId = verdict.ownerId;
        }
      } catch (err) {
        this.config.logger?.error?.('authorizeUpgrade hook failed', {
          error: err instanceof Error ? err.message : String(err),
        });
        writeHttpRejection(socket, 500, 'Authorization hook failed');
        return;
      }
    }

    if (socket.destroyed) return;

    const parsedReq = new URL(req.url ?? this.config.wsPath, 'http://localhost');
    const clientRequestedSid = parsedReq.searchParams.get('sid') || '';
    const lookupSid = forcedSessionId ?? clientRequestedSid;
    const existing = lookupSid ? this.sessions.get(lookupSid) : undefined;

    if (existing && !existing.destroyed) {
      if (existing.ownerId && existing.ownerId !== authOwnerId) {
        writeHttpRejection(socket, 403, 'Session owner mismatch');
        return;
      }

      if (existing.graceTimer) {
        clearTimeout(existing.graceTimer);
        existing.graceTimer = null;
      }
      if (existing.socket && existing.socket !== socket && !existing.socket.destroyed) {
        existing.socket.end();
      }
      existing.socket = socket;
      existing.lastActivityAt = Date.now();

      this.writeHandshakeSuccess(socket, secKey);
      this.emitLifecycle({ type: 'resumed', sessionId: existing.id });

      sendWsJson(socket, {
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

      this.attachSocketHandlers(existing, req, socket, head);

      const scrollPos = await this.pushSnapshot(existing, true);
      if (
        scrollPos &&
        (scrollPos.scrollTop > 0 || scrollPos.scrollLeft > 0) &&
        !existing.destroyed &&
        existing.socket === socket
      ) {
        sendWsJson(socket, {
          type: 'scroll_sync',
          frameKey: 'f0',
          bibId: null,
          scrollTop: scrollPos.scrollTop,
          scrollLeft: scrollPos.scrollLeft,
        });
      }
      return;
    }

    if (this.sessions.size + this.pendingSessions >= this.config.maxSessions) {
      writeHttpRejection(socket, 503, 'Maximum concurrent sessions reached');
      return;
    }

    // Reserve capacity synchronously before any async browser context creation.
    this.pendingSessions++;
    let earlyClosed = false;
    const onEarlyClose = () => {
      earlyClosed = true;
    };
    socket.once('close', onEarlyClose);
    socket.once('error', onEarlyClose);

    let createdContext: BrowserContext | null = null;
    let live: LiveSession | null = null;
    let upgraded = false;

    try {
      // Never allow client-supplied `?sid=` to pick a brand-new session ID.
      const newId = forcedSessionId || `bib_${crypto.randomBytes(16).toString('hex')}`;
      let initialContext: PortableUserContext | undefined;
      if (this.config.resolveInitialContext) {
        const resolved = await Promise.resolve(this.config.resolveInitialContext(req, newId)).catch((err) => {
          this.config.logger?.warn?.('resolveInitialContext hook failed', {
            sessionId: newId,
            error: err instanceof Error ? err.message : String(err),
          });
          return null;
        });
        if (resolved && isValidPortableContext(resolved)) {
          initialContext = resolved;
        }
      }

      if (earlyClosed || socket.destroyed || this.closed) return;

      const { context, page, mediaBlockedCounter } = await this.createBrowserContext(
        newId,
        initialContext,
        this.config.blockServerMedia,
        this.config.colorScheme
      );
      createdContext = context;

      if (earlyClosed || socket.destroyed || this.closed) {
        await context.close().catch(() => {});
        createdContext = null;
        return;
      }

      if (this.sessions.has(newId)) {
        await context.close().catch(() => {});
        createdContext = null;
        writeHttpRejection(socket, 503, 'Session conflict');
        return;
      }

      const session: LiveSession = {
        id: newId,
        assetToken: crypto.randomBytes(16).toString('hex'),
        ...(authOwnerId ? { ownerId: authOwnerId } : {}),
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
        lastStylesHash: '',
        lastUrl: '',
        lastSentUrl: '',
        lastActivityAt: Date.now(),
        historyUrls: [],
        historyIndex: -1,
        pendingHistoryMove: null,
        actionQueue: Promise.resolve(),
        canvasInputQueue: Promise.resolve(),
        frameIdMap: new Map(),
        cdpSessions: new Map(),
        pendingDialogs: new Map(),
        pendingFileChoosers: new Map(),
        lastMutationPingAt: 0,
        mutationPingCount: 0,
        sessionStorageByOrigin: initialContext ? { ...initialContext.sessionStorageByOrigin } : {},
        blockServerMedia: this.config.blockServerMedia,
        popupPolicy: this.config.popupPolicy,
        streamMode: this.config.streamMode,
        activeStreamMode: 'dom',
        colorScheme: this.config.colorScheme,
        canvasStreamFps: this.config.canvasStreamFps,
        canvasQuality: this.config.canvasQuality,
        activeCanvasStreaming: false,
        mainDocEmbedBlocked: false,
        failedOffloadUrl: '',
        failedWebRtcKey: '',
        activeRtc: null,
        canvasStreamTimer: null,
        canvasStreamInFlight: false,
        lastCanvasChangeAt: 0,
        lastCanvasHashes: new Map(),
        mediaBlockedCount: mediaBlockedCounter.count,
        destroyed: false,
      };

      live = session;
      this.sessions.set(newId, session);
      createdContext = null;

      this.attachPopupHandler(session, context);
      await this.attachPageHooks(session, page);

      if (earlyClosed || socket.destroyed || this.closed) {
        this.destroySessionInternal(session, this.closed ? 'shutdown' : 'grace_expired', false);
        return;
      }

      socket.removeListener('close', onEarlyClose);
      socket.removeListener('error', onEarlyClose);

      this.writeHandshakeSuccess(socket, secKey);
      upgraded = true;

      if (this.config.fallbackPollMs > 0) {
        session.fallbackTimer = setInterval(() => {
          if (session.socket && !session.socket.destroyed) {
            void this.pushSnapshot(session, false);
          }
        }, this.config.fallbackPollMs);
      }

      this.emitLifecycle({ type: 'created', sessionId: newId });

      sendWsJson(socket, {
        type: 'ready',
        protocolVersion: BIB_PROTOCOL_VERSION,
        sessionId: newId,
        resumed: false,
        canGoBack: false,
        canGoForward: false,
        blockServerMedia: session.blockServerMedia,
        popupPolicy: session.popupPolicy,
      });

      this.attachSocketHandlers(session, req, socket, head);
    } catch (err) {
      this.config.logger?.error?.('Failed to initialize bib session', {
        error: err instanceof Error ? err.message : String(err),
      });
      if (live && !upgraded) {
        this.destroySessionInternal(live, 'api', false);
      } else if (createdContext) {
        void createdContext.close().catch(() => {});
      }
      if (!upgraded) {
        writeHttpRejection(socket, 500, 'Session init failed');
      } else {
        sendWsJson(socket, {
          type: 'error',
          code: 'SESSION_INIT_FAILED',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      socket.removeListener('close', onEarlyClose);
      socket.removeListener('error', onEarlyClose);
      this.pendingSessions--;
    }
  }

  private async createBrowserContext(
    sessionId: string,
    initialContext: PortableUserContext | undefined,
    blockServerMedia: boolean,
    colorScheme?: BibColorScheme
  ): Promise<{ context: BrowserContext; page: Page; mediaBlockedCounter: { count: number } }> {
    const browser = await this.pool.acquire();
    const effectiveColorScheme = colorScheme ?? this.config.colorScheme;
    const context = await browser.newContext({
      viewport: this.config.defaultViewport,
      locale: this.config.locale,
      userAgent: this.config.userAgent,
      ignoreHTTPSErrors: this.config.ignoreHTTPSErrors,
      ...(effectiveColorScheme ? { colorScheme: effectiveColorScheme } : {}),
      ...(this.config.proxy ? { proxy: this.config.proxy } : {}),
      ...(this.config.httpCredentials ? { httpCredentials: this.config.httpCredentials } : {}),
      ...(this.config.timezoneId ? { timezoneId: this.config.timezoneId } : {}),
      ...(this.config.extraHTTPHeaders ? { extraHTTPHeaders: this.config.extraHTTPHeaders } : {}),
      ...(this.config.deviceScaleFactor !== undefined ? { deviceScaleFactor: this.config.deviceScaleFactor } : {}),
      ...(initialContext?.storageState ? { storageState: initialContext.storageState } : {}),
    });

    // Ensure WebGL contexts preserve their drawing buffer so live `<canvas>`
    // streaming (WebGL-accelerated RDP/VDI viewers) never captures black frames.
    if (this.config.preserveWebGLDrawingBuffer !== false) {
      await context.addInitScript(() => {
        try {
          const proto = HTMLCanvasElement.prototype;
          const origGetContext = proto.getContext;
          if (origGetContext && !(origGetContext as unknown as { __bibWrapped?: boolean }).__bibWrapped) {
            const wrapped = function (
              this: HTMLCanvasElement,
              contextId: string,
              options?: Record<string, unknown>
            ) {
              if (contextId === 'webgl' || contextId === 'webgl2' || contextId === 'experimental-webgl') {
                const merged = Object.assign({}, options || {}, { preserveDrawingBuffer: true });
                return (origGetContext as Function).call(this, contextId, merged);
              }
              return (origGetContext as Function).call(this, contextId, options);
            };
            (wrapped as unknown as { __bibWrapped?: boolean }).__bibWrapped = true;
            proto.getContext = wrapped as typeof proto.getContext;
          }
        } catch {
          // Ignore restricted environments
        }
      });
    }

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

        // Never intercept local in-memory data: or blob: URLs (critical for HTML5
        // RDP/VNC/Guacamole canvas streamers decoding image/video frames via Blob URLs)
        if (reqUrl.startsWith('blob:') || reqUrl.startsWith('data:')) {
          await route.continue().catch(() => {});
          return;
        }

        // Enforce optional server URL policy on document navigations (and subresources when enabled)
        if (
          (rType === 'document' || this.config.validateSubresources) &&
          (reqUrl.startsWith('http://') || reqUrl.startsWith('https://'))
        ) {
          const allowed = await this.isUrlAllowed(reqUrl, sessionId);
          if (!allowed) {
            await route.abort('blockedbyclient').catch(() => {});
            return;
          }
        }

        const liveSess = this.sessions.get(sessionId);
        // Bypass server media blocking automatically while an active streaming `<canvas>`
        // is present so remote-desktop / VDI image tiles and video streams render cleanly;
        // regular HTML pages keep Low-RAM mode active.
        const shouldBlock =
          (liveSess ? liveSess.blockServerMedia : blockServerMedia) && !liveSess?.activeCanvasStreaming;
        if (shouldBlock) {
          if (rType === 'font' || rType === 'media') {
            mediaBlockedCounter.count++;
            if (liveSess) liveSess.mediaBlockedCount++;
            await route.abort().catch(() => {});
            return;
          }
          if (rType === 'image') {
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
          ).catch((err) => {
            this.config.logger?.warn?.('onPopup hook threw an error', {
              sessionId: session.id,
              error: err instanceof Error ? err.message : String(err),
            });
            return undefined;
          });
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
        // Keep the page stack bounded (max 3 pages) while preserving the root opener at index 0
        while (session.pages.length > 3) {
          const oldest = session.pages.splice(1, 1)[0];
          if (oldest && oldest !== popup && !oldest.isClosed()) {
            void oldest.close().catch(() => {});
          }
        }

        session.page = popup;
        session.lastSnapshotHash = '';
        session.lastStylesHash = '';
        session.mainDocEmbedBlocked = false;
        session.failedOffloadUrl = '';
        session.failedWebRtcKey = '';
        void this.syncCanvasStreamState(session, false, undefined, '');

        await popup.setViewportSize(session.viewport).catch(() => {});
        if (session.colorScheme) {
          await popup.emulateMedia({ colorScheme: session.colorScheme }).catch(() => {});
        }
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
              session.lastStylesHash = '';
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
      } catch (err) {
        this.config.logger?.debug?.('Transient popup handling error', {
          sessionId: session.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });
  }

  /**
   * Uses CDP `Fetch.enable` at `requestStage: 'Response'` to strip framing
   * blockers (`X-Frame-Options` and `CSP: frame-ancestors`) ONLY on 2xx
   * subframe document responses that actually carry them.
   *
   * Unlike `context.route` + `route.fetch()`, this keeps 301/302/307/308
   * redirects, relative URL resolution, multiple `Set-Cookie` headers, and
   * cross-origin OOPIF micro-frontends 100% native in Chromium.
   */
  private async attachCdpSubframeUnblocker(session: LiveSession, page: Page): Promise<void> {
    try {
      const cdp = await session.context.newCDPSession(page);
      session.cdpSessions.set(page, cdp);
      page.on('close', () => {
        const stored = session.cdpSessions.get(page);
        if (stored) {
          session.cdpSessions.delete(page);
          void stored.detach().catch(() => {});
        }
      });

      const tree = (await cdp.send('Page.getFrameTree').catch(() => null)) as {
        frameTree?: { frame?: { id?: string } };
      } | null;
      const mainFrameId = tree?.frameTree?.frame?.id ?? '';

      await cdp.send('Fetch.enable', {
        patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Response' }],
      });

      cdp.on('Fetch.requestPaused', async (ev) => {
        try {
          const status = ev.responseStatusCode ?? 0;
          const rawHeaders = ev.responseHeaders ?? [];
          const isMainFrame = Boolean(mainFrameId && ev.frameId === mainFrameId);
          const hasFramingBlocker =
            status >= 200 &&
            status < 300 &&
            rawHeaders.some((h) => {
              const lower = h.name.toLowerCase();
              if (lower === 'x-frame-options') return true;
              if (lower === 'content-security-policy' && /frame-ancestors/i.test(h.value)) {
                const match = /frame-ancestors\s+([^;]+)/i.exec(h.value);
                const val = (match?.[1] ?? '').trim();
                return val !== '*';
              }
              return false;
            });

          // Track whether the active top-level document allows direct client iframe embedding
          if (isMainFrame && status >= 200 && status < 300 && session.page === page) {
            session.mainDocEmbedBlocked = hasFramingBlocker;
          }

          if (isMainFrame || !hasFramingBlocker) {
            await cdp.send('Fetch.continueResponse', { requestId: ev.requestId });
            return;
          }

          const contentLengthHeader = rawHeaders.find((h) => h.name.toLowerCase() === 'content-length');
          const declaredLength = contentLengthHeader ? Number.parseInt(contentLengthHeader.value, 10) : 0;
          if (Number.isFinite(declaredLength) && declaredLength > 5_000_000) {
            await cdp.send('Fetch.continueResponse', { requestId: ev.requestId });
            return;
          }

          const bodyRes = await cdp.send('Fetch.getResponseBody', { requestId: ev.requestId });
          const filteredHeaders: Array<{ name: string; value: string }> = [];
          for (const h of rawHeaders) {
            const lower = h.name.toLowerCase();
            if (lower === 'x-frame-options') continue;
            if (lower === 'content-security-policy') {
              const cleaned = h.value.replace(/frame-ancestors[^;]*(;|$)/gi, '').trim();
              if (cleaned) filteredHeaders.push({ name: h.name, value: cleaned });
              continue;
            }
            filteredHeaders.push(h);
          }

          await cdp.send('Fetch.fulfillRequest', {
            requestId: ev.requestId,
            responseCode: status,
            responseHeaders: filteredHeaders,
            body: bodyRes.base64Encoded ? bodyRes.body : Buffer.from(bodyRes.body).toString('base64'),
          });
        } catch {
          await cdp.send('Fetch.continueResponse', { requestId: ev.requestId }).catch(() => {});
        }
      });
    } catch (err) {
      this.config.logger?.debug?.('CDP subframe unblocker unavailable', {
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async installObserverNow(target: Page | Frame): Promise<void> {
    await target.evaluate(installDomMutationObserver).catch(() => {});
  }

  private async attachPageHooks(session: LiveSession, page: Page): Promise<void> {
    await this.attachCdpSubframeUnblocker(session, page);

    try {
      await page.exposeFunction('__bibMutationPing', () => {
        if (session.destroyed || session.page !== page) return;
        const now = Date.now();
        if (now - session.lastMutationPingAt >= 1000) {
          session.lastMutationPingAt = now;
          session.mutationPingCount = 0;
        }
        session.mutationPingCount++;
        if (session.mutationPingCount > 30) return;
        this.scheduleSnapshotPush(session, false, 65);
      });
    } catch {
      // Already exposed on this page
    }

    try {
      await page.exposeFunction('__bibRtcIce', (streamId: string, candidate: Record<string, unknown>) => {
        if (session.destroyed || !session.socket || session.socket.destroyed) return;
        if (session.activeRtc?.streamId !== streamId) return;
        sendWsJson(session.socket, { type: 'rtc_ice', streamId, candidate });
      });
    } catch {
      // Already exposed on this page
    }

    await page.addInitScript(installDomMutationObserver);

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
          if (session.pendingHistoryMove === 'back') {
            session.pendingHistoryMove = null;
            if (session.historyIndex > 0) {
              session.historyIndex--;
            }
            if (session.historyIndex >= 0 && session.historyIndex < session.historyUrls.length) {
              session.historyUrls[session.historyIndex] = newUrl;
            }
          } else if (session.pendingHistoryMove === 'forward') {
            session.pendingHistoryMove = null;
            if (session.historyIndex < session.historyUrls.length - 1) {
              session.historyIndex++;
            }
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
        // Child iframe navigated: ensure it has a live MutationObserver and stream
        // updates after both domcontentloaded and full load (critical for nested SPA micro-frontends).
        this.scheduleSnapshotPush(session, false, 180);
        void fr
          .waitForLoadState('domcontentloaded', { timeout: 5000 })
          .then(async () => {
            if (session.destroyed || session.page !== page || fr.isDetached()) return;
            await this.installObserverNow(fr);
            this.scheduleSnapshotPush(session, false, 100);
            await fr.waitForLoadState('load', { timeout: 8000 }).catch(() => {});
            if (session.destroyed || session.page !== page || fr.isDetached()) return;
            this.scheduleSnapshotPush(session, false, 120);
          })
          .catch(() => {});
      }
    });

    page.on('download', (download) => {
      if (session.destroyed || session.page !== page) return;
      const info = this.downloadStore.register(session.id, session.assetToken, download);
      sendWsJson(session.socket, {
        type: 'download',
        filename: info.filename,
        url: download.url(),
        downloadId: info.downloadId,
        downloadUrl: info.downloadUrl,
      });
    });

    page.on('dialog', async (dialog) => {
      const rawType = dialog.type();
      const dialogType: BibDialogType =
        rawType === 'alert' || rawType === 'confirm' || rawType === 'prompt' || rawType === 'beforeunload'
          ? rawType
          : 'alert';
      const message = dialog.message();
      const defaultValue = dialogType === 'prompt' ? dialog.defaultValue() : undefined;

      if (session.destroyed || session.page !== page) {
        await dialog.dismiss().catch(() => {});
        return;
      }

      if (this.config.onDialog) {
        try {
          const decision = await Promise.resolve(
            this.config.onDialog({
              sessionId: session.id,
              type: dialogType,
              message,
              ...(defaultValue !== undefined ? { defaultValue } : {}),
            })
          );
          if (decision && decision !== 'client') {
            if (decision.accept) {
              await dialog.accept(decision.promptText).catch(() => {});
            } else {
              await dialog.dismiss().catch(() => {});
            }
            return;
          }
        } catch (err) {
          this.config.logger?.warn?.('onDialog hook threw an error', {
            sessionId: session.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (session.destroyed || !session.socket || session.socket.destroyed) {
        await dialog.dismiss().catch(() => {});
        return;
      }

      const dialogId = `dlg_${crypto.randomBytes(8).toString('hex')}`;
      const timer = setTimeout(() => {
        const pending = session.pendingDialogs.get(dialogId);
        if (!pending) return;
        session.pendingDialogs.delete(dialogId);
        void pending.dialog.dismiss().catch(() => {});
      }, 30_000);
      session.pendingDialogs.set(dialogId, { dialog, timer });

      sendWsJson(session.socket, {
        type: 'dialog',
        dialogId,
        dialogType,
        message,
        ...(defaultValue !== undefined ? { defaultValue } : {}),
      });
    });

    page.on('filechooser', async (chooser) => {
      if (session.destroyed || session.page !== page || !session.socket || session.socket.destroyed) {
        return;
      }
      const chooserId = `fc_${crypto.randomBytes(8).toString('hex')}`;
      const accept = await chooser.element().getAttribute('accept').catch(() => null);
      const timer = setTimeout(() => {
        session.pendingFileChoosers.delete(chooserId);
      }, 60_000);
      session.pendingFileChoosers.set(chooserId, { chooser, timer });

      sendWsJson(session.socket, {
        type: 'file_chooser',
        chooserId,
        multiple: chooser.isMultiple(),
        ...(accept ? { accept } : {}),
      });
    });
  }

  private async captureSessionStorage(session: LiveSession): Promise<void> {
    if (session.destroyed) return;
    const seenOrigins = new Map<string, Record<string, string>>();
    for (const frame of session.page.frames()) {
      if (frame.isDetached()) continue;
      try {
        const data = await frame.evaluate(() => {
          const origin = window.location.origin;
          if (!origin || origin === 'null') return null;
          const entries: Record<string, string> = {};
          for (let i = 0; i < window.sessionStorage.length; i++) {
            const k = window.sessionStorage.key(i);
            if (k !== null) entries[k] = window.sessionStorage.getItem(k) ?? '';
          }
          return { origin, entries };
        });
        if (!data) continue;
        const existing = seenOrigins.get(data.origin);
        if (existing) {
          Object.assign(existing, data.entries);
        } else {
          seenOrigins.set(data.origin, { ...data.entries });
        }
      } catch {
        // Ignore about:blank, opaque origins, or mid-navigation execution context destruction
      }
    }
    for (const [origin, entries] of seenOrigins) {
      if (Object.keys(entries).length === 0) {
        delete session.sessionStorageByOrigin[origin];
      } else {
        session.sessionStorageByOrigin[origin] = entries;
      }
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

  private async pushSnapshot(
    session: LiveSession,
    force = false
  ): Promise<{ scrollTop: number; scrollLeft: number } | null> {
    if (session.destroyed || !session.socket || session.socket.destroyed) return null;
    if (session.snapshotInFlight) {
      if (force) session.pendingSnapshotForce = true;
      return null;
    }

    session.snapshotInFlight = true;
    const t0 = performance.now();

    try {
      session.frameIdMap.clear();
      const snap = await serializeFrameRecursive(
        session.page.mainFrame(),
        {
          sessionId: session.id,
          assetPath: this.config.assetPath,
          assetToken: session.assetToken,
          canvasQuality: session.canvasQuality,
          allowMirrorScripts: this.config.allowMirrorScripts,
        },
        session.frameIdMap,
        0,
        'f0'
      );

      // Avoid wiping the client viewport with an empty body while a new page or about:blank popup is still loading
      if ((snap.readyState === 'loading' || snap.url === 'about:blank') && snap.bodyHtml.trim().length < 20) {
        return null;
      }

      // Activate, offload, or deactivate adaptive `<canvas>` live streaming strictly
      // based on whether the current page (or any nested iframe) renders a large `<canvas>`.
      void this.syncCanvasStreamState(session, snap.hasStreamCanvas, snap.primaryStreamCanvas, snap.url);

      const styleHashInput = snap.styles.map((s) => `${s.key}|${s.media ?? ''}|${s.content}`).join('\n');
      const styleHash = crypto.createHash('md5').update(styleHashInput).digest('hex');
      const hash = crypto
        .createHash('md5')
        .update(
          `${snap.url}\n${snap.title}\n${snap.htmlClass}\n${snap.htmlStyle}\n${snap.bodyClass}\n${snap.bodyStyle}\n${styleHashInput}\n${snap.bodyHtml}`
        )
        .digest('hex');

      const isNavigation = snap.url !== session.lastSentUrl;

      if (force || isNavigation || hash !== session.lastSnapshotHash) {
        const stylesUnchanged = !force && !isNavigation && styleHash === session.lastStylesHash;
        session.lastStylesHash = styleHash;
        session.lastSnapshotHash = hash;
        session.lastUrl = snap.url;
        session.lastSentUrl = snap.url;

        const bytes =
          Buffer.byteLength(snap.bodyHtml, 'utf8') +
          (stylesUnchanged ? 0 : Buffer.byteLength(styleHashInput, 'utf8'));
        sendWsJson(
          session.socket,
          {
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
            styles: stylesUnchanged ? [] : snap.styles,
            ...(stylesUnchanged ? { stylesUnchanged: true } : {}),
            bodyHtml: snap.bodyHtml,
            frameKey: 'f0',
            nodeCount: snap.nodeCount,
            bytes,
            serializeMs: Math.round(performance.now() - t0),
            mediaBlockedCount: session.mediaBlockedCount,
          },
          { droppable: !force && !isNavigation }
        );
      }

      return { scrollTop: snap.scrollTop, scrollLeft: snap.scrollLeft };
    } catch (err) {
      this.config.logger?.debug?.('Snapshot serialization skipped', {
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      session.snapshotInFlight = false;
      if (session.pendingSnapshotForce && !session.destroyed) {
        session.pendingSnapshotForce = false;
        setTimeout(() => void this.pushSnapshot(session, true), 80);
      }
    }
  }

  private setActiveStreamMode(
    session: LiveSession,
    mode: BibActiveStreamMode,
    url?: string,
    reason?: string
  ): void {
    if (session.activeStreamMode === mode && (mode !== 'native-iframe' || session.lastUrl === url)) {
      return;
    }
    session.activeStreamMode = mode;
    this.emitLifecycle({ type: 'stream_mode', sessionId: session.id, mode, url, reason });
    sendWsJson(session.socket, { type: 'stream_mode', mode, url, reason });
  }

  private async closeActiveRtc(session: LiveSession): Promise<void> {
    const rtc = session.activeRtc;
    if (!rtc) return;
    session.activeRtc = null;
    sendWsJson(session.socket, { type: 'rtc_close', streamId: rtc.streamId });
    if (!rtc.frame.isDetached()) {
      await rtc.frame
        .evaluate((id: string) => {
          const peersKey = Symbol.for('bib.rtcPeers');
          const peers = (window as unknown as Record<symbol, Record<string, RTCPeerConnection> | undefined>)[
            peersKey
          ];
          const pc = peers?.[id];
          if (pc) {
            try {
              for (const s of pc.getSenders()) s.track?.stop();
              pc.close();
            } catch {}
            delete peers[id];
          }
        }, rtc.streamId)
        .catch(() => {});
    }
  }

  private stopCanvasPollLoop(session: LiveSession): void {
    if (session.canvasStreamTimer) {
      clearTimeout(session.canvasStreamTimer);
      session.canvasStreamTimer = null;
    }
    session.lastCanvasHashes.clear();
  }

  private async startServerWebRtc(
    session: LiveSession,
    target: { frameKey: string; bibId: string; width: number; height: number },
    pageUrl: string
  ): Promise<boolean> {
    if (!isSafeBibId(target.bibId)) return false;
    const frame = session.frameIdMap.get(target.frameKey) || session.page.mainFrame();
    if (!frame || frame.isDetached()) return false;

    await this.closeActiveRtc(session);
    const streamId = `rtc_${crypto.randomBytes(4).toString('hex')}`;
    const fps = Math.max(1, Math.min(30, session.canvasStreamFps));
    const iceServers = this.config.streamIceServers;

    try {
      const offer = await frame.evaluate(
        async ({
          id,
          bibId,
          targetFps,
          servers,
        }: {
          id: string;
          bibId: string;
          targetFps: number;
          servers: BibIceServer[];
        }) => {
          if (typeof RTCPeerConnection === 'undefined') return null;
          const cv = document.querySelector(`canvas[data-bib-id="${bibId}"]`) as HTMLCanvasElement | null;
          if (!cv || typeof cv.captureStream !== 'function') return null;

          let stream: MediaStream;
          try {
            stream = cv.captureStream(targetFps);
          } catch {
            return null;
          }
          if (!stream || stream.getVideoTracks().length === 0) return null;

          const winAny = window as unknown as {
            __bibRtcIce?: (sid: string, c: Record<string, unknown>) => void;
          } & Record<symbol, Record<string, RTCPeerConnection> | undefined>;
          const peersKey = Symbol.for('bib.rtcPeers');
          let peers = winAny[peersKey];
          if (!peers) {
            peers = {};
            winAny[peersKey] = peers;
          }

          const pc = new RTCPeerConnection({ iceServers: servers });
          peers[id] = pc;
          pc.onicecandidate = (ev) => {
            if (ev.candidate && typeof winAny.__bibRtcIce === 'function') {
              try {
                winAny.__bibRtcIce(id, ev.candidate.toJSON() as Record<string, unknown>);
              } catch {}
            }
          };

          for (const track of stream.getTracks()) {
            // Hint Chromium's WebRTC encoder that this is crisp desktop/UI text,
            // preventing resolution downscaling and blurry text during ramp-up.
            if (track.kind === 'video' && 'contentHint' in track) {
              try {
                (track as MediaStreamTrack & { contentHint: string }).contentHint = 'detail';
              } catch {}
            }
            const sender = pc.addTrack(track, stream);
            if (track.kind === 'video' && typeof sender.getParameters === 'function') {
              try {
                const params = sender.getParameters() as RTCRtpSendParameters & {
                  degradationPreference?: string;
                };
                params.degradationPreference = 'maintain-resolution';
                if (!params.encodings || params.encodings.length === 0) {
                  params.encodings = [{}];
                }
                params.encodings[0]!.maxBitrate = 4_500_000;
                params.encodings[0]!.maxFramerate = targetFps;
                await sender.setParameters(params).catch(() => {});
              } catch {}
            }
          }
          const desc = await pc.createOffer();
          // Raise initial WebRTC start bitrate only on VP8/VP9/AV1 video codec fmtp lines
          // so frame 1 is native resolution without mutating audio/RTX/RED parameters.
          let sdp = desc.sdp || '';
          if (sdp) {
            const videoPts = new Set<string>();
            const rtpmapRe = /^a=rtpmap:(\d+)\s+(VP8|VP9|AV1)\//gim;
            let match: RegExpExecArray | null;
            while ((match = rtpmapRe.exec(sdp)) !== null) {
              if (match[1]) videoPts.add(match[1]);
            }
            if (videoPts.size > 0) {
              sdp = sdp.replace(
                /^(a=fmtp:(\d+)\s+.*)(\r?\n)/gm,
                (line, body: string, pt: string, eol: string) => {
                  if (!videoPts.has(pt) || body.includes('x-google-start-bitrate')) return line;
                  return `${body};x-google-start-bitrate=2500;x-google-min-bitrate=1000;x-google-max-bitrate=5000${eol}`;
                }
              );
            }
          }
          await pc.setLocalDescription({ type: desc.type, sdp }).catch(async () => {
            await pc.setLocalDescription(desc);
          });
          return pc.localDescription?.sdp || desc.sdp || null;
        },
        { id: streamId, bibId: target.bibId, targetFps: fps, servers: iceServers }
      );

      if (!offer || session.destroyed || !session.socket || session.socket.destroyed) {
        return false;
      }

      session.activeRtc = { streamId, frameKey: target.frameKey, bibId: target.bibId, frame };
      this.setActiveStreamMode(session, 'server-webrtc', pageUrl, 'chromium-webrtc');
      sendWsJson(session.socket, {
        type: 'rtc_offer',
        streamId,
        frameKey: target.frameKey,
        bibId: target.bibId,
        sdp: offer,
        ...(iceServers.length > 0 ? { iceServers } : {}),
      });
      return true;
    } catch (err) {
      this.config.logger?.debug?.('WebRTC offer setup failed; falling back to canvas frames', {
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  private async syncCanvasStreamState(
    session: LiveSession,
    hasStreamCanvas: boolean,
    primaryCanvas?: { frameKey: string; bibId: string; width: number; height: number },
    pageUrl?: string
  ): Promise<void> {
    session.lastPrimaryCanvas = primaryCanvas;
    const url = pageUrl || session.lastUrl || '';

    if (!hasStreamCanvas || session.streamMode === 'off' || session.canvasStreamFps <= 0 || session.destroyed) {
      session.activeCanvasStreaming = false;
      this.stopCanvasPollLoop(session);
      await this.closeActiveRtc(session);
      if (!session.destroyed) {
        this.setActiveStreamMode(session, 'dom', url || undefined, 'no-active-canvas');
      }
      return;
    }

    const isHttp = url.startsWith('http://') || url.startsWith('https://');
    let hasHttpOnlyCookies = false;
    if (isHttp) {
      try {
        const cookies = await session.context.cookies(url);
        hasHttpOnlyCookies = cookies.some((c) => c.httpOnly);
      } catch {
        hasHttpOnlyCookies = true;
      }
    }

    const canNativeIframe = Boolean(
      isHttp && !session.mainDocEmbedBlocked && !hasHttpOnlyCookies && session.failedOffloadUrl !== url
    );

    let effectivePref: BibStreamModePreference = session.streamMode;
    if (this.config.shouldOffloadStream && isHttp) {
      const override = await Promise.resolve(
        this.config.shouldOffloadStream({
          sessionId: session.id,
          url,
          canNativeIframe,
          hasHttpOnlyCookies,
        })
      ).catch(() => undefined);
      if (
        override === 'auto' ||
        override === 'client' ||
        override === 'server' ||
        override === 'server-webrtc' ||
        override === 'server-canvas' ||
        override === 'off'
      ) {
        effectivePref = override;
      }
    }

    if (effectivePref === 'off') {
      session.activeCanvasStreaming = false;
      this.stopCanvasPollLoop(session);
      await this.closeActiveRtc(session);
      this.setActiveStreamMode(session, 'dom', url, 'disabled-by-policy');
      return;
    }

    // Tier 1: 100% Client Offload via native <iframe> (0% server CPU & bandwidth).
    // Opt-in via `streamMode: 'client'` or `shouldOffloadStream` returning `'client'`
    // so authenticated sessions (cookies/localStorage/sessionStorage) in `'auto'`
    // mode are never unexpectedly detached from the server Chromium context.
    if (effectivePref === 'client' && canNativeIframe) {
      session.activeCanvasStreaming = false;
      this.stopCanvasPollLoop(session);
      await this.closeActiveRtc(session);
      this.setActiveStreamMode(session, 'native-iframe', url, 'embeddable-direct');
      return;
    }

    // Tier 2: Direct Chromium WebRTC (24-30 FPS native video, 0% Node re-encoding!)
    const rtcKey = primaryCanvas ? `${url}|${primaryCanvas.frameKey}:${primaryCanvas.bibId}` : '';
    if (
      (effectivePref === 'auto' ||
        effectivePref === 'client' ||
        effectivePref === 'server' ||
        effectivePref === 'server-webrtc') &&
      primaryCanvas &&
      rtcKey !== session.failedWebRtcKey
    ) {
      session.activeCanvasStreaming = true;
      this.stopCanvasPollLoop(session);
      if (
        session.activeRtc &&
        session.activeRtc.frameKey === primaryCanvas.frameKey &&
        session.activeRtc.bibId === primaryCanvas.bibId
      ) {
        return;
      }
      const started = await this.startServerWebRtc(session, primaryCanvas, url);
      if (started) return;
      session.failedWebRtcKey = rtcKey;
    }

    // Tier 3: Universal WebP / GPU Screenshot Fallback over WebSocket (100% TCP, 0 B/s idle!)
    await this.closeActiveRtc(session);
    const reason =
      effectivePref === 'server-canvas'
        ? 'explicit-server-canvas'
        : session.mainDocEmbedBlocked
          ? 'iframe-blocked-fallback'
          : hasHttpOnlyCookies
            ? 'httponly-cookies-fallback'
            : 'webrtc-fallback';
    this.setActiveStreamMode(session, 'server-canvas', url, reason);
    if (!session.activeCanvasStreaming || !session.canvasStreamTimer) {
      session.activeCanvasStreaming = true;
      session.lastCanvasChangeAt = Date.now();
      session.lastCanvasHashes.clear();
      this.scheduleCanvasTick(session, 60);
    }
  }

  private pokeCanvasStream(session: LiveSession): void {
    if (!session.activeCanvasStreaming || session.activeStreamMode !== 'server-canvas' || session.destroyed) return;
    session.lastCanvasChangeAt = Date.now();
    if (!session.canvasStreamInFlight) {
      if (session.canvasStreamTimer) {
        clearTimeout(session.canvasStreamTimer);
        session.canvasStreamTimer = null;
      }
      this.scheduleCanvasTick(session, 25);
    }
  }

  private scheduleCanvasTick(session: LiveSession, delayMs?: number): void {
    if (
      !session.activeCanvasStreaming ||
      session.activeStreamMode !== 'server-canvas' ||
      session.destroyed ||
      session.canvasStreamFps <= 0
    ) {
      return;
    }
    if (session.canvasStreamTimer) return;

    const baseInterval = Math.max(33, Math.round(1000 / session.canvasStreamFps));
    const idleForMs = Date.now() - session.lastCanvasChangeAt;
    const waitMs = delayMs ?? (idleForMs > 1500 ? Math.max(350, baseInterval) : baseInterval);

    session.canvasStreamTimer = setTimeout(() => {
      session.canvasStreamTimer = null;
      void this.captureAndPushCanvasFrames(session);
    }, waitMs);
  }

  private async captureAndPushCanvasFrames(session: LiveSession): Promise<void> {
    if (
      session.destroyed ||
      !session.activeCanvasStreaming ||
      !session.socket ||
      session.socket.destroyed ||
      session.canvasStreamInFlight
    ) {
      if (session.activeCanvasStreaming && !session.destroyed) {
        this.scheduleCanvasTick(session, 400);
      }
      return;
    }

    session.canvasStreamInFlight = true;
    let anyChanged = false;
    let foundAnyCanvas = false;

    try {
      const quality = Math.max(0.1, Math.min(1, session.canvasQuality));
      const framesToScan: Array<[string, Frame]> =
        session.frameIdMap.size > 0 ? Array.from(session.frameIdMap.entries()) : [['f0', session.page.mainFrame()]];

      for (const [fKey, frame] of framesToScan) {
        if (session.destroyed || !session.socket || session.socket.destroyed) break;
        if (frame.isDetached()) continue;

        type CanvasCaptureItem = {
          bibId: string;
          width: number;
          height: number;
          dataUrl?: string;
          needsScreenshot?: boolean;
        };

        const items = await frame
          .evaluate((q: number) => {
            const out: Array<{
              bibId: string;
              width: number;
              height: number;
              dataUrl?: string;
              needsScreenshot?: boolean;
            }> = [];
            const canvases = document.querySelectorAll('canvas[data-bib-id]');
            for (let i = 0; i < canvases.length; i++) {
              const c = canvases[i] as HTMLCanvasElement;
              const cw = c.width || 0;
              const ch = c.height || 0;
              if (!((cw >= 200 && ch >= 150) || cw * ch >= 30_000)) continue;
              const rect = c.getBoundingClientRect();
              if (rect.width < 20 || rect.height < 20) continue;
              const bibId = c.getAttribute('data-bib-id');
              if (!bibId) continue;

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
                let dataUrl = source.toDataURL('image/webp', q);
                if (!dataUrl || !dataUrl.startsWith('data:image/webp')) {
                  dataUrl = source.toDataURL('image/jpeg', q);
                }
                if (dataUrl && dataUrl.length < 950_000) {
                  out.push({ bibId, width: cw, height: ch, dataUrl });
                } else {
                  out.push({ bibId, width: cw, height: ch, needsScreenshot: true });
                }
              } catch {
                // OffscreenCanvas transferred to Worker or tainted cross-origin canvas -> fallback to GPU screenshot
                out.push({ bibId, width: cw, height: ch, needsScreenshot: true });
              }
            }
            return out;
          }, quality)
          .catch(() => [] as CanvasCaptureItem[]);

        for (const item of items) {
          if (!isSafeBibId(item.bibId)) continue;
          foundAnyCanvas = true;
          let dataUrl = item.dataUrl;

          if (!dataUrl && item.needsScreenshot) {
            try {
              const buf = await frame
                .locator(`[data-bib-id="${item.bibId}"]`)
                .first()
                .screenshot({ type: 'jpeg', quality: Math.max(20, Math.round(quality * 100)), timeout: 1500 });
              if (buf && buf.length > 0 && buf.length < 750_000) {
                dataUrl = `data:image/jpeg;base64,${buf.toString('base64')}`;
              }
            } catch {
              // Element detached or mid-layout; skip this tick
            }
          }

          if (!dataUrl) continue;

          const cacheKey = `${fKey}:${item.bibId}`;
          const hash = crypto.createHash('md5').update(dataUrl).digest('hex');
          if (session.lastCanvasHashes.get(cacheKey) !== hash) {
            session.lastCanvasHashes.set(cacheKey, hash);
            anyChanged = true;
            sendWsJson(
              session.socket,
              {
                type: 'canvas_frame',
                frameKey: fKey,
                bibId: item.bibId,
                dataUrl,
                width: item.width,
                height: item.height,
              },
              { droppable: true }
            );
          }
        }
      }

      if (anyChanged) {
        session.lastCanvasChangeAt = Date.now();
      } else if (!foundAnyCanvas && Date.now() - session.lastCanvasChangeAt > 3000) {
        // Canvas disappeared from the DOM -> turn streaming off until a snapshot sees one again
        void this.syncCanvasStreamState(session, false, undefined, session.lastUrl);
        return;
      }
    } catch {
      // Ignore transient frame navigation errors
    } finally {
      session.canvasStreamInFlight = false;
      if (session.activeCanvasStreaming && !session.destroyed) {
        this.scheduleCanvasTick(session);
      }
    }
  }

  private async resolveCanvasCoords(
    s: LiveSession,
    msg: { bibId?: string | null; frameKey?: string; relX?: number; relY?: number; x?: number; y?: number }
  ): Promise<{ px: number; py: number } | null> {
    if (msg.bibId && isSafeBibId(msg.bibId) && typeof msg.relX === 'number' && typeof msg.relY === 'number') {
      const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
      try {
        const box = await targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first().boundingBox({ timeout: 800 });
        if (box && box.width > 0 && box.height > 0) {
          return {
            px: box.x + Math.max(0, Math.min(1, msg.relX)) * box.width,
            py: box.y + Math.max(0, Math.min(1, msg.relY)) * box.height,
          };
        }
      } catch {
        // Fall through to raw coordinates
      }
    }
    if (typeof msg.x === 'number' && typeof msg.y === 'number') {
      return { px: msg.x, py: msg.y };
    }
    return null;
  }

  private async handleCanvasInput(
    s: LiveSession,
    msg: Extract<ClientToServerMessage, { type: 'pointer' | 'wheel' | 'keydown' | 'keyup' }>
  ): Promise<void> {
    if (s.destroyed) return;
    try {
      if (msg.type === 'pointer') {
        const coords = await this.resolveCanvasCoords(s, msg);
        if (!coords) return;
        const btn: 'left' | 'middle' | 'right' =
          msg.button === 2 ? 'right' : msg.button === 1 ? 'middle' : 'left';
        if (msg.action === 'move') {
          await s.page.mouse.move(coords.px, coords.py);
        } else if (msg.action === 'down') {
          await s.page.mouse.move(coords.px, coords.py);
          await s.page.mouse.down({ button: btn });
          this.pokeCanvasStream(s);
        } else if (msg.action === 'up') {
          await s.page.mouse.move(coords.px, coords.py);
          await s.page.mouse.up({ button: btn });
          this.pokeCanvasStream(s);
        } else if (msg.action === 'contextmenu') {
          await s.page.mouse.click(coords.px, coords.py, { button: 'right' });
          this.pokeCanvasStream(s);
        }
        return;
      }

      if (msg.type === 'wheel') {
        const coords = await this.resolveCanvasCoords(s, msg);
        if (coords) {
          await s.page.mouse.move(coords.px, coords.py);
        }
        await s.page.mouse.wheel(msg.deltaX, msg.deltaY);
        this.pokeCanvasStream(s);
        return;
      }

      if (msg.type === 'keydown') {
        const key = String(msg.key || '');
        if (!key) return;
        const mods: string[] = [];
        if (msg.ctrlKey && key !== 'Control') mods.push('Control');
        if (msg.altKey && key !== 'Alt') mods.push('Alt');
        if (msg.shiftKey && key !== 'Shift' && key.length > 1) mods.push('Shift');
        if (msg.metaKey && key !== 'Meta') mods.push('Meta');

        if (mods.length > 0) {
          await s.page.keyboard.press([...mods, key].join('+')).catch(() => {});
        } else {
          await s.page.keyboard.down(key).catch(() => {});
        }
        this.pokeCanvasStream(s);
        return;
      }

      if (msg.type === 'keyup') {
        const key = String(msg.key || '');
        if (key) {
          await s.page.keyboard.up(key).catch(() => {});
        }
      }
    } catch {
      // Ignore transient input errors during page navigation
    }
  }

  private destroySessionInternal(
    session: LiveSession,
    reason: Extract<BibSessionLifecycleEvent, { type: 'destroyed' }>['reason'],
    closeFrame?: { code: number; reason?: string } | false
  ): void {
    if (session.destroyed) return;
    session.destroyed = true;
    session.activeCanvasStreaming = false;
    this.sessions.delete(session.id);

    if (session.graceTimer) clearTimeout(session.graceTimer);
    if (session.fallbackTimer) clearInterval(session.fallbackTimer);
    if (session.mutationDebounceTimer) clearTimeout(session.mutationDebounceTimer);
    if (session.canvasStreamTimer) clearTimeout(session.canvasStreamTimer);

    for (const pending of session.pendingDialogs.values()) {
      clearTimeout(pending.timer);
      void pending.dialog.dismiss().catch(() => {});
    }
    session.pendingDialogs.clear();

    for (const pending of session.pendingFileChoosers.values()) {
      clearTimeout(pending.timer);
    }
    session.pendingFileChoosers.clear();

    for (const cdp of session.cdpSessions.values()) {
      void cdp.detach().catch(() => {});
    }
    session.cdpSessions.clear();

    this.downloadStore.cleanupSession(session.id);

    session.activeRtc = null;
    session.lastCanvasHashes.clear();

    void session.context.close().catch(() => {});
    if (session.socket && !session.socket.destroyed) {
      if (closeFrame !== false) {
        session.socket.write(encodeWsCloseFrame(closeFrame?.code ?? 1000, closeFrame?.reason));
      }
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
        case 'dialog_response': {
          const pending = s.pendingDialogs.get(msg.dialogId);
          if (!pending) return;
          s.pendingDialogs.delete(msg.dialogId);
          clearTimeout(pending.timer);
          if (msg.accept) {
            await pending.dialog.accept(msg.promptText).catch(() => {});
          } else {
            await pending.dialog.dismiss().catch(() => {});
          }
          return;
        }
        case 'file_chooser_response': {
          const pending = s.pendingFileChoosers.get(msg.chooserId);
          if (!pending) return;
          s.pendingFileChoosers.delete(msg.chooserId);
          clearTimeout(pending.timer);
          if (msg.cancelled || msg.files.length === 0) {
            await pending.chooser.setFiles([]).catch(() => {});
            return;
          }
          let totalBytes = 0;
          const decodedFiles: Array<{ name: string; mimeType: string; buffer: Buffer }> = [];
          for (const f of msg.files) {
            const buffer = Buffer.from(f.dataBase64, 'base64');
            totalBytes += buffer.length;
            if (totalBytes > this.config.maxUploadBytes) {
              sendWsJson(s.socket, {
                type: 'error',
                code: 'UPLOAD_TOO_LARGE',
                message: `Upload exceeds maximum size of ${this.config.maxUploadBytes} bytes.`,
              });
              return;
            }
            const safeName = path.basename(f.name || 'file').replace(/[\r\n\0]/g, '_') || 'file';
            decodedFiles.push({
              name: safeName,
              mimeType: f.mimeType || 'application/octet-stream',
              buffer,
            });
          }
          await pending.chooser.setFiles(decodedFiles).catch((err) => {
            this.config.logger?.warn?.('fileChooser.setFiles failed', {
              sessionId: s.id,
              error: err instanceof Error ? err.message : String(err),
            });
          });
          return;
        }
        case 'clipboard_write': {
          const wrote = await s.page
            .evaluate(async (text: string) => {
              if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                await navigator.clipboard.writeText(text);
                return true;
              }
              return false;
            }, msg.text)
            .catch(() => false);
          if (!wrote) {
            await s.page.keyboard.insertText(msg.text).catch(() => {});
          }
          return;
        }
        case 'set_options': {
          if (typeof msg.blockServerMedia === 'boolean') {
            s.blockServerMedia = msg.blockServerMedia;
          }
          if (msg.popupPolicy === 'same-page' || msg.popupPolicy === 'notify-only' || msg.popupPolicy === 'block') {
            s.popupPolicy = msg.popupPolicy;
          }
          if (
            msg.streamMode === 'auto' ||
            msg.streamMode === 'client' ||
            msg.streamMode === 'server' ||
            msg.streamMode === 'server-webrtc' ||
            msg.streamMode === 'server-canvas' ||
            msg.streamMode === 'off'
          ) {
            s.streamMode = msg.streamMode;
            s.failedOffloadUrl = '';
            s.failedWebRtcKey = '';
            if (s.lastPrimaryCanvas || s.activeStreamMode !== 'dom') {
              void this.syncCanvasStreamState(s, Boolean(s.lastPrimaryCanvas), s.lastPrimaryCanvas, s.lastUrl);
            }
          }
          if (
            msg.colorScheme === 'light' ||
            msg.colorScheme === 'dark' ||
            msg.colorScheme === 'no-preference'
          ) {
            s.colorScheme = msg.colorScheme;
            await Promise.all(
              s.pages
                .filter((p) => !p.isClosed())
                .map((p) => p.emulateMedia({ colorScheme: msg.colorScheme }).catch(() => {}))
            );
            this.scheduleSnapshotPush(s, true, 60);
          }
          if (typeof msg.canvasStreamFps === 'number' && Number.isFinite(msg.canvasStreamFps)) {
            s.canvasStreamFps = Math.max(0, Math.min(30, Math.round(msg.canvasStreamFps)));
            if (s.canvasStreamFps === 0) {
              void this.syncCanvasStreamState(s, false, undefined, s.lastUrl);
            }
          }
          if (typeof msg.canvasQuality === 'number' && Number.isFinite(msg.canvasQuality)) {
            s.canvasQuality = Math.max(0.1, Math.min(1, msg.canvasQuality));
          }
          return;
        }
        case 'rtc_answer': {
          if (s.activeRtc && s.activeRtc.streamId === msg.streamId && !s.activeRtc.frame.isDetached()) {
            await s.activeRtc.frame
              .evaluate(
                async ({ id, sdp }: { id: string; sdp: string }) => {
                  const peersKey = Symbol.for('bib.rtcPeers');
                  const peers = (
                    window as unknown as Record<symbol, Record<string, RTCPeerConnection> | undefined>
                  )[peersKey];
                  const pc = peers?.[id];
                  if (pc) {
                    await pc.setRemoteDescription({ type: 'answer', sdp });
                  }
                },
                { id: msg.streamId, sdp: msg.sdp }
              )
              .catch(() => {});
          }
          return;
        }
        case 'rtc_ice': {
          if (s.activeRtc && s.activeRtc.streamId === msg.streamId && !s.activeRtc.frame.isDetached()) {
            await s.activeRtc.frame
              .evaluate(
                async ({ id, cand }: { id: string; cand: Record<string, unknown> }) => {
                  const peersKey = Symbol.for('bib.rtcPeers');
                  const peers = (
                    window as unknown as Record<symbol, Record<string, RTCPeerConnection> | undefined>
                  )[peersKey];
                  const pc = peers?.[id];
                  if (pc) {
                    await pc.addIceCandidate(cand as RTCIceCandidateInit);
                  }
                },
                { id: msg.streamId, cand: msg.candidate }
              )
              .catch(() => {});
          }
          return;
        }
        case 'stream_fallback': {
          if (msg.fromMode === 'native-iframe') {
            s.failedOffloadUrl = s.lastUrl;
          } else if (msg.fromMode === 'server-webrtc') {
            if (s.lastPrimaryCanvas) {
              s.failedWebRtcKey = `${s.lastUrl}|${s.lastPrimaryCanvas.frameKey}:${s.lastPrimaryCanvas.bibId}`;
            }
            await this.closeActiveRtc(s);
          }
          await this.syncCanvasStreamState(s, Boolean(s.lastPrimaryCanvas), s.lastPrimaryCanvas, s.lastUrl);
          return;
        }
        case 'resize': {
          if (msg.width && msg.height) {
            s.viewport = {
              width: Math.max(320, Math.min(this.config.maxViewport.width, Math.round(msg.width))),
              height: Math.max(240, Math.min(this.config.maxViewport.height, Math.round(msg.height))),
            };
            await s.page.setViewportSize(s.viewport);
          }
          return;
        }
        case 'export_context': {
          if (!this.config.allowClientContextExport) {
            sendWsJson(s.socket, {
              type: 'error',
              code: 'EXPORT_DISABLED',
              message: 'Client context export is disabled by server policy.',
            });
            return;
          }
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
            s.blockServerMedia,
            s.colorScheme
          );
          await newPage.setViewportSize(s.viewport).catch(() => {});

          s.context = newCtx;
          s.page = newPage;
          s.pages = [newPage];
          s.mainDocEmbedBlocked = false;
          s.failedOffloadUrl = '';
          s.failedWebRtcKey = '';
          await this.syncCanvasStreamState(s, false, undefined, '');
          s.sessionStorageByOrigin = { ...msg.context.sessionStorageByOrigin };
          s.lastSnapshotHash = '';
          s.lastStylesHash = '';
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
            const rawHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
            const isValidHost =
              /^[a-zA-Z0-9._-]+(:\d{1,5})?$/.test(rawHost) ||
              /^\[[0-9a-fA-F:]+\](:\d{1,5})?$/.test(rawHost);
            target = `http://${isValidHost ? rawHost : 'localhost'}${target}`;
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

          s.mainDocEmbedBlocked = false;
          s.failedOffloadUrl = '';
          s.failedWebRtcKey = '';
          await this.syncCanvasStreamState(s, false, undefined, '');
          sendWsJson(s.socket, { type: 'navigating', url: target });
          await s.page.goto(target, { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => {});
          await s.page.waitForTimeout(300);
          await this.pushSnapshot(s, false);
          return;
        }
        case 'back': {
          const moveWasConsumed = () => s.pendingHistoryMove === null;
          s.pendingHistoryMove = 'back';
          const wentBack = await s.page.goBack({ waitUntil: 'domcontentloaded', timeout: 10_000 }).catch(() => null);
          const movedInEvent = moveWasConsumed();
          s.pendingHistoryMove = null;
          if (wentBack) {
            if (!movedInEvent && s.historyIndex > 0) s.historyIndex--;
          } else if (s.pages.length > 1) {
            // If the active page was an adopted popup with no earlier tab history, return to its opener page!
            const popped = s.pages.pop();
            const opener = s.pages[s.pages.length - 1];
            if (opener && !opener.isClosed()) {
              s.page = opener;
              if (!movedInEvent && s.historyIndex > 0) s.historyIndex--;
              s.lastUrl = opener.url();
              s.lastSentUrl = '';
              s.lastSnapshotHash = '';
              s.lastStylesHash = '';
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
          const moveWasConsumed = () => s.pendingHistoryMove === null;
          s.pendingHistoryMove = 'forward';
          const wentForward = await s.page
            .goForward({ waitUntil: 'domcontentloaded', timeout: 10_000 })
            .catch(() => null);
          let movedInEvent = moveWasConsumed();
          if (wentForward) {
            if (!movedInEvent && s.historyIndex < s.historyUrls.length - 1) s.historyIndex++;
          } else if (
            targetUrl &&
            targetUrl !== s.page.url() &&
            (targetUrl.startsWith('http://') || targetUrl.startsWith('https://')) &&
            (await this.isUrlAllowed(targetUrl, s.id))
          ) {
            // If the forward entry came from an adopted popup that was closed on Back, re-open its URL cleanly
            await s.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 }).catch(() => {});
            movedInEvent = moveWasConsumed();
            if (!movedInEvent && s.historyIndex < s.historyUrls.length - 1) s.historyIndex++;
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
            if (!isSafeBibId(msg.bibId)) return;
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
          if (!msg.bibId || !isSafeBibId(msg.bibId)) return;
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          await targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first().hover({ timeout: 1500 }).catch(() => {});
          this.scheduleSnapshotPush(s, false, 120);
          return;
        }
        case 'input': {
          if (!isSafeBibId(msg.bibId)) return;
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
          if (!isSafeBibId(msg.bibId)) return;
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          const loc = targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first();
          if (msg.tag === 'select' && Array.isArray(msg.values)) {
            await loc.selectOption(msg.values, { timeout: 3000 }).catch(() => {});
          } else if (msg.tag === 'select' && typeof msg.value === 'string') {
            await loc.selectOption(msg.value, { timeout: 3000 }).catch(() => {});
          } else if (typeof msg.checked === 'boolean') {
            await loc.setChecked(msg.checked, { timeout: 3000 }).catch(() => {});
          }
          await s.page.waitForTimeout(100);
          await this.pushSnapshot(s, false);
          return;
        }
        case 'keydown': {
          const key = String(msg.key || '');
          if (!key) return;
          const mods: string[] = [];
          if (msg.ctrlKey && key !== 'Control') mods.push('Control');
          if (msg.altKey && key !== 'Alt') mods.push('Alt');
          if (msg.shiftKey && key !== 'Shift' && key.length > 1) mods.push('Shift');
          if (msg.metaKey && key !== 'Meta') mods.push('Meta');
          const chord = mods.length > 0 ? [...mods, key].join('+') : key;

          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          let pressedViaLocator = false;
          if (msg.bibId) {
            if (!isSafeBibId(msg.bibId)) return;
            const loc = targetFrame.locator(`[data-bib-id="${msg.bibId}"]`).first();
            if (typeof msg.value === 'string') {
              await loc.fill(msg.value, { timeout: 2000 }).catch(() => {});
            }
            await loc
              .press(chord, { timeout: 2000 })
              .then(() => {
                pressedViaLocator = true;
              })
              .catch(() => {});
          }
          if (!pressedViaLocator) {
            await s.page.keyboard.press(chord).catch(() => {});
          }
          await s.page.waitForTimeout(450);
          await this.pushSnapshot(s, false);
          return;
        }
        case 'scroll': {
          const targetFrame = (msg.frameKey && s.frameIdMap.get(msg.frameKey)) || s.page.mainFrame();
          if (msg.bibId) {
            if (!isSafeBibId(msg.bibId)) return;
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
      const message = err instanceof Error ? err.message : String(err);
      this.config.logger?.warn?.('Action warning', { sessionId: s.id, action: msg.type, error: message });
      sendWsJson(s.socket, {
        type: 'log',
        level: 'warn',
        message: `Action "${msg.type}" warning: ${message}`,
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
    downloadPath: normalizePath(options.downloadPath, '/__bib_download__'),
    sandbox: options.sandbox ?? false,
    allowMirrorScripts: options.allowMirrorScripts ?? false,
    allowClientContextExport: options.allowClientContextExport ?? true,
    allowedOrigins: options.allowedOrigins,
    authorizeAssetRequest: options.authorizeAssetRequest,
    validateSubresources: options.validateSubresources ?? false,
    assetTimeoutMs: options.assetTimeoutMs ?? 15_000,
    maxAssetBytes: options.maxAssetBytes ?? 25 * 1024 * 1024,
    maxUploadBytes: options.maxUploadBytes ?? 10 * 1024 * 1024,
    maxViewport: options.maxViewport ?? { width: 3840, height: 2160 },
    ignoreHTTPSErrors: options.ignoreHTTPSErrors ?? false,
    proxy: options.proxy,
    httpCredentials: options.httpCredentials,
    timezoneId: options.timezoneId,
    extraHTTPHeaders: options.extraHTTPHeaders,
    deviceScaleFactor: options.deviceScaleFactor,
    preserveWebGLDrawingBuffer: options.preserveWebGLDrawingBuffer ?? true,
    onDialog: options.onDialog,
    logger: options.logger,
    defaultViewport: options.defaultViewport ?? { width: 1280, height: 800 },
    locale: options.locale ?? 'en-US',
    colorScheme: options.colorScheme,
    userAgent: options.userAgent ?? DEFAULT_USER_AGENT,
    blockServerMedia: options.blockServerMedia ?? true,
    popupPolicy: options.popupPolicy ?? 'same-page',
    streamMode: options.streamMode ?? 'auto',
    streamIceServers: options.streamIceServers ?? [],
    canvasStreamFps: Math.max(0, Math.min(30, Math.round(options.canvasStreamFps ?? 12))),
    canvasQuality: Math.max(0.1, Math.min(1, options.canvasQuality ?? 0.75)),
    disconnectGraceMs: options.disconnectGraceMs ?? 120_000,
    idleTimeoutMs: options.idleTimeoutMs ?? 1_800_000,
    maxSessions: options.maxSessions ?? 50,
    fallbackPollMs: options.fallbackPollMs ?? 3_000,
    maxWsPayloadBytes: options.maxWsPayloadBytes ?? 16 * 1024 * 1024,
    authorizeUpgrade: options.authorizeUpgrade,
    validateUrl: options.validateUrl,
    resolveInitialContext: options.resolveInitialContext,
    onPopup: options.onPopup,
    shouldOffloadStream: options.shouldOffloadStream,
    onSessionEvent: options.onSessionEvent,
  };
}
