// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  attachMirrorEventBridge,
  BibClient,
  findCanvasByFrameAndId,
  morphChildren,
  morphNode,
  paintCanvasFrame,
  reconcileHeadStyles,
  syncDocumentScroll,
} from '../../src/client/index.js';
import {
  BIB_PROTOCOL_VERSION,
  createEmptyContext,
  type SerializedStyleEntry,
  type ServerToClientMessage,
} from '../../src/protocol/index.js';

/** Minimal controllable WebSocket double for deterministic client lifecycle tests. */
class MockWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWebSocket[] = [];

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  sent: Array<Record<string, unknown>> = [];

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  open(): void {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  receive(msg: ServerToClientMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) } as MessageEvent);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    if (this.readyState === MockWebSocket.CLOSED) return;
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({} as CloseEvent);
  }
}

function createHtmlDoc(bodyHtml = ''): Document {
  const doc = document.implementation.createHTMLDocument('test');
  doc.body.innerHTML = bodyHtml;
  return doc;
}

describe('bib/client — Zero-flicker DOM morphing & head style reconciliation', () => {
  it('reconcileHeadStyles preserves exact DOM identity for unchanged stylesheets', () => {
    const doc = createHtmlDoc();
    const initial: SerializedStyleEntry[] = [
      { key: 'inline:0', kind: 'style', content: 'body { color: #fff; }' },
      { key: 'link:a', kind: 'link', content: '/__bib_asset__?url=https%3A%2F%2Fa.com%2Fa.css' },
    ];
    reconcileHeadStyles(doc.head, initial);

    const styleEl = doc.head.querySelector('style[data-bib-sk="inline:0"]');
    const linkEl = doc.head.querySelector('link[data-bib-sk="link:a"]');

    reconcileHeadStyles(doc.head, [
      { key: 'inline:0', kind: 'style', content: 'body { color: #0ea5e9; }' },
      initial[1]!,
      { key: 'adopted:0', kind: 'style', content: '.card { padding: 8px; }' },
    ]);

    expect(doc.head.querySelector('style[data-bib-sk="inline:0"]')).toBe(styleEl);
    expect(doc.head.querySelector('link[data-bib-sk="link:a"]')).toBe(linkEl);
    expect(styleEl?.textContent).toBe('body { color: #0ea5e9; }');
    expect(doc.head.querySelectorAll('[data-bib-sk]').length).toBe(3);

    reconcileHeadStyles(doc.head, [initial[1]!]);
    expect(doc.head.querySelectorAll('[data-bib-sk]').length).toBe(1);
    expect(doc.head.querySelector('link[data-bib-sk="link:a"]')).toBe(linkEl);
  });

  it('morphChildren keeps surviving keyed siblings intact on insert and delete', () => {
    const doc = createHtmlDoc(
      '<div data-bib-id="f0_1">A</div><img data-bib-id="f0_2" src="/logo.png" /><div data-bib-id="f0_3">C</div>'
    );
    const imgRef = doc.querySelector('[data-bib-id="f0_2"]');
    const cRef = doc.querySelector('[data-bib-id="f0_3"]');

    const tpl1 = doc.createElement('template');
    tpl1.innerHTML =
      '<div data-bib-id="f0_1">A</div><div data-bib-id="f0_9">Alert</div><img data-bib-id="f0_2" src="/logo.png" /><div data-bib-id="f0_3">C</div>';
    morphChildren(doc.body, tpl1.content, doc, null);
    expect(doc.querySelector('[data-bib-id="f0_2"]')).toBe(imgRef);
    expect(doc.querySelector('[data-bib-id="f0_3"]')).toBe(cRef);

    const tpl2 = doc.createElement('template');
    tpl2.innerHTML =
      '<div data-bib-id="f0_1">A</div><img data-bib-id="f0_2" src="/logo.png" /><div data-bib-id="f0_3">C2</div>';
    morphChildren(doc.body, tpl2.content, doc, null);
    expect(doc.querySelector('[data-bib-id="f0_2"]')).toBe(imgRef);
    expect(doc.querySelector('[data-bib-id="f0_3"]')).toBe(cRef);
    expect(cRef?.textContent).toBe('C2');
  });

  it('preserves focused input values and hydrates incremental Open Shadow DOM', () => {
    const doc = createHtmlDoc(
      '<input data-bib-id="f0_1" type="text" value="" /><div id="host" data-bib-id="f0_2"></div>'
    );
    const inputEl = doc.querySelector('[data-bib-id="f0_1"]') as HTMLInputElement;
    inputEl.value = 'typed-by-user';

    const tpl1 = doc.createElement('template');
    tpl1.innerHTML =
      '<input data-bib-id="f0_1" type="text" value="stale" /><div id="host" data-bib-id="f0_2"><template data-bib-shadow="open"><button data-bib-id="f0_3">0</button></template></div>';
    morphChildren(doc.body, tpl1.content, doc, inputEl);

    expect(inputEl.value).toBe('typed-by-user');
    const host = doc.getElementById('host')!;
    const shadowBtn = host.shadowRoot?.querySelector('[data-bib-id="f0_3"]');
    expect(shadowBtn?.textContent).toBe('0');

    const tpl2 = doc.createElement('template');
    tpl2.innerHTML =
      '<input data-bib-id="f0_1" type="text" value="stale" /><div id="host" data-bib-id="f0_2"><template data-bib-shadow="open"><button data-bib-id="f0_3">1</button></template></div>';
    morphChildren(doc.body, tpl2.content, doc, inputEl);
    expect(host.shadowRoot?.querySelector('[data-bib-id="f0_3"]')).toBe(shadowBtn);
    expect(shadowBtn?.textContent).toBe('1');
  });

  it('replaces keyed nodes cleanly when tag names change across page navigations', () => {
    const doc = createHtmlDoc(
      '<h1 data-bib-id="f0_5">Old</h1><div data-bib-id="f0_6">Div</div><button data-bib-id="f0_7">Btn</button>'
    );
    const tpl = doc.createElement('template');
    tpl.innerHTML =
      '<h1 data-bib-id="f0_5">New</h1><a id="link" data-bib-id="f0_6" href="#">Link</a><form id="frm" data-bib-id="f0_7"><button>Go</button></form>';
    morphChildren(doc.body, tpl.content, doc, null);

    expect(doc.querySelector('h1')?.textContent).toBe('New');
    expect(doc.getElementById('link')?.tagName).toBe('A');
    expect(doc.getElementById('frm')?.tagName).toBe('FORM');
    expect(doc.body.children.length).toBe(3);
  });

  it('paints live canvas_frame updates directly onto matching canvas elements', () => {
    const doc = createHtmlDoc('<canvas data-bib-id="f0_9" width="640" height="400"></canvas>');
    const ok = paintCanvasFrame(doc, 'f0', 'f0_9', 'data:image/webp;base64,AAAA', 640, 400);
    expect(ok).toBe(true);
    const cv = doc.querySelector('canvas[data-bib-id="f0_9"]');
    expect(cv?.getAttribute('data-bib-canvas-img')).toBe('data:image/webp;base64,AAAA');
    expect(paintCanvasFrame(doc, 'f0', 'f0_missing', 'data:image/webp;base64,BBBB')).toBe(false);
  });
});

