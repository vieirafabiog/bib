import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export const WS_OPCODE = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
} as const;

/**
 * Computes the `Sec-WebSocket-Accept` header defined in RFC 6455 Section 4.2.2.
 */
export function computeAcceptKey(secWebSocketKey: string): string {
  return crypto
    .createHash('sha1')
    .update(secWebSocketKey + WS_MAGIC_GUID)
    .digest('base64');
}

/**
 * Validates required RFC 6455 HTTP upgrade handshake headers.
 */
export function validateUpgradeHeaders(
  req: IncomingMessage
): { ok: true; key: string } | { ok: false; statusCode: number; reason: string } {
  const upgrade = typeof req.headers['upgrade'] === 'string' ? req.headers['upgrade'].trim().toLowerCase() : '';
  if (upgrade !== 'websocket') {
    return { ok: false, statusCode: 400, reason: 'Invalid Upgrade header' };
  }

  const connection = typeof req.headers['connection'] === 'string' ? req.headers['connection'] : '';
  const hasUpgradeToken = connection
    .split(',')
    .some((token) => token.trim().toLowerCase() === 'upgrade');
  if (!hasUpgradeToken) {
    return { ok: false, statusCode: 400, reason: 'Invalid Connection header' };
  }

  const version =
    typeof req.headers['sec-websocket-version'] === 'string'
      ? req.headers['sec-websocket-version'].trim()
      : '';
  if (version !== '13') {
    return { ok: false, statusCode: 426, reason: 'Unsupported Sec-WebSocket-Version' };
  }

  const key =
    typeof req.headers['sec-websocket-key'] === 'string'
      ? req.headers['sec-websocket-key'].trim()
      : '';
  if (!key) {
    return { ok: false, statusCode: 400, reason: 'Missing Sec-WebSocket-Key' };
  }

  return { ok: true, key };
}

/**
 * Encodes a single unmasked server-to-client WebSocket frame (FIN=1).
 *
 * Implementing RFC 6455 framing directly keeps `bib/server` free of native
 * WebSocket dependencies and guarantees predictable integration with any Node
 * `http.Server` upgrade listener.
 */
