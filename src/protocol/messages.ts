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
 * - `'auto'` (default): Tries `native-iframe` (100% client offload, 0% server CPU)
 *   when the URL allows embedding and does not require server-only `HttpOnly`
 *   cookies -> falls back to `server-webrtc` (direct Chromium WebRTC video) ->
 *   falls back to `server-canvas` (WebP/GPU frames over WebSocket).
 * - `'client'`: Same cascade prioritizing direct `native-iframe` offload.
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
  'ping',
  'destroy',
]);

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
 * Minimal wire-level type guard for messages arriving from a client.
 */
export function isClientMessage(value: unknown): value is ClientToServerMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string' &&
    CLIENT_MESSAGE_TYPES.has((value as { type: string }).type)
  );
}
