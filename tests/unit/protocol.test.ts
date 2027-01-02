import { describe, expect, it } from 'vitest';
import {
  BIB_PROTOCOL_VERSION,
  createEmptyContext,
  isClientMessage,
  isSafeBibId,
  isSafeFrameKey,
  isServerMessage,
  isValidPortableContext,
  parseContext,
  serializeContext,
  summarizeContext,
  type ClientToServerMessage,
  type PortableUserContext,
  type ServerToClientMessage,
} from '../../src/protocol/index.js';

describe('bib/protocol — PortableUserContext helpers', () => {
  const sampleContext: PortableUserContext = {
    version: 1,
    exportedAt: '2026-12-27T14:00:00.000Z',
    lastUrl: 'https://intranet.example.com/dashboard',
    storageState: {
      cookies: [
        {
          name: 'sid',
          value: 'secret-token',
          domain: 'intranet.example.com',
          path: '/',
          expires: 1893456000,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax',
        },
      ],
      origins: [
        {
          origin: 'https://intranet.example.com',
          localStorage: [{ name: 'theme', value: 'dark' }],
        },
      ],
    },
    sessionStorageByOrigin: {
      'https://intranet.example.com': { tabId: 'tab-42' },
    },
  };

  it('creates a valid empty context with optional lastUrl', () => {
    const empty = createEmptyContext('https://example.com/');
    expect(isValidPortableContext(empty)).toBe(true);
    expect(empty.version).toBe(1);
    expect(empty.lastUrl).toBe('https://example.com/');
    expect(empty.storageState.cookies).toEqual([]);
    expect(empty.storageState.origins).toEqual([]);
    expect(empty.sessionStorageByOrigin).toEqual({});
  });

  it('round-trips a valid context through serializeContext and parseContext', () => {
    const encoded = serializeContext(sampleContext);
    const decoded = parseContext(encoded);
    expect(decoded).toEqual(sampleContext);
  });

  it('summarizes counts without leaking cookie or storage values', () => {
    const summary = summarizeContext(sampleContext);
    expect(summary).toEqual({
      exportedAt: '2026-12-27T14:00:00.000Z',
      lastUrl: 'https://intranet.example.com/dashboard',
      cookieCount: 1,
      localStorageOriginCount: 1,
      sessionStorageOriginCount: 1,
    });
  });

  it('rejects invalid context shapes and malformed JSON', () => {
    expect(isValidPortableContext(null)).toBe(false);
    expect(isValidPortableContext({})).toBe(false);
    expect(isValidPortableContext({ ...sampleContext, version: 2 })).toBe(false);
    expect(
      isValidPortableContext({
        ...sampleContext,
        storageState: {
          ...sampleContext.storageState,
          cookies: [{ ...sampleContext.storageState.cookies[0], sameSite: 'Invalid' }],
        },
      })
    ).toBe(false);
    expect(
      isValidPortableContext({
        ...sampleContext,
        sessionStorageByOrigin: { 'https://example.com': { bad: 123 } },
      })
    ).toBe(false);

    expect(() => parseContext('{not json')).toThrow(/Failed to parse PortableUserContext JSON/);
    expect(() => parseContext(JSON.stringify({ version: 99 }))).toThrow(/Invalid PortableUserContext payload/);
    expect(() => serializeContext({ version: 2 } as unknown as PortableUserContext)).toThrow(
      /Cannot serialize invalid PortableUserContext/
    );
  });

  it('rejects invalid lastUrl values and non-http(s) origins', () => {
    expect(isValidPortableContext({ ...sampleContext, lastUrl: 'http://example.com/ok' })).toBe(true);
    expect(isValidPortableContext({ ...sampleContext, lastUrl: undefined })).toBe(true);
    expect(isValidPortableContext({ ...sampleContext, lastUrl: 'javascript:alert(1)' })).toBe(false);
    expect(isValidPortableContext({ ...sampleContext, lastUrl: 'data:text/html,hi' })).toBe(false);
    expect(isValidPortableContext({ ...sampleContext, lastUrl: 'not-a-url' })).toBe(false);
    expect(isValidPortableContext({ ...sampleContext, lastUrl: '' })).toBe(false);
    expect(
      isValidPortableContext({
        ...sampleContext,
        lastUrl: `https://example.com/${'a'.repeat(8192)}`,
      })
    ).toBe(false);

    expect(
      isValidPortableContext({
        ...sampleContext,
        storageState: {
          ...sampleContext.storageState,
          origins: [{ origin: 'file:///etc/passwd', localStorage: [] }],
        },
      })
    ).toBe(false);
    expect(
      isValidPortableContext({
        ...sampleContext,
        storageState: {
          ...sampleContext.storageState,
          origins: [{ origin: 'ftp://example.com', localStorage: [] }],
        },
      })
    ).toBe(false);
    expect(
      isValidPortableContext({
        ...sampleContext,
        storageState: {
          ...sampleContext.storageState,
          origins: [{ origin: `https://example.com/${'x'.repeat(8192)}`, localStorage: [] }],
        },
      })
    ).toBe(false);
    expect(
      isValidPortableContext({
        ...sampleContext,
        sessionStorageByOrigin: { 'javascript:alert(1)': { a: '1' } },
      })
    ).toBe(false);
  });

  it('rejects prototype pollution keys in sessionStorageByOrigin and entry maps', () => {
    const withProtoOrigin = JSON.parse(
      JSON.stringify({
        ...sampleContext,
        sessionStorageByOrigin: JSON.parse('{"__proto__":{"polluted":"yes"}}'),
      })
    );
    expect(isValidPortableContext(withProtoOrigin)).toBe(false);

    expect(
      isValidPortableContext({
        ...sampleContext,
        sessionStorageByOrigin: { constructor: { a: '1' } },
      })
    ).toBe(false);
    expect(
      isValidPortableContext({
        ...sampleContext,
        sessionStorageByOrigin: { prototype: { a: '1' } },
      })
    ).toBe(false);

    const withProtoEntry = JSON.parse(
      JSON.stringify({
        ...sampleContext,
        sessionStorageByOrigin: {
          'https://example.com': JSON.parse('{"__proto__":"bad"}'),
        },
      })
    );
    expect(isValidPortableContext(withProtoEntry)).toBe(false);

    expect(
      isValidPortableContext({
        ...sampleContext,
        sessionStorageByOrigin: {
          'https://example.com': { constructor: 'bad' },
        },
      })
    ).toBe(false);
    expect(
      isValidPortableContext({
        ...sampleContext,
        sessionStorageByOrigin: {
          'https://example.com': { prototype: 'bad' },
        },
      })
    ).toBe(false);
  });

  it('rejects contexts exceeding size bounds', () => {
    const baseCookie = sampleContext.storageState.cookies[0]!;
    expect(
      isValidPortableContext({
        ...sampleContext,
        storageState: {
          cookies: Array.from({ length: 2001 }, () => baseCookie),
          origins: [],
        },
      })
    ).toBe(false);

    expect(
      isValidPortableContext({
        ...sampleContext,
        storageState: {
          cookies: [],
          origins: Array.from({ length: 501 }, (_, i) => ({
            origin: `https://origin-${i}.example.com`,
            localStorage: [],
          })),
        },
      })
    ).toBe(false);

    expect(
      isValidPortableContext({
        ...sampleContext,
        storageState: {
          cookies: [],
          origins: [
            {
              origin: 'https://example.com',
              localStorage: Array.from({ length: 5001 }, (_, i) => ({ name: `k${i}`, value: 'v' })),
            },
          ],
        },
      })
    ).toBe(false);

    const tooManySessionOrigins: Record<string, Record<string, string>> = {};
    for (let i = 0; i < 501; i += 1) {
      tooManySessionOrigins[`https://s-${i}.example.com`] = {};
    }
    expect(
      isValidPortableContext({
        ...sampleContext,
        sessionStorageByOrigin: tooManySessionOrigins,
      })
    ).toBe(false);

    const tooManySessionEntries: Record<string, string> = {};
    for (let i = 0; i < 5001; i += 1) {
      tooManySessionEntries[`k${i}`] = 'v';
    }
    expect(
      isValidPortableContext({
        ...sampleContext,
        sessionStorageByOrigin: {
          'https://example.com': tooManySessionEntries,
        },
      })
    ).toBe(false);
  });
});

