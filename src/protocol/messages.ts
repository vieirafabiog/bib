import type { PortableUserContext } from './context.js';

/**
 * Wire protocol version negotiated during the initial WebSocket handshake.
 */
export const BIB_PROTOCOL_VERSION = 1 as const;

/**
 * Lifecycle state of a `bib` client connection.
 */
export type BibConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'ready'
  | 'reconnecting'
  | 'closed'
  | 'error';

export type BibLogLevel = 'info' | 'warn' | 'error';

/**
 * Preferred CSS `prefers-color-scheme` emulated on the remote Chromium session.
 */
export type BibColorScheme = 'light' | 'dark' | 'no-preference';

/**
 * Controls how `bib/server` handles new tabs / popups opened by a remote page
 * (`window.open`, `<a target="_blank">`, `<form target="_blank">`).
 *
 * - `'same-page'` (default): Adopts the new tab as the active page inside the
 *   same viewport, preserving POST form payloads, delayed `about:blank`
 *   redirects, and `window.opener` handshakes (auto-returning if an OAuth popup
 *   closes itself).
 * - `'notify-only'`: Keeps the current page active, closes the server popup,
 *   and emits a `popup` event with the target URL so your host app can open a
 *   custom tab or handle it directly.
 * - `'block'`: Closes the popup immediately and notifies listeners with
 *   `adopted: false`.
 */
export type BibPopupPolicy = 'same-page' | 'notify-only' | 'block';

/**
 * Notification emitted when the remote page triggers a new tab or popup.
 */
export interface BibPopupEvent {
  url: string;
  policy: BibPopupPolicy;
  /** `true` when the new tab was adopted into the current viewport (`same-page`). */
  adopted: boolean;
}

/**
 * Preferred streaming offload strategy when a remote page renders an active
 * large `<canvas>` (such as HTML5 Windows RDP / VNC / Guacamole / WebGL streams).
 *
 * - `'auto'` (default): Uses `server-webrtc` (direct Chromium WebRTC video) ->
 *   falls back to `server-canvas` (WebP/GPU frames over WebSocket), preserving
 *   auth, popups, and storage.
 * - `'client'`: Opts into `native-iframe` first (falling back to
 *   `server-webrtc` -> `server-canvas`).
 * - `'server'`: Skips `native-iframe`, tries `server-webrtc` then `server-canvas`.
 * - `'server-webrtc'`: Prefers direct Chromium WebRTC (falls back to `server-canvas` if ICE/capture fails).
 * - `'server-canvas'`: Forces WebP/GPU frames over WebSocket (100% TCP).
 * - `'off'`: Disables live canvas streaming (DOM snapshots only).
 */
export type BibStreamModePreference =
  | 'auto'
  | 'client'
  | 'server'
  | 'server-webrtc'
  | 'server-canvas'
  | 'off';

/**
 * Currently active rendering/streaming tier for the viewport.
 */
export type BibActiveStreamMode = 'dom' | 'native-iframe' | 'server-webrtc' | 'server-canvas';

/**
 * Notification emitted whenever the session switches between DOM mode and a
 * live streaming tier (`native-iframe`, `server-webrtc`, or `server-canvas`).
 */
export interface BibStreamModeEvent {
  mode: BibActiveStreamMode;
  url?: string;
  reason?: string;
}

/**
 * Minimal WebRTC ICE server descriptor (compatible with `RTCIceServer`).
 */
export interface BibIceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/**
 * A single active stylesheet extracted from the server page's CSSOM.
 *
 * Sending stylesheets as a keyed list (rather than a single concatenated `<head>`
 * string) lets the client reconcile `<style>` and `<link>` nodes incrementally
 * without tearing down unchanged stylesheets or causing FOUC.
 */
export interface SerializedStyleEntry {
  /** Stable key used to match existing `<head>` elements across snapshots. */
  key: string;
  /** Inline CSS rules (`style`) or a proxied external stylesheet URL (`link`). */
  kind: 'style' | 'link';
  /** CSS text (for `style`) or rewritten asset URL (for `link`). */
  content: string;
  /** Optional CSS media query list from the original stylesheet. */
  media?: string;
}

/**
 * Per-snapshot telemetry emitted by the server and tracked by the client.
 */
export interface BibStreamStats {
  bytes: number;
  nodeCount: number;
  serializeMs: number;
  updates: number;
  mediaBlockedCount: number;
}

