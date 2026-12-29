// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  BibClient,
  morphChildren,
  paintCanvasFrame,
  reconcileHeadStyles,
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
});
