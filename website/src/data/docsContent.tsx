import type { ReactNode } from 'react';
import { CodeBlock } from '../components/CodeBlock';

export interface DocPageItem {
  id: string;
  group: string;
  title: string;
  lead: string;
  keywords: string;
  render: (repoUrl: string) => ReactNode;
}

export const DOC_PAGES: DocPageItem[] = [
  {
    id: 'introduction',
    group: 'Overview',
    title: 'Introduction',
    lead: 'Embed websites that block iframes without streaming heavy video.',
    keywords: 'overview why dom css streaming iframe video intranet erp',
    render: (repoUrl) => (
      <>
        <p>
          If you have tried embedding an external web app or an internal company portal inside
          another page, you have probably hit the same three problems:
        </p>
        <ul>
          <li>
            <strong>Iframes get blocked.</strong> Most modern sites send{' '}
            <code>X-Frame-Options: DENY</code> or{' '}
            <code>Content-Security-Policy: frame-ancestors &apos;none&apos;</code>.
          </li>
          <li>
            <strong>URL-rewriting proxies break login flows.</strong> Serving a third-party site
            from your own domain breaks reCAPTCHA site keys, Microsoft Entra ID / SAML redirects,
            and strict <code>SameSite</code> cookies.
          </li>
          <li>
            <strong>Video streaming is heavy.</strong> Running a remote browser over WebRTC or
            continuous screenshots burns server CPU and bandwidth, and text looks soft on HiDPI
            screens.
          </li>
        </ul>

        <h2>What bib does differently</h2>
        <p>
          <code>bib</code> opens the real website inside an isolated Chromium context on your
          Node.js server, so the site always runs on its real domain. Whenever the page changes,
          the server sends structured HTML and CSS over WebSocket to a plain viewport box in your
          frontend.
        </p>
        <p>
          Your user&apos;s browser renders native HTML, crisp text, and real images — with zero
          video encoding on the server and zero traffic while the page sits idle.
        </p>

        <h2>Headless by design</h2>
        <p>
          <code>bib</code> does not ship a finished browser app. On the frontend,{' '}
          <code>&lt;BibViewport /&gt;</code> renders only an empty box that fills its container —
          no address bar, no labels, no borders. On the backend, <code>createBibServer()</code>{' '}
          attaches to any Node HTTP server without forcing a specific web framework, login provider,
          or database.
        </p>

        <h2>When not to use bib</h2>
        <p>
          <code>bib</code> is built for portals, ERPs, dashboards, admin panels, search engines,
          and everyday web apps. It is not a fit for 60 FPS 3D WebGL games or DRM-protected video
          services (Widevine / FairPlay), where pixel streaming is required.
        </p>
        <div className="callout">
          Looking for how the serializer, WebSocket framing, and keyed DOM morpher work under the
          hood? Read{' '}
          <a href={`${repoUrl}/blob/main/docs/INTERNALS.md`} target="_blank" rel="noreferrer">
            docs/INTERNALS.md on GitHub
          </a>
          .
        </div>
      </>
    ),
  },
  {
    id: 'getting-started',
    group: 'Overview',
    title: 'Getting Started',
    lead: 'Install bib and run your first embedded browser viewport in a couple of minutes.',
    keywords: 'install npm playwright chromium setup express react quickstart',
    render: () => (
      <>
        <h2>Requirements</h2>
        <ul>
          <li>Node.js 18.18 or newer on the server</li>
          <li>
            <code>playwright-core</code> plus Chromium (installed via{' '}
            <code>npx playwright install chromium</code> or an existing Chrome/Chromium binary)
          </li>
          <li>Any modern browser on the client (React 18/19 optional)</li>
        </ul>

        <h2>Install</h2>
        <p>Install the package along with the optional peer dependencies your side needs:</p>
        <CodeBlock
          label="bash"
          code={`# Full-stack project (Node.js server + React frontend)
npm install bib-browser playwright-core react react-dom
npx playwright install chromium

# Frontend-only vanilla JS project (no peer dependencies)
npm install bib-browser`}
        />

        <h2>1. Attach to your Node.js server</h2>
        <p>
          <code>bib.attach(httpServer)</code> works with raw <code>node:http</code>, Express,
          Fastify, or Koa. It handles <code>/__bib_ws__</code> for WebSocket streaming and{' '}
          <code>/__bib_asset__</code> for images, fonts, and stylesheets.
        </p>
        <CodeBlock
          label="server.mjs"
          code={`import http from 'node:http';
import express from 'express';
import { createBibServer } from 'bib-browser/server';

const app = express();
const httpServer = http.createServer(app);

const bib = createBibServer();
bib.attach(httpServer);

httpServer.listen(3001, () => {
  console.log('Server running at http://localhost:3001');
});`}
        />

        <h2>2. Render the viewport in React</h2>
        <p>
          Drop <code>&lt;BibViewport /&gt;</code> into any sized container. It fills{' '}
          <code>100%</code> of its parent width and height with no extra UI attached.
        </p>
        <CodeBlock
          label="App.tsx"
          code={`import { BibViewport } from 'bib-browser/react';

export function App() {
  return (
    <div style={{ width: '100vw', height: '100vh' }}>
      <BibViewport
        endpoint="ws://localhost:3001/__bib_ws__"
        url="https://example.com/"
      />
    </div>
  );
}`}
        />

        <h2>3. Proxy paths in Vite during development</h2>
        <p>
          When your frontend dev server and Node backend run on different ports, proxy both paths so
          relative asset URLs resolve cleanly:
        </p>
        <CodeBlock
          label="vite.config.ts"
          code={`export default defineConfig({
  server: {
    proxy: {
      '/__bib_ws__': { target: 'http://localhost:3001', ws: true },
      '/__bib_asset__': { target: 'http://localhost:3001' },
    },
  },
});`}
        />
      </>
    ),
  },
  {
    id: 'react',
    group: 'Guides',
    title: 'React Guide',
    lead: 'Build custom toolbars, tabs, or embedded panels with <BibViewport /> and useBib().',
    keywords: 'react component viewport ref hook useBib tabs toolbar',
    render: () => (
      <>
        <h2>Component with custom controls</h2>
        <p>
          Pass a <code>ref</code> to <code>&lt;BibViewport /&gt;</code> when you want to wire your
          own Back, Forward, Reload, or address bar controls:
        </p>
        <CodeBlock
          label="BrowserShell.tsx"
          code={`import { useRef, useState } from 'react';
import { BibViewport, type BibViewportHandle } from 'bib-browser/react';

export function BrowserShell() {
  const ref = useRef<BibViewportHandle>(null);
  const [url, setUrl] = useState('https://example.com/');
  const [draft, setDraft] = useState(url);
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setUrl(draft);
        }}
      >
        <button type="button" disabled={!canBack} onClick={() => ref.current?.back()}>
          Back
        </button>
        <button type="button" disabled={!canForward} onClick={() => ref.current?.forward()}>
          Forward
        </button>
        <button type="button" onClick={() => ref.current?.reload()}>
          Reload
        </button>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} />
        <button type="submit">Go</button>
      </form>

      <div style={{ flex: 1, minHeight: 0 }}>
        <BibViewport
          ref={ref}
          url={url}
          onUrlChange={setDraft}
          onHistoryChange={(back, fwd) => {
            setCanBack(back);
            setCanForward(fwd);
          }}
        />
      </div>
    </div>
  );
}`}
        />

        <h2>Using the useBib() hook</h2>
        <p>
          If you prefer reactive state (<code>status</code>, <code>title</code>, <code>url</code>,{' '}
          <code>canGoBack</code>, <code>canGoForward</code>, <code>sessionId</code>,{' '}
          <code>stats</code>) in one place, use <code>useBib()</code> and attach{' '}
          <code>containerRef</code> to your container <code>&lt;div&gt;</code>:
        </p>
        <CodeBlock
          label="PortalView.tsx"
          code={`import { useBib } from 'bib-browser/react';

export function PortalView() {
  const bib = useBib({
    endpoint: '/__bib_ws__',
    initialUrl: 'https://intranet.company.internal/',
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div>
        <button disabled={!bib.canGoBack} onClick={bib.back}>Back</button>
        <span>{bib.title || bib.url}</span>
        <span>({bib.status})</span>
      </div>
      <div ref={bib.containerRef} style={{ flex: 1, minHeight: 0 }} />
    </div>
  );
}`}
        />

        <h2>Per-page dark mode &amp; custom styling</h2>
        <p>
          Keep dark mode strictly opt-in per viewport with zero extra server RAM: pass{' '}
          <code>colorScheme=&quot;dark&quot;</code> to emulate <code>prefers-color-scheme</code> for
          sites with native dark themes, or <code>forceDark</code> to inject a lightweight
          client-side inversion filter that preserves natural image, video, and{' '}
          <code>&lt;canvas&gt;</code> colors. You can also call <code>ref.current?.getDocument()</code>{' '}
          to attach custom CSS or a client-side library like <code>darkreader</code> on a single tab.
        </p>
        <CodeBlock
          label="DarkToggle.tsx"
          code={`<BibViewport
  ref={ref}
  url="https://erp.company.internal/"
  colorScheme={dark ? 'dark' : 'light'}
  forceDark={forceDark}
/>`}
        />

        <h2>Keeping multiple tabs alive</h2>
        <p>
          Each mounted <code>&lt;BibViewport /&gt;</code> owns an isolated server session. To let
          users switch between open tabs without reloading pages, render all open tabs and hide
          inactive ones with <code>display: &apos;none&apos;</code>. When a user closes a tab,
          unmounting its component automatically destroys that session on the server.
        </p>
      </>
    ),
  },
  {
    id: 'vanilla-client',
    group: 'Guides',
    title: 'Vanilla JS Client',
    lead: 'Use BibClient directly in plain HTML, Vue, Svelte, or Angular.',
    keywords: 'vanilla client BibClient mount events navigate destroy',
    render: () => (
      <>
        <p>
          <code>bib/client</code> has zero framework dependencies and never imports Node.js APIs.
          Create a <code>BibClient</code>, subscribe to the events you care about, and mount it into
          any DOM element:
        </p>
        <CodeBlock
          label="app.ts"
          code={`import { BibClient } from 'bib-browser/client';

const client = new BibClient({
  endpoint: '/__bib_ws__',
  initialUrl: 'https://example.com/',
});

const stopLoad = client.on('load', ({ url, title }) => {
  document.title = title;
  console.log('Page ready:', url);
});

client.on('status', ({ status }) => {
  console.log('Connection:', status);
});

client.mount(document.getElementById('browser-box')!);

// Programmatic control
client.navigate('https://github.com/');
client.back();
client.reload();

// Clean up when leaving the view
stopLoad();
client.destroy();`}
        />

        <h2>Events</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Event</th>
                <th>Payload</th>
                <th>When it fires</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><code>status</code></td>
                <td><code>{'{ status, attempt? }'}</code></td>
                <td>Connection state changes (<code>connecting</code>, <code>ready</code>, <code>reconnecting</code>, <code>closed</code>, <code>error</code>)</td>
              </tr>
              <tr>
                <td><code>ready</code></td>
                <td><code>{'{ sessionId, resumed, url? }'}</code></td>
                <td>Session is ready or transparently resumed after a drop</td>
              </tr>
              <tr>
                <td><code>navigate</code></td>
                <td><code>{'{ url }'}</code></td>
                <td>Top-level navigation started on the server</td>
              </tr>
              <tr>
                <td><code>load</code></td>
                <td><code>{'{ url, title, isNavigation }'}</code></td>
                <td>A snapshot was applied to the viewport</td>
              </tr>
              <tr>
                <td><code>history</code></td>
                <td><code>{'{ canGoBack, canGoForward }'}</code></td>
                <td>Back/forward availability changed</td>
              </tr>
              <tr>
                <td><code>popup</code></td>
                <td><code>{'{ url, policy, adopted }'}</code></td>
                <td>A new tab or popup redirect was captured or blocked</td>
              </tr>
              <tr>
                <td><code>stream_mode</code></td>
                <td><code>{'{ mode, url?, reason? }'}</code></td>
                <td>Active tier switched between <code>dom</code>, <code>native-iframe</code>, <code>server-webrtc</code>, and <code>server-canvas</code></td>
              </tr>
              <tr>
                <td><code>download</code></td>
                <td><code>{'{ filename, url }'}</code></td>
                <td>The remote page triggered a file download</td>
              </tr>
              <tr>
                <td><code>error</code></td>
                <td><code>{'{ code?, message }'}</code></td>
                <td>Server rejected a URL, context payload, or session init</td>
              </tr>
            </tbody>
          </table>
        </div>
      </>
    ),
  },
  {
    id: 'server-setup',
    group: 'Guides',
    title: 'Server Setup',
    lead: 'Configure Chromium, memory optimization, session limits, and graceful shutdown.',
    keywords: 'server createBibServer attach express fastify chromium blockServerMedia low ram',
    render: () => (
      <>
        <h2>Attaching to any HTTP server</h2>
        <p>
          <code>bib.attach(httpServer)</code> automatically intercepts requests to{' '}
          <code>assetPath</code> ahead of Express or Fastify so your web framework does not return a
          competing <code>404</code>. Calling the returned <code>detach()</code> restores the
          original listeners cleanly.
        </p>
        <CodeBlock
          label="server.ts"
          code={`import http from 'node:http';
import { createBibServer } from 'bib-browser/server';

const httpServer = http.createServer(yourApp);
const bib = createBibServer({
  wsPath: '/__bib_ws__',
  assetPath: '/__bib_asset__',
  maxSessions: 50,
  idleTimeoutMs: 30 * 60_000,
  disconnectGraceMs: 120_000,
  blockServerMedia: true,
});

bib.attach(httpServer);

const shutdown = async () => {
  await bib.close();
  httpServer.closeAllConnections?.();
  httpServer.close(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);`}
        />

        <h2>Low-RAM server mode &amp; live canvas streaming</h2>
        <p>
          With <code>blockServerMedia: true</code> (enabled by default), server Chromium skips
          downloading web fonts and media files and fulfills HTTP image requests with a 68-byte 1x1
          transparent PNG (in-memory <code>blob:</code> and <code>data:</code> URLs are never
          blocked). Meanwhile, the user&apos;s browser fetches the real high-resolution images and
          fonts through <code>/__bib_asset__</code>.
        </p>
        <p>
          Regular HTML pages stream zero video (<code>dom</code> mode, <code>0 B/s</code> idle).
          When a site legitimately renders a live remote desktop or video stream inside a large{' '}
          <code>&lt;canvas&gt;</code> (such as HTML5 Windows RDP, Guacamole, or noVNC),{' '}
          <code>bib</code> runs an automatic 4-tier cascade (<code>streamMode: &apos;auto&apos;</code>):
        </p>
        <ol>
          <li>
            <strong><code>native-iframe</code> (100% client offload, 0% backend):</strong> Opt-in via{' '}
            <code>streamMode: &apos;client&apos;</code> (or <code>shouldOffloadStream</code>) when
            the streaming URL allows framing and does not depend on server-side session state.
          </li>
          <li>
            <strong><code>server-webrtc</code> (direct Chromium WebRTC, 0% Node encoding):</strong>{' '}
            Default in <code>streamMode: &apos;auto&apos;</code> — preserves 100% of server
            cookies, <code>localStorage</code>, and popup capture while streaming{' '}
            <code>canvas.captureStream()</code> straight to the client via WebRTC over{' '}
            <code>/__bib_ws__</code> signaling.
          </li>
          <li>
            <strong><code>server-canvas</code> (WebP/GPU over WebSocket fallback):</strong> If a
            corporate firewall blocks WebRTC UDP or the canvas uses <code>OffscreenCanvas</code>,
            <code>bib</code> falls back automatically to compact WebP/GPU frames (<code>0 B/s</code>{' '}
            when pixels are static).
          </li>
        </ol>
        <p>
          Override globally or per viewport with <code>streamMode</code> (<code>&apos;auto&apos;</code>,{' '}
          <code>&apos;client&apos;</code>, <code>&apos;server&apos;</code>,{' '}
          <code>&apos;server-webrtc&apos;</code>, <code>&apos;server-canvas&apos;</code>, or{' '}
          <code>&apos;off&apos;</code>) and optional <code>shouldOffloadStream</code> /{' '}
          <code>streamIceServers</code> on the server.
        </p>

        <h2>Deploying behind a reverse proxy</h2>
        <ul>
          <li>Enable WebSocket upgrades (<code>Upgrade</code> and <code>Connection</code> headers) on <code>wsPath</code>.</li>
          <li>
            If you run multiple Node.js instances behind a load balancer, enable sticky sessions so
            a client&apos;s <code>/__bib_asset__?sid=...</code> requests reach the same instance
            holding its live <code>BrowserContext</code>.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'saving-sessions',
    group: 'Guides',
    title: 'Saving User Sessions',
    lead: 'Persist authenticated cookies (including HttpOnly), localStorage, and sessionStorage as plain JSON.',
    keywords: 'context PortableUserContext cookies HttpOnly localStorage sessionStorage intranet sso save restore',
    render: () => (
      <>
        <p>
          In corporate intranets or SaaS workspaces, users should not have to sign in again every
          time a server session restarts. <code>bib</code> exports a user&apos;s complete browser
          state as a plain JSON object called <code>PortableUserContext</code>:
        </p>
        <ul>
          <li>All cookies across visited domains, including <code>HttpOnly</code>, <code>Secure</code>, and <code>SameSite</code></li>
          <li>Per-origin <code>localStorage</code> entries</li>
          <li>Per-origin <code>sessionStorage</code> entries (injected before page scripts run)</li>
          <li>The last visited URL (<code>lastUrl</code>)</li>
        </ul>

        <h2>Backend persistence (recommended)</h2>
        <p>
          Keep sensitive <code>HttpOnly</code> cookies off the frontend by exporting from your
          backend with <code>bib.exportSessionContext(sessionId)</code> and automatically
          re-hydrating new sessions with <code>resolveInitialContext</code>:
        </p>
        <CodeBlock
          label="context-store.ts"
          code={`import { createBibServer } from 'bib-browser/server';
import { parseContext, serializeContext } from 'bib-browser/protocol';

const bib = createBibServer({
  async resolveInitialContext(req) {
    const userId = getUserFromRequest(req);
    const encrypted = await db.findSavedContext(userId);
    return encrypted ? parseContext(decrypt(encrypted)) : null;
  },
});

// Trigger from your own POST /api/save-session route
export async function saveUserSession(userId: string, sessionId: string) {
  const ctx = await bib.exportSessionContext(sessionId);
  if (!ctx) return false;
  await db.upsertSavedContext(userId, encrypt(serializeContext(ctx)));
  return true;
}`}
        />

        <h2>Client-side export and restore</h2>
        <p>
          During development or single-user tools, you can also export and restore straight from the
          client. Setting <code>freshSession: true</code> destroys the old session and boots a
          brand-new isolated context hydrated with the saved state:
        </p>
        <CodeBlock
          label="client-context.ts"
          code={`const saved = await viewportRef.current?.exportContext();

// Later, restore into a brand-new isolated session
if (saved) {
  await viewportRef.current?.importContext(saved, {
    freshSession: true,
    navigateToLastUrl: true,
  });
}`}
        />

        <div className="callout">
          Treat serialized <code>PortableUserContext</code> strings like passwords or session
          tokens. Encrypt them at rest (for example with AES-256-GCM) and scope every record to the
          authenticated user who owns it.
        </div>
      </>
    ),
  },
  {
    id: 'popups-redirects',
    group: 'Guides',
    title: 'Popups & New-Tab Redirects',
    lead: 'Capture target="_blank", POST login forms, and OAuth popups inside the same viewport.',
    keywords: 'popup new tab target blank window open post login sso oauth redirect popupPolicy onPopup',
    render: () => (
      <>
        <p>
          Many corporate portals and SSO logins force a new browser tab or popup window right after
          authentication — through <code>target=&quot;_blank&quot;</code> links,{' '}
          <code>&lt;form method=&quot;POST&quot; target=&quot;_blank&quot;&gt;</code> submissions,
          delayed <code>window.open(&apos;about:blank&apos;)</code> redirects, or self-closing OAuth
          popups.
        </p>

        <h2>Same-page adoption (default)</h2>
        <p>
          With <code>popupPolicy: &apos;same-page&apos;</code> (the default), <code>bib</code>{' '}
          promotes the real Chromium popup page directly into the active viewport instead of closing
          it and calling <code>goto()</code>. That keeps every redirect pattern working:
        </p>
        <ul>
          <li>
            <strong>POST new-tab logins:</strong> Form bodies submitted to{' '}
            <code>target=&quot;_blank&quot;</code> reach the destination intact.
          </li>
          <li>
            <strong>Delayed JS redirects:</strong> Empty <code>about:blank</code> popups stay hidden
            until the target page renders.
          </li>
          <li>
            <strong>Self-closing OAuth popups:</strong> <code>window.opener</code> stays alive so{' '}
            <code>postMessage</code> handshakes complete, and when the popup calls{' '}
            <code>window.close()</code>, <code>bib</code> restores the opener automatically.
          </li>
          <li>
            <strong>Natural Back navigation:</strong> Calling <code>back()</code> at the start of an
            adopted tab closes it and returns to the opener page.
          </li>
        </ul>

        <h2>Available policies</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Policy</th>
                <th>Behavior</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><code>&apos;same-page&apos;</code></td>
                <td>Default. Adopts the new tab into the current viewport on the session page stack.</td>
              </tr>
              <tr>
                <td><code>&apos;notify-only&apos;</code></td>
                <td>Closes the server popup, keeps the current page active, and emits a <code>popup</code> event with the target URL so your UI can decide what to do (for example, opening another custom tab).</td>
              </tr>
              <tr>
                <td><code>&apos;block&apos;</code></td>
                <td>Closes the server popup immediately, keeps the current page active, and notifies listeners that it was blocked.</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2>Configuring on the server and client</h2>
        <CodeBlock
          label="server.ts"
          code={`const bib = createBibServer({
  popupPolicy: 'same-page',
  onPopup({ url }) {
    if (url.includes('ads.example')) return 'block';
    return 'same-page';
  },
});`}
        />
        <CodeBlock
          label="PortalViewport.tsx"
          code={`<BibViewport
  url="https://portal.company.internal/"
  popupPolicy="same-page"
  onPopup={({ url, policy, adopted }) => {
    console.log('New tab captured:', url, policy, adopted);
  }}
/>`}
        />
      </>
    ),
  },
  {
    id: 'reconnection',
    group: 'Guides',
    title: 'Reconnection & Reliability',
    lead: 'Keep user sessions alive across brief network drops without losing open forms or page state.',
    keywords: 'websocket disconnect reconnect grace window heartbeat ping pong resume',
    render: () => (
      <>
        <p>
          Laptops sleep, mobile networks switch towers, and corporate proxies drop idle sockets.{' '}
          <code>bib</code> handles disconnects out of the box on both sides:
        </p>
        <ol>
          <li>
            <strong>Grace window on the server:</strong> When a WebSocket closes unexpectedly,{' '}
            <code>bib/server</code> keeps the live <code>BrowserContext</code> alive for{' '}
            <code>disconnectGraceMs</code> (2 minutes by default).
          </li>
          <li>
            <strong>Heartbeat checks:</strong> Every 15 seconds the client sends a lightweight{' '}
            <code>ping</code>. If no <code>pong</code> arrives within 10 seconds, it closes the
            stale socket and starts reconnecting.
          </li>
          <li>
            <strong>Exponential backoff:</strong> The client retries automatically (400 ms up to 8
            seconds) with <code>?sid=&lt;sessionId&gt;</code>.
          </li>
          <li>
            <strong>Seamless resume:</strong> If the server session is still inside its grace
            window, the socket reattaches (<code>resumed: true</code>) and immediately pushes a
            fresh snapshot. Open modals, typed fields, and JavaScript state stay intact.
          </li>
          <li>
            <strong>Expired session fallback:</strong> If the server restarted or the grace window
            passed, the client starts a fresh session and automatically navigates back to the
            user&apos;s last URL (and runs <code>resolveInitialContext</code> if configured).
          </li>
        </ol>

        <h2>Testing disconnects locally</h2>
        <p>
          You can simulate a sudden network drop without destroying the remote session using{' '}
          <code>disconnect()</code>:
        </p>
        <CodeBlock
          label="test-drop.ts"
          code={`// Drops the WebSocket and lets BibClient automatically reconnect and resume
client.disconnect({ keepSessionAlive: true, autoReconnect: true });`}
        />
      </>
    ),
  },
  {
    id: 'security-api',
    group: 'Reference',
    title: 'Security & API Reference',
    lead: 'Lock down production deployments and look up every option across bib/server, bib/client, bib/react, and bib/protocol.',
    keywords: 'security auth authorizeUpgrade validateUrl ssrf api reference options',
    render: (repoUrl) => (
      <>
        <h2>Production security hooks</h2>
        <p>
          Because your server fetches remote URLs on behalf of connected users, always configure{' '}
          <code>authorizeUpgrade</code> and <code>validateUrl</code> in production:
        </p>
        <CodeBlock
          label="security.ts"
          code={`const bib = createBibServer({
  maxSessions: 50,
  idleTimeoutMs: 30 * 60_000,

  async authorizeUpgrade(req) {
    const session = await verifyUserSession(req);
    if (!session) {
      return { allowed: false, statusCode: 401, reason: 'Unauthorized' };
    }
    return { allowed: true };
  },

  validateUrl(rawUrl) {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    // Block cloud metadata & loopback addresses
    if (parsed.hostname === '169.254.169.254' || parsed.hostname === 'localhost') {
      return false;
    }
    return true;
  },
});`}
        />

        <h2>bib/server — createBibServer(options)</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Option</th>
                <th>Default</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              <tr><td><code>wsPath</code></td><td><code>&apos;/__bib_ws__&apos;</code></td><td>WebSocket upgrade path</td></tr>
              <tr><td><code>assetPath</code></td><td><code>&apos;/__bib_asset__&apos;</code></td><td>Authenticated asset streaming path</td></tr>
              <tr><td><code>executablePath</code></td><td>auto</td><td>Custom Chrome/Chromium binary path</td></tr>
              <tr><td><code>blockServerMedia</code></td><td><code>true</code></td><td>Skip fonts/media &amp; use 1x1 PNG for HTTP images on server (auto-paused on active canvas streams)</td></tr>
              <tr><td><code>streamMode</code></td><td><code>&apos;auto&apos;</code></td><td>4-tier offload strategy (<code>native-iframe</code> &rarr; <code>server-webrtc</code> &rarr; <code>server-canvas</code>)</td></tr>
              <tr><td><code>streamIceServers</code></td><td><code>[]</code></td><td>Optional STUN/TURN ICE servers for <code>server-webrtc</code></td></tr>
              <tr><td><code>shouldOffloadStream</code></td><td>—</td><td>Optional per-URL hook to override <code>streamMode</code></td></tr>
              <tr><td><code>canvasStreamFps</code></td><td><code>12</code></td><td>Target FPS for adaptive live <code>&lt;canvas&gt;</code> streaming (<code>0</code> disables)</td></tr>
              <tr><td><code>canvasQuality</code></td><td><code>0.75</code></td><td>WebP/JPEG quality (<code>0.1</code>–<code>1.0</code>) for streamed <code>&lt;canvas&gt;</code> frames</td></tr>
              <tr><td><code>popupPolicy</code></td><td><code>&apos;same-page&apos;</code></td><td>How new-tab redirects (<code>target=&quot;_blank&quot;</code>, <code>window.open</code>) are handled</td></tr>
              <tr><td><code>disconnectGraceMs</code></td><td><code>120000</code></td><td>Time (ms) to keep session alive on WS drop</td></tr>
              <tr><td><code>idleTimeoutMs</code></td><td><code>1800000</code></td><td>Inactivity reaper timeout in ms (<code>0</code> disables)</td></tr>
              <tr><td><code>maxSessions</code></td><td><code>50</code></td><td>Maximum concurrent Chromium contexts</td></tr>
              <tr><td><code>authorizeUpgrade</code></td><td>—</td><td>Auth gate run before accepting a WS upgrade</td></tr>
              <tr><td><code>validateUrl</code></td><td>—</td><td>URL allow/deny policy for navigations &amp; assets</td></tr>
              <tr><td><code>resolveInitialContext</code></td><td>—</td><td>Pre-hydrate new sessions with saved user context</td></tr>
              <tr><td><code>onPopup</code></td><td>—</td><td>Optional per-URL override hook for new-tab / popup requests</td></tr>
              <tr><td><code>onSessionEvent</code></td><td>—</td><td>Lifecycle observer for logging and metrics</td></tr>
            </tbody>
          </table>
        </div>

        <h2>bib/client — new BibClient(options)</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Option</th>
                <th>Default</th>
                <th>Description</th>
              </tr>
            </thead>
            <tbody>
              <tr><td><code>endpoint</code></td><td><code>&apos;/__bib_ws__&apos;</code></td><td>Relative path or full <code>ws://</code>/<code>wss://</code> URL</td></tr>
              <tr><td><code>initialUrl</code></td><td>—</td><td>URL opened automatically on first connect</td></tr>
              <tr><td><code>initialContext</code></td><td>—</td><td>Saved context imported on first fresh connect</td></tr>
              <tr><td><code>popupPolicy</code></td><td>server default</td><td>Override popup policy (<code>&apos;same-page&apos;</code>, <code>&apos;notify-only&apos;</code>, <code>&apos;block&apos;</code>)</td></tr>
              <tr><td><code>streamMode</code></td><td>server default</td><td>Override offload strategy (<code>&apos;auto&apos;</code>, <code>&apos;client&apos;</code>, <code>&apos;server&apos;</code>, <code>&apos;server-webrtc&apos;</code>, <code>&apos;server-canvas&apos;</code>, <code>&apos;off&apos;</code>)</td></tr>
              <tr><td><code>canvasStreamFps</code></td><td>server default</td><td>Override target FPS for adaptive live <code>&lt;canvas&gt;</code> streaming (<code>0</code> disables)</td></tr>
              <tr><td><code>canvasQuality</code></td><td>server default</td><td>Override WebP/JPEG quality (<code>0.1</code>–<code>1.0</code>) for streamed <code>&lt;canvas&gt;</code> frames</td></tr>
              <tr><td><code>colorScheme</code></td><td>server default</td><td>Emulate <code>prefers-color-scheme</code> (<code>&apos;light&apos;</code>, <code>&apos;dark&apos;</code>, <code>&apos;no-preference&apos;</code>)</td></tr>
              <tr><td><code>forceDark</code></td><td><code>false</code></td><td>Zero-server-cost client-side smart dark-mode CSS filter on this viewport</td></tr>
              <tr><td><code>autoReconnect</code></td><td><code>true</code></td><td>Reconnect automatically on unexpected WS close</td></tr>
              <tr><td><code>reconnectBaseDelayMs</code></td><td><code>400</code></td><td>Initial exponential backoff delay (ms)</td></tr>
              <tr><td><code>reconnectMaxDelayMs</code></td><td><code>8000</code></td><td>Maximum backoff delay (ms)</td></tr>
              <tr><td><code>heartbeatIntervalMs</code></td><td><code>15000</code></td><td>Heartbeat ping interval in ms (<code>0</code> disables)</td></tr>
            </tbody>
          </table>
        </div>

        <h2>bib/protocol helpers</h2>
        <ul>
          <li><code>createEmptyContext(lastUrl?)</code> — Creates a blank v1 <code>PortableUserContext</code>.</li>
          <li><code>isValidPortableContext(value)</code> — Strict runtime schema validator.</li>
          <li><code>serializeContext(ctx)</code> / <code>parseContext(raw)</code> — Validated JSON encoding and decoding.</li>
          <li><code>summarizeContext(ctx)</code> — Safe metadata counts without exposing cookie values.</li>
        </ul>

        <p>
          Full TypeScript declarations are bundled with every subpath export, and complete codebase
          architecture notes are available in{' '}
          <a href={`${repoUrl}/blob/main/docs/INTERNALS.md`} target="_blank" rel="noreferrer">
            docs/INTERNALS.md
          </a>
          .
        </p>
      </>
    ),
  },
];
