import { forwardRef, useEffect, useImperativeHandle, useRef, type CSSProperties } from 'react';
import type { BibClient, BibClientEventMap, BibClientOptions, BibImportContextOptions } from '../client/index.js';
import type {
  BibColorScheme,
  BibConnectionStatus,
  BibDialogEvent,
  BibDownloadEvent,
  BibFileChooserEvent,
  BibLogLevel,
  BibPopupEvent,
  BibPopupPolicy,
  BibStreamModeEvent,
  BibStreamModePreference,
  BibStreamStats,
  BibUploadFile,
  PortableUserContext,
} from '../protocol/index.js';
import { useBib } from './useBib.js';

export interface BibViewportHandle {
  navigate: (url: string) => void;
  back: () => void;
  forward: () => void;
  reload: () => void;
  resize: (width: number, height: number) => void;
  setForceDark: (enabled: boolean) => void;
  setOptions: (options: {
    blockServerMedia?: boolean;
    popupPolicy?: BibPopupPolicy;
    streamMode?: BibStreamModePreference;
    colorScheme?: BibColorScheme;
    forceDark?: boolean;
    canvasStreamFps?: number;
    canvasQuality?: number;
  }) => void;
  getDocument: () => Document | null;
  respondToDialog: (dialogId: string, accept: boolean, promptText?: string) => void;
  respondToFileChooser: (chooserId: string, files: BibUploadFile[], cancelled?: boolean) => void;
  uploadFiles: (chooserId: string, files: FileList | File[]) => Promise<void>;
  writeClipboard: (text: string) => void;
  exportContext: (timeoutMs?: number) => Promise<PortableUserContext | null>;
  importContext: (context: PortableUserContext, options?: BibImportContextOptions) => Promise<boolean>;
  connect: (sessionId?: string) => void;
  disconnect: (options?: { keepSessionAlive?: boolean; autoReconnect?: boolean }) => void;
  destroy: () => void;
  getClient: () => BibClient | null;
}

export interface BibViewportProps extends Omit<BibClientOptions, 'initialUrl'> {
  /** URL to load initially and whenever this prop changes. */
  url?: string;
  /** Optional `className` applied to the bare viewport wrapper `<div>`. */
  className?: string;
  /** Optional inline styles merged onto the bare viewport wrapper `<div>`. */
  style?: CSSProperties;
  /** Optional DOM `id` for the wrapper `<div>`. */
  id?: string;
  onStatusChange?: (status: BibConnectionStatus, attempt?: number) => void;
  onReady?: (payload: BibClientEventMap['ready']) => void;
  onUrlChange?: (url: string) => void;
  onTitleChange?: (title: string) => void;
  onLoad?: (payload: BibClientEventMap['load']) => void;
  onHistoryChange?: (canGoBack: boolean, canGoForward: boolean) => void;
  onStats?: (stats: BibStreamStats) => void;
  onPopup?: (popup: BibPopupEvent) => void;
  onStreamModeChange?: (event: BibStreamModeEvent) => void;
  onDownload?: (download: BibDownloadEvent) => void;
  onDialog?: (dialog: BibDialogEvent) => void;
  onFileChooser?: (chooser: BibFileChooserEvent) => void;
  onClipboard?: (ev: { text: string }) => void;
  onContext?: (event: BibClientEventMap['context']) => void;
  onLog?: (level: BibLogLevel, message: string) => void;
  onError?: (error: BibClientEventMap['error']) => void;
}

/**
 * Raw, zero-chrome React viewport component for `bib`.
 *
 * Renders only an empty container `<div>` housing the mirrored browser
 * viewport — no toolbars, labels, borders, or loading text. Style and wrap it
 * however your application requires, and control navigation either declaratively
 * via the `url` prop or imperatively through a `ref` (`BibViewportHandle`).
 */