/**
 * Notification emitted when the remote page triggers a browser file download.
 */
export interface BibDownloadEvent {
  filename: string;
  url: string;
  downloadId?: string;
  downloadUrl?: string;
}

/**
 * Native browser dialog types surfaced from the remote page.
 */
export type BibDialogType = 'alert' | 'confirm' | 'prompt' | 'beforeunload';

/**
 * Notification emitted when the remote page opens a JavaScript dialog.
 */
export interface BibDialogEvent {
  dialogId: string;
  dialogType: BibDialogType;
  message: string;
  defaultValue?: string;
}

/**
 * Notification emitted when the remote page triggers a file input chooser.
 */
export interface BibFileChooserEvent {
  chooserId: string;
  multiple: boolean;
  accept?: string;
}

/**
 * Base64-encoded file payload sent from client to server in response to a file chooser.
 */
export interface BibUploadFile {
  name: string;
  mimeType: string;
  dataBase64: string;
}

/**
 * Server-to-client scroll position synchronization payload.
 */
export interface BibScrollSyncEvent {
  frameKey: string;
  bibId?: string | null;
  scrollTop: number;
  scrollLeft: number;
}

const SAFE_IDENTIFIER_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Validates that a `bibId` contains only safe identifier characters to prevent
 * CSS selector injection when interpolated into DOM queries.
 */
export function isSafeBibId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_IDENTIFIER_RE.test(value);
}

/**
 * Validates that a `frameKey` contains only safe identifier characters.
 */
export function isSafeFrameKey(value: unknown): value is string {
  return typeof value === 'string' && SAFE_IDENTIFIER_RE.test(value);
}

/**
 * Messages pushed from the Node.js `bib/server` engine to a connected client.
 */
export type ServerToClientMessage =
  | {
      type: 'ready';
      protocolVersion: number;
      sessionId: string;
      /** `true` when the client reattached to an existing live session within its grace window. */
      resumed: boolean;
      url?: string;
      canGoBack: boolean;
      canGoForward: boolean;
      blockServerMedia: boolean;
      popupPolicy: BibPopupPolicy;
    }
  | {
      type: 'popup';
      url: string;
      policy: BibPopupPolicy;
      adopted: boolean;
    }
  | {
      type: 'navigating';
      url: string;
    }
  | {
      type: 'snapshot';
      /** `true` only when the top-level document URL changed since the last sent snapshot. */
      isNavigation: boolean;
      url: string;
      title: string;
      canGoBack: boolean;
      canGoForward: boolean;
      htmlClass: string;
      htmlStyle: string;
      bodyClass: string;
      bodyStyle: string;
      styles: SerializedStyleEntry[];
      stylesUnchanged?: boolean;
      bodyHtml: string;
      frameKey: string;
      nodeCount: number;
      bytes: number;
      serializeMs: number;
      mediaBlockedCount: number;
    }
  | {
      type: 'canvas_frame';
      frameKey: string;
      bibId: string;
      /** WebP or JPEG data URL of the updated `<canvas>` frame. */
      dataUrl: string;
      width: number;
      height: number;
    }
  | {
      type: 'stream_mode';
      mode: BibActiveStreamMode;
      url?: string;
      reason?: string;
    }
  | {
      type: 'rtc_offer';
      streamId: string;
      frameKey: string;
      bibId: string;
      sdp: string;
      iceServers?: BibIceServer[];
    }
  | {
      type: 'rtc_ice';
      streamId: string;
      candidate: Record<string, unknown>;
    }
  | {
      type: 'rtc_close';
      streamId: string;
    }
  | {
      type: 'context_exported';
      requestId?: string;
      context: PortableUserContext;
      cookieCount: number;
      originCount: number;
    }
  | {
      type: 'context_imported';
      requestId?: string;
      ok: boolean;
      cookieCount: number;
      originCount: number;
      url?: string;
    }
  | {
      type: 'pong';
      ts: number;
    }
  | {
      type: 'download';
      filename: string;
      url: string;
      downloadId?: string;
      downloadUrl?: string;
    }
  | {
      type: 'dialog';
      dialogId: string;
      dialogType: BibDialogType;
      message: string;
      defaultValue?: string;
    }
  | {
      type: 'file_chooser';
      chooserId: string;
      multiple: boolean;
      accept?: string;
    }
  | {
      type: 'scroll_sync';
      frameKey: string;
      bibId?: string | null;
      scrollTop: number;
      scrollLeft: number;
    }
  | {
      type: 'clipboard';
      text: string;
    }
  | {
      type: 'log';
      level: BibLogLevel;
      message: string;
    }
  | {
      type: 'error';
      code?: string;
      message: string;
    };

