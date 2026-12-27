import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { handleAssetRequest } from './assetProxy.js';
import { BrowserPool } from './browserPool.js';
import { BibSessionManager, resolveServerConfig } from './sessionManager.js';
import type { BibServer, BibServerOptions, HttpServerLike } from './types.js';

export { BIB_PROTOCOL_VERSION } from '../protocol/index.js';
export { rewriteCssUrls } from './assetProxy.js';
export { computeAcceptKey, createWsFrameDecoder, encodeWsFrame, WS_OPCODE } from './wsFrame.js';
export type {
  BibServer,
  BibServerOptions,
  BibServerStats,
  BibSessionLifecycleEvent,
  HttpServerLike,
  UpgradeAuthResult,
} from './types.js';

/**
 * Creates a raw, headless `bib` server instance.
 *
 * By design, `createBibServer` includes no built-in authentication layer or
 * database driver. Attach it to any Node HTTP server (`server.attach(httpServer)`)
 * or wire `handleHttpRequest` and `handleUpgrade` into Express, Fastify, Koa,
 * or Vite, and plug in your own auth, URL policy, and context persistence via
 * the lifecycle hooks in `BibServerOptions`.
 *
 * @example
 * ```ts
 * import http from 'node:http';
 * import { createBibServer } from 'bib/server';
 *
 * const httpServer = http.createServer(app);
 * const bib = createBibServer();
 * bib.attach(httpServer);
 * httpServer.listen(3000);
 * ```
 */
export function createBibServer(options: BibServerOptions = {}): BibServer {
  const config = resolveServerConfig(options);
  const pool = new BrowserPool({
    executablePath: options.executablePath,
    headless: options.headless,
    launchArgs: options.launchArgs,
  });
  const manager = new BibSessionManager(pool, config);

  const handleHttpRequest = (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    return handleAssetRequest(req, res, {
      assetPath: config.assetPath,
      userAgent: config.userAgent,
      validateUrl: config.validateUrl,
      getSession: (sid) => manager.getAssetSession(sid),
    });
  };

  const handleUpgrade = (req: IncomingMessage, socket: Duplex): boolean => {
    return manager.handleUpgrade(req, socket);
  };

  const attach = (httpServer: HttpServerLike): (() => void) => {
    const onUpgrade = (req: IncomingMessage, socket: Duplex) => {
      handleUpgrade(req, socket);
    };

    // Intercept matching `assetPath` requests ahead of existing framework
    // listeners (such as Express or Fastify) so the framework does not send a
    // competing 404 response for proxied browser assets.
    const existingRequestListeners =
      typeof httpServer.listeners === 'function' && typeof httpServer.removeAllListeners === 'function'
        ? (httpServer.listeners('request').slice() as Array<(req: IncomingMessage, res: ServerResponse) => void>)
        : null;

    const onRequest = (req: IncomingMessage, res: ServerResponse) => {
      const pathname = req.url?.split('?')[0];
      if (pathname === config.assetPath) {
        void handleHttpRequest(req, res);
        return;
      }
      if (existingRequestListeners) {
        for (const listener of existingRequestListeners) {
          listener.call(httpServer, req, res);
        }
      }
    };

    if (existingRequestListeners && typeof httpServer.removeAllListeners === 'function') {
      httpServer.removeAllListeners('request');
    }
    httpServer.on('request', onRequest);
    httpServer.on('upgrade', onUpgrade);

    return () => {
      const detachListener = (
        event: 'request' | 'upgrade',
        fn: (...args: never[]) => void
      ) => {
        if (typeof httpServer.off === 'function') {
          httpServer.off(event as 'request', fn as (req: IncomingMessage, res: ServerResponse) => void);
        } else if (typeof httpServer.removeListener === 'function') {
          httpServer.removeListener(event as 'request', fn as (req: IncomingMessage, res: ServerResponse) => void);
        }
      };

      detachListener('request', onRequest as (...args: never[]) => void);
      detachListener('upgrade', onUpgrade as (...args: never[]) => void);

      if (existingRequestListeners) {
        for (const listener of existingRequestListeners) {
          httpServer.on('request', listener);
        }
      }
    };
  };

  return {
    wsPath: config.wsPath,
    assetPath: config.assetPath,
    attach,
    handleHttpRequest,
    handleUpgrade,
    exportSessionContext: (sessionId) => manager.exportSessionContext(sessionId),
    destroySession: (sessionId) => manager.destroySession(sessionId),
    getStats: () => manager.getStats(),
    close: () => manager.close(),
  };
}