export const BibViewport = forwardRef<BibViewportHandle, BibViewportProps>(function BibViewport(
  {
    url,
    className,
    style,
    id,
    endpoint,
    initialContext,
    sessionId,
    blockServerMedia,
    popupPolicy,
    streamMode,
    colorScheme,
    forceDark,
    canvasStreamFps,
    canvasQuality,
    autoReconnect,
    reconnectBaseDelayMs,
    reconnectMaxDelayMs,
    heartbeatIntervalMs,
    heartbeatTimeoutMs,
    allowMirrorScripts,
    WebSocket: WebSocketCtor,
    onStatusChange,
    onReady,
    onUrlChange,
    onTitleChange,
    onLoad,
    onHistoryChange,
    onStats,
    onPopup,
    onStreamModeChange,
    onDownload,
    onDialog,
    onFileChooser,
    onClipboard,
    onContext,
    onLog,
    onError,
  },
  ref
) {
  const lastPropUrlRef = useRef<string | undefined>(url);
  const lastTitleRef = useRef<string>('');
  const lastEmittedUrlRef = useRef<string>('');

  const bib = useBib({
    endpoint,
    initialUrl: url,
    initialContext,
    sessionId,
    blockServerMedia,
    popupPolicy,
    streamMode,
    colorScheme,
    forceDark,
    canvasStreamFps,
    canvasQuality,
    autoReconnect,
    reconnectBaseDelayMs,
    reconnectMaxDelayMs,
    heartbeatIntervalMs,
    heartbeatTimeoutMs,
    allowMirrorScripts,
    WebSocket: WebSocketCtor,
    onStatusChange,
    onReady,
    onNavigate: (nextUrl) => {
      if (nextUrl !== lastEmittedUrlRef.current) {
        lastEmittedUrlRef.current = nextUrl;
        onUrlChange?.(nextUrl);
      }
    },
    onLoad: (payload) => {
      if (payload.url !== lastEmittedUrlRef.current) {
        lastEmittedUrlRef.current = payload.url;
        onUrlChange?.(payload.url);
      }
      if (payload.title !== lastTitleRef.current) {
        lastTitleRef.current = payload.title;
        onTitleChange?.(payload.title);
      }
      onLoad?.(payload);
    },
    onHistoryChange,
    onStats,
    onPopup,
    onStreamModeChange,
    onDownload,
    onDialog,
    onFileChooser,
    onClipboard,
    onContext,
    onLog,
    onError,
  });

  // React to declarative `url` prop changes after initial mount
  useEffect(() => {
    if (url && url !== lastPropUrlRef.current) {
      lastPropUrlRef.current = url;
      if (url !== lastEmittedUrlRef.current) {
        bib.navigate(url);
      }
    }
  }, [url, bib.navigate]);

  // Sync dynamic option prop changes without recreating the session
  const lastMediaOptRef = useRef<boolean | undefined>(blockServerMedia);
  const lastPopupPolicyRef = useRef<BibPopupPolicy | undefined>(popupPolicy);
  const lastStreamModeRef = useRef<BibStreamModePreference | undefined>(streamMode);
  const lastColorSchemeRef = useRef<BibColorScheme | undefined>(colorScheme);
  const lastForceDarkRef = useRef<boolean | undefined>(forceDark);
  const lastCanvasFpsRef = useRef<number | undefined>(canvasStreamFps);
  const lastCanvasQualityRef = useRef<number | undefined>(canvasQuality);
  useEffect(() => {
    const patch: {
      blockServerMedia?: boolean;
      popupPolicy?: BibPopupPolicy;
      streamMode?: BibStreamModePreference;
      colorScheme?: BibColorScheme;
      forceDark?: boolean;
      canvasStreamFps?: number;
      canvasQuality?: number;
    } = {};
    if (typeof blockServerMedia === 'boolean' && blockServerMedia !== lastMediaOptRef.current) {
      lastMediaOptRef.current = blockServerMedia;
      patch.blockServerMedia = blockServerMedia;
    }
    if (popupPolicy && popupPolicy !== lastPopupPolicyRef.current) {
      lastPopupPolicyRef.current = popupPolicy;
      patch.popupPolicy = popupPolicy;
    }
    if (streamMode && streamMode !== lastStreamModeRef.current) {
      lastStreamModeRef.current = streamMode;
      patch.streamMode = streamMode;
    }
    if (colorScheme && colorScheme !== lastColorSchemeRef.current) {
      lastColorSchemeRef.current = colorScheme;
      patch.colorScheme = colorScheme;
    }
    if (typeof forceDark === 'boolean' && forceDark !== lastForceDarkRef.current) {
      lastForceDarkRef.current = forceDark;
      patch.forceDark = forceDark;
    }
    if (typeof canvasStreamFps === 'number' && canvasStreamFps !== lastCanvasFpsRef.current) {
      lastCanvasFpsRef.current = canvasStreamFps;
      patch.canvasStreamFps = canvasStreamFps;
    }
    if (typeof canvasQuality === 'number' && canvasQuality !== lastCanvasQualityRef.current) {
      lastCanvasQualityRef.current = canvasQuality;
      patch.canvasQuality = canvasQuality;
    }
    if (
      patch.blockServerMedia !== undefined ||
      patch.popupPolicy !== undefined ||
      patch.streamMode !== undefined ||
      patch.colorScheme !== undefined ||
      patch.forceDark !== undefined ||
      patch.canvasStreamFps !== undefined ||
      patch.canvasQuality !== undefined
    ) {
      bib.setOptions(patch);
    }
  }, [blockServerMedia, popupPolicy, streamMode, colorScheme, forceDark, canvasStreamFps, canvasQuality, bib.setOptions]);

  useImperativeHandle(
    ref,
    () => ({
      navigate: bib.navigate,
      back: bib.back,
      forward: bib.forward,
      reload: bib.reload,
      resize: bib.resize,
      setForceDark: bib.setForceDark,
      setOptions: bib.setOptions,
      getDocument: bib.getDocument,
      respondToDialog: bib.respondToDialog,
      respondToFileChooser: bib.respondToFileChooser,
      uploadFiles: bib.uploadFiles,
      writeClipboard: bib.writeClipboard,
      exportContext: bib.exportContext,
      importContext: bib.importContext,
      connect: bib.connect,
      disconnect: bib.disconnect,
      destroy: bib.destroy,
      getClient: bib.getClient,
    }),
    [
      bib.navigate,
      bib.back,
      bib.forward,
      bib.reload,
      bib.resize,
      bib.setForceDark,
      bib.setOptions,
      bib.getDocument,
      bib.respondToDialog,
      bib.respondToFileChooser,
      bib.uploadFiles,
      bib.writeClipboard,
      bib.exportContext,
      bib.importContext,
      bib.connect,
      bib.disconnect,
      bib.destroy,
      bib.getClient,
    ]
  );

  return (
    <div
      id={id}
      ref={bib.containerRef}
      className={className}
      style={{ width: '100%', height: '100%', ...style }}
    />
  );
});