/**
 * Commands and user interaction events sent from a `bib/client` to the server.
 */
export type ClientToServerMessage =
  | { type: 'navigate'; url: string }
  | { type: 'back' }
  | { type: 'forward' }
  | { type: 'reload' }
  | { type: 'resize'; width: number; height: number }
  | { type: 'click'; bibId?: string | null; frameKey?: string; x?: number; y?: number }
  | { type: 'dblclick'; bibId?: string | null; frameKey?: string; x?: number; y?: number }
  | { type: 'hover'; bibId?: string | null; frameKey?: string; x?: number; y?: number }
  | { type: 'input'; bibId: string; frameKey?: string; value: string }
  | {
      type: 'change';
      bibId: string;
      frameKey?: string;
      value?: string;
      values?: string[];
      checked?: boolean;
      tag?: string;
    }
  | {
      type: 'keydown';
      bibId?: string | null;
      frameKey?: string;
      key: string;
      code?: string;
      value?: string;
      ctrlKey?: boolean;
      shiftKey?: boolean;
      altKey?: boolean;
      metaKey?: boolean;
      /** `true` when dispatched while a `<canvas>` element owns keyboard focus. */
      isCanvas?: boolean;
    }
  | {
      type: 'keyup';
      bibId?: string | null;
      frameKey?: string;
      key: string;
      code?: string;
      ctrlKey?: boolean;
      shiftKey?: boolean;
      altKey?: boolean;
      metaKey?: boolean;
    }
  | {
      type: 'pointer';
      action: 'down' | 'up' | 'move' | 'contextmenu';
      button?: number;
      bibId?: string | null;
      frameKey?: string;
      /** Normalized coordinates (`0..1`) relative to the target element bounding box. */
      relX?: number;
      relY?: number;
      x?: number;
      y?: number;
    }
  | {
      type: 'wheel';
      bibId?: string | null;
      frameKey?: string;
      relX?: number;
      relY?: number;
      x?: number;
      y?: number;
      deltaX: number;
      deltaY: number;
    }
  | {
      type: 'scroll';
      bibId?: string | null;
      frameKey?: string;
      scrollTop: number;
      scrollLeft: number;
    }
  | { type: 'export_context'; requestId?: string }
  | {
      type: 'import_context';
      requestId?: string;
      context: PortableUserContext;
      navigateToLastUrl?: boolean;
    }
  | {
      type: 'set_options';
      blockServerMedia?: boolean;
      popupPolicy?: BibPopupPolicy;
      streamMode?: BibStreamModePreference;
      colorScheme?: BibColorScheme;
      canvasStreamFps?: number;
      canvasQuality?: number;
    }
  | {
      type: 'rtc_answer';
      streamId: string;
      sdp: string;
    }
  | {
      type: 'rtc_ice';
      streamId: string;
      candidate: Record<string, unknown>;
    }
  | {
      type: 'stream_fallback';
      streamId?: string;
      fromMode: BibActiveStreamMode;
      reason: string;
    }
  | {
      type: 'dialog_response';
      dialogId: string;
      accept: boolean;
      promptText?: string;
    }
  | {
      type: 'file_chooser_response';
      chooserId: string;
      files: BibUploadFile[];
      cancelled?: boolean;
    }
  | {
      type: 'clipboard_write';
      text: string;
    }
  | { type: 'ping'; ts: number }
  | { type: 'destroy' };

const SERVER_MESSAGE_TYPES = new Set<string>([
  'ready',
  'navigating',
  'snapshot',
  'canvas_frame',
  'stream_mode',
  'rtc_offer',
  'rtc_ice',
  'rtc_close',
  'context_exported',
  'context_imported',
  'pong',
  'popup',
  'download',
  'dialog',
  'file_chooser',
  'scroll_sync',
  'clipboard',
  'log',
  'error',
]);

