import crypto from 'node:crypto';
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
 * Sends a JSON-serialized text frame over a WebSocket duplex stream.
 */
export function sendWsJson(socket: Duplex | null, payload: unknown): void {
  if (!socket || socket.destroyed) return;
  const buf = Buffer.from(JSON.stringify(payload), 'utf8');
  socket.write(encodeWsFrame(buf, WS_OPCODE.TEXT));
}

export interface WsDecoderCallbacks {
  onText: (text: string) => void;
  onPing: (payload: Buffer) => void;
  onClose: () => void;
  onProtocolError?: (reason: string) => void;
}

/**
 * Stateful streaming RFC 6455 frame decoder.
 *
 * Handles:
 *  - Arbitrary TCP chunk boundaries (partial headers or payloads)
 *  - Masked client-to-server frames
 *  - Multi-frame text fragmentation (`FIN=0` followed by `CONTINUATION` frames),
 *    which browsers use when sending large `import_context` JSON payloads
 *  - Maximum payload size enforcement to guard against memory exhaustion
 */
export function createWsFrameDecoder(
  callbacks: WsDecoderCallbacks,
  maxPayloadBytes = 16 * 1024 * 1024
): (chunk: Buffer) => void {
  let rxBuf: Buffer = Buffer.alloc(0);
  let fragActive = false;
  let fragBytes = 0;
  let fragChunks: Buffer[] = [];

  return (chunk: Buffer) => {
    rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);

    while (rxBuf.length >= 2) {
      const firstByte = rxBuf[0]!;
      const secondByte = rxBuf[1]!;
      const fin = (firstByte & 0x80) !== 0;
      const opcode = firstByte & 0x0f;
      const masked = (secondByte & 0x80) !== 0;
      let payloadLen = secondByte & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (rxBuf.length < 4) return;
        payloadLen = rxBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (rxBuf.length < 10) return;
        const bigLen = rxBuf.readBigUInt64BE(2);
        if (bigLen > BigInt(maxPayloadBytes)) {
          rxBuf = Buffer.alloc(0);
          callbacks.onProtocolError?.(`Frame payload exceeds limit of ${maxPayloadBytes} bytes.`);
          callbacks.onClose();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > maxPayloadBytes) {
        rxBuf = Buffer.alloc(0);
        callbacks.onProtocolError?.(`Frame payload exceeds limit of ${maxPayloadBytes} bytes.`);
        callbacks.onClose();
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

      if (opcode === WS_OPCODE.TEXT) {
        fragActive = true;
        fragBytes = payload.length;
        fragChunks = [payload];
      } else if (opcode === WS_OPCODE.CONTINUATION && fragActive) {
        fragBytes += payload.length;
        if (fragBytes > maxPayloadBytes) {
          fragActive = false;
          fragChunks = [];
          fragBytes = 0;
          callbacks.onProtocolError?.(`Fragmented message exceeds limit of ${maxPayloadBytes} bytes.`);
          callbacks.onClose();
          return;
        }
        fragChunks.push(payload);
      } else {
        continue;
      }

      if (fin && fragActive) {
        const full = fragChunks.length === 1 ? fragChunks[0]! : Buffer.concat(fragChunks);
        fragActive = false;
        fragBytes = 0;
        fragChunks = [];
        callbacks.onText(full.toString('utf8'));
      }
    }
  };
}
