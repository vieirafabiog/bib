import http from 'node:http';
import express from 'express';
import { createBibServer } from 'bib-browser/server';

const PORT = Number(process.env.PORT || 3001);

const app = express();
app.get('/health', (_req, res) => {
  res.json({ ok: true, stats: bib.getStats() });
});

const httpServer = http.createServer(app);

// Attach bib-browser/server ahead of Express so /__bib_asset__, /__bib_download__, and /__bib_ws__ work out of the box
const bib = createBibServer({
  blockServerMedia: true,
  disconnectGraceMs: 120_000,
  onSessionEvent(event) {
    console.log('[bib]', event.type, event.sessionId);
  },
});
bib.attach(httpServer);

httpServer.listen(PORT, () => {
  console.log(`Express + bib-browser/server listening on http://localhost:${PORT}`);
});

const shutdown = async () => {
  await bib.close();
  httpServer.closeAllConnections?.();
  httpServer.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