describe('bib/protocol — Safe identifier guards', () => {
  it('validates safe bibId and frameKey strings', () => {
    expect(isSafeBibId('f0_42')).toBe(true);
    expect(isSafeBibId('node-ABC_123')).toBe(true);
    expect(isSafeBibId('a'.repeat(64))).toBe(true);

    expect(isSafeBibId('')).toBe(false);
    expect(isSafeBibId('a'.repeat(65))).toBe(false);
    expect(isSafeBibId('f0_1"]')).toBe(false);
    expect(isSafeBibId('f0 1')).toBe(false);
    expect(isSafeBibId('f0.1')).toBe(false);
    expect(isSafeBibId(null)).toBe(false);
    expect(isSafeBibId(123)).toBe(false);

    expect(isSafeFrameKey('f0')).toBe(true);
    expect(isSafeFrameKey('frame_1-2')).toBe(true);
    expect(isSafeFrameKey('f0"] div')).toBe(false);
    expect(isSafeFrameKey('')).toBe(false);
    expect(isSafeFrameKey('k'.repeat(65))).toBe(false);
    expect(isSafeFrameKey(undefined)).toBe(false);
  });
});

describe('bib/protocol — Wire message guards', () => {
  it('recognizes valid server and client message envelopes', () => {
    expect(BIB_PROTOCOL_VERSION).toBe(1);
    expect(isServerMessage({ type: 'pong', ts: 123 })).toBe(true);
    expect(isServerMessage({ type: 'ready', sessionId: 's1' })).toBe(true);
    expect(isServerMessage({ type: 'popup', url: 'https://example.com', policy: 'same-page', adopted: true })).toBe(
      true
    );
    expect(
      isServerMessage({
        type: 'canvas_frame',
        frameKey: 'f0',
        bibId: 'f0_4',
        dataUrl: 'data:image/webp;base64,AAA',
        width: 800,
        height: 600,
      })
    ).toBe(true);
    expect(isServerMessage({ type: 'stream_mode', mode: 'native-iframe', url: 'https://vdi.example.com' })).toBe(true);
    expect(isServerMessage({ type: 'rtc_offer', streamId: 'r1', frameKey: 'f0', bibId: 'f0_4', sdp: 'v=0' })).toBe(
      true
    );
    expect(isServerMessage({ type: 'unknown_event' })).toBe(false);
    expect(isServerMessage(null)).toBe(false);

    expect(isClientMessage({ type: 'navigate', url: 'https://example.com' })).toBe(true);
    expect(
      isClientMessage({
        type: 'set_options',
        popupPolicy: 'notify-only',
        streamMode: 'auto',
        colorScheme: 'dark',
        canvasStreamFps: 15,
      })
    ).toBe(true);
    expect(isClientMessage({ type: 'rtc_answer', streamId: 'r1', sdp: 'v=0' })).toBe(true);
    expect(isClientMessage({ type: 'stream_fallback', fromMode: 'server-webrtc', reason: 'ice-timeout' })).toBe(true);
    expect(isClientMessage({ type: 'pointer', action: 'down', bibId: 'f0_4', relX: 0.5, relY: 0.5 })).toBe(true);
    expect(isClientMessage({ type: 'wheel', bibId: 'f0_4', deltaX: 0, deltaY: 120 })).toBe(true);
    expect(isClientMessage({ type: 'keyup', bibId: 'f0_4', key: 'a' })).toBe(true);
    expect(isClientMessage({ type: 'export_context' })).toBe(true);
    expect(isClientMessage({ type: 'pong' })).toBe(false);
    expect(isClientMessage('navigate')).toBe(false);
  });

  it('supports new server and client message variants', () => {
    const serverMessages: ServerToClientMessage[] = [
      {
        type: 'snapshot',
        isNavigation: false,
        url: 'https://example.com',
        title: 'Example',
        canGoBack: false,
        canGoForward: false,
        htmlClass: '',
        htmlStyle: '',
        bodyClass: '',
        bodyStyle: '',
        styles: [],
        stylesUnchanged: true,
        bodyHtml: '<div>ok</div>',
        frameKey: 'f0',
        nodeCount: 1,
        bytes: 13,
        serializeMs: 1,
        mediaBlockedCount: 0,
      },
      {
        type: 'download',
        filename: 'report.pdf',
        url: 'https://example.com/report.pdf',
        downloadId: 'dl-1',
        downloadUrl: '/bib/downloads/dl-1',
      },
      {
        type: 'dialog',
        dialogId: 'dlg-1',
        dialogType: 'prompt',
        message: 'Enter name',
        defaultValue: 'Alice',
      },
      {
        type: 'file_chooser',
        chooserId: 'fc-1',
        multiple: true,
        accept: '.png,.jpg',
      },
      {
        type: 'scroll_sync',
        frameKey: 'f0',
        bibId: 'f0_2',
        scrollTop: 120,
        scrollLeft: 0,
      },
      {
        type: 'clipboard',
        text: 'copied text',
      },
    ];
    for (const msg of serverMessages) {
      expect(isServerMessage(msg)).toBe(true);
    }

    const clientMessages: ClientToServerMessage[] = [
      {
        type: 'change',
        bibId: 'f0_7',
        frameKey: 'f0',
        values: ['opt-a', 'opt-b'],
        tag: 'SELECT',
      },
      {
        type: 'dialog_response',
        dialogId: 'dlg-1',
        accept: true,
        promptText: 'Bob',
      },
      {
        type: 'file_chooser_response',
        chooserId: 'fc-1',
        files: [{ name: 'doc.txt', mimeType: 'text/plain', dataBase64: 'aGVsbG8=' }],
        cancelled: false,
      },
      {
        type: 'clipboard_write',
        text: 'hello clipboard',
      },
    ];
    for (const msg of clientMessages) {
      expect(isClientMessage(msg)).toBe(true);
    }
  });

  it('strictly rejects malformed client messages', () => {
    // navigate
    expect(isClientMessage({ type: 'navigate', url: '' })).toBe(false);
    expect(isClientMessage({ type: 'navigate', url: 42 })).toBe(false);
    expect(isClientMessage({ type: 'navigate', url: `https://example.com/${'a'.repeat(8192)}` })).toBe(false);

    // resize
    expect(isClientMessage({ type: 'resize', width: Number.NaN, height: 600 })).toBe(false);
    expect(isClientMessage({ type: 'resize', width: 0, height: 600 })).toBe(false);
    expect(isClientMessage({ type: 'resize', width: 800, height: -10 })).toBe(false);
    expect(isClientMessage({ type: 'resize', width: Number.POSITIVE_INFINITY, height: 600 })).toBe(false);

    // input / click / change selector injection & bad shapes
    expect(isClientMessage({ type: 'input', bibId: 'f0_1"]', value: 'x' })).toBe(false);
    expect(isClientMessage({ type: 'input', bibId: 'f0_1', value: 123 })).toBe(false);
    expect(isClientMessage({ type: 'click', frameKey: 'f0"] *' })).toBe(false);
    expect(isClientMessage({ type: 'click', bibId: 'f0_1', x: Number.NaN })).toBe(false);
    expect(isClientMessage({ type: 'change', bibId: 'f0_1', values: ['ok', 42] })).toBe(false);

    // keydown / keyup
    expect(isClientMessage({ type: 'keydown', key: '' })).toBe(false);
    expect(isClientMessage({ type: 'keydown', key: 'x'.repeat(65) })).toBe(false);
    expect(isClientMessage({ type: 'keyup', key: 'a', ctrlKey: 'yes' })).toBe(false);

    // pointer / wheel / scroll
    expect(isClientMessage({ type: 'pointer', action: 'drag' })).toBe(false);
    expect(isClientMessage({ type: 'wheel', deltaX: 0, deltaY: Number.NaN })).toBe(false);
    expect(isClientMessage({ type: 'scroll', scrollTop: 0, scrollLeft: Number.POSITIVE_INFINITY })).toBe(false);

    // import_context: missing context rejected, present malformed context allowed for INVALID_CONTEXT reply
    expect(isClientMessage({ type: 'import_context' })).toBe(false);
    expect(isClientMessage({ type: 'import_context', context: { version: 99 } })).toBe(true);
    expect(isClientMessage({ type: 'export_context', requestId: 'r'.repeat(129) })).toBe(false);

    // set_options / rtc / stream_fallback / ping
    expect(isClientMessage({ type: 'set_options', popupPolicy: 'allow-all' })).toBe(false);
    expect(isClientMessage({ type: 'set_options', streamMode: 'magic' })).toBe(false);
    expect(isClientMessage({ type: 'set_options', colorScheme: 'neon' })).toBe(false);
    expect(isClientMessage({ type: 'rtc_answer', streamId: '', sdp: 'v=0' })).toBe(false);
    expect(isClientMessage({ type: 'rtc_ice', streamId: 's1', candidate: [] })).toBe(false);
    expect(isClientMessage({ type: 'stream_fallback', fromMode: 'unknown', reason: 'fail' })).toBe(false);
    expect(isClientMessage({ type: 'ping', ts: Number.NaN })).toBe(false);

    // dialog_response
    expect(isClientMessage({ type: 'dialog_response', dialogId: '', accept: true })).toBe(false);
    expect(isClientMessage({ type: 'dialog_response', dialogId: 'd1', accept: 'true' })).toBe(false);
    expect(isClientMessage({ type: 'dialog_response', dialogId: 'd1', accept: true, promptText: 123 })).toBe(false);

    // file_chooser_response
    const validFile = { name: 'a.txt', mimeType: 'text/plain', dataBase64: 'AA==' };
    expect(
      isClientMessage({
        type: 'file_chooser_response',
        chooserId: 'c1',
        files: Array.from({ length: 21 }, () => validFile),
      })
    ).toBe(false);
    expect(
      isClientMessage({
        type: 'file_chooser_response',
        chooserId: 'c1',
        files: [{ name: 'a.txt', mimeType: 123, dataBase64: 'AA==' }],
      })
    ).toBe(false);
    expect(
      isClientMessage({
        type: 'file_chooser_response',
        chooserId: 'c1',
        files: [null],
      })
    ).toBe(false);

    // clipboard_write
    expect(isClientMessage({ type: 'clipboard_write', text: 'a'.repeat(1_048_577) })).toBe(false);
    expect(isClientMessage({ type: 'clipboard_write', text: 999 })).toBe(false);

    // non-plain objects
    expect(isClientMessage(['navigate'])).toBe(false);
    expect(isClientMessage(null)).toBe(false);
  });
});