const CLIENT_MESSAGE_TYPES = new Set<string>([
  'navigate',
  'back',
  'forward',
  'reload',
  'resize',
  'click',
  'dblclick',
  'hover',
  'input',
  'change',
  'keydown',
  'keyup',
  'pointer',
  'wheel',
  'scroll',
  'export_context',
  'import_context',
  'set_options',
  'rtc_answer',
  'rtc_ice',
  'stream_fallback',
  'dialog_response',
  'file_chooser_response',
  'clipboard_write',
  'ping',
  'destroy',
]);

const VALID_POPUP_POLICIES = new Set<string>(['same-page', 'notify-only', 'block']);
const VALID_STREAM_MODES = new Set<string>([
  'auto',
  'client',
  'server',
  'server-webrtc',
  'server-canvas',
  'off',
]);
const VALID_COLOR_SCHEMES = new Set<string>(['light', 'dark', 'no-preference']);
const VALID_ACTIVE_STREAM_MODES = new Set<string>([
  'dom',
  'native-iframe',
  'server-webrtc',
  'server-canvas',
]);
const VALID_POINTER_ACTIONS = new Set<string>(['down', 'up', 'move', 'contextmenu']);

const MAX_URL_LENGTH = 8192;
const MAX_KEY_LENGTH = 64;
const MAX_ID_LENGTH = 128;
const MAX_UPLOAD_FILES = 20;
const MAX_CLIPBOARD_LENGTH = 1_048_576;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOptSafeBibId(value: unknown): boolean {
  return value === undefined || value === null || isSafeBibId(value);
}

function isOptSafeFrameKey(value: unknown): boolean {
  return value === undefined || isSafeFrameKey(value);
}

function isOptFinite(value: unknown): boolean {
  return value === undefined || (typeof value === 'number' && Number.isFinite(value));
}

function isOptString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isOptBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function isOptRequestId(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.length <= MAX_ID_LENGTH);
}

function isUploadFile(value: unknown): value is BibUploadFile {
  return (
    isPlainObject(value) &&
    typeof value.name === 'string' &&
    typeof value.mimeType === 'string' &&
    typeof value.dataBase64 === 'string'
  );
}

/**
 * Minimal wire-level type guard for messages arriving from the server.
 */
export function isServerMessage(value: unknown): value is ServerToClientMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string' &&
    SERVER_MESSAGE_TYPES.has((value as { type: string }).type)
  );
}

/**
 * Strict runtime wire-level type guard for messages arriving from a client.
 */
