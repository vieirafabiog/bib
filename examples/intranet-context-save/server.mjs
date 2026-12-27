import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseContext, serializeContext, summarizeContext } from '../../dist/protocol/index.js';
import { createBibServer } from '../../dist/server/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_BUNDLE = path.resolve(__dirname, '../../dist/client/index.js');
const PUBLIC_HTML = path.join(__dirname, 'public/index.html');
const STORE_DIR = path.join(__dirname, '.contexts');
const PORT = Number(process.env.PORT || 3002);

fs.mkdirSync(STORE_DIR, { recursive: true });

function safeUserId(raw) {
  return String(raw || 'demo').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'demo';
}

function contextFileFor(userId) {
  return path.join(STORE_DIR, `${safeUserId(userId)}.json`);
}

function loadSavedContext(userId) {
  const file = contextFileFor(userId);
  if (!fs.existsSync(file)) return null;
  try {
    return parseContext(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function saveUserContext(userId, context) {
  // In production, encrypt this JSON string before writing to PostgreSQL/Redis/S3
  const serialized = serializeContext(context);
  fs.writeFileSync(contextFileFor(userId), serialized, 'utf8');
}

const bib = createBibServer({
  blockServerMedia: true,
  disconnectGraceMs: 120_000,
  // Gate upgrades using your own auth check (here reading ?user= for demonstration)
  authorizeUpgrade(req) {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const userId = safeUserId(parsed.searchParams.get('user'));
    return { allowed: Boolean(userId) };
  },
  // Automatically hydrate brand-new sessions with the user's saved context
  resolveInitialContext(req) {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const userId = safeUserId(parsed.searchParams.get('user'));
    return loadSavedContext(userId);
  },
});

const httpServer = http.createServer(async (req, res) => {
  const parsed = new URL(req.url || '/', 'http://localhost');

  if (parsed.pathname === '/') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end(fs.readFileSync(PUBLIC_HTML, 'utf8'));
    return;
  }

  if (parsed.pathname === '/bib-client.js') {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.end(fs.readFileSync(CLIENT_BUNDLE, 'utf8'));
    return;
  }

  // Server-side persistence endpoint: exports cookies + storage directly from the live session
  if (parsed.pathname === '/api/save-context' && req.method === 'POST') {
    const userId = safeUserId(parsed.searchParams.get('user'));
    const sid = parsed.searchParams.get('sid') || '';
    const context = await bib.exportSessionContext(sid);
    if (!context) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: false, error: 'Active session not found' }));
      return;
    }
    saveUserContext(userId, context);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, summary: summarizeContext(context) }));
    return;
  }

  res.statusCode = 404;
  res.end('Not found');
});

bib.attach(httpServer);

httpServer.listen(PORT, () => {
  console.log(`Intranet context example listening on http://localhost:${PORT}/?user=alice`);
});

const shutdown = async () => {
  await bib.close();
  httpServer.closeAllConnections?.();
  httpServer.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
