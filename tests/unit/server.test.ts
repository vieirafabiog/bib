import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Duplex, Readable } from 'node:stream';
import type { BrowserContext, Download, Frame, Page } from 'playwright-core';
import { describe, expect, it } from 'vitest';
import { handleAssetRequest } from '../../src/server/assetProxy.js';
import type { BrowserPool } from '../../src/server/browserPool.js';
import { DownloadStore } from '../../src/server/downloadStore.js';
import { BibSessionManager, resolveServerConfig } from '../../src/server/sessionManager.js';
import { sendWsJson } from '../../src/server/wsFrame.js';
import {
  WS_OPCODE,
  computeAcceptKey,
  createBibServer,
  createUrlValidator,
  createWsFrameDecoder,
  encodeWsCloseFrame,
  encodeWsFrame,
  isPrivateIpAddress,
  rewriteCssUrls,
  validateUpgradeHeaders,
} from '../../src/server/index.js';

/** Helper that builds a masked client-to-server RFC 6455 frame (supports FIN=0/1 and RSV bits). */
function buildMaskedClientFrame(payload: Buffer, opcode: number, fin = true, rsvBits = 0): Buffer {
  const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = payload[i]! ^ mask[i & 3]!;
  }

  let header: Buffer;
  const firstByte = (fin ? 0x80 : 0x00) | (rsvBits & 0x70) | (opcode & 0x0f);
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[0] = firstByte;
    header[1] = 0x80 | payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = firstByte;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = firstByte;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }

  return Buffer.concat([header, mask, masked]);
}

function makeFakeReq(headers: http.IncomingHttpHeaders, url = '/__bib_ws__'): http.IncomingMessage {
  return { headers, url } as unknown as http.IncomingMessage;
}