export function isClientMessage(value: unknown): value is ClientToServerMessage {
  if (!isPlainObject(value)) return false;
  if (typeof value.type !== 'string' || !CLIENT_MESSAGE_TYPES.has(value.type)) return false;

  switch (value.type) {
    case 'navigate':
      return typeof value.url === 'string' && value.url.length > 0 && value.url.length <= MAX_URL_LENGTH;

    case 'back':
    case 'forward':
    case 'reload':
    case 'destroy':
      return true;

    case 'resize':
      return (
        typeof value.width === 'number' &&
        Number.isFinite(value.width) &&
        value.width > 0 &&
        typeof value.height === 'number' &&
        Number.isFinite(value.height) &&
        value.height > 0
      );

    case 'click':
    case 'dblclick':
    case 'hover':
      return (
        isOptSafeBibId(value.bibId) &&
        isOptSafeFrameKey(value.frameKey) &&
        isOptFinite(value.x) &&
        isOptFinite(value.y)
      );

    case 'input':
      return isSafeBibId(value.bibId) && isOptSafeFrameKey(value.frameKey) && typeof value.value === 'string';

    case 'change':
      return (
        isSafeBibId(value.bibId) &&
        isOptSafeFrameKey(value.frameKey) &&
        isOptString(value.value) &&
        (value.values === undefined ||
          (Array.isArray(value.values) && value.values.every((s) => typeof s === 'string'))) &&
        isOptBoolean(value.checked) &&
        isOptString(value.tag)
      );

    case 'keydown':
      return (
        typeof value.key === 'string' &&
        value.key.length > 0 &&
        value.key.length <= MAX_KEY_LENGTH &&
        isOptSafeBibId(value.bibId) &&
        isOptSafeFrameKey(value.frameKey) &&
        isOptString(value.code) &&
        isOptBoolean(value.ctrlKey) &&
        isOptBoolean(value.shiftKey) &&
        isOptBoolean(value.altKey) &&
        isOptBoolean(value.metaKey) &&
        isOptString(value.value) &&
        isOptBoolean(value.isCanvas)
      );

    case 'keyup':
      return (
        typeof value.key === 'string' &&
        value.key.length > 0 &&
        value.key.length <= MAX_KEY_LENGTH &&
        isOptSafeBibId(value.bibId) &&
        isOptSafeFrameKey(value.frameKey) &&
        isOptString(value.code) &&
        isOptBoolean(value.ctrlKey) &&
        isOptBoolean(value.shiftKey) &&
        isOptBoolean(value.altKey) &&
        isOptBoolean(value.metaKey)
      );

    case 'pointer':
      return (
        typeof value.action === 'string' &&
        VALID_POINTER_ACTIONS.has(value.action) &&
        isOptSafeBibId(value.bibId) &&
        isOptSafeFrameKey(value.frameKey) &&
        isOptFinite(value.button) &&
        isOptFinite(value.relX) &&
        isOptFinite(value.relY) &&
        isOptFinite(value.x) &&
        isOptFinite(value.y)
      );

    case 'wheel':
      return (
        typeof value.deltaX === 'number' &&
        Number.isFinite(value.deltaX) &&
        typeof value.deltaY === 'number' &&
        Number.isFinite(value.deltaY) &&
        isOptSafeBibId(value.bibId) &&
        isOptSafeFrameKey(value.frameKey) &&
        isOptFinite(value.relX) &&
        isOptFinite(value.relY) &&
        isOptFinite(value.x) &&
        isOptFinite(value.y)
      );

    case 'scroll':
      return (
        typeof value.scrollTop === 'number' &&
        Number.isFinite(value.scrollTop) &&
        typeof value.scrollLeft === 'number' &&
        Number.isFinite(value.scrollLeft) &&
        isOptSafeBibId(value.bibId) &&
        isOptSafeFrameKey(value.frameKey)
      );

    case 'export_context':
      return isOptRequestId(value.requestId);

    case 'import_context':
      return 'context' in value && isOptRequestId(value.requestId) && isOptBoolean(value.navigateToLastUrl);

    case 'set_options':
      return (
        isOptBoolean(value.blockServerMedia) &&
        (value.popupPolicy === undefined ||
          (typeof value.popupPolicy === 'string' && VALID_POPUP_POLICIES.has(value.popupPolicy))) &&
        (value.streamMode === undefined ||
          (typeof value.streamMode === 'string' && VALID_STREAM_MODES.has(value.streamMode))) &&
        (value.colorScheme === undefined ||
          (typeof value.colorScheme === 'string' && VALID_COLOR_SCHEMES.has(value.colorScheme))) &&
        isOptFinite(value.canvasStreamFps) &&
        isOptFinite(value.canvasQuality)
      );

    case 'rtc_answer':
      return (
        typeof value.streamId === 'string' &&
        value.streamId.length > 0 &&
        value.streamId.length <= MAX_ID_LENGTH &&
        typeof value.sdp === 'string'
      );

    case 'rtc_ice':
      return (
        typeof value.streamId === 'string' &&
        value.streamId.length > 0 &&
        value.streamId.length <= MAX_ID_LENGTH &&
        isPlainObject(value.candidate)
      );

    case 'stream_fallback':
      return (
        typeof value.fromMode === 'string' &&
        VALID_ACTIVE_STREAM_MODES.has(value.fromMode) &&
        typeof value.reason === 'string' &&
        isOptString(value.streamId)
      );

    case 'ping':
      return typeof value.ts === 'number' && Number.isFinite(value.ts);

    case 'dialog_response':
      return (
        typeof value.dialogId === 'string' &&
        value.dialogId.length > 0 &&
        value.dialogId.length <= MAX_ID_LENGTH &&
        typeof value.accept === 'boolean' &&
        isOptString(value.promptText)
      );

    case 'file_chooser_response':
      return (
        typeof value.chooserId === 'string' &&
        value.chooserId.length > 0 &&
        value.chooserId.length <= MAX_ID_LENGTH &&
        Array.isArray(value.files) &&
        value.files.length <= MAX_UPLOAD_FILES &&
        value.files.every(isUploadFile) &&
        isOptBoolean(value.cancelled)
      );

    case 'clipboard_write':
      return typeof value.text === 'string' && value.text.length <= MAX_CLIPBOARD_LENGTH;

    default:
      return false;
  }
}
