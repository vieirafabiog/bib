import { describe, expect, it } from 'vitest';
import {
  BIB_PROTOCOL_VERSION,
  createEmptyContext,
  isClientMessage,
  isServerMessage,
  isValidPortableContext,
  parseContext,
  serializeContext,
  summarizeContext,
  type PortableUserContext,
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
});