describe('bib/client — Headless BibClient lifecycle, reconnect & context export/import', () => {
  it('mounts a bare iframe, navigates, exports/imports context, and resumes cleanly on WS drop', async () => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];

    const container = document.createElement('div');
    document.body.appendChild(container);

    const loads: Array<{ url: string; title: string }> = [];
    const statuses: string[] = [];
    const popups: Array<{ url: string; policy: string; adopted: boolean }> = [];

    const client = new BibClient({
      endpoint: 'ws://localhost:3000/__bib_ws__',
      initialUrl: 'https://example.com/',
      popupPolicy: 'same-page',
      reconnectBaseDelayMs: 200,
      heartbeatIntervalMs: 0,
      WebSocket: MockWebSocket as unknown as typeof WebSocket,
    });

    client.on('status', (e) => statuses.push(e.status));
    client.on('load', (e) => loads.push({ url: e.url, title: e.title }));
    client.on('popup', (e) => popups.push(e));

    client.mount(container);

    // Zero chrome: the container holds ONLY the bare mirror <iframe>
    expect(container.children.length).toBe(1);
    expect(container.firstElementChild?.tagName).toBe('IFRAME');
    const iframeWin = (container.firstElementChild as HTMLIFrameElement).contentWindow;
    if (iframeWin) iframeWin.scrollTo = () => {};

    const ws1 = MockWebSocket.instances[0]!;
    expect(ws1.url).toBe('ws://localhost:3000/__bib_ws__');
    ws1.open();
    ws1.receive({
      type: 'ready',
      protocolVersion: BIB_PROTOCOL_VERSION,
      sessionId: 'bib_sess_1',
      resumed: false,
      canGoBack: false,
      canGoForward: false,
      blockServerMedia: true,
      popupPolicy: 'same-page',
    });

    expect(client.status).toBe('ready');
    expect(client.sessionId).toBe('bib_sess_1');
    expect(ws1.sent).toContainEqual({ type: 'navigate', url: 'https://example.com/' });

    // Popup event notification & dynamic policy switching
    ws1.receive({
      type: 'popup',
      url: 'https://app.example.com/after-login',
      policy: 'same-page',
      adopted: true,
    });
    expect(popups).toEqual([
      { url: 'https://app.example.com/after-login', policy: 'same-page', adopted: true },
    ]);
    client.setOptions({ popupPolicy: 'notify-only' });
    expect(ws1.sent).toContainEqual({ type: 'set_options', popupPolicy: 'notify-only' });

    // Stream offload mode transitions: native-iframe mounts direct iframe, dom tears it down
    ws1.receive({
      type: 'stream_mode',
      mode: 'native-iframe',
      url: 'https://vdi.example.com/desktop',
      reason: 'embeddable-direct',
    });
    expect(client.streamMode).toBe('native-iframe');
    expect(container.querySelector('iframe[data-bib-offload="native-iframe"]')?.getAttribute('src')).toBe(
      'https://vdi.example.com/desktop'
    );

    ws1.receive({ type: 'stream_mode', mode: 'dom', reason: 'no-active-canvas' });
    expect(client.streamMode).toBe('dom');
    expect(container.querySelector('iframe[data-bib-offload="native-iframe"]')).toBeNull();

    // When WebRTC is unavailable (jsdom), rtc_offer triggers automatic stream_fallback
    ws1.receive({ type: 'rtc_offer', streamId: 'rtc_1', frameKey: 'f0', bibId: 'f0_9', sdp: 'v=0' });
    expect(ws1.sent).toContainEqual({
      type: 'stream_fallback',
      streamId: 'rtc_1',
      fromMode: 'server-webrtc',
      reason: 'webrtc-unavailable',
    });

    // Per-viewport forceDark injects client-side style without touching WS, and colorScheme forwards to server
    const sentCountBeforeForceDark = ws1.sent.length;
    client.setForceDark(true);
    expect(client.forceDark).toBe(true);
    expect(ws1.sent.length).toBe(sentCountBeforeForceDark);
    expect(client.getDocument()?.head.querySelector('style[data-bib-force-dark="1"]')).not.toBeNull();

    client.setOptions({ colorScheme: 'dark', forceDark: false });
    expect(client.forceDark).toBe(false);
    expect(client.getDocument()?.head.querySelector('style[data-bib-force-dark="1"]')).toBeNull();
    expect(ws1.sent).toContainEqual({ type: 'set_options', colorScheme: 'dark' });

    ws1.receive({
      type: 'snapshot',
      isNavigation: true,
      url: 'https://example.com/',
      title: 'Example',
      canGoBack: true,
      canGoForward: false,
      htmlClass: '',
      htmlStyle: '',
      bodyClass: '',
      bodyStyle: '',
      styles: [{ key: 'inline:0', kind: 'style', content: 'body{margin:0}' }],
      bodyHtml: '<h1 data-bib-id="f0_1">Hello</h1>',
      frameKey: 'f0',
      nodeCount: 1,
      bytes: 42,
      serializeMs: 5,
      mediaBlockedCount: 2,
    });

    expect(loads).toEqual([{ url: 'https://example.com/', title: 'Example' }]);
    expect(client.canGoBack).toBe(true);
    expect(client.stats.updates).toBe(1);

    // Verify data-darkreader-* attributes survive subsequent DOM snapshots without thrashing
    const heading = client.getDocument()?.querySelector('h1[data-bib-id="f0_1"]');
    heading?.setAttribute('data-darkreader-inline-color', '');
    ws1.receive({
      type: 'snapshot',
      isNavigation: false,
      url: 'https://example.com/',
      title: 'Example',
      canGoBack: true,
      canGoForward: false,
      htmlClass: '',
      htmlStyle: '',
      bodyClass: '',
      bodyStyle: '',
      styles: [{ key: 'inline:0', kind: 'style', content: 'body{margin:0}' }],
      bodyHtml: '<h1 data-bib-id="f0_1">Hello Updated</h1>',
      frameKey: 'f0',
      nodeCount: 1,
      bytes: 48,
      serializeMs: 4,
      mediaBlockedCount: 2,
    });
    expect(heading?.textContent).toBe('Hello Updated');
    expect(heading?.hasAttribute('data-darkreader-inline-color')).toBe(true);

    // Export context round-trip
    const ctx = createEmptyContext('https://example.com/');
    const exportPromise = client.exportContext();
    const expMsg = ws1.sent.find((m) => m.type === 'export_context') as { requestId: string };
    expect(expMsg).toBeTruthy();
    ws1.receive({
      type: 'context_exported',
      requestId: expMsg.requestId,
      context: ctx,
      cookieCount: 0,
      originCount: 0,
    });
    expect(await exportPromise).toEqual(ctx);

    // Simulate sudden network drop -> automatic backoff reconnect with ?sid=bib_sess_1
    ws1.close();
    expect(client.status).toBe('reconnecting');

    vi.advanceTimersByTime(200);
    const ws2 = MockWebSocket.instances[1]!;
    expect(ws2.url).toBe('ws://localhost:3000/__bib_ws__?sid=bib_sess_1');
    ws2.open();
    ws2.receive({
      type: 'ready',
      protocolVersion: BIB_PROTOCOL_VERSION,
      sessionId: 'bib_sess_1',
      resumed: true,
      url: 'https://example.com/',
      canGoBack: true,
      canGoForward: false,
      blockServerMedia: true,
      popupPolicy: 'same-page',
    });

    expect(client.status).toBe('ready');
    expect(client.resumedCount).toBe(1);
    // Resumed session must NOT issue a fresh navigate that would reset in-memory JS state
    expect(ws2.sent.some((m) => m.type === 'navigate')).toBe(false);

    // Destroy cleans up DOM and notifies server
    client.destroy();
    expect(ws2.sent).toContainEqual({ type: 'destroy' });
    expect(container.children.length).toBe(0);
    expect(statuses).toContain('reconnecting');

    container.remove();
    vi.useRealTimers();
  });

  it('enforces script-less sandbox and CSP by default and allows opt-in via allowMirrorScripts', () => {
    MockWebSocket.instances = [];
    const c1 = document.createElement('div');
    const c2 = document.createElement('div');
    document.body.appendChild(c1);
    document.body.appendChild(c2);

    const safeClient = new BibClient({
      endpoint: 'ws://localhost:3000/__bib_ws__',
      autoReconnect: false,
      heartbeatIntervalMs: 0,
      WebSocket: MockWebSocket as unknown as typeof WebSocket,
    });
    safeClient.mount(c1);
    const safeIframe = c1.firstElementChild as HTMLIFrameElement;
    expect(safeIframe.getAttribute('sandbox')).toBe('allow-same-origin allow-forms');
    expect(safeIframe.getAttribute('sandbox')).not.toContain('allow-scripts');
    expect(safeIframe.srcdoc).toContain("script-src 'none'");

    const ws1 = MockWebSocket.instances[0]!;
    ws1.open();
    const sentBefore = ws1.sent.length;
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { __bib_dom_ev: true, frameKey: 'f0', payload: { type: 'click', bibId: 'f0_1' } },
      })
    );
    expect(ws1.sent.length).toBe(sentBefore);

    const scriptClient = new BibClient({
      endpoint: 'ws://localhost:3000/__bib_ws__',
      allowMirrorScripts: true,
      autoReconnect: false,
      heartbeatIntervalMs: 0,
      WebSocket: MockWebSocket as unknown as typeof WebSocket,
    });
    scriptClient.mount(c2);
    const scriptIframe = c2.firstElementChild as HTMLIFrameElement;
    expect(scriptIframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms');
    expect(scriptIframe.srcdoc).not.toContain('Content-Security-Policy');

    safeClient.destroy();
    scriptClient.destroy();
    c1.remove();
    c2.remove();
  });

  it('handles stylesUnchanged, dialog, file_chooser, scroll_sync, clipboard, downloadUrl, and clears timers on destroy', async () => {
    vi.useFakeTimers();
    MockWebSocket.instances = [];

    const container = document.createElement('div');
    document.body.appendChild(container);

    const client = new BibClient({
      endpoint: 'ws://localhost:3000/__bib_ws__',
      autoReconnect: false,
      heartbeatIntervalMs: 0,
      WebSocket: MockWebSocket as unknown as typeof WebSocket,
    });

    const dialogs: Array<{ dialogId: string; dialogType: string; message: string; defaultValue?: string }> = [];
    const choosers: Array<{ chooserId: string; multiple: boolean; accept?: string }> = [];
    const clipboards: string[] = [];
    const downloads: Array<{ filename: string; url: string; downloadId?: string; downloadUrl?: string }> = [];

    client.on('dialog', (d) => dialogs.push(d));
    client.on('file_chooser', (fc) => choosers.push(fc));
    client.on('clipboard', (cb) => clipboards.push(cb.text));
    client.on('download', (dl) => downloads.push(dl));

    client.mount(container);
    const ws = MockWebSocket.instances[0]!;
    ws.open();
    ws.receive({
      type: 'ready',
      protocolVersion: BIB_PROTOCOL_VERSION,
      sessionId: 'bib_feat_1',
      resumed: false,
      canGoBack: false,
      canGoForward: false,
      blockServerMedia: true,
      popupPolicy: 'same-page',
    });

    // stylesUnchanged keeps existing <style> nodes untouched
    ws.receive({
      type: 'snapshot',
      isNavigation: true,
      url: 'https://example.com/',
      title: 'T1',
      canGoBack: false,
      canGoForward: false,
      htmlClass: '',
      htmlStyle: '',
      bodyClass: '',
      bodyStyle: '',
      styles: [{ key: 's1', kind: 'style', content: 'body{color:red}' }],
      bodyHtml: '<div data-bib-id="f0_box">Scroll me</div>',
      frameKey: 'f0',
      nodeCount: 1,
      bytes: 10,
      serializeMs: 1,
      mediaBlockedCount: 0,
    });
    const styleRef = client.getDocument()?.head.querySelector('style[data-bib-sk="s1"]');
    expect(styleRef).not.toBeNull();

    ws.receive({
      type: 'snapshot',
      isNavigation: false,
      url: 'https://example.com/',
      title: 'T1',
      canGoBack: false,
      canGoForward: false,
      htmlClass: '',
      htmlStyle: '',
      bodyClass: '',
      bodyStyle: '',
      styles: [],
      stylesUnchanged: true,
      bodyHtml: '<div data-bib-id="f0_box">Scroll me 2</div>',
      frameKey: 'f0',
      nodeCount: 1,
      bytes: 12,
      serializeMs: 1,
      mediaBlockedCount: 0,
    });
    expect(client.getDocument()?.head.querySelector('style[data-bib-sk="s1"]')).toBe(styleRef);

    // dialog + respondToDialog
    ws.receive({
      type: 'dialog',
      dialogId: 'dlg_1',
      dialogType: 'prompt',
      message: 'Your name?',
      defaultValue: 'Alice',
    });
    expect(dialogs).toEqual([
      { dialogId: 'dlg_1', dialogType: 'prompt', message: 'Your name?', defaultValue: 'Alice' },
    ]);
    client.respondToDialog('dlg_1', true, 'Bob');
    expect(ws.sent).toContainEqual({
      type: 'dialog_response',
      dialogId: 'dlg_1',
      accept: true,
      promptText: 'Bob',
    });

    // file_chooser + respondToFileChooser
    ws.receive({
      type: 'file_chooser',
      chooserId: 'fc_1',
      multiple: true,
      accept: '.png,.jpg',
    });
    expect(choosers).toEqual([{ chooserId: 'fc_1', multiple: true, accept: '.png,.jpg' }]);
    client.respondToFileChooser(
      'fc_1',
      [{ name: 'a.txt', mimeType: 'text/plain', dataBase64: 'aGk=' }],
      false
    );
    expect(ws.sent).toContainEqual({
      type: 'file_chooser_response',
      chooserId: 'fc_1',
      files: [{ name: 'a.txt', mimeType: 'text/plain', dataBase64: 'aGk=' }],
      cancelled: false,
    });

    // scroll_sync updates target scrollable element
    const box = client.getDocument()?.querySelector('[data-bib-id="f0_box"]') as HTMLElement;
    ws.receive({
      type: 'scroll_sync',
      frameKey: 'f0',
      bibId: 'f0_box',
      scrollTop: 120,
      scrollLeft: 45,
    });
    expect(box.scrollTop).toBe(120);
    expect(box.scrollLeft).toBe(45);

    // clipboard + writeClipboard
    ws.receive({ type: 'clipboard', text: 'copied text' });
    expect(clipboards).toEqual(['copied text']);
    client.writeClipboard('paste me');
    expect(ws.sent).toContainEqual({ type: 'clipboard_write', text: 'paste me' });

    // downloadUrl forwarded
    ws.receive({
      type: 'download',
      filename: 'report.pdf',
      url: 'https://example.com/report.pdf',
      downloadId: 'dl_99',
      downloadUrl: '/__bib_download__?id=dl_99',
    });
    expect(downloads).toEqual([
      {
        filename: 'report.pdf',
        url: 'https://example.com/report.pdf',
        downloadId: 'dl_99',
        downloadUrl: '/__bib_download__?id=dl_99',
      },
    ]);

    // destroy() clears pending export/import timers cleanly and resolves promises
    const expPromise = client.exportContext(60_000);
    const impPromise = client.importContext(createEmptyContext('https://example.com/'), {
      timeoutMs: 60_000,
    });
    expect(vi.getTimerCount()).toBe(2);
    client.destroy();
    expect(vi.getTimerCount()).toBe(0);
    expect(await expPromise).toBeNull();
    expect(await impPromise).toBe(false);

    container.remove();
    vi.useRealTimers();
  });
});

