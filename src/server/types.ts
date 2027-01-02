import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import type {
  BibActiveStreamMode,
  BibColorScheme,
  BibDialogType,
  BibIceServer,
  BibPopupPolicy,
  BibStreamModePreference,
  PortableUserContext,
} from '../protocol/index.js';

/**
 * Optional structured logger interface consumed by `bib/server`.
 */
export interface BibLogger {
  debug?: (message: string, meta?: Record<string, unknown>) => void;
  info?: (message: string, meta?: Record<string, unknown>) => void;
  warn?: (message: string, meta?: Record<string, unknown>) => void;
  error?: (message: string, meta?: Record<string, unknown>) => void;
}

/**
 * Minimal structural subset of Node's `http.Server` / `https.Server` accepted
 * by `server.attach(...)`. Using a structural interface keeps the API working
 * with Express, Fastify, Koa, Vite, or raw `node:http` without extra types.
 */
export interface HttpServerLike {
  on(event: 'request', listener: (req: IncomingMessage, res: ServerResponse) => void): unknown;
  on(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown;
  off?(event: 'request', listener: (req: IncomingMessage, res: ServerResponse) => void): unknown;
  off?(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown;
  removeListener?(event: 'request', listener: (req: IncomingMessage, res: ServerResponse) => void): unknown;
  removeListener?(event: 'upgrade', listener: (req: IncomingMessage, socket: Duplex, head: Buffer) => void): unknown;
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  listeners?(event: 'request'): Function[];
  removeAllListeners?(event: 'request'): unknown;
}

/**
 * Result returned by the optional `authorizeUpgrade` hook.
 * Returning a boolean is shorthand for `{ allowed: boolean }`.
 */
export type UpgradeAuthResult =
  | boolean
  | {
      allowed: boolean;
      /** Optional server-assigned session ID overriding the client query string. */
      sessionId?: string;
      /** Optional owner identifier used to bind sessions to a user and prevent session hijacking. */
      ownerId?: string;
      /** HTTP status code sent when `allowed` is `false` (defaults to `401`). */
      statusCode?: number;
      /** Plain-text reason sent in the rejected HTTP response. */
      reason?: string;
    };

export type BibSessionLifecycleEvent =
  | { type: 'created'; sessionId: string }
  | { type: 'resumed'; sessionId: string }
  | { type: 'disconnected'; sessionId: string; graceMs: number }
  | { type: 'navigated'; sessionId: string; url: string }
  | { type: 'popup'; sessionId: string; url: string; policy: BibPopupPolicy; adopted: boolean }
  | { type: 'stream_mode'; sessionId: string; mode: BibActiveStreamMode; url?: string; reason?: string }
  | { type: 'context_exported'; sessionId: string; cookieCount: number; originCount: number }
  | { type: 'context_imported'; sessionId: string; cookieCount: number; originCount: number }
  | {
      type: 'destroyed';
      sessionId: string;
      reason: 'client' | 'grace_expired' | 'idle' | 'api' | 'shutdown' | 'browser_crash';
    };

export interface BibServerOptions {
  /** WebSocket endpoint path. Defaults to `'/__bib_ws__'`. */
  wsPath?: string;
  /** Authenticated asset proxy path. Defaults to `'/__bib_asset__'`. */
  assetPath?: string;
  /**
   * Explicit path to a Chrome/Chromium executable.
   * When omitted, Playwright's bundled Chromium is used first, falling back to
   * common system Chrome/Chromium paths.
   */
  executablePath?: string;
  /** Additional command-line flags passed to Chromium on launch. */
  launchArgs?: string[];
  /** Launch Chromium in headless mode. Defaults to `true`. */
  headless?: boolean;
  /** Initial viewport size assigned to new sessions. Defaults to `1280x800`. */
  defaultViewport?: { width: number; height: number };
  /** Browser locale sent via Accept-Language and navigator.language. Defaults to `'en-US'`. */
  locale?: string;
  /** Optional `prefers-color-scheme` emulated per session (`'light' | 'dark' | 'no-preference'`). */
  colorScheme?: BibColorScheme;
  /** Custom User-Agent string for remote pages and proxied assets. */
  userAgent?: string;
  /**
   * When `true` (default), server Chromium skips downloading fonts/media and
   * fulfills HTTP image requests with a 68-byte 1x1 transparent PNG (never
   * touching `data:` or `blob:` URLs, and automatically bypassed while an
   * active streaming `<canvas>` is present on the page). The client browser
   * fetches regular page assets directly via `assetPath`.
   */
  blockServerMedia?: boolean;
  /**
   * Controls how live `<canvas>` streaming pages are handled:
   * - `'auto'` (default): `native-iframe` (100% client offload when embeddable &
   *   no server-only `HttpOnly` cookies) -> `server-webrtc` (direct Chromium WebRTC)
   *   -> `server-canvas` (WebP/GPU over WebSocket).
   * - `'client'`, `'server'`, `'server-webrtc'`, `'server-canvas'`, or `'off'`.
   *
   * Regular HTML pages always stay in `'dom'` mode (`0 B/s` idle).
   */
  streamMode?: BibStreamModePreference;
  /**
   * Optional ICE servers (STUN/TURN) used when `server-webrtc` establishes a
   * peer connection between server Chromium and the client browser. Defaults to
   * `[]` (works directly on localhost and LAN without external STUN servers).
   */
  streamIceServers?: BibIceServer[];
  /**
   * Optional hook invoked before choosing a streaming tier for a page that
   * renders a large `<canvas>`. Return a `BibStreamModePreference` to override
   * the session's `streamMode` for that specific URL.
   */
  shouldOffloadStream?: (info: {
    sessionId: string;
    url: string;
    canNativeIframe: boolean;
    hasHttpOnlyCookies: boolean;
  }) => BibStreamModePreference | void | Promise<BibStreamModePreference | void>;
  /**
   * Target frames-per-second for adaptive `<canvas>` live streaming (such as
   * HTML5 RDP/VNC/Guacamole Windows remote desktops). Activates automatically
   * ONLY when the current page contains an active large `<canvas>` and drops
   * to `0 B/s` whenever the canvas pixels are unchanged or on regular HTML
   * pages. Set to `0` to disable live canvas streaming. Defaults to `12`.
   */
  canvasStreamFps?: number;
  /**
   * WebP/JPEG encoding quality (`0.1` to `1.0`) for streamed `<canvas>` frames.
   * Defaults to `0.75`.
   */
  canvasQuality?: number;
  /**
   * Controls how new tabs and popups (`target="_blank"`, `window.open`,
   * `<form target="_blank">`) are handled. Defaults to `'same-page'`.
   */
  popupPolicy?: BibPopupPolicy;
  /**
   * Optional per-popup policy hook invoked when a remote page opens a new tab.
   * Return a `BibPopupPolicy` to override the session's default for this popup.
   */
  onPopup?: (info: {
    sessionId: string;
    url: string;
    policy: BibPopupPolicy;
  }) => BibPopupPolicy | void | Promise<BibPopupPolicy | void>;
  /**
   * How long (in ms) a disconnected session stays alive waiting for the client
   * to reconnect with `?sid=<sessionId>`. Defaults to `120_000` (2 minutes).
   */
  disconnectGraceMs?: number;
  /**
   * Maximum idle time (in ms) before an inactive session is automatically
   * closed to reclaim memory. Set to `0` to disable. Defaults to `1_800_000` (30 minutes).
   */
  idleTimeoutMs?: number;
  /** Maximum concurrent live `BrowserContext` sessions. Defaults to `50`. */
  maxSessions?: number;
  /**
   * Interval (in ms) for a gentle fallback snapshot check that catches
   * non-DOM updates such as `<canvas>` animations or child frame changes.
   * Defaults to `3_000`.
   */
  fallbackPollMs?: number;
  /** Maximum accepted incoming WebSocket message size in bytes. Defaults to `16 MB`. */
  maxWsPayloadBytes?: number;
  /**
   * Optional authentication/authorization gate run before accepting a WebSocket
   * upgrade. Integrate JWT verification, session cookies, or API keys here.
   */
  authorizeUpgrade?: (req: IncomingMessage) => UpgradeAuthResult | Promise<UpgradeAuthResult>;
  /**
   * Optional URL policy invoked before navigating or proxying an asset.
   * Return `false` to block private-network/SSRF targets or enforce an allowlist.
   */
  validateUrl?: (url: string, sessionId: string) => boolean | Promise<boolean>;
  /**
   * Optional hook returning a saved `PortableUserContext` to pre-hydrate a
   * brand-new session before its first navigation.
   */
  resolveInitialContext?: (
    req: IncomingMessage,
    sessionId: string
  ) => PortableUserContext | null | undefined | Promise<PortableUserContext | null | undefined>;
  /** Optional observer for session lifecycle events (logging, metrics, auditing). */
  onSessionEvent?: (event: BibSessionLifecycleEvent) => void;
  /** Authenticated download endpoint path. Defaults to `'/__bib_download__'`. */
  downloadPath?: string;
  /** Enable Chromium OS sandbox (recommended in production when configured). Defaults to `false`. */
  sandbox?: boolean;
  /** Allow mirrored documents to keep `<script>` tags (unsafe unless strictly isolated). Defaults to `false`. */
  allowMirrorScripts?: boolean;
  /** Allow connected clients to request `export_context`. Defaults to `true`. */
  allowClientContextExport?: boolean;
  /** Optional allowlist of browser `Origin` headers permitted for upgrades, assets, and downloads. */
  allowedOrigins?: string[];
  /** Optional authorization gate run before serving asset proxy or download requests. */
  authorizeAssetRequest?: (req: IncomingMessage) => boolean | Promise<boolean>;
  /** Also invoke `validateUrl` for subresource requests inside Chromium. Defaults to `false`. */
  validateSubresources?: boolean;
  /** Timeout (in ms) for upstream asset proxy fetches. Defaults to `15_000`. */
  assetTimeoutMs?: number;
  /** Maximum response size (in bytes) streamed through the asset proxy. Defaults to `25 MB`. */
  maxAssetBytes?: number;
  /** Maximum total decoded upload size (in bytes) accepted per file chooser response. Defaults to `10 MB`. */
  maxUploadBytes?: number;
  /** Maximum client-requested viewport dimensions. Defaults to `{ width: 3840, height: 2160 }`. */
  maxViewport?: { width: number; height: number };
  /** Ignore TLS certificate errors inside session browser contexts. Defaults to `false`. */
  ignoreHTTPSErrors?: boolean;
  /** Optional outbound proxy configuration applied to session browser contexts. */
  proxy?: { server: string; bypass?: string; username?: string; password?: string };
  /** Optional HTTP Basic/Digest credentials applied to session browser contexts. */
  httpCredentials?: { username: string; password: string; origin?: string };
  /** Optional IANA timezone ID emulated in session browser contexts. */
  timezoneId?: string;
  /** Optional extra HTTP headers sent with every request inside session browser contexts. */
  extraHTTPHeaders?: Record<string, string>;
  /** Optional device scale factor emulated in session browser contexts. */
  deviceScaleFactor?: number;
  /** Force WebGL `preserveDrawingBuffer: true` so canvas capture never returns blank frames. Defaults to `true`. */
  preserveWebGLDrawingBuffer?: boolean;
  /**
   * Optional hook invoked when a remote page opens a JavaScript dialog (`alert`,
   * `confirm`, `prompt`, `beforeunload`). Return `{ accept, promptText? }` to
   * handle immediately on the server, or `'client'` / `undefined` to forward to
   * the connected client.
   */
  onDialog?: (info: {
    sessionId: string;
    type: BibDialogType;
    message: string;
    defaultValue?: string;
  }) =>
    | { accept: boolean; promptText?: string }
    | 'client'
    | void
    | Promise<{ accept: boolean; promptText?: string } | 'client' | void>;
  /** Optional structured logger for diagnostics and error reporting. */
  logger?: BibLogger;
}

export interface BibServerStats {
  activeSessions: number;
  connectedSessions: number;
  disconnectedGraceSessions: number;
  browserConnected: boolean;
}

export interface BibServer {
  /** Resolved WebSocket path (e.g. `'/__bib_ws__'`). */
  readonly wsPath: string;
  /** Resolved asset proxy path (e.g. `'/__bib_asset__'`). */
  readonly assetPath: string;
  /** Resolved authenticated download path (e.g. `'/__bib_download__'`). */
  readonly downloadPath: string;
  /**
   * Attaches HTTP asset/download handling and WebSocket upgrade handling to a Node
   * `http.Server` or `https.Server`. Returns a `detach()` function.
   */
  attach(httpServer: HttpServerLike): () => void;
  /**
   * Handles incoming HTTP requests for `assetPath` and `downloadPath`.
   * Returns `true` if the request matched and was handled, or `false` so your
   * framework (Express/Fastify/Vite) can pass it to `next()`.
   */
  handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /**
   * Handles HTTP `upgrade` events targeting `wsPath`.
   * Returns `true` if the upgrade matched `wsPath`, or `false` to leave it for
   * other WebSocket handlers on the same server.
   */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head?: Buffer): boolean;
  /**
   * Programmatically exports the `PortableUserContext` of a live session from
   * server-side code (for example, to persist it to a database on logout).
   */
  exportSessionContext(sessionId: string): Promise<PortableUserContext | null>;
  /** Immediately terminates a live session and closes its Chromium context. */
  destroySession(sessionId: string): boolean;
  /** Returns current session counts and Chromium process connection status. */
  getStats(): BibServerStats;
  /** Destroys all active sessions, clears timers, and closes the shared Chromium process. */
  close(): Promise<void>;
}
