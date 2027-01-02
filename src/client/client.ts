import {
  isServerMessage,
  type BibActiveStreamMode,
  type BibColorScheme,
  type BibConnectionStatus,
  type BibDialogEvent,
  type BibDownloadEvent,
  type BibFileChooserEvent,
  type BibLogLevel,
  type BibPopupEvent,
  type BibPopupPolicy,
  type BibStreamModeEvent,
  type BibStreamModePreference,
  type BibStreamStats,
  type BibUploadFile,
  type ClientToServerMessage,
  type PortableUserContext,
  type ServerToClientMessage,
} from '../protocol/index.js';
import {
  applyForceDarkStyle,
  findCanvasByFrameAndId,
  hydrateNewSubtree,
  morphChildren,
  paintCanvasFrame,
  reconcileHeadStyles,
  syncDocumentScroll,
} from './domMorph.js';
import { attachMirrorEventBridge, type MirrorEventBridgeHandle } from './eventBridge.js';

function buildShellSrcdoc(allowMirrorScripts: boolean): string {
  const cspMeta = allowMirrorScripts
    ? ''
    : `\n  <meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none';" />`;
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />${cspMeta}
</head>
<body></body>
</html>`;
}

export interface BibClientOptions {
  /**
   * WebSocket path or full `ws://` / `wss://` URL pointing to `bib/server`.
   * Relative paths (default `'/__bib_ws__'`) resolve against `window.location`.
   */
  endpoint?: string;
  /** Optional URL navigated automatically once the initial session is ready. */
  initialUrl?: string;
  /** Optional saved `PortableUserContext` imported immediately on first fresh connect. */
  initialContext?: PortableUserContext;
  /** Optional existing session ID to attach or resume on initial connect. */
  sessionId?: string;
  /** Initial server media-blocking preference (defaults to server setting). */
  blockServerMedia?: boolean;
  /**
   * Controls how new tabs/popups (`window.open`, `target="_blank"`) are handled:
   * `'same-page'` (default), `'notify-only'`, or `'block'`.
   */
  popupPolicy?: BibPopupPolicy;
  /**
   * Preferred offload strategy for live `<canvas>` streaming pages:
   * `'auto'` (default: `native-iframe` -> `server-webrtc` -> `server-canvas`),
   * `'client'`, `'server'`, `'server-webrtc'`, `'server-canvas'`, or `'off'`.
   */
  streamMode?: BibStreamModePreference;
  /**
   * Optional per-session target FPS for adaptive live `<canvas>` streaming
   * (e.g. Windows RDP/VNC/Guacamole viewers). Set `0` to disable. Defaults to server setting (`12`).
   */
  canvasStreamFps?: number;
  /** Optional WebP/JPEG encoding quality (`0.1` to `1.0`) for streamed `<canvas>` frames. */
  canvasQuality?: number;
  /**
   * Optional `prefers-color-scheme` emulated on the remote Chromium session
   * (`'light' | 'dark' | 'no-preference'`). Affects sites with native dark mode.
   */
  colorScheme?: BibColorScheme;
  /**
   * When `true`, injects a zero-server-cost smart dark-mode CSS filter inside
   * this viewport's mirrored document (preserving natural colors of images,
   * videos, and `<canvas>`). Defaults to `false`.
   */
  forceDark?: boolean;
  /**
   * Allows JavaScript execution inside the mirrored viewport `<iframe>` when
   * explicitly set to `true`. Defaults to `false` (enforces CSP
   * `script-src 'none'; object-src 'none'; base-uri 'none';` while keeping
   * `allow-scripts` in `sandbox` so `<canvas>` elements render bitmaps).
   */
  allowMirrorScripts?: boolean;
  /** Automatically reconnect on unexpected WebSocket drops. Defaults to `true`. */
  autoReconnect?: boolean;
  /** Base backoff delay (in ms) before the first reconnect attempt. Defaults to `400`. */
  reconnectBaseDelayMs?: number;
  /** Maximum backoff delay (in ms) between reconnect attempts. Defaults to `8_000`. */
  reconnectMaxDelayMs?: number;
  /** Heartbeat ping interval in ms (`0` disables heartbeats). Defaults to `15_000`. */
  heartbeatIntervalMs?: number;
  /** Maximum wait (in ms) for a pong before treating the socket as dead. Defaults to `10_000`. */
  heartbeatTimeoutMs?: number;
  /** Optional custom `WebSocket` constructor (useful in tests or custom runtimes). */
  WebSocket?: typeof WebSocket;
}

export interface BibImportContextOptions {
  /** Navigate to `context.lastUrl` automatically after import. Defaults to `true`. */
  navigateToLastUrl?: boolean;
  /**
   * When `true`, destroys the current server session and boots a brand-new
   * isolated `BrowserContext` before importing `context`. Defaults to `false`.
   */
  freshSession?: boolean;
  /** Timeout in ms before the returned promise resolves to `false`. Defaults to `15_000`. */
  timeoutMs?: number;
}