export function encodeWsFrame(payload: Buffer, opcode: number = WS_OPCODE.TEXT): Buffer {
  const len = payload.length;
  let header: Buffer;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

/**
 * Encodes an RFC 6455 Close control frame with status code and UTF-8 reason
 * truncated on a valid code-point boundary to fit within the 125-byte limit.
 */
export function encodeWsCloseFrame(code = 1000, reason = ''): Buffer {
  let reasonBuf = Buffer.from(reason, 'utf8');
  if (reasonBuf.length > 123) {
    let end = 123;
    while (end > 0 && (reasonBuf[end]! & 0xc0) === 0x80) {
      end--;
    }
    reasonBuf = reasonBuf.subarray(0, end);
  }
  const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  return encodeWsFrame(payload, WS_OPCODE.CLOSE);
}

/**
 * Sends a JSON-serialized text frame over a WebSocket duplex stream.
 * Returns `true` if queued to the socket, or `false` if closed, backpressured
 * (when `droppable` is set), or writing threw.
 */
export function sendWsJson(
  socket: Duplex | null,
  payload: unknown,
  options?: { maxBufferedBytes?: number; droppable?: boolean }
): boolean {
  if (!socket || socket.destroyed || socket.writableEnded) return false;
  if (options?.droppable && socket.writableLength > (options.maxBufferedBytes ?? 4 * 1024 * 1024)) {
    return false;
  }
  try {
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    socket.write(encodeWsFrame(buf, WS_OPCODE.TEXT));
    return true;
  } catch {
    return false;
  }
}

export interface WsDecoderCallbacks {
  onText: (text: string) => void;
  onBinary?: (payload: Buffer) => void;
  onPing: (payload: Buffer) => void;
  onClose: () => void;
  onProtocolError?: (reason: string) => void;
}

/**
 * Stateful streaming RFC 6455 frame decoder.
 *
 * Handles:
 *  - Arbitrary TCP chunk boundaries (partial headers or payloads)
 *  - Masked client-to-server frames (enforced by default)
 *  - Multi-frame text/binary fragmentation (`FIN=0` followed by `CONTINUATION` frames),
 *    which browsers use when sending large `import_context` JSON payloads
 *  - Strict RSV, control-frame, opcode, and maximum payload size validation
 */
export function createWsFrameDecoder(
  callbacks: WsDecoderCallbacks,
  maxPayloadBytes = 16 * 1024 * 1024,
  options?: { requireMask?: boolean }
): (chunk: Buffer) => void {
  const requireMask = options?.requireMask ?? true;
  let rxBuf: Buffer = Buffer.alloc(0);
  let fragActive = false;
  let fragOpcode: number | null = null;
  let fragBytes = 0;
  let fragChunks: Buffer[] = [];

  const fail = (reason: string): void => {
    rxBuf = Buffer.alloc(0);
    fragActive = false;
    fragOpcode = null;
    fragBytes = 0;
    fragChunks = [];
    callbacks.onProtocolError?.(reason);
    callbacks.onClose();
  };

  return (chunk: Buffer) => {
    rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);

    while (rxBuf.length >= 2) {
      const firstByte = rxBuf[0]!;
      const secondByte = rxBuf[1]!;

      if ((firstByte & 0x70) !== 0) {
        fail('Reserved WebSocket bits must be 0.');
        return;
      }

      const fin = (firstByte & 0x80) !== 0;
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (requireMask && !masked) {
        fail('Client WebSocket frames must be masked.');
        return;
      }

      if (opcode >= 0x8 && !fin) {
        fail('Control frames must not be fragmented.');
        return;
      }

      if (opcode >= 0x8 && payloadLen > 125) {
        fail('Control frame payload exceeds 125 bytes.');
        return;
      }

      if (payloadLen === 126) {
        if (rxBuf.length < 4) return;
        payloadLen = rxBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (rxBuf.length < 10) return;
        const bigLen = rxBuf.readBigUInt64BE(2);
        if (bigLen > BigInt(maxPayloadBytes)) {
          fail(`Frame payload exceeds limit of ${maxPayloadBytes} bytes.`);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > maxPayloadBytes) {
        fail(`Frame payload exceeds limit of ${maxPayloadBytes} bytes.`);
        return;
      }

      const maskBytes = masked ? 4 : 0;
      const totalLen = offset + maskBytes + payloadLen;
      if (rxBuf.length < totalLen) return;

      let payload = rxBuf.subarray(offset + maskBytes, totalLen);
      if (masked) {
        const mask = rxBuf.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i]! ^ mask[i & 3]!;
        }
        payload = unmasked;
      } else {
        // Copy out of the shared rxBuf slice so subsequent allocations stay independent
        payload = Buffer.from(payload);
      }

      rxBuf = rxBuf.subarray(totalLen);
      if (rxBuf.length === 0) {
        rxBuf = Buffer.alloc(0);
      } else if (rxBuf.buffer.byteLength > 65536 && rxBuf.length < rxBuf.buffer.byteLength / 4) {
        rxBuf = Buffer.from(rxBuf);
      }

      if (opcode === WS_OPCODE.CLOSE) {
        callbacks.onClose();
        return;
      }

      if (opcode === WS_OPCODE.PING) {
        callbacks.onPing(payload);
        continue;
      }

      if (opcode === WS_OPCODE.PONG) {
        continue;
      }

      if (opcode === WS_OPCODE.TEXT || opcode === WS_OPCODE.BINARY) {
        if (fragActive) {
          fail('Unexpected data frame during fragmented message.');
          return;
        }
        fragActive = true;
        fragOpcode = opcode;
        fragBytes = payload.length;
        fragChunks = [payload];
      } else if (opcode === WS_OPCODE.CONTINUATION) {
        if (!fragActive) {
          fail('Unexpected continuation frame.');
          return;
        }
        fragBytes += payload.length;
        if (fragBytes > maxPayloadBytes) {
          fail(`Fragmented message exceeds limit of ${maxPayloadBytes} bytes.`);
          return;
        }
        fragChunks.push(payload);
      } else {
        fail('Unsupported WebSocket opcode.');
        return;
      }

      if (fin && fragActive) {
        const full = fragChunks.length === 1 ? fragChunks[0]! : Buffer.concat(fragChunks);
        const completedOpcode = fragOpcode;
        fragActive = false;
        fragOpcode = null;
        fragBytes = 0;
        fragChunks = [];
        if (completedOpcode === WS_OPCODE.BINARY) {
          callbacks.onBinary?.(full);
        } else {
          callbacks.onText(full.toString('utf8'));
        }
      }
    }
  };
}