class MemoryDuplex extends Duplex {
  readonly chunks: Buffer[] = [];
  override _read(): void {}
  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (err?: Error | null) => void): void {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }
  getOutput(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

describe('bib/server — RFC 6455 WebSocket framing', () => {
  it('computes the standard RFC 6455 Sec-WebSocket-Accept digest', () => {
    // Official test vector from RFC 6455 Section 1.3
    expect(computeAcceptKey('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  });

  it('encodes small, 16-bit, and 64-bit frames cleanly', () => {
    const small = encodeWsFrame(Buffer.from('hi'));
    expect(small[0]).toBe(0x81);
    expect(small[1]).toBe(2);

    const medium = encodeWsFrame(Buffer.alloc(300, 0x41));
    expect(medium[1]).toBe(126);
    expect(medium.readUInt16BE(2)).toBe(300);

    const large = encodeWsFrame(Buffer.alloc(70_000, 0x42));
    expect(large[1]).toBe(127);
    expect(Number(large.readBigUInt64BE(2))).toBe(70_000);
  });

  it('validates WebSocket upgrade headers strictly', () => {
    const valid = validateUpgradeHeaders(
      makeFakeReq({
        upgrade: 'websocket',
        connection: 'keep-alive, Upgrade',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      })
    );
    expect(valid).toEqual({ ok: true, key: 'dGhlIHNhbXBsZSBub25jZQ==' });

    const missingUpgrade = validateUpgradeHeaders(
      makeFakeReq({
        connection: 'Upgrade',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      })
    );
    expect(missingUpgrade.ok).toBe(false);
    if (!missingUpgrade.ok) expect(missingUpgrade.statusCode).toBe(400);

    const badVersion = validateUpgradeHeaders(
      makeFakeReq({
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '12',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
      })
    );
    expect(badVersion.ok).toBe(false);
    if (!badVersion.ok) expect(badVersion.statusCode).toBe(426);

    const missingKey = validateUpgradeHeaders(
      makeFakeReq({
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '13',
      })
    );
    expect(missingKey.ok).toBe(false);
    if (!missingKey.ok) expect(missingKey.statusCode).toBe(400);
  });

  it('encodes RFC 6455 close frames with status code and UTF-8 reason', () => {
    const frame = encodeWsCloseFrame(1011, 'Browser crashed');
    expect(frame[0]).toBe(0x88);
    expect(frame.readUInt16BE(2)).toBe(1011);
    expect(frame.subarray(4).toString('utf8')).toBe('Browser crashed');
  });

  it('decodes masked frames split across arbitrary TCP chunks and fragmented messages', () => {
    const received: string[] = [];
    const pings: string[] = [];
    let closed = false;

    const decode = createWsFrameDecoder({
      onText: (t) => received.push(t),
      onPing: (p) => pings.push(p.toString('utf8')),
      onClose: () => {
        closed = true;
      },
    });

    // Multi-frame fragmented JSON payload (FIN=0 TEXT + FIN=1 CONTINUATION)
    const f1 = buildMaskedClientFrame(Buffer.from('{"type":"import_'), WS_OPCODE.TEXT, false);
    const f2 = buildMaskedClientFrame(Buffer.from('context","ok":true}'), WS_OPCODE.CONTINUATION, true);
    const pingFrame = buildMaskedClientFrame(Buffer.from('hb'), WS_OPCODE.PING, true);
    const closeFrame = buildMaskedClientFrame(Buffer.alloc(0), WS_OPCODE.CLOSE, true);

    const combined = Buffer.concat([f1, pingFrame, f2, closeFrame]);
    // Feed 3 bytes at a time to stress chunk boundary reassembly
    for (let i = 0; i < combined.length; i += 3) {
      decode(combined.subarray(i, i + 3));
    }

    expect(received).toEqual(['{"type":"import_context","ok":true}']);
    expect(pings).toEqual(['hb']);
    expect(closed).toBe(true);
  });

  it('rejects unmasked frames when requireMask is true', () => {
    const errors: string[] = [];
    let closed = false;
    const decode = createWsFrameDecoder(
      {
        onText: () => {},
        onPing: () => {},
        onClose: () => {
          closed = true;
        },
        onProtocolError: (reason) => errors.push(reason),
      },
      1024,
      { requireMask: true }
    );

    decode(encodeWsFrame(Buffer.from('unmasked'), WS_OPCODE.TEXT));
    expect(closed).toBe(true);
    expect(errors[0]).toMatch(/masked/i);
  });

  it('rejects non-zero RSV bits, fragmented control frames, oversized control frames, and unexpected continuation', () => {
    const run = (buf: Buffer) => {
      const errors: string[] = [];
      let closed = false;
      const decode = createWsFrameDecoder({
        onText: () => {},
        onPing: () => {},
        onClose: () => {
          closed = true;
        },
        onProtocolError: (reason) => errors.push(reason),
      });
      decode(buf);
      return { closed, errors };
    };

    const rsv = run(buildMaskedClientFrame(Buffer.from('hi'), WS_OPCODE.TEXT, true, 0x40));
    expect(rsv.closed).toBe(true);
    expect(rsv.errors[0]).toMatch(/reserved/i);

    const fragCtrl = run(buildMaskedClientFrame(Buffer.from('hb'), WS_OPCODE.PING, false));
    expect(fragCtrl.closed).toBe(true);
    expect(fragCtrl.errors[0]).toMatch(/fragmented/i);

    const bigCtrl = run(buildMaskedClientFrame(Buffer.alloc(126, 0x41), WS_OPCODE.PING, true));
    expect(bigCtrl.closed).toBe(true);
    expect(bigCtrl.errors[0]).toMatch(/125/);

    const strayCont = run(buildMaskedClientFrame(Buffer.from('oops'), WS_OPCODE.CONTINUATION, true));
    expect(strayCont.closed).toBe(true);
    expect(strayCont.errors[0]).toMatch(/continuation/i);
  });

  it('decodes single and fragmented BINARY frames via onBinary', () => {
    const binaries: Buffer[] = [];
    const decode = createWsFrameDecoder({
      onText: () => {},
      onBinary: (buf) => binaries.push(buf),
      onPing: () => {},
      onClose: () => {},
    });

    const single = buildMaskedClientFrame(Buffer.from([1, 2, 3]), WS_OPCODE.BINARY, true);
    const b1 = buildMaskedClientFrame(Buffer.from([4, 5]), WS_OPCODE.BINARY, false);
    const b2 = buildMaskedClientFrame(Buffer.from([6, 7]), WS_OPCODE.CONTINUATION, true);
    decode(Buffer.concat([single, b1, b2]));

    expect(binaries).toEqual([Buffer.from([1, 2, 3]), Buffer.from([4, 5, 6, 7])]);
  });

  it('applies backpressure when sendWsJson is called with droppable: true', () => {
    const written: Buffer[] = [];
    const fakeSocket = {
      destroyed: false,
      writableEnded: false,
      writableLength: 5000,
      write: (buf: Buffer) => {
        written.push(buf);
        return true;
      },
    } as unknown as Duplex;

    const dropped = sendWsJson(fakeSocket, { type: 'canvas_frame' }, { maxBufferedBytes: 1024, droppable: true });
    expect(dropped).toBe(false);
    expect(written).toHaveLength(0);

    const sentCritical = sendWsJson(fakeSocket, { type: 'ready' }, { maxBufferedBytes: 1024, droppable: false });
    expect(sentCritical).toBe(true);
    expect(written).toHaveLength(1);
  });

  it('rejects oversized frames exceeding maxPayloadBytes', () => {
    const errors: string[] = [];
    let closed = false;
    const decode = createWsFrameDecoder(
      {
        onText: () => {},
        onPing: () => {},
        onClose: () => {
          closed = true;
        },
        onProtocolError: (reason) => errors.push(reason),
      },
      64
    );

    decode(buildMaskedClientFrame(Buffer.alloc(200, 0x61), WS_OPCODE.TEXT, true));
    expect(closed).toBe(true);
    expect(errors[0]).toMatch(/exceeds limit/);
  });
});

describe('bib/server — SSRF protection', () => {
  it('classifies private, loopback, metadata, mapped IPv6, and public IP addresses accurately', () => {
    // IPv4 private / loopback / metadata / reserved
    expect(isPrivateIpAddress('10.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('172.16.0.1')).toBe(true);
    expect(isPrivateIpAddress('192.168.1.1')).toBe(true);
    expect(isPrivateIpAddress('127.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('169.254.169.254')).toBe(true);
    expect(isPrivateIpAddress('0.0.0.0')).toBe(true);
    expect(isPrivateIpAddress('100.64.0.1')).toBe(true);
    // IPv4 public
    expect(isPrivateIpAddress('8.8.8.8')).toBe(false);
    expect(isPrivateIpAddress('93.184.216.34')).toBe(false);

    // IPv6 private / loopback / mapped
    expect(isPrivateIpAddress('::1')).toBe(true);
    expect(isPrivateIpAddress('fc00::1')).toBe(true);
    expect(isPrivateIpAddress('fd12:3456::1')).toBe(true);
    expect(isPrivateIpAddress('fe80::1')).toBe(true);
    expect(isPrivateIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('::ffff:7f00:1')).toBe(true);
    // IPv6 public
    expect(isPrivateIpAddress('2606:4700:4700::1111')).toBe(false);
  });

  it('enforces protocol, private-IP, localhost, allowedHosts, and blockedHosts policies', async () => {
    const validator = createUrlValidator({ resolveDns: false });
    expect(await validator('http://93.184.216.34/page', 's1')).toBe(true);
    expect(await validator('http://127.0.0.1/admin', 's1')).toBe(false);
    expect(await validator('http://169.254.169.254/latest/meta-data/', 's1')).toBe(false);
    expect(await validator('http://localhost:3000/', 's1')).toBe(false);
    expect(await validator('file:///etc/passwd', 's1')).toBe(false);

    const scoped = createUrlValidator({
      resolveDns: false,
      allowedHosts: ['example.com'],
      blockedHosts: ['admin.example.com'],
    });
    expect(await scoped('https://app.example.com/', 's1')).toBe(true);
    expect(await scoped('https://admin.example.com/', 's1')).toBe(false);
    expect(await scoped('https://other.org/', 's1')).toBe(false);
  });
});

describe('bib/server — CSS asset URL rewriting', () => {
  it('rewrites url() and @import to custom assetPath with session ID while preserving data and fragment URLs', () => {
    const css = `
      @import "tokens.css";
      @font-face { src: url('../fonts/sans.woff2'); }
      .svg { background: url("data:image/svg+xml,<svg/>"); clip-path: url(#clip); }
      .done { background: url('/api/asset?sid=s1&url=https%3A%2F%2Fcdn.example.com%2Fa.png'); }
    `;
    const out = rewriteCssUrls(css, 'https://app.example.com/static/css/main.css', '/api/asset', 'sid_9');
    expect(out).toContain('@import "/api/asset?sid=sid_9&url=https%3A%2F%2Fapp.example.com%2Fstatic%2Fcss%2Ftokens.css"');
    expect(out).toContain("url('/api/asset?sid=sid_9&url=https%3A%2F%2Fapp.example.com%2Fstatic%2Ffonts%2Fsans.woff2')");
    expect(out).toContain('url("data:image/svg+xml,<svg/>")');
    expect(out).toContain('url(#clip)');
    expect(out).toContain("url('/api/asset?sid=s1&url=https%3A%2F%2Fcdn.example.com%2Fa.png')");
  });

  it('ignores javascript:/vbscript:, rewrites @import url(...) and image-set(...), and appends tok', () => {
    const css = `
      @import url("grid.css");
      .bad1 { background: url("javascript:alert(1)"); }
      .bad2 { background: url('vbscript:msgbox(1)'); }
      .hero { background-image: image-set("a.png" 1x, "b.webp" 2x); }
    `;
    const out = rewriteCssUrls(css, 'https://app.example.com/css/app.css', '/__bib_asset__', 'sid_1', 'tok_abc');
    expect(out).toContain(
      '@import url("/__bib_asset__?sid=sid_1&tok=tok_abc&url=https%3A%2F%2Fapp.example.com%2Fcss%2Fgrid.css")'
    );
    expect(out).toContain('url("javascript:alert(1)")');
    expect(out).toContain("url('vbscript:msgbox(1)')");
    expect(out).toContain(
      '"/__bib_asset__?sid=sid_1&tok=tok_abc&url=https%3A%2F%2Fapp.example.com%2Fcss%2Fa.png" 1x'
    );
    expect(out).toContain(
      '"/__bib_asset__?sid=sid_1&tok=tok_abc&url=https%3A%2F%2Fapp.example.com%2Fcss%2Fb.webp" 2x'
    );
  });
});

describe('bib/server — assetProxy hardening', () => {
  it('blocks redirects to disallowed URLs, validates asset tokens, protects CORS with cookies, and forwards ETag/304', async () => {
    const upstream = http.createServer((req, res) => {
      if (req.url === '/redirect-blocked') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        res.end();
        return;
      }
      if (req.url === '/private') {
        if (req.headers['if-none-match'] === '"v1"') {
          res.statusCode = 304;
          res.setHeader('ETag', '"v1"');
          res.end();
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/plain');
        res.setHeader('ETag', '"v1"');
        res.end(`cookie=${req.headers['cookie'] ?? ''}`);
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
    const upstreamAddr = upstream.address();
    const upstreamPort = typeof upstreamAddr === 'object' && upstreamAddr ? upstreamAddr.port : 0;

    const liveSession = {
      context: {
        cookies: async () => [{ name: 'sid_cookie', value: 'secret123' }],
      } as unknown as BrowserContext,
      lastUrl: `http://127.0.0.1:${upstreamPort}/`,
      assetToken: 'valid-token-123',
      destroyed: false,
    };

    const proxyServer = http.createServer((req, res) => {
      void handleAssetRequest(req, res, {
        assetPath: '/__bib_asset__',
        userAgent: 'bib-test',
        validateUrl: (url) => !url.includes('169.254.169.254'),
        getSession: (sid) => (sid === 'live1' ? liveSession : undefined),
      });
    });

    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', () => resolve()));
    const proxyAddr = proxyServer.address();
    const proxyPort = typeof proxyAddr === 'object' && proxyAddr ? proxyAddr.port : 0;

    try {
      // 302 redirect to blocked metadata URL returns 403
      const redirRes = await fetch(
        `http://127.0.0.1:${proxyPort}/__bib_asset__?url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/redirect-blocked`)}`
      );
      expect(redirRes.status).toBe(403);

      // Missing token for live session returns 403
      const noTokRes = await fetch(
        `http://127.0.0.1:${proxyPort}/__bib_asset__?sid=live1&url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/private`)}`
      );
      expect(noTokRes.status).toBe(403);

      // Wrong token for live session returns 403
      const badTokRes = await fetch(
        `http://127.0.0.1:${proxyPort}/__bib_asset__?sid=live1&tok=wrong&url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/private`)}`
      );
      expect(badTokRes.status).toBe(403);

      // Valid token succeeds with cookies, no wildcard CORS, ETag, and nosniff
      const okRes = await fetch(
        `http://127.0.0.1:${proxyPort}/__bib_asset__?sid=live1&tok=valid-token-123&url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/private`)}`,
        { headers: { Origin: 'https://evil.example' } }
      );
      expect(okRes.status).toBe(200);
      expect(await okRes.text()).toBe('cookie=sid_cookie=secret123');
      expect(okRes.headers.get('access-control-allow-origin')).not.toBe('*');
      expect(okRes.headers.get('etag')).toBe('"v1"');
      expect(okRes.headers.get('x-content-type-options')).toBe('nosniff');

      // Conditional ETag / 304 forwarded
      const notModRes = await fetch(
        `http://127.0.0.1:${proxyPort}/__bib_asset__?sid=live1&tok=valid-token-123&url=${encodeURIComponent(`http://127.0.0.1:${upstreamPort}/private`)}`,
        { headers: { 'If-None-Match': '"v1"' } }
      );
      expect(notModRes.status).toBe(304);
      expect(notModRes.headers.get('etag')).toBe('"v1"');
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });
});

describe('bib/server — downloadStore', () => {
  it('serves registered downloads with attachment & nosniff, rejects wrong token with 403, and unknown id with 404', async () => {
    const store = new DownloadStore({ downloadPath: '/__bib_download__' });
    const fakeDownload = {
      suggestedFilename: () => 'report.csv',
      url: () => 'https://app.example.com/report.csv',
      createReadStream: async () => Readable.from(['col1,col2\n1,2\n']),
      path: async () => null,
      delete: async () => {},
    } as unknown as Download;

    const { downloadId, downloadUrl } = store.register('sess1', 'dl-secret-token', fakeDownload);
    const server = http.createServer((req, res) => {
      void store.handleRequest(req, res);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const okRes = await fetch(`http://127.0.0.1:${port}${downloadUrl}`);
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('content-disposition')).toContain('attachment');
      expect(okRes.headers.get('content-disposition')).toContain('report.csv');
      expect(okRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(await okRes.text()).toBe('col1,col2\n1,2\n');

      const badTokRes = await fetch(`http://127.0.0.1:${port}/__bib_download__?id=${downloadId}&tok=wrong`);
      expect(badTokRes.status).toBe(403);

      const unknownRes = await fetch(`http://127.0.0.1:${port}/__bib_download__?id=doesnotexist&tok=dl-secret-token`);
      expect(unknownRes.status).toBe(404);
    } finally {
      store.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('bib/server — createBibServer HTTP attachment & URL policy', () => {
  it('attaches cleanly ahead of existing HTTP listeners, exposes downloadPath, enforces validateUrl, and detaches cleanly', async () => {
    const bib = createBibServer({
      wsPath: '/custom-ws',
      assetPath: '/custom-asset',
      downloadPath: '/custom-download',
      validateUrl: (url) => !url.includes('169.254.169.254'),
    });

    expect(bib.downloadPath).toBe('/custom-download');

    const httpServer = http.createServer((_req, res) => {
      res.statusCode = 200;
      res.end('host-app-ok');
    });

    const detach = bib.attach(httpServer);

    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      // Unrelated route still reaches the host app
      const hostRes = await fetch(`http://127.0.0.1:${port}/hello`);
      expect(hostRes.status).toBe(200);
      expect(await hostRes.text()).toBe('host-app-ok');

      // Missing/invalid asset URL returns 400
      const badRes = await fetch(`http://127.0.0.1:${port}/custom-asset?url=javascript:alert(1)`);
      expect(badRes.status).toBe(400);

      // URL rejected by validateUrl returns 403
      const blockedRes = await fetch(
        `http://127.0.0.1:${port}/custom-asset?url=${encodeURIComponent('http://169.254.169.254/latest/meta-data/')}`
      );
      expect(blockedRes.status).toBe(403);

      // Unknown download id returns 404 through the attached server
      const dlRes = await fetch(`http://127.0.0.1:${port}/custom-download?id=missing&tok=abc`);
      expect(dlRes.status).toBe(404);

      expect(bib.getStats()).toEqual({
        activeSessions: 0,
        connectedSessions: 0,
        disconnectedGraceSessions: 0,
        browserConnected: false,
      });

      // After detach(), original host handler takes over /custom-asset again
      detach();
      const afterDetach = await fetch(`http://127.0.0.1:${port}/custom-asset`);
      expect(afterDetach.status).toBe(200);
      expect(await afterDetach.text()).toBe('host-app-ok');
    } finally {
      await bib.close();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  });

  it('rejects disallowed WebSocket Origin headers with 403', () => {
    const bib = createBibServer({
      wsPath: '/__bib_ws__',
      allowedOrigins: ['https://allowed.example.com'],
    });
    const socket = new MemoryDuplex();

    const claimed = bib.handleUpgrade(
      makeFakeReq({
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        origin: 'https://evil.example.com',
      }),
      socket
    );

    expect(claimed).toBe(true);
    expect(socket.getOutput().toString('utf8')).toContain('HTTP/1.1 403 Forbidden');
  });

  it('processes buffered head bytes passed to handleUpgrade', async () => {
    const fakeFrame = {
      url: () => 'about:blank',
      isDetached: () => false,
      evaluate: async () => null,
      childFrames: () => [] as Frame[],
    } as unknown as Frame;

    const fakePage = Object.assign(new EventEmitter(), {
      mainFrame: () => fakeFrame,
      frames: () => [fakeFrame],
      url: () => 'about:blank',
      isClosed: () => false,
      exposeFunction: async () => {},
      addInitScript: async () => {},
      evaluate: async () => null,
      setViewportSize: async () => {},
    }) as unknown as Page;

    const fakeContext = Object.assign(new EventEmitter(), {
      newPage: async () => fakePage,
      addInitScript: async () => {},
      route: async () => {},
      newCDPSession: async () => {
        throw new Error('no cdp in mock');
      },
      close: async () => {},
    }) as unknown as BrowserContext;

    const fakePool = {
      isConnected: () => true,
      acquire: async () => ({ newContext: async () => fakeContext }),
      close: async () => {},
    } as unknown as BrowserPool;

    const config = resolveServerConfig({ fallbackPollMs: 0, idleTimeoutMs: 0 });
    const manager = new BibSessionManager(fakePool, config);
    const socket = new MemoryDuplex();
    const head = buildMaskedClientFrame(Buffer.from('head-ping'), WS_OPCODE.PING, true);

    try {
      const claimed = manager.handleUpgrade(
        makeFakeReq({
          upgrade: 'websocket',
          connection: 'Upgrade',
          'sec-websocket-version': '13',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
        }),
        socket,
        head
      );
      expect(claimed).toBe(true);

      await new Promise((resolve) => setTimeout(resolve, 25));

      const out = socket.getOutput();
      expect(out.toString('utf8')).toContain('HTTP/1.1 101 Switching Protocols');
      // Expected unmasked PONG frame for "head-ping"
      expect(out.includes(encodeWsFrame(Buffer.from('head-ping'), WS_OPCODE.PONG))).toBe(true);
    } finally {
      await manager.close();
    }
  });
});