export interface BibClientEventMap {
  status: { status: BibConnectionStatus; attempt?: number };
  ready: { sessionId: string; resumed: boolean; url?: string };
  navigate: { url: string };
  load: { url: string; title: string; isNavigation: boolean };
  history: { canGoBack: boolean; canGoForward: boolean };
  stats: BibStreamStats;
  popup: BibPopupEvent;
  stream_mode: BibStreamModeEvent;
  download: BibDownloadEvent;
  dialog: BibDialogEvent;
  file_chooser: BibFileChooserEvent;
  clipboard: { text: string };
  context: {
    action: 'exported' | 'imported';
    cookieCount: number;
    originCount: number;
    context?: PortableUserContext;
    ok?: boolean;
  };
  log: { level: BibLogLevel; message: string };
  error: { code?: string; message: string };
}

type Listener<T> = (payload: T) => void;

function resolveWsUrl(endpoint: string, sessionId: string): string {
  let base: string;
  if (endpoint.startsWith('ws://') || endpoint.startsWith('wss://')) {
    base = endpoint;
  } else {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    base = `${proto}//${window.location.host}${path}`;
  }
  if (!sessionId) return base;
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}sid=${encodeURIComponent(sessionId)}`;
}

/**
 * Headless, framework-agnostic browser client for `bib`.
 *
 * `BibClient` mounts a single bare sandboxed mirror `<iframe>` inside any
 * consumer-supplied `HTMLElement` — with zero built-in toolbars, chrome, or
 * labels — and manages the WebSocket connection, zero-flicker DOM/CSS morphing,
 * user interaction forwarding, automatic reconnection, and context export/import.
 */
export class BibClient {
  private readonly options: Required<
    Pick<
      BibClientOptions,
      | 'endpoint'
      | 'autoReconnect'
      | 'reconnectBaseDelayMs'
      | 'reconnectMaxDelayMs'
      | 'heartbeatIntervalMs'
      | 'heartbeatTimeoutMs'
    >
  > &
    BibClientOptions;

  private readonly listeners = new Map<keyof BibClientEventMap, Set<Listener<unknown>>>();
  private readonly exportResolvers = new Map<
    string,
    { resolve: (ctx: PortableUserContext | null) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly importResolvers = new Map<
    string,
    { resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }
  >();

  private container: HTMLElement | null = null;
  private iframe: HTMLIFrameElement | null = null;
  private offloadIframe: HTMLIFrameElement | null = null;
  private rtcPeer: {
    streamId: string;
    frameKey: string;
    bibId: string;
    pc: RTCPeerConnection;
    video: HTMLVideoElement;
    rafId: number | null;
    watchdog: ReturnType<typeof setTimeout> | null;
  } | null = null;
  private bridge: MirrorEventBridgeHandle | null = null;
  private bridgeDoc: Document | null = null;
  private nestedBridges = new Map<Document, { frameKey: string; handle: MirrorEventBridgeHandle }>();
  private resizeObserver: ResizeObserver | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;

  private ws: WebSocket | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimeout: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;

  private destroyed = false;
  private manualDisconnect = false;
  private hadConnectedOnce = false;
  private pendingUrl: string | undefined;
  private pendingImport: {
    context: PortableUserContext;
    navigateToLastUrl: boolean;
    resolve?: (ok: boolean) => void;
    timeoutMs: number;
  } | null = null;

  private _status: BibConnectionStatus = 'idle';
  private _sessionId = '';
  private _url = '';
  private _title = '';
  private _canGoBack = false;
  private _canGoForward = false;
  private _streamMode: BibActiveStreamMode = 'dom';
  private _forceDark = false;
  private _resumedCount = 0;
  private _stats: BibStreamStats = {
    bytes: 0,
    nodeCount: 0,
    serializeMs: 0,
    updates: 0,
    mediaBlockedCount: 0,
  };

  constructor(options: BibClientOptions = {}) {
    // Use nullish coalescing so explicit `{ endpoint: undefined }` keys from
    // wrapper hooks (like useBib) never overwrite default values.
    this.options = {
      ...options,
      endpoint: options.endpoint ?? '/__bib_ws__',
      autoReconnect: options.autoReconnect ?? true,
      reconnectBaseDelayMs: options.reconnectBaseDelayMs ?? 400,
      reconnectMaxDelayMs: options.reconnectMaxDelayMs ?? 8_000,
      heartbeatIntervalMs: options.heartbeatIntervalMs ?? 15_000,
      heartbeatTimeoutMs: options.heartbeatTimeoutMs ?? 10_000,
    };
    this._sessionId = options.sessionId ?? '';
    this._forceDark = Boolean(options.forceDark);
    this.pendingUrl = options.initialUrl;
    if (options.initialContext) {
      this.pendingImport = {
        context: options.initialContext,
        navigateToLastUrl: !options.initialUrl,
        timeoutMs: 15_000,
      };
    }
  }

  get status(): BibConnectionStatus {
    return this._status;
  }
  get sessionId(): string {
    return this._sessionId;
  }
  get url(): string {
    return this._url;
  }
  get title(): string {
    return this._title;
  }
  get canGoBack(): boolean {
    return this._canGoBack;
  }
  get canGoForward(): boolean {
    return this._canGoForward;
  }
  get streamMode(): BibActiveStreamMode {
    return this._streamMode;
  }
  get forceDark(): boolean {
    return this._forceDark;
  }
  get resumedCount(): number {
    return this._resumedCount;
  }
  get stats(): BibStreamStats {
    return { ...this._stats };
  }

  /**
   * Subscribes to a typed client event and returns an unsubscribe callback.
   */
  on<K extends keyof BibClientEventMap>(event: K, listener: Listener<BibClientEventMap[K]>): () => void {
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(event, bucket);
    }
    bucket.add(listener as Listener<unknown>);
    return () => {
      bucket?.delete(listener as Listener<unknown>);
    };
  }

  /**
   * Mounts a bare sandboxed viewport `<iframe>` inside `container` and opens
   * the WebSocket connection to `bib/server`.
   */
  mount(container: HTMLElement): this {
    if (this.destroyed) {
      throw new Error('Cannot mount a destroyed BibClient instance.');
    }
    if (this.container === container && this.iframe) {
      return this;
    }

    this.unmountDom();
    this.container = container;

    const iframe = container.ownerDocument.createElement('iframe');
    const allowScripts = Boolean(this.options.allowMirrorScripts);
    // `allow-scripts` is required by the HTML Living Standard so `<canvas>` elements render
    // bitmaps (instead of collapsing to 0x0 / blank); `buildShellSrcdoc` enforces CSP
    // `script-src 'none'; object-src 'none'; base-uri 'none';` when `!allowMirrorScripts`.
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.style.display = 'block';
    iframe.srcdoc = buildShellSrcdoc(allowScripts);
    iframe.addEventListener('load', () => this.ensureBridgeAttached());
    container.appendChild(iframe);
    this.iframe = iframe;

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (!rect || rect.width < 100 || rect.height < 100) return;
        if (this.resizeTimer !== null) clearTimeout(this.resizeTimer);
        this.resizeTimer = setTimeout(() => {
          this.resizeTimer = null;
          this.resize(rect.width, rect.height);
        }, 200);
      });
      this.resizeObserver.observe(iframe);
    }

    if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
      this.connect(this._sessionId);
    }

    return this;
  }

  /**
   * Detaches the viewport `<iframe>` and DOM listeners without closing the
   * underlying server session (call `destroy()` to terminate the session).
   */
  unmount(): void {
    this.unmountDom();
  }

  /**
   * Opens (or re-opens) the WebSocket connection, optionally attaching to a
   * specific server `sessionId`.
   */
  connect(sessionId?: string): void {
    if (this.destroyed) return;
    this.manualDisconnect = false;
    this.clearTimers();

    if (sessionId !== undefined) {
      this._sessionId = sessionId;
    }

    const prev = this.ws;
    if (prev && (prev.readyState === WebSocket.OPEN || prev.readyState === WebSocket.CONNECTING)) {
      prev.onopen = null;
      prev.onmessage = null;
      prev.onerror = null;
      prev.onclose = null;
      prev.close();
    }

    const WsCtor = this.options.WebSocket ?? globalThis.WebSocket;
    const targetUrl = resolveWsUrl(this.options.endpoint, this._sessionId);
    this.setStatus(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting', this.reconnectAttempt || undefined);

    const ws = new WsCtor(targetUrl);
    this.ws = ws;

    ws.onopen = () => {
      if (this.destroyed || this.ws !== ws) return;
      this.startHeartbeat(ws);
    };

    ws.onmessage = (ev) => {
      if (this.destroyed || this.ws !== ws) return;
      try {
        const parsed: unknown = JSON.parse(String(ev.data));
        if (isServerMessage(parsed)) {
          this.handleServerMessage(ws, parsed);
        }
      } catch {
        // Ignore non-JSON frames
      }
    };

    ws.onerror = () => {
      // Let onclose drive exponential backoff reconnection cleanly
    };

    ws.onclose = () => {
      this.clearHeartbeat();
      if (this.destroyed || this.ws !== ws) return;

      if (this.manualDisconnect || !this.options.autoReconnect) {
        this.setStatus('closed');
        return;
      }

      this.reconnectAttempt += 1;
      const delay = Math.min(
        this.options.reconnectMaxDelayMs,
        this.options.reconnectBaseDelayMs * Math.pow(2, this.reconnectAttempt - 1)
      );
      this.setStatus('reconnecting', this.reconnectAttempt);
      this.emit('log', {
        level: 'warn',
        message: `WebSocket disconnected; reconnecting in ${delay}ms (attempt #${this.reconnectAttempt}).`,
      });
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        this.connect(this._sessionId);
      }, delay);
    };
  }

  /**
   * Closes the active WebSocket connection.
   *
   * Pass `{ keepSessionAlive: true }` (default) to drop only the transport
   * while leaving the server `BrowserContext` alive inside its grace window
   * (useful for testing reconnection or pausing a background view).
   */
  disconnect(options: { keepSessionAlive?: boolean; autoReconnect?: boolean } = {}): void {
    const keepAlive = options.keepSessionAlive ?? true;
    this.manualDisconnect = !(options.autoReconnect ?? false);
    this.clearTimers();

    const ws = this.ws;
    if (!ws) return;

    if (!keepAlive && ws.readyState === WebSocket.OPEN) {
      this.send({ type: 'destroy' });
    }
    ws.close();
  }

  navigate(url: string): void {
    this.bridge?.flushPendingInput();
    this.teardownOffloadIframe();
    this.teardownRtcPeer();
    this.pendingUrl = url;
    if (!this.send({ type: 'navigate', url })) {
      // Queued in `pendingUrl`; will navigate automatically once `ready` arrives
    }
  }

  back(): void {
    this.bridge?.flushPendingInput();
    this.teardownOffloadIframe();
    this.teardownRtcPeer();
    this.send({ type: 'back' });
  }

  forward(): void {
    this.bridge?.flushPendingInput();
    this.teardownOffloadIframe();
    this.teardownRtcPeer();
    this.send({ type: 'forward' });
  }

  reload(): void {
    this.bridge?.flushPendingInput();
    this.teardownOffloadIframe();
    this.teardownRtcPeer();
    this.send({ type: 'reload' });
  }

  resize(width: number, height: number): void {
    this.send({ type: 'resize', width, height });
  }

  /**
   * Returns the live mirrored `<iframe>`'s `Document` (or `null` when unmounted).
   * Useful for plugging in custom per-viewport CSS or client-side extensions
   * such as `darkreader` without touching the server.
   */
  getDocument(): Document | null {
    return this.iframe?.contentDocument ?? null;
  }

  /**
   * Instantly toggles the client-side smart dark-mode CSS filter on this
   * viewport (0ms latency, zero server overhead).
   */
  setForceDark(enabled: boolean): void {
    this._forceDark = Boolean(enabled);
    const doc = this.iframe?.contentDocument;
    if (doc) {
      applyForceDarkStyle(doc, this._forceDark);
    }
  }

  setOptions(options: {
    blockServerMedia?: boolean;
    popupPolicy?: BibPopupPolicy;
    streamMode?: BibStreamModePreference;
    colorScheme?: BibColorScheme;
    forceDark?: boolean;
    canvasStreamFps?: number;
    canvasQuality?: number;
  }): void {
    if (typeof options.forceDark === 'boolean') {
      this.setForceDark(options.forceDark);
    }
    const { forceDark: _localOnly, ...serverOpts } = options;
    if (Object.keys(serverOpts).length > 0) {
      this.send({ type: 'set_options', ...serverOpts });
    }
  }

  /**
   * Responds to a native browser dialog (`alert`, `confirm`, `prompt`, `beforeunload`).
   */
  respondToDialog(dialogId: string, accept: boolean, promptText?: string): void {
    this.send({
      type: 'dialog_response',
      dialogId,
      accept,
      ...(promptText !== undefined ? { promptText } : {}),
    });
  }

  /**
   * Responds to a remote `<input type="file">` chooser event with pre-encoded files.
   */
  respondToFileChooser(
    chooserId: string,
    files: BibUploadFile[],
    cancelled?: boolean
  ): void {
    this.send({
      type: 'file_chooser_response',
      chooserId,
      files,
      ...(cancelled !== undefined ? { cancelled } : {}),
    });
  }

  /**
   * Encodes browser `File` objects to base64 and sends them in response to a
   * remote file chooser event (or cancels the chooser when `files` is empty).
   */
  async uploadFiles(chooserId: string, files: FileList | File[]): Promise<void> {
    const list = Array.from(files);
    if (list.length === 0) {
      this.respondToFileChooser(chooserId, [], true);
      return;
    }

    const chunkSize = 0x8000;
    const encoded: BibUploadFile[] = [];
    for (const file of list) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      const chunks: string[] = [];
      for (let i = 0; i < bytes.length; i += chunkSize) {
        chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
      }
      encoded.push({
        name: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataBase64: btoa(chunks.join('')),
      });
    }
    this.respondToFileChooser(chooserId, encoded, false);
  }

  /**
   * Writes text to the remote browser session's clipboard.
   */
  writeClipboard(text: string): void {
    this.send({ type: 'clipboard_write', text });
  }

  /**
   * Exports the live session's full `PortableUserContext` (cookies including
   * `HttpOnly`, `localStorage`, `sessionStorage`, and `lastUrl`).
   */
  exportContext(timeoutMs = 10_000): Promise<PortableUserContext | null> {
    return new Promise((resolve) => {
      const reqId = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => {
        const entry = this.exportResolvers.get(reqId);
        if (entry) {
          this.exportResolvers.delete(reqId);
          entry.resolve(null);
        }
      }, timeoutMs);
      this.exportResolvers.set(reqId, { resolve, timer });

      if (!this.send({ type: 'export_context', requestId: reqId })) {
        clearTimeout(timer);
        this.exportResolvers.delete(reqId);
        resolve(null);
      }
    });
  }

  /**
   * Restores a `PortableUserContext` into the server browser session.
   *
   * Set `options.freshSession = true` to destroy the current session first and
   * import the context into a brand-new isolated `BrowserContext`.
   */
  importContext(
    context: PortableUserContext,
    options: BibImportContextOptions = {}
  ): Promise<boolean> {
    const navigateToLastUrl = options.navigateToLastUrl ?? true;
    const timeoutMs = options.timeoutMs ?? 15_000;

    if (options.freshSession) {
      return new Promise((resolve) => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.send({ type: 'destroy' });
        }
        this._sessionId = '';
        this.pendingImport = { context, navigateToLastUrl, resolve, timeoutMs };
        this.connect('');
      });
    }

    return new Promise((resolve) => {
      const reqId = `imp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => {
        const entry = this.importResolvers.get(reqId);
        if (entry) {
          this.importResolvers.delete(reqId);
          entry.resolve(false);
        }
      }, timeoutMs);
      this.importResolvers.set(reqId, { resolve, timer });

      const sent = this.send({
        type: 'import_context',
        requestId: reqId,
        context,
        navigateToLastUrl,
      });

      if (!sent) {
        clearTimeout(timer);
        this.importResolvers.delete(reqId);
        resolve(false);
      }
    });
  }

  /**
   * Permanently destroys the client, terminates the remote server session,
   * removes the viewport `<iframe>`, and clears all timers and listeners.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.manualDisconnect = true;
    this.clearTimers();

    const ws = this.ws;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'destroy' }));
        } catch {
          // Ignore send errors on teardown
        }
      }
      ws.close();
      this.ws = null;
    }

    for (const entry of this.exportResolvers.values()) {
      clearTimeout(entry.timer);
      entry.resolve(null);
    }
    for (const entry of this.importResolvers.values()) {
      clearTimeout(entry.timer);
      entry.resolve(false);
    }
    this.exportResolvers.clear();
    this.importResolvers.clear();

    this.unmountDom();
    this.setStatus('closed');
    this.listeners.clear();
  }

  private send(msg: ClientToServerMessage): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  }

  private emit<K extends keyof BibClientEventMap>(event: K, payload: BibClientEventMap[K]): void {
    const bucket = this.listeners.get(event);
    if (!bucket) return;
    for (const fn of Array.from(bucket)) {
      try {
        fn(payload);
      } catch {
        // Isolate consumer listener errors from client internals
      }
    }
  }

  private setStatus(status: BibConnectionStatus, attempt?: number): void {
    if (this._status === status && attempt === undefined) return;
    this._status = status;
    this.emit('status', attempt !== undefined ? { status, attempt } : { status });
  }

  private startHeartbeat(ws: WebSocket): void {
    this.clearHeartbeat();
    if (this.options.heartbeatIntervalMs <= 0) return;

    this.heartbeatTimer = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      if (this.pongTimeout !== null) clearTimeout(this.pongTimeout);
      this.pongTimeout = setTimeout(() => {
        if (this.ws === ws && ws.readyState === WebSocket.OPEN) {
          this.emit('log', { level: 'warn', message: 'Heartbeat pong timeout; forcing reconnect.' });
          ws.close();
        }
      }, this.options.heartbeatTimeoutMs);
    }, this.options.heartbeatIntervalMs);
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pongTimeout !== null) {
      clearTimeout(this.pongTimeout);
      this.pongTimeout = null;
    }
  }

  private clearTimers(): void {
    this.clearHeartbeat();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private ensureBridgeAttached(): void {
    const doc = this.iframe?.contentDocument;
    const win = this.iframe?.contentWindow;
    if (!doc || !win || this.bridgeDoc === doc) return;

    this.bridge?.detach();
    this.bridgeDoc = doc;
    this.bridge = attachMirrorEventBridge(doc, win, (msg) => {
      this.send(msg);
    });
    if (this._forceDark) {
      applyForceDarkStyle(doc, true);
    }
  }

  private teardownOffloadIframe(): void {
    if (this.offloadIframe) {
      this.offloadIframe.remove();
      this.offloadIframe = null;
    }
    if (this.iframe) {
      this.iframe.style.display = 'block';
    }
  }

  private mountOffloadIframe(url: string): void {
    if (!this.container) return;
    // Mixed-content guard: an HTTPS host page cannot natively embed an HTTP URL
    if (
      typeof window !== 'undefined' &&
      window.location?.protocol === 'https:' &&
      url.startsWith('http://')
    ) {
      this.send({ type: 'stream_fallback', fromMode: 'native-iframe', reason: 'mixed-content' });
      return;
    }

    if (this.offloadIframe && this.offloadIframe.getAttribute('src') === url) {
      if (this.iframe) this.iframe.style.display = 'none';
      return;
    }

    this.teardownOffloadIframe();
    const ifr = this.container.ownerDocument.createElement('iframe');
    ifr.setAttribute('data-bib-offload', 'native-iframe');
    // Prevent the offloaded page from escaping via window.open or top-level navigation
    ifr.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-pointer-lock');
    ifr.setAttribute('allow', 'fullscreen; clipboard-read; clipboard-write; autoplay');
    ifr.setAttribute('allowfullscreen', '');
    ifr.style.width = '100%';
    ifr.style.height = '100%';
    ifr.style.border = '0';
    ifr.style.display = 'block';
    ifr.onerror = () => {
      if (this.offloadIframe === ifr) {
        this.teardownOffloadIframe();
        this.send({ type: 'stream_fallback', fromMode: 'native-iframe', reason: 'iframe-error' });
      }
    };
    ifr.src = url;
    if (this.iframe) this.iframe.style.display = 'none';
    this.container.appendChild(ifr);
    this.offloadIframe = ifr;
  }

  private teardownRtcPeer(): void {
    const peer = this.rtcPeer;
    if (!peer) return;
    this.rtcPeer = null;
    if (peer.watchdog !== null) clearTimeout(peer.watchdog);
    if (peer.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(peer.rafId);
    }
    try {
      peer.video.pause();
      peer.video.srcObject = null;
    } catch {}
    try {
      peer.pc.close();
    } catch {}
  }

  private async handleRtcOffer(msg: Extract<ServerToClientMessage, { type: 'rtc_offer' }>): Promise<void> {
    this.teardownRtcPeer();
    if (typeof RTCPeerConnection === 'undefined') {
      this.send({
        type: 'stream_fallback',
        streamId: msg.streamId,
        fromMode: 'server-webrtc',
        reason: 'webrtc-unavailable',
      });
      return;
    }

    try {
      const pc = new RTCPeerConnection({ iceServers: msg.iceServers ?? [] });
      const video = document.createElement('video');
      video.autoplay = true;
      video.muted = true;
      video.playsInline = true;

      const peerState = {
        streamId: msg.streamId,
        frameKey: msg.frameKey,
        bibId: msg.bibId,
        pc,
        video,
        rafId: null as number | null,
        watchdog: null as ReturnType<typeof setTimeout> | null,
      };
      this.rtcPeer = peerState;

      const triggerFallback = (reason: string) => {
        if (this.rtcPeer !== peerState) return;
        this.teardownRtcPeer();
        this.send({
          type: 'stream_fallback',
          streamId: msg.streamId,
          fromMode: 'server-webrtc',
          reason,
        });
      };

      // Fall back seamlessly to WebP/GPU server-canvas if corporate firewall blocks WebRTC ICE
      peerState.watchdog = setTimeout(() => {
        if (
          this.rtcPeer === peerState &&
          pc.iceConnectionState !== 'connected' &&
          pc.iceConnectionState !== 'completed'
        ) {
          triggerFallback('ice-timeout');
        }
      }, 3000);

      pc.onicecandidate = (ev) => {
        if (this.rtcPeer !== peerState || !ev.candidate) return;
        this.send({
          type: 'rtc_ice',
          streamId: msg.streamId,
          candidate: ev.candidate.toJSON() as Record<string, unknown>,
        });
      };

      pc.oniceconnectionstatechange = () => {
        if (this.rtcPeer !== peerState) return;
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
          if (peerState.watchdog !== null) {
            clearTimeout(peerState.watchdog);
            peerState.watchdog = null;
          }
        } else if (pc.iceConnectionState === 'failed') {
          triggerFallback('ice-failed');
        }
      };

      pc.ontrack = (ev) => {
        if (this.rtcPeer !== peerState) return;
        const stream = ev.streams[0] || new MediaStream([ev.track]);
        video.srcObject = stream;
        void video.play().catch(() => {});

        const renderLoop = () => {
          if (this.rtcPeer !== peerState) return;
          const doc = this.iframe?.contentDocument;
          if (doc && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            const cv = findCanvasByFrameAndId(doc, peerState.frameKey, peerState.bibId);
            if (cv) {
              // Only grow the mirror canvas to match native video dimensions — never shrink
              // it down if WebRTC briefly starts at a lower resolution during ramp-up.
              if (video.videoWidth > cv.width) cv.width = video.videoWidth;
              if (video.videoHeight > cv.height) cv.height = video.videoHeight;
              const ctx = cv.getContext('2d');
              if (ctx) {
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(video, 0, 0, cv.width, cv.height);
                cv.setAttribute('data-bib-rtc-active', '1');
              }
            }
          }
          if (typeof requestAnimationFrame !== 'undefined') {
            peerState.rafId = requestAnimationFrame(renderLoop);
          }
        };
        if (typeof requestAnimationFrame !== 'undefined') {
          peerState.rafId = requestAnimationFrame(renderLoop);
        }
      };

      await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (this.rtcPeer === peerState && answer.sdp) {
        this.send({ type: 'rtc_answer', streamId: msg.streamId, sdp: answer.sdp });
      }
    } catch {
      this.teardownRtcPeer();
      this.send({
        type: 'stream_fallback',
        streamId: msg.streamId,
        fromMode: 'server-webrtc',
        reason: 'rtc-offer-error',
      });
    }
  }

  private syncNestedFrames(rootDoc: Document): void {
    const seenDocs = new Set<Document>();

    const visit = (doc: Document) => {
      const iframes = doc.querySelectorAll('iframe[data-bib-frame-key]');
      for (let i = 0; i < iframes.length; i++) {
        const ifr = iframes[i] as HTMLIFrameElement | undefined;
        if (!ifr) continue;
        const frameKey = ifr.getAttribute('data-bib-frame-key') || '';
        if (!ifr.hasAttribute('data-bib-load-bound')) {
          ifr.setAttribute('data-bib-load-bound', '1');
          ifr.addEventListener('load', () => {
            if (!this.destroyed && this.iframe?.contentDocument) {
              this.syncNestedFrames(this.iframe.contentDocument);
              if (this._forceDark) applyForceDarkStyle(this.iframe.contentDocument, true);
            }
          });
        }

        const childDoc = ifr.contentDocument;
        const childWin = ifr.contentWindow;
        if (childDoc && childWin && childDoc.body && frameKey) {
          seenDocs.add(childDoc);
          hydrateNewSubtree(childDoc.body, childDoc);

          const existing = this.nestedBridges.get(childDoc);
          if (!existing || existing.frameKey !== frameKey) {
            existing?.handle.detach();
            const handle = attachMirrorEventBridge(
              childDoc,
              childWin,
              (msg) => this.send(msg),
              frameKey
            );
            this.nestedBridges.set(childDoc, { frameKey, handle });
          }

          visit(childDoc);
        }
      }
    };

    visit(rootDoc);

    for (const [doc, entry] of this.nestedBridges) {
      if (!seenDocs.has(doc)) {
        entry.handle.detach();
        this.nestedBridges.delete(doc);
      }
    }
  }

  private unmountDom(): void {
    this.teardownOffloadIframe();
    this.teardownRtcPeer();
    if (this.resizeTimer !== null) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    for (const entry of this.nestedBridges.values()) {
      entry.handle.detach();
    }
    this.nestedBridges.clear();

    this.bridge?.detach();
    this.bridge = null;
    this.bridgeDoc = null;

    if (this.iframe) {
      this.iframe.remove();
      this.iframe = null;
    }
    this.container = null;
  }

  private applySnapshot(msg: Extract<ServerToClientMessage, { type: 'snapshot' }>): void {
    const doc = this.iframe?.contentDocument;
    const win = this.iframe?.contentWindow;
    if (!doc || !win || !doc.head || !doc.body) return;

    this.ensureBridgeAttached();
    if (!msg.stylesUnchanged) {
      reconcileHeadStyles(doc.head, msg.styles);
    }

    if (doc.documentElement.className !== msg.htmlClass) {
      doc.documentElement.className = msg.htmlClass;
    }
    if ((doc.documentElement.getAttribute('style') ?? '') !== msg.htmlStyle) {
      if (msg.htmlStyle) doc.documentElement.setAttribute('style', msg.htmlStyle);
      else doc.documentElement.removeAttribute('style');
    }
    if (doc.body.className !== msg.bodyClass) {
      doc.body.className = msg.bodyClass;
    }
    if ((doc.body.getAttribute('style') ?? '') !== msg.bodyStyle) {
      if (msg.bodyStyle) doc.body.setAttribute('style', msg.bodyStyle);
      else doc.body.removeAttribute('style');
    }

    const tpl = doc.createElement('template');
    tpl.innerHTML = msg.bodyHtml;
    morphChildren(doc.body, tpl.content, doc);
    if (this._forceDark) {
      applyForceDarkStyle(doc, true);
    }
    this.syncNestedFrames(doc);

    if (msg.isNavigation) {
      try {
        win.scrollTo(0, 0);
      } catch {
        // Non-browser test environments (e.g. jsdom) do not implement window.scrollTo
      }
    }
  }

  private handleServerMessage(ws: WebSocket, msg: ServerToClientMessage): void {
    switch (msg.type) {
      case 'pong': {
        if (this.pongTimeout !== null) {
          clearTimeout(this.pongTimeout);
          this.pongTimeout = null;
        }
        return;
      }

      case 'ready': {
        this.reconnectAttempt = 0;
        this._sessionId = msg.sessionId;
        this.updateHistory(msg.canGoBack, msg.canGoForward);
        this.setStatus('ready');

        if (this.iframe) {
          const rect = this.iframe.getBoundingClientRect();
          if (rect.width > 100 && rect.height > 100) {
            ws.send(JSON.stringify({ type: 'resize', width: rect.width, height: rect.height }));
          }
        }

        if (
          (typeof this.options.blockServerMedia === 'boolean' &&
            this.options.blockServerMedia !== msg.blockServerMedia) ||
          (this.options.popupPolicy && this.options.popupPolicy !== msg.popupPolicy) ||
          this.options.streamMode !== undefined ||
          this.options.colorScheme !== undefined ||
          typeof this.options.canvasStreamFps === 'number' ||
          typeof this.options.canvasQuality === 'number'
        ) {
          ws.send(
            JSON.stringify({
              type: 'set_options',
              ...(typeof this.options.blockServerMedia === 'boolean'
                ? { blockServerMedia: this.options.blockServerMedia }
                : {}),
              ...(this.options.popupPolicy ? { popupPolicy: this.options.popupPolicy } : {}),
              ...(this.options.streamMode ? { streamMode: this.options.streamMode } : {}),
              ...(this.options.colorScheme ? { colorScheme: this.options.colorScheme } : {}),
              ...(typeof this.options.canvasStreamFps === 'number'
                ? { canvasStreamFps: this.options.canvasStreamFps }
                : {}),
              ...(typeof this.options.canvasQuality === 'number'
                ? { canvasQuality: this.options.canvasQuality }
                : {}),
            })
          );
        }

        if (msg.resumed) {
          this.hadConnectedOnce = true;
          this._resumedCount += 1;
          this.emit('ready', { sessionId: msg.sessionId, resumed: true, url: msg.url });
          return;
        }

        const wasReconnectingExpired = this.hadConnectedOnce && !this.pendingImport;
        this.hadConnectedOnce = true;
        this.emit('ready', { sessionId: msg.sessionId, resumed: false, url: msg.url });

        if (this.pendingImport) {
          const { context, navigateToLastUrl, resolve, timeoutMs } = this.pendingImport;
          this.pendingImport = null;
          const reqId = `imp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          if (resolve) {
            const timer = setTimeout(() => {
              const entry = this.importResolvers.get(reqId);
              if (entry) {
                this.importResolvers.delete(reqId);
                entry.resolve(false);
              }
            }, timeoutMs);
            this.importResolvers.set(reqId, { resolve, timer });
          }
          ws.send(
            JSON.stringify({
              type: 'import_context',
              requestId: reqId,
              context,
              navigateToLastUrl,
            })
          );
          if (!navigateToLastUrl && this.pendingUrl) {
            ws.send(JSON.stringify({ type: 'navigate', url: this.pendingUrl }));
          }
          return;
        }

        // If the server session expired while disconnected, restore the user's last live URL
        const target = wasReconnectingExpired ? this._url || this.pendingUrl : this.pendingUrl;
        if (target) {
          ws.send(JSON.stringify({ type: 'navigate', url: target }));
        }
        return;
      }

      case 'navigating': {
        this._url = msg.url;
        this.emit('navigate', { url: msg.url });
        return;
      }

      case 'snapshot': {
        this.applySnapshot(msg);
        this._url = msg.url;
        this._title = msg.title;
        this._stats = {
          bytes: msg.bytes,
          nodeCount: msg.nodeCount,
          serializeMs: msg.serializeMs,
          updates: this._stats.updates + 1,
          mediaBlockedCount: msg.mediaBlockedCount,
        };
        this.updateHistory(msg.canGoBack, msg.canGoForward);
        this.emit('stats', this.stats);
        this.emit('load', { url: msg.url, title: msg.title, isNavigation: msg.isNavigation });
        return;
      }

      case 'canvas_frame': {
        const doc = this.iframe?.contentDocument;
        if (doc) {
          paintCanvasFrame(doc, msg.frameKey, msg.bibId, msg.dataUrl, msg.width, msg.height);
        }
        return;
      }

      case 'stream_mode': {
        this._streamMode = msg.mode;
        if (msg.mode === 'native-iframe' && msg.url) {
          this.teardownRtcPeer();
          this.mountOffloadIframe(msg.url);
        } else {
          this.teardownOffloadIframe();
          if (msg.mode !== 'server-webrtc') {
            this.teardownRtcPeer();
          }
        }
        this.emit('stream_mode', { mode: msg.mode, url: msg.url, reason: msg.reason });
        return;
      }

      case 'rtc_offer': {
        void this.handleRtcOffer(msg);
        return;
      }

      case 'rtc_ice': {
        if (this.rtcPeer && this.rtcPeer.streamId === msg.streamId) {
          void this.rtcPeer.pc.addIceCandidate(msg.candidate as RTCIceCandidateInit).catch(() => {});
        }
        return;
      }

      case 'rtc_close': {
        if (this.rtcPeer && this.rtcPeer.streamId === msg.streamId) {
          this.teardownRtcPeer();
        }
        return;
      }

      case 'context_exported': {
        this.emit('context', {
          action: 'exported',
          cookieCount: msg.cookieCount,
          originCount: msg.originCount,
          context: msg.context,
        });
        if (msg.requestId) {
          const entry = this.exportResolvers.get(msg.requestId);
          if (entry) {
            clearTimeout(entry.timer);
            this.exportResolvers.delete(msg.requestId);
            entry.resolve(msg.context);
          }
        }
        return;
      }

      case 'context_imported': {
        this.emit('context', {
          action: 'imported',
          cookieCount: msg.cookieCount,
          originCount: msg.originCount,
          ok: msg.ok,
        });
        if (msg.requestId) {
          const entry = this.importResolvers.get(msg.requestId);
          if (entry) {
            clearTimeout(entry.timer);
            this.importResolvers.delete(msg.requestId);
            entry.resolve(msg.ok);
          }
        }
        return;
      }

      case 'popup': {
        this.emit('popup', { url: msg.url, policy: msg.policy, adopted: msg.adopted });
        return;
      }

      case 'download': {
        this.emit('download', {
          filename: msg.filename,
          url: msg.url,
          downloadId: msg.downloadId,
          downloadUrl: msg.downloadUrl,
        });
        return;
      }

      case 'dialog': {
        this.emit('dialog', {
          dialogId: msg.dialogId,
          dialogType: msg.dialogType,
          message: msg.message,
          defaultValue: msg.defaultValue,
        });
        return;
      }

      case 'file_chooser': {
        this.emit('file_chooser', {
          chooserId: msg.chooserId,
          multiple: msg.multiple,
          accept: msg.accept,
        });
        return;
      }

      case 'scroll_sync': {
        const doc = this.iframe?.contentDocument;
        if (doc) {
          syncDocumentScroll(doc, msg.frameKey, msg.bibId, msg.scrollTop, msg.scrollLeft);
        }
        return;
      }

      case 'clipboard': {
        this.emit('clipboard', { text: msg.text });
        return;
      }

      case 'log': {
        this.emit('log', { level: msg.level, message: msg.message });
        return;
      }

      case 'error': {
        this.emit('error', { code: msg.code, message: msg.message });
        return;
      }
    }
  }

  private updateHistory(canGoBack: boolean, canGoForward: boolean): void {
    if (this._canGoBack === canGoBack && this._canGoForward === canGoForward) return;
    this._canGoBack = canGoBack;
    this._canGoForward = canGoForward;
    this.emit('history', { canGoBack, canGoForward });
  }
}
