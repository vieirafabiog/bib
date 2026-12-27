import http from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  WS_OPCODE,
  computeAcceptKey,
  createBibServer,
  createWsFrameDecoder,
  encodeWsFrame,
  rewriteCssUrls,
} from '../../src/server/index.js';

/** Helper that builds a masked client-to-server RFC 6455 frame (supports FIN=0/1). */
function buildMaskedClientFrame(payload: Buffer, opcode: number, fin = true): Buffer {
  const mask = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = payload[i]! ^ mask[i & 3]!;
  }

  let header: Buffer;
  const firstByte = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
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
});

describe('bib/server — createBibServer HTTP attachment & URL policy', () => {
  it('attaches cleanly ahead of existing HTTP listeners, enforces validateUrl, and detaches cleanly', async () => {
    const bib = createBibServer({
      wsPath: '/custom-ws',
      assetPath: '/custom-asset',
      validateUrl: (url) => !url.includes('169.254.169.254'),
    });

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
});
