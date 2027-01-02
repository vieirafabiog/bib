// @vitest-environment jsdom
import { act, createRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import {
  BIB_PROTOCOL_VERSION,
  type BibDialogEvent,
  type BibFileChooserEvent,
  type BibUploadFile,
  type ServerToClientMessage,
} from '../../src/protocol/index.js';
import { BibViewport, useBib, type BibViewportHandle } from '../../src/react/index.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

class MockWs {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: MockWs[] = [];

  readonly url: string;
  readyState = MockWs.CONNECTING;
  sent: Array<Record<string, unknown>> = [];

  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWs.instances.push(this);
  }

  open(): void {
    this.readyState = MockWs.OPEN;
    this.onopen?.(new Event('open'));
  }

  receive(msg: ServerToClientMessage): void {
    this.onmessage?.({ data: JSON.stringify(msg) } as MessageEvent);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }

  close(): void {
    this.readyState = MockWs.CLOSED;
    this.onclose?.({} as CloseEvent);
  }
}

describe('bib/react — Headless <BibViewport /> & useBib', () => {
  it('renders a zero-chrome viewport box, handles declarative url updates, imperative ref, and clean unmount', async () => {
    MockWs.instances = [];
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ref = createRef<BibViewportHandle>();
    const urlEvents: string[] = [];
    const titleEvents: string[] = [];
    const popupEvents: Array<{ url: string; policy: string; adopted: boolean }> = [];

    const root = createRoot(host);
    await act(async () => {
      root.render(
        <BibViewport
          ref={ref}
          endpoint="ws://localhost:3000/__bib_ws__"
          url="https://first.example.com/"
          popupPolicy="same-page"
          heartbeatIntervalMs={0}
          WebSocket={MockWs as unknown as typeof WebSocket}
          onUrlChange={(u) => urlEvents.push(u)}
          onTitleChange={(t) => titleEvents.push(t)}
          onPopup={(ev) => popupEvents.push(ev)}
        />
      );
    });

    // Zero chrome: wrapper div contains ONLY the bare mirror <iframe> and zero visible text
    expect(host.textContent).toBe('');
    expect(host.querySelectorAll('iframe').length).toBe(1);
    const iframeWin = host.querySelector('iframe')?.contentWindow;
    if (iframeWin) iframeWin.scrollTo = () => {};

    const ws = MockWs.instances[0]!;
    await act(async () => {
      ws.open();
      ws.receive({
        type: 'ready',
        protocolVersion: BIB_PROTOCOL_VERSION,
        sessionId: 'bib_react_1',
        resumed: false,
        canGoBack: false,
        canGoForward: false,
        blockServerMedia: true,
        popupPolicy: 'same-page',
      });
    });

    expect(ws.sent).toContainEqual({ type: 'navigate', url: 'https://first.example.com/' });

    // Declarative URL and popupPolicy prop updates sync cleanly
    await act(async () => {
      root.render(
        <BibViewport
          ref={ref}
          endpoint="ws://localhost:3000/__bib_ws__"
          url="https://second.example.com/"
          popupPolicy="notify-only"
          heartbeatIntervalMs={0}
          WebSocket={MockWs as unknown as typeof WebSocket}
          onUrlChange={(u) => urlEvents.push(u)}
          onTitleChange={(t) => titleEvents.push(t)}
          onPopup={(ev) => popupEvents.push(ev)}
        />
      );
    });

    expect(ws.sent).toContainEqual({ type: 'navigate', url: 'https://second.example.com/' });
    expect(ws.sent).toContainEqual({ type: 'set_options', popupPolicy: 'notify-only' });

    await act(async () => {
      ws.receive({
        type: 'popup',
        url: 'https://portal.example.com/sso',
        policy: 'notify-only',
        adopted: false,
      });
    });
    expect(popupEvents).toEqual([
      { url: 'https://portal.example.com/sso', policy: 'notify-only', adopted: false },
    ]);

    // Imperative ref controls
    await act(async () => {
      ref.current?.back();
      ref.current?.forward();
      ref.current?.reload();
    });
    expect(ws.sent).toContainEqual({ type: 'back' });
    expect(ws.sent).toContainEqual({ type: 'forward' });
    expect(ws.sent).toContainEqual({ type: 'reload' });

    await act(async () => {
      ws.receive({
        type: 'snapshot',
        isNavigation: true,
        url: 'https://second.example.com/',
        title: 'Second Page',
        canGoBack: true,
        canGoForward: false,
        htmlClass: '',
        htmlStyle: '',
        bodyClass: '',
        bodyStyle: '',
        styles: [],
        bodyHtml: '<main data-bib-id="f0_1">Second</main>',
        frameKey: 'f0',
        nodeCount: 1,
        bytes: 36,
        serializeMs: 3,
        mediaBlockedCount: 0,
      });
    });

    expect(urlEvents).toEqual(['https://second.example.com/']);
    expect(titleEvents).toEqual(['Second Page']);

    // Unmount tears down the server session cleanly
    await act(async () => {
      root.unmount();
    });
    expect(ws.sent).toContainEqual({ type: 'destroy' });
    host.remove();
  });

  it('exposes reactive browser state through useBib()', async () => {
    MockWs.instances = [];
    const host = document.createElement('div');
    document.body.appendChild(host);

    function Harness() {
      const bib = useBib({
        endpoint: 'ws://localhost:3000/__bib_ws__',
        initialUrl: 'https://hook.example.com/',
        heartbeatIntervalMs: 0,
        WebSocket: MockWs as unknown as typeof WebSocket,
      });
      return (
        <div>
          <span data-testid="state">{`${bib.status}|${bib.sessionId}|${bib.canGoBack}|${bib.title}`}</span>
          <div ref={bib.containerRef} />
        </div>
      );
    }

    const root = createRoot(host);
    await act(async () => {
      root.render(<Harness />);
    });

    const ws = MockWs.instances[0]!;
    const hookIframeWin = host.querySelector('iframe')?.contentWindow;
    if (hookIframeWin) hookIframeWin.scrollTo = () => {};
    await act(async () => {
      ws.open();
      ws.receive({
        type: 'ready',
        protocolVersion: BIB_PROTOCOL_VERSION,
        sessionId: 'bib_hook_1',
        resumed: false,
        canGoBack: false,
        canGoForward: false,
        blockServerMedia: true,
        popupPolicy: 'same-page',
      });
      ws.receive({
        type: 'snapshot',
        isNavigation: true,
        url: 'https://hook.example.com/',
        title: 'Hook Page',
        canGoBack: true,
        canGoForward: false,
        htmlClass: '',
        htmlStyle: '',
        bodyClass: '',
        bodyStyle: '',
        styles: [],
        bodyHtml: '<div data-bib-id="f0_1">OK</div>',
        frameKey: 'f0',
        nodeCount: 1,
        bytes: 28,
        serializeMs: 2,
        mediaBlockedCount: 0,
      });
    });

    expect(host.querySelector('[data-testid="state"]')?.textContent).toBe('ready|bib_hook_1|true|Hook Page');

    await act(async () => {
      root.unmount();
    });
    expect(ws.sent).toContainEqual({ type: 'destroy' });
    host.remove();
  });

  it('uses default /__bib_ws__ endpoint cleanly when optional props are omitted', async () => {
    MockWs.instances = [];
    const host = document.createElement('div');
    document.body.appendChild(host);

    const root = createRoot(host);
    await act(async () => {
      root.render(
        <BibViewport
          url="https://example.com/"
          WebSocket={MockWs as unknown as typeof WebSocket}
        />
      );
    });

    expect(MockWs.instances.length).toBe(1);
    expect(MockWs.instances[0]!.url).toContain('/__bib_ws__');

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('prevents duplicate navigate commands in controlled <BibViewport url={url} onUrlChange={setUrl} /> mode', async () => {
    MockWs.instances = [];
    const host = document.createElement('div');
    document.body.appendChild(host);

    const controls: { setUrl?: (next: string) => void } = {};
    function ControlledHarness() {
      const [url, setUrl] = useState('https://start.example.com/');
      controls.setUrl = setUrl;
      return (
        <BibViewport
          endpoint="ws://localhost:3000/__bib_ws__"
          url={url}
          onUrlChange={setUrl}
          heartbeatIntervalMs={0}
          WebSocket={MockWs as unknown as typeof WebSocket}
        />
      );
    }

    const root = createRoot(host);
    await act(async () => {
      root.render(<ControlledHarness />);
    });

    const iframeWin = host.querySelector('iframe')?.contentWindow;
    if (iframeWin) iframeWin.scrollTo = () => {};

    const ws = MockWs.instances[0]!;
    await act(async () => {
      ws.open();
      ws.receive({
        type: 'ready',
        protocolVersion: BIB_PROTOCOL_VERSION,
        sessionId: 'bib_ctrl_1',
        resumed: false,
        canGoBack: false,
        canGoForward: false,
        blockServerMedia: true,
        popupPolicy: 'same-page',
      });
    });

    const navMsgs = () => ws.sent.filter((m) => m.type === 'navigate');
    expect(navMsgs()).toEqual([{ type: 'navigate', url: 'https://start.example.com/' }]);

    // Remote server emits navigating + snapshot; parent feeds the same URL back via prop
    await act(async () => {
      ws.receive({
        type: 'navigating',
        url: 'https://redirected.example.com/',
      });
    });
    expect(navMsgs()).toEqual([{ type: 'navigate', url: 'https://start.example.com/' }]);

    await act(async () => {
      ws.receive({
        type: 'snapshot',
        isNavigation: true,
        url: 'https://redirected.example.com/',
        title: 'Redirected',
        canGoBack: true,
        canGoForward: false,
        htmlClass: '',
        htmlStyle: '',
        bodyClass: '',
        bodyStyle: '',
        styles: [],
        bodyHtml: '<main data-bib-id="f0_1">Redirected</main>',
        frameKey: 'f0',
        nodeCount: 1,
        bytes: 40,
        serializeMs: 2,
        mediaBlockedCount: 0,
      });
    });
    expect(navMsgs()).toEqual([{ type: 'navigate', url: 'https://start.example.com/' }]);

    // Remote snapshot with a new URL also syncs back without triggering navigate
    await act(async () => {
      ws.receive({
        type: 'snapshot',
        isNavigation: true,
        url: 'https://clicked.example.com/',
        title: 'Clicked',
        canGoBack: true,
        canGoForward: false,
        htmlClass: '',
        htmlStyle: '',
        bodyClass: '',
        bodyStyle: '',
        styles: [],
        bodyHtml: '<main data-bib-id="f0_1">Clicked</main>',
        frameKey: 'f0',
        nodeCount: 1,
        bytes: 37,
        serializeMs: 2,
        mediaBlockedCount: 0,
      });
    });
    expect(navMsgs()).toEqual([{ type: 'navigate', url: 'https://start.example.com/' }]);

    // Explicit parent change to a different URL MUST navigate
    await act(async () => {
      controls.setUrl?.('https://explicit.example.com/');
    });
    expect(navMsgs()).toEqual([
      { type: 'navigate', url: 'https://start.example.com/' },
      { type: 'navigate', url: 'https://explicit.example.com/' },
    ]);

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('forwards dialog, file chooser, and clipboard events and exposes imperative ref methods', async () => {
    MockWs.instances = [];
    const host = document.createElement('div');
    document.body.appendChild(host);

    const ref = createRef<BibViewportHandle>();
    const dialogs: BibDialogEvent[] = [];
    const choosers: BibFileChooserEvent[] = [];
    const clipboardEvents: Array<{ text: string }> = [];

    const root = createRoot(host);
    await act(async () => {
      root.render(
        <BibViewport
          ref={ref}
          endpoint="ws://localhost:3000/__bib_ws__"
          allowMirrorScripts={false}
          heartbeatIntervalMs={0}
          WebSocket={MockWs as unknown as typeof WebSocket}
          onDialog={(d) => dialogs.push(d)}
          onFileChooser={(fc) => choosers.push(fc)}
          onClipboard={(ev) => clipboardEvents.push(ev)}
        />
      );
    });

    const ws = MockWs.instances[0]!;
    await act(async () => {
      ws.open();
      ws.receive({
        type: 'ready',
        protocolVersion: BIB_PROTOCOL_VERSION,
        sessionId: 'bib_io_1',
        resumed: false,
        canGoBack: false,
        canGoForward: false,
        blockServerMedia: true,
        popupPolicy: 'same-page',
      });
    });

    // Dialog round-trip
    await act(async () => {
      ws.receive({
        type: 'dialog',
        dialogId: 'dlg_1',
        dialogType: 'prompt',
        message: 'Enter name',
        defaultValue: 'Alice',
      });
    });
    expect(dialogs).toEqual([
      { dialogId: 'dlg_1', dialogType: 'prompt', message: 'Enter name', defaultValue: 'Alice' },
    ]);

    await act(async () => {
      ref.current?.respondToDialog('dlg_1', true, 'Bob');
    });
    expect(ws.sent).toContainEqual({
      type: 'dialog_response',
      dialogId: 'dlg_1',
      accept: true,
      promptText: 'Bob',
    });

    // File chooser round-trip
    await act(async () => {
      ws.receive({
        type: 'file_chooser',
        chooserId: 'fc_1',
        multiple: true,
        accept: '.pdf,.png',
      });
    });
    expect(choosers).toEqual([
      { chooserId: 'fc_1', multiple: true, accept: '.pdf,.png' },
    ]);

    const uploadFiles: BibUploadFile[] = [
      { name: 'doc.txt', mimeType: 'text/plain', dataBase64: 'aGVsbG8=' },
    ];
    await act(async () => {
      ref.current?.respondToFileChooser('fc_1', uploadFiles, false);
    });
    const fcReply = ws.sent.find((m) => m.type === 'file_chooser_response');
    expect(fcReply).toMatchObject({
      type: 'file_chooser_response',
      chooserId: 'fc_1',
      files: uploadFiles,
      cancelled: false,
    });

    // Clipboard round-trip
    await act(async () => {
      ws.receive({
        type: 'clipboard',
        text: 'copied value',
      });
    });
    expect(clipboardEvents).toEqual([{ text: 'copied value' }]);

    await act(async () => {
      ref.current?.writeClipboard('hello clipboard');
    });
    expect(ws.sent).toContainEqual({
      type: 'clipboard_write',
      text: 'hello clipboard',
    });

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });
});
