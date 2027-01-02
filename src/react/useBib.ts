import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BibClient,
  type BibClientEventMap,
  type BibClientOptions,
  type BibImportContextOptions,
} from '../client/index.js';
import type {
  BibActiveStreamMode,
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

export interface UseBibOptions extends BibClientOptions {
  onStatusChange?: (status: BibConnectionStatus, attempt?: number) => void;
  onReady?: (payload: BibClientEventMap['ready']) => void;
  onNavigate?: (url: string) => void;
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

export interface UseBibResult {
  /** Attach this ref to the empty container `<div>` where the mirror viewport should mount. */
  containerRef: (node: HTMLElement | null) => void;
  status: BibConnectionStatus;
  sessionId: string;
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  activeStreamMode: BibActiveStreamMode;
  forceDark: boolean;
  resumedCount: number;
  stats: BibStreamStats;
  error: BibClientEventMap['error'] | null;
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

const INITIAL_STATS: BibStreamStats = {
  bytes: 0,
  nodeCount: 0,
  serializeMs: 0,
  updates: 0,
  mediaBlockedCount: 0,
};

/**
 * Headless React hook managing a `BibClient` instance and reactive browser state.
 *
 * Attach `containerRef` to any empty container element and build whatever UI
 * (or no UI at all) you want around it.
 */
export function useBib(options: UseBibOptions = {}): UseBibResult {
  const [status, setStatus] = useState<BibConnectionStatus>('idle');
  const [sessionId, setSessionId] = useState<string>(options.sessionId ?? '');
  const [url, setUrl] = useState<string>(options.initialUrl ?? '');
  const [title, setTitle] = useState<string>('');
  const [canGoBack, setCanGoBack] = useState<boolean>(false);
  const [canGoForward, setCanGoForward] = useState<boolean>(false);
  const [activeStreamMode, setActiveStreamMode] = useState<BibActiveStreamMode>('dom');
  const [forceDarkState, setForceDarkState] = useState<boolean>(Boolean(options.forceDark));
  const [resumedCount, setResumedCount] = useState<number>(0);
  const [stats, setStats] = useState<BibStreamStats>(INITIAL_STATS);
  const [error, setError] = useState<BibClientEventMap['error'] | null>(null);

  const clientRef = useRef<BibClient | null>(null);
  const containerNodeRef = useRef<HTMLElement | null>(null);

  // Keep latest callbacks in a ref so inline handler props never cause reconnects or stale closures
  const callbacksRef = useRef(options);
  callbacksRef.current = options;

  // Capture initial constructor config once per mount (dynamic updates go through imperative methods)
  const initialConfigRef = useRef<BibClientOptions>({
    endpoint: options.endpoint,
    initialUrl: options.initialUrl,
    initialContext: options.initialContext,
    sessionId: options.sessionId,
    blockServerMedia: options.blockServerMedia,
    popupPolicy: options.popupPolicy,
    streamMode: options.streamMode,
    colorScheme: options.colorScheme,
    forceDark: options.forceDark,
    canvasStreamFps: options.canvasStreamFps,
    canvasQuality: options.canvasQuality,
    autoReconnect: options.autoReconnect,
    reconnectBaseDelayMs: options.reconnectBaseDelayMs,
    reconnectMaxDelayMs: options.reconnectMaxDelayMs,
    heartbeatIntervalMs: options.heartbeatIntervalMs,
    heartbeatTimeoutMs: options.heartbeatTimeoutMs,
    allowMirrorScripts: options.allowMirrorScripts,
    WebSocket: options.WebSocket,
  });

  useEffect(() => {
    const client = new BibClient(initialConfigRef.current);
    clientRef.current = client;

    client.on('status', (ev) => {
      setStatus(ev.status);
      callbacksRef.current.onStatusChange?.(ev.status, ev.attempt);
    });

    client.on('ready', (ev) => {
      setSessionId(ev.sessionId);
      setError(null);
      if (ev.resumed) {
        setResumedCount((c) => c + 1);
      }
      callbacksRef.current.onReady?.(ev);
    });

    client.on('navigate', (ev) => {
      setUrl(ev.url);
      callbacksRef.current.onNavigate?.(ev.url);
    });

    client.on('load', (ev) => {
      setUrl(ev.url);
      setTitle(ev.title);
      callbacksRef.current.onLoad?.(ev);
    });

    client.on('history', (ev) => {
      setCanGoBack(ev.canGoBack);
      setCanGoForward(ev.canGoForward);
      callbacksRef.current.onHistoryChange?.(ev.canGoBack, ev.canGoForward);
    });

    client.on('stats', (nextStats) => {
      setStats(nextStats);
      callbacksRef.current.onStats?.(nextStats);
    });

    client.on('popup', (ev) => {
      callbacksRef.current.onPopup?.(ev);
    });

    client.on('stream_mode', (ev) => {
      setActiveStreamMode(ev.mode);
      callbacksRef.current.onStreamModeChange?.(ev);
    });

    client.on('download', (dl) => {
      callbacksRef.current.onDownload?.(dl);
    });

    client.on('dialog', (ev) => {
      callbacksRef.current.onDialog?.(ev);
    });

    client.on('file_chooser', (ev) => {
      callbacksRef.current.onFileChooser?.(ev);
    });

    client.on('clipboard', (ev) => {
      callbacksRef.current.onClipboard?.(ev);
    });

    client.on('context', (ctxEv) => {
      callbacksRef.current.onContext?.(ctxEv);
    });

    client.on('log', (entry) => {
      callbacksRef.current.onLog?.(entry.level, entry.message);
    });

    client.on('error', (err) => {
      setError(err);
      callbacksRef.current.onError?.(err);
    });

    if (containerNodeRef.current) {
      client.mount(containerNodeRef.current);
    }

    return () => {
      client.destroy();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
    };
  }, []);

  const containerRef = useCallback((node: HTMLElement | null) => {
    containerNodeRef.current = node;
    const client = clientRef.current;
    if (!client) return;
    if (node) {
      client.mount(node);
    } else {
      client.unmount();
    }
  }, []);

  const navigate = useCallback((targetUrl: string) => clientRef.current?.navigate(targetUrl), []);
  const back = useCallback(() => clientRef.current?.back(), []);
  const forward = useCallback(() => clientRef.current?.forward(), []);
  const reload = useCallback(() => clientRef.current?.reload(), []);
  const resize = useCallback((w: number, h: number) => clientRef.current?.resize(w, h), []);
  const setForceDark = useCallback((enabled: boolean) => {
    setForceDarkState(Boolean(enabled));
    clientRef.current?.setForceDark(enabled);
  }, []);
  const setOptions = useCallback(
    (opts: Parameters<BibClient['setOptions']>[0]) => {
      if (typeof opts.forceDark === 'boolean') {
        setForceDarkState(opts.forceDark);
      }
      clientRef.current?.setOptions(opts);
    },
    []
  );
  const getDocument = useCallback(() => clientRef.current?.getDocument() ?? null, []);
  const respondToDialog = useCallback(
    (dialogId: string, accept: boolean, promptText?: string) =>
      clientRef.current?.respondToDialog(dialogId, accept, promptText),
    []
  );
  const respondToFileChooser = useCallback(
    (chooserId: string, files: BibUploadFile[], cancelled?: boolean) =>
      clientRef.current?.respondToFileChooser(chooserId, files, cancelled),
    []
  );
  const uploadFiles = useCallback(
    (chooserId: string, files: FileList | File[]) =>
      clientRef.current?.uploadFiles(chooserId, files) ?? Promise.resolve(),
    []
  );
  const writeClipboard = useCallback(
    (text: string) => clientRef.current?.writeClipboard(text),
    []
  );
  const exportContext = useCallback(
    (timeoutMs?: number) => clientRef.current?.exportContext(timeoutMs) ?? Promise.resolve(null),
    []
  );
  const importContext = useCallback(
    (context: PortableUserContext, opts?: BibImportContextOptions) =>
      clientRef.current?.importContext(context, opts) ?? Promise.resolve(false),
    []
  );
  const connect = useCallback((sid?: string) => clientRef.current?.connect(sid), []);
  const disconnect = useCallback(
    (opts?: { keepSessionAlive?: boolean; autoReconnect?: boolean }) => clientRef.current?.disconnect(opts),
    []
  );
  const destroy = useCallback(() => clientRef.current?.destroy(), []);
  const getClient = useCallback(() => clientRef.current, []);

  return {
    containerRef,
    status,
    sessionId,
    url,
    title,
    canGoBack,
    canGoForward,
    activeStreamMode,
    forceDark: forceDarkState,
    resumedCount,
    stats,
    error,
    navigate,
    back,
    forward,
    reload,
    resize,
    setForceDark,
    setOptions,
    getDocument,
    respondToDialog,
    respondToFileChooser,
    uploadFiles,
    writeClipboard,
    exportContext,
    importContext,
    connect,
    disconnect,
    destroy,
    getClient,
  };
}