describe('bib/client — domMorph hardening & canvas race prevention', () => {
  it('paintCanvasFrame ignores stale out-of-order image decode when a newer frame arrives', () => {
    const doc = createHtmlDoc('<canvas data-bib-id="f0_cv" width="100" height="100"></canvas>');
    const cv = doc.querySelector('canvas') as HTMLCanvasElement;
    const drawn: string[] = [];
    vi.spyOn(cv, 'getContext').mockReturnValue({
      drawImage: (img: unknown) => {
        drawn.push((img as { src: string }).src);
      },
    } as unknown as CanvasRenderingContext2D);

    const OriginalImage = globalThis.Image;
    const created: Array<{ src: string; onload: (() => void) | null }> = [];
    class FakeImage {
      src = '';
      onload: (() => void) | null = null;
      constructor() {
        created.push(this);
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image;
    try {
      expect(paintCanvasFrame(doc, 'f0', 'f0_cv', 'data:image/webp;base64,OLD', 100, 100)).toBe(true);
      expect(paintCanvasFrame(doc, 'f0', 'f0_cv', 'data:image/webp;base64,NEW', 200, 150)).toBe(true);

      // Newer frame finishes decoding first, stale frame finishes second
      created[1]!.onload?.();
      created[0]!.onload?.();

      expect(drawn).toEqual(['data:image/webp;base64,NEW']);
      expect(cv.width).toBe(200);
      expect(cv.height).toBe(150);
    } finally {
      globalThis.Image = OriginalImage;
    }
  });

  it('rejects unsafe bibId selectors in findCanvasByFrameAndId and syncDocumentScroll', () => {
    const doc = createHtmlDoc('<canvas data-bib-id="f0_1"></canvas><div data-bib-id="f0_box"></div>');
    expect(findCanvasByFrameAndId(doc, 'f0', 'f0_1"] , *')).toBeNull();
    expect(findCanvasByFrameAndId(doc, 'f0', 'f0_1')).not.toBeNull();

    const box = doc.querySelector('[data-bib-id="f0_box"]') as HTMLElement;
    syncDocumentScroll(doc, 'f0', 'f0_box"] , *', 50, 20);
    expect(box.scrollTop).toBe(0);
    expect(box.scrollLeft).toBe(0);
  });

  it('protects contenteditable="", contenteditable="plaintext-only", and focused child elements', () => {
    const doc = createHtmlDoc(
      '<div id="ce1" data-bib-id="f0_1" contenteditable="">user text 1</div>' +
        '<div id="ce2" data-bib-id="f0_2" contenteditable="plaintext-only">user text 2</div>' +
        '<div id="ce3" data-bib-id="f0_3" contenteditable="true"><span id="child">typing here</span></div>'
    );
    const ce1 = doc.getElementById('ce1')!;
    const ce2 = doc.getElementById('ce2')!;
    const child = doc.getElementById('child')!;
    const ce3 = doc.getElementById('ce3')!;

    const incoming1 = doc.createElement('div');
    incoming1.setAttribute('id', 'ce1');
    incoming1.setAttribute('data-bib-id', 'f0_1');
    incoming1.setAttribute('contenteditable', '');
    incoming1.textContent = 'stale server 1';
    morphNode(ce1, incoming1, doc, ce1);
    expect(ce1.textContent).toBe('user text 1');

    const incoming2 = doc.createElement('div');
    incoming2.setAttribute('id', 'ce2');
    incoming2.setAttribute('data-bib-id', 'f0_2');
    incoming2.setAttribute('contenteditable', 'plaintext-only');
    incoming2.textContent = 'stale server 2';
    morphNode(ce2, incoming2, doc, ce2);
    expect(ce2.textContent).toBe('user text 2');

    const incoming3 = doc.createElement('div');
    incoming3.setAttribute('id', 'ce3');
    incoming3.setAttribute('data-bib-id', 'f0_3');
    incoming3.setAttribute('contenteditable', 'true');
    incoming3.innerHTML = '<span>stale server 3</span>';
    morphNode(ce3, incoming3, doc, child);
    expect(ce3.textContent).toBe('typing here');
  });

  it('syncs <select multiple> options inside <optgroup> and skips value writes on file inputs', () => {
    const doc = createHtmlDoc(
      '<select id="ms" data-bib-id="f0_s" multiple>' +
        '<optgroup label="Group 1">' +
        '<option value="a" selected>A</option>' +
        '<option value="b">B</option>' +
        '</optgroup>' +
        '<optgroup label="Group 2">' +
        '<option value="c">C</option>' +
        '</optgroup>' +
        '</select>' +
        '<input id="fi" data-bib-id="f0_f" type="file" />'
    );

    const tpl = doc.createElement('template');
    tpl.innerHTML =
      '<select id="ms" data-bib-id="f0_s" multiple data-bib-selected=\'["b","c"]\'>' +
      '<optgroup label="Group 1">' +
      '<option value="a">A</option>' +
      '<option value="b">B</option>' +
      '</optgroup>' +
      '<optgroup label="Group 2">' +
      '<option value="c">C</option>' +
      '</optgroup>' +
      '</select>' +
      '<input id="fi" data-bib-id="f0_f" type="file" value="C:\\fakepath\\secret.txt" />';

    expect(() => morphChildren(doc.body, tpl.content, doc, null)).not.toThrow();

    const sel = doc.getElementById('ms') as HTMLSelectElement;
    expect(Array.from(sel.selectedOptions).map((o) => o.value)).toEqual(['b', 'c']);
    const fi = doc.getElementById('fi') as HTMLInputElement;
    expect(fi.value).toBe('');
  });
});

describe('bib/client — attachMirrorEventBridge hardening & features', () => {
  it('handles IME composition, separate scroll timers, re-hover on mouseout, file clicks, select multiple, keyboard rules, and custom frameKey', () => {
    vi.useFakeTimers();
    const doc = createHtmlDoc(
      '<input id="inp" data-bib-id="f1_inp" type="text" value="" />' +
        '<textarea id="ta" data-bib-id="f1_ta"></textarea>' +
        '<input id="fi" data-bib-id="f1_fi" type="file" />' +
        '<div id="hov" data-bib-id="f1_hov">Hover</div>' +
        '<div id="sc1" data-bib-id="f1_sc1"></div>' +
        '<select id="ms" data-bib-id="f1_ms" multiple>' +
        '<optgroup label="G"><option value="x" selected>X</option><option value="y" selected>Y</option><option value="z">Z</option></optgroup>' +
        '</select>'
    );

    const fakeWin = {
      scrollX: 10,
      scrollY: 25,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as Window;

    const sent: Array<Record<string, unknown>> = [];
    const handle = attachMirrorEventBridge(
      doc,
      fakeWin,
      (msg) => sent.push(msg as unknown as Record<string, unknown>),
      'f1'
    );

    // IME composition delays input until compositionend
    const inp = doc.getElementById('inp') as HTMLInputElement;
    inp.dispatchEvent(new Event('compositionstart', { bubbles: true }));
    inp.value = 'ni';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    vi.advanceTimersByTime(100);
    expect(sent.filter((m) => m.type === 'input')).toHaveLength(0);

    inp.value = '你';
    inp.dispatchEvent(new Event('compositionend', { bubbles: true }));
    vi.advanceTimersByTime(50);
    expect(sent).toContainEqual({ type: 'input', bibId: 'f1_inp', frameKey: 'f1', value: '你' });

    // Separate scroll timers (window + element) do not cancel each other
    const sc1 = doc.getElementById('sc1')!;
    sc1.scrollTop = 80;
    sc1.scrollLeft = 5;
    const winScrollListener = (fakeWin.addEventListener as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0] === 'scroll'
    )?.[1] as (() => void) | undefined;
    expect(winScrollListener).toBeTruthy();
    winScrollListener?.();
    sc1.dispatchEvent(new Event('scroll', { bubbles: false }));
    vi.advanceTimersByTime(150);
    expect(sent).toContainEqual({ type: 'scroll', bibId: null, frameKey: 'f1', scrollTop: 25, scrollLeft: 10 });
    expect(sent).toContainEqual({ type: 'scroll', bibId: 'f1_sc1', frameKey: 'f1', scrollTop: 80, scrollLeft: 5 });

    // mouseout allows re-hovering the same element
    const hov = doc.getElementById('hov')!;
    hov.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 1, clientY: 2 }));
    vi.advanceTimersByTime(150);
    hov.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: doc.body }));
    hov.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 3, clientY: 4 }));
    vi.advanceTimersByTime(150);
    expect(sent.filter((m) => m.type === 'hover' && m.bibId === 'f1_hov')).toHaveLength(2);

    // input[type="file"] calls preventDefault() and forwards click with custom frameKey
    const fi = doc.getElementById('fi')!;
    const fileClick = new MouseEvent('click', { bubbles: true, cancelable: true });
    fi.dispatchEvent(fileClick);
    expect(fileClick.defaultPrevented).toBe(true);
    expect(sent).toContainEqual({ type: 'click', bibId: 'f1_fi', frameKey: 'f1', x: 0, y: 0 });

    // <select multiple> forwards selected values[]
    const ms = doc.getElementById('ms')!;
    ms.dispatchEvent(new Event('change', { bubbles: true }));
    expect(sent).toContainEqual(
      expect.objectContaining({ type: 'change', bibId: 'f1_ms', frameKey: 'f1', values: ['x', 'y'] })
    );

    // Expanded keyboard forwarding, modifier rules, native Ctrl+c in input, Enter in textarea
    const bsEvent = new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', bubbles: true, cancelable: true });
    inp.dispatchEvent(bsEvent);
    expect(bsEvent.defaultPrevented).toBe(false);
    expect(sent).toContainEqual(
      expect.objectContaining({ type: 'keydown', bibId: 'f1_inp', frameKey: 'f1', key: 'Backspace', ctrlKey: false })
    );

    const copyEvent = new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', ctrlKey: true, bubbles: true, cancelable: true });
    inp.dispatchEvent(copyEvent);
    expect(copyEvent.defaultPrevented).toBe(false);
    expect(sent.some((m) => m.type === 'keydown' && m.key === 'c' && m.ctrlKey === true)).toBe(false);

    const shortcutEvent = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true });
    inp.dispatchEvent(shortcutEvent);
    expect(sent).toContainEqual(
      expect.objectContaining({ type: 'keydown', bibId: 'f1_inp', frameKey: 'f1', key: 'k', ctrlKey: true })
    );

    const pureMod = new KeyboardEvent('keydown', { key: 'Control', code: 'ControlLeft', ctrlKey: true, bubbles: true });
    inp.dispatchEvent(pureMod);
    expect(sent.some((m) => m.type === 'keydown' && m.key === 'Control')).toBe(false);

    const ta = doc.getElementById('ta')!;
    const taEnter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
    ta.dispatchEvent(taEnter);
    expect(taEnter.defaultPrevented).toBe(false);

    const inpEnter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
    inp.dispatchEvent(inpEnter);
    expect(inpEnter.defaultPrevented).toBe(true);

    handle.detach();
    expect(fakeWin.removeEventListener).toHaveBeenCalledWith('scroll', winScrollListener);
    vi.useRealTimers();
  });
});
