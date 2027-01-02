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
          When your frontend dev server and Node backend run on different ports, proxy all three
          paths so relative asset and download URLs resolve cleanly:
        </p>
        <CodeBlock
          label="vite.config.ts"
          code={`export default defineConfig({
  server: {
    proxy: {
      '/__bib_ws__': { target: 'http://localhost:3001', ws: true },
      '/__bib_asset__': { target: 'http://localhost:3001' },
      '/__bib_download__': { target: 'http://localhost:3001' },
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
                <td><code>{'{ filename, url, downloadId?, downloadUrl? }'}</code></td>
                <td>The remote page triggered a file download (served via token-gated <code>/__bib_download__</code>)</td>
              </tr>
              <tr>
                <td><code>dialog</code></td>
                <td><code>{'{ dialogId, dialogType, message, defaultValue? }'}</code></td>
                <td>The remote page opened a native <code>alert</code>, <code>confirm</code>, <code>prompt</code>, or <code>beforeunload</code> dialog</td>
              </tr>
              <tr>
                <td><code>file_chooser</code></td>
                <td><code>{'{ chooserId, multiple, accept? }'}</code></td>
                <td>The remote page opened a file input chooser (reply via <code>uploadFiles</code> or <code>respondToFileChooser</code>)</td>
              </tr>
              <tr>
                <td><code>clipboard</code></td>
                <td><code>{'{ text }'}</code></td>
                <td>Text copied on the remote page was forwarded to the host client</td>
              </tr>
              <tr>
                <td><code>stats</code></td>
                <td><code>{'{ bytes, nodeCount, serializeMs, updates, mediaBlockedCount }'}</code></td>
                <td>Per-snapshot telemetry emitted after each DOM/CSS update</td>
              </tr>
              <tr>
                <td><code>context</code></td>
                <td><code>{'{ action, cookieCount, originCount, context?, ok? }'}</code></td>
                <td>A <code>PortableUserContext</code> export or import finished</td>
              </tr>
              <tr>
                <td><code>log</code></td>
                <td><code>{'{ level, message }'}</code></td>
                <td>Diagnostic client logs (reconnection attempts, stream fallbacks)</td>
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
          <code>assetPath</code> and <code>downloadPath</code> ahead of Express or Fastify so your
          web framework does not return a competing <code>404</code>. Calling the returned{' '}
          <code>detach()</code> restores the original listeners cleanly.
        </p>
        <CodeBlock
          label="server.ts"
          code={`import http from 'node:http';
import { createBibServer } from 'bib-browser/server';

const httpServer = http.createServer(yourApp);
const bib = createBibServer({
  wsPath: '/__bib_ws__',
  assetPath: '/__bib_asset__',
  downloadPath: '/__bib_download__',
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
          fonts through token-gated <code>/__bib_asset__</code>.
        </p>
        <p>
          Regular HTML pages stream zero video (<code>dom</code> mode, <code>0 B/s</code> idle).
          When a site legitimately renders a live remote desktop or video stream inside a large{' '}
          <code>&lt;canvas&gt;</code> (such as HTML5 Windows RDP, Guacamole, or noVNC),{' '}
          <code>bib</code> runs an adaptive 4-tier cascade (<code>streamMode: &apos;auto&apos;</code>):
        </p>
        <ol>
          <li>
            <strong><code>server-webrtc</code> (direct Chromium WebRTC, 0% Node encoding):</strong>{' '}
            Default first step in <code>streamMode: &apos;auto&apos;</code> — preserves 100% of
            server cookies, <code>localStorage</code>, and popup capture while streaming{' '}
            <code>canvas.captureStream()</code> straight to the client via WebRTC over{' '}
            <code>/__bib_ws__</code> signaling.
          </li>
          <li>
            <strong><code>server-canvas</code> (WebP/GPU over WebSocket fallback):</strong> If a
            corporate firewall blocks WebRTC UDP or the canvas uses <code>OffscreenCanvas</code>,
            <code>bib</code> falls back automatically to compact WebP/GPU frames (<code>0 B/s</code>{' '}
            when pixels are static).
          </li>
          <li>
            <strong><code>native-iframe</code> (100% client offload, 0% backend):</strong> Opt-in via{' '}
            <code>streamMode: &apos;client&apos;</code> (or <code>shouldOffloadStream</code>{' '}
            returning <code>&apos;client&apos;</code>) when the streaming URL allows framing and
            does not depend on server-side session state.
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
            a client&apos;s <code>/__bib_asset__?sid=...&amp;tok=...</code> and{' '}
            <code>/__bib_download__?sid=...&amp;tok=...</code> requests reach the same instance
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
          tokens. Encrypt them at rest (for example with AES-256-GCM), scope every record to the
          authenticated user who owns it, and set <code>allowClientContextExport: false</code> when
          persisting exclusively server-side.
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
    id: 'dark-mode',
    group: 'Guides',
    title: 'Dark Mode & Custom Styling',
    lead: 'Enable native dark mode, zero-dependency inversion, or full Dark Reader theming on individual tabs.',
    keywords: 'dark mode theme colorScheme forceDark darkreader getDocument custom css styling allowMirrorScripts',
    render: () => (
      <>
        <p>
          <code>bib-browser</code> ships with zero built-in theme UI so you stay in full control of
          your application&apos;s appearance. It gives you three per-viewport primitives — all
          scoped strictly to a single tab without affecting other users or sessions:
        </p>
        <ol>
          <li>
            <strong>Native <code>colorScheme</code> (<code>&apos;light&apos; | &apos;dark&apos; | &apos;no-preference&apos;</code>):</strong>{' '}
            Emulates <code>prefers-color-scheme</code> on that session&apos;s Chromium pages so
            modern sites switch to their official dark theme.
          </li>
          <li>
            <strong>Zero-dependency <code>forceDark</code> (<code>boolean</code>):</strong> Injects
            a lightweight smart inversion stylesheet inside the client mirror <code>&lt;iframe&gt;</code>{' '}
            (and counter-inverts <code>&lt;img&gt;</code>, <code>&lt;video&gt;</code>,{' '}
            <code>&lt;picture&gt;</code>, and <code>&lt;canvas&gt;</code> across top-level and
            nested frames). Toggles in <code>0 ms</code> with zero server cost.
          </li>
          <li>
            <strong>Extension-grade dynamic dark mode with <code>darkreader</code> via <code>getDocument()</code>:</strong>{' '}
            Analyzes every CSS rule, preserves already-dark sidebars/headers, and keeps brand colors
            natural — running 100% client-side inside the mirrored viewport. Requires{' '}
            <code>allowMirrorScripts={'{true}'}</code> (disabled by default for script isolation).
          </li>
        </ol>

        <h2>Built-in colorScheme &amp; forceDark</h2>
        <CodeBlock
          label="DarkToggle.tsx"
          code={`<BibViewport
  ref={ref}
  url="https://erp.company.internal/"
  colorScheme={useNativeDark ? 'dark' : 'light'}
  forceDark={useFastInvert}
/>

// Or toggle instantaneously on a single viewport:
ref.current?.setForceDark(true);`}
        />

        <h2>Full dynamic dark mode with Dark Reader (per tab, 0 server cost)</h2>
        <div className="callout">
          <strong>Requires <code>allowMirrorScripts</code>:</strong> By default, the mirror{' '}
          <code>&lt;iframe&gt;</code> blocks all script execution via CSP{' '}
          <code>script-src &apos;none&apos;; object-src &apos;none&apos;; base-uri &apos;none&apos;</code>{' '}
          (keeping <code>allow-scripts</code> in <code>sandbox</code> strictly so{' '}
          <code>&lt;canvas&gt;</code> elements render their bitmaps). Injecting{' '}
          <code>darkreader</code> via <code>&lt;script&gt;</code> inside{' '}
          <code>getDocument()</code> requires passing <code>allowMirrorScripts={'{true}'}</code> on{' '}
          <code>&lt;BibViewport /&gt;</code> (or <code>allowMirrorScripts: true</code> on{' '}
          <code>BibClient</code> and <code>createBibServer</code>), which omits that CSP{' '}
          <code>&lt;meta&gt;</code>.
        </div>
        <p>
          Because the mirrored viewport renders inside an <code>about:srcdoc</code>{' '}
          <code>&lt;iframe&gt;</code>, load <code>darkreader/darkreader.js</code> into{' '}
          <code>doc.defaultView</code> (so it never touches your host app) and configure{' '}
          <code>setFetchMethod</code> so relative <code>/__bib_asset__?...</code> stylesheets
          resolve against your host origin. <code>bib</code>&apos;s DOM morpher automatically
          preserves <code>data-darkreader-*</code> attributes and{' '}
          <code>&lt;style class=&quot;darkreader&quot;&gt;</code> tags across live updates.
        </p>
        <CodeBlock
          label="darkReaderBridge.ts"
          code={`// Requires <BibViewport allowMirrorScripts={true} ... /> (and allowMirrorScripts: true on server/client)
import darkReaderSource from 'darkreader/darkreader.js?raw';

export function enableBibDarkReader(rootDoc: Document, enabled: boolean) {
  const applyToDoc = (doc: Document) => {
    const win = doc.defaultView as (Window & { DarkReader?: any }) | null;
    if (!win || !doc.head) return;

    if (enabled) {
      if (!win.DarkReader) {
        const script = doc.createElement('script');
        script.setAttribute('data-bib-darkreader-lib', '1');
        script.textContent = darkReaderSource;
        doc.head.appendChild(script);
      }
      win.DarkReader?.setFetchMethod((url: string) =>
        window.fetch(new URL(url, window.location.href).href)
      );
      if (!win.DarkReader?.isEnabled()) {
        win.DarkReader?.enable({ brightness: 100, contrast: 95, sepia: 0 });
      }
    } else if (win.DarkReader?.isEnabled()) {
      win.DarkReader.disable();
    }

    // Propagate into nested mirrored iframes (micro-frontends, ERPs)
    doc.querySelectorAll('iframe[data-bib-frame-key]').forEach((ifr) => {
      const childDoc = (ifr as HTMLIFrameElement).contentDocument;
      if (childDoc?.head && childDoc.body) applyToDoc(childDoc);
    });
  };

  applyToDoc(rootDoc);
}`}
        />
        <div className="callout">
          Avoid enabling <code>colorScheme=&quot;dark&quot;</code> and <code>forceDark</code> (or
          Dark Reader) at the same time on a site that already has native dark mode.
        </div>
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
          Because your server fetches remote URLs on behalf of connected users, configure{' '}
          <code>authorizeUpgrade</code>, <code>allowedOrigins</code>, and{' '}
          <code>validateUrl</code> (via the built-in <code>createUrlValidator</code> helper) in
          production:
        </p>
        <CodeBlock
          label="security.ts"
          code={`import { createBibServer, createUrlValidator } from 'bib-browser/server';

const bib = createBibServer({
  maxSessions: 50,
  idleTimeoutMs: 30 * 60_000,
  allowedOrigins: ['https://app.company.com'],
  sandbox: true, // recommended on Linux hosts with user namespaces
  allowClientContextExport: false, // recommended when persisting exclusively server-side
  allowMirrorScripts: false, // default: CSP script-src 'none'; object-src 'none'; base-uri 'none' (keeps allow-scripts for <canvas>)
  validateSubresources: true,

  async authorizeUpgrade(req) {
    const session = await verifyUserSession(req);
    if (!session) {
      return { allowed: false, statusCode: 401, reason: 'Unauthorized' };
    }
    return { allowed: true, ownerId: session.userId };
  },

  async authorizeAssetRequest(req, sessionId) {
    const session = await verifyUserSession(req);
    return Boolean(session && ownsSession(session.userId, sessionId));
  },

  validateUrl: createUrlValidator({
    allowedProtocols: ['http:', 'https:'],
    allowPrivateNetworks: false,
    resolveDns: true,
  }),
});`}
        />

        <h2>bib-browser/server — createBibServer(options)</h2>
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
              <tr><td><code>assetPath</code></td><td><code>&apos;/__bib_asset__&apos;</code></td><td>Token-gated asset streaming path (<code>?sid=...&amp;tok=...</code>)</td></tr>
              <tr><td><code>downloadPath</code></td><td><code>&apos;/__bib_download__&apos;</code></td><td>Token-gated completed download endpoint (<code>?sid=...&amp;tok=...&amp;id=...</code>)</td></tr>
              <tr><td><code>executablePath</code></td><td>auto</td><td>Custom Chrome/Chromium binary path</td></tr>
              <tr><td><code>launchArgs</code></td><td><code>[]</code></td><td>Extra CLI flags appended to Chromium launch arguments</td></tr>
              <tr><td><code>headless</code></td><td><code>true</code></td><td>Run server Chromium in headless mode</td></tr>
              <tr><td><code>sandbox</code></td><td><code>false</code></td><td>Enable Chromium OS sandbox (default <code>false</code> for Docker/CI compatibility; recommend <code>true</code> on Linux hosts where user namespaces are available)</td></tr>
              <tr><td><code>defaultViewport</code></td><td><code>1280x800</code></td><td>Initial <code>{'{ width, height }'}</code> assigned to new sessions</td></tr>
              <tr><td><code>maxViewport</code></td><td>bounded default</td><td>Maximum <code>{'{ width, height }'}</code> accepted from client <code>resize</code> messages</td></tr>
              <tr><td><code>deviceScaleFactor</code></td><td><code>1</code></td><td>HiDPI scale factor configured on new Chromium contexts</td></tr>
              <tr><td><code>locale</code></td><td><code>&apos;en-US&apos;</code></td><td>Browser locale sent via <code>Accept-Language</code> and <code>navigator.language</code></td></tr>
              <tr><td><code>timezoneId</code></td><td>system</td><td>Optional IANA timezone ID (e.g. <code>&apos;America/Sao_Paulo&apos;</code>) emulated per session</td></tr>
              <tr><td><code>colorScheme</code></td><td>browser default</td><td>Initial <code>prefers-color-scheme</code> (<code>&apos;light&apos;</code>, <code>&apos;dark&apos;</code>, <code>&apos;no-preference&apos;</code>)</td></tr>
              <tr><td><code>userAgent</code></td><td>Chrome 131 UA</td><td>Custom User-Agent for remote pages and <code>/__bib_asset__</code></td></tr>
              <tr><td><code>ignoreHTTPSErrors</code></td><td><code>false</code></td><td>Accept self-signed / internal corporate TLS certificates inside Chromium</td></tr>
              <tr><td><code>proxy</code></td><td>—</td><td>Playwright proxy config (<code>{'{ server, bypass?, username?, password? }'}</code>) for corporate egress</td></tr>
              <tr><td><code>httpCredentials</code></td><td>—</td><td>HTTP Basic/Digest auth credentials (<code>{'{ username, password }'}</code>) for intranet portals</td></tr>
              <tr><td><code>extraHTTPHeaders</code></td><td>—</td><td>Extra HTTP headers attached to requests inside each <code>BrowserContext</code></td></tr>
              <tr><td><code>blockServerMedia</code></td><td><code>true</code></td><td>Skip fonts/media &amp; use 1x1 PNG for HTTP images on server (auto-paused on active canvas streams)</td></tr>
              <tr><td><code>preserveWebGLDrawingBuffer</code></td><td><code>true</code></td><td>Wrap WebGL <code>getContext</code> with <code>preserveDrawingBuffer: true</code> for canvas capture compatibility</td></tr>
              <tr><td><code>streamMode</code></td><td><code>&apos;auto&apos;</code></td><td><code>&apos;auto&apos;</code> tries <code>server-webrtc</code> -&gt; <code>server-canvas</code> (preserving auth/popups/storage); <code>&apos;client&apos;</code> opts into <code>native-iframe</code> first</td></tr>
              <tr><td><code>streamIceServers</code></td><td><code>[]</code></td><td>Optional STUN/TURN ICE servers for <code>server-webrtc</code></td></tr>
              <tr><td><code>shouldOffloadStream</code></td><td>—</td><td>Optional per-URL hook to override <code>streamMode</code> dynamically</td></tr>
              <tr><td><code>canvasStreamFps</code></td><td><code>12</code></td><td>Target FPS for adaptive live <code>&lt;canvas&gt;</code> streaming (<code>0</code> disables)</td></tr>
              <tr><td><code>canvasQuality</code></td><td><code>0.75</code></td><td>WebP/JPEG quality (<code>0.1</code>–<code>1.0</code>) for streamed <code>&lt;canvas&gt;</code> frames</td></tr>
              <tr><td><code>popupPolicy</code></td><td><code>&apos;same-page&apos;</code></td><td>How new-tab redirects (<code>target=&quot;_blank&quot;</code>, <code>window.open</code>) are handled</td></tr>
              <tr><td><code>onPopup</code></td><td>—</td><td>Optional per-URL override hook for new-tab / popup requests</td></tr>
              <tr><td><code>onDialog</code></td><td>—</td><td>Optional server hook to handle native JS dialogs before forwarding to the client</td></tr>
              <tr><td><code>disconnectGraceMs</code></td><td><code>120000</code></td><td>Time (ms) to keep session alive on WS drop</td></tr>
              <tr><td><code>idleTimeoutMs</code></td><td><code>1800000</code></td><td>Inactivity reaper timeout in ms (<code>0</code> disables)</td></tr>
              <tr><td><code>maxSessions</code></td><td><code>50</code></td><td>Maximum concurrent Chromium contexts</td></tr>
              <tr><td><code>fallbackPollMs</code></td><td><code>3000</code></td><td>Fallback snapshot interval (ms) for canvas or child frame updates</td></tr>
              <tr><td><code>maxWsPayloadBytes</code></td><td><code>16777216</code></td><td>Maximum accepted incoming WebSocket message size in bytes (16 MB)</td></tr>
              <tr><td><code>maxUploadBytes</code></td><td>bounded default</td><td>Maximum decoded file size allowed via <code>file_chooser_response</code></td></tr>
              <tr><td><code>maxAssetBytes</code></td><td>bounded default</td><td>Maximum bytes streamed per proxied <code>/__bib_asset__</code> response</td></tr>
              <tr><td><code>assetTimeoutMs</code></td><td>bounded default</td><td>Timeout (ms) for upstream fetches performed by <code>/__bib_asset__</code></td></tr>
              <tr><td><code>allowedOrigins</code></td><td>—</td><td>Allowed Origin allowlist enforced on WS upgrades and CORS headers for asset/download routes</td></tr>
              <tr><td><code>authorizeUpgrade</code></td><td>—</td><td>Auth gate returning <code>boolean</code> or <code>{'{ allowed, sessionId?, ownerId?, statusCode?, reason? }'}</code></td></tr>
              <tr><td><code>authorizeAssetRequest</code></td><td>—</td><td>Optional auth hook on <code>/__bib_asset__</code> and <code>/__bib_download__</code> (layered with per-session <code>tok=</code>)</td></tr>
              <tr><td><code>validateUrl</code></td><td>—</td><td>URL allow/deny policy for navigations, popups, assets, and redirect hops</td></tr>
              <tr><td><code>validateSubresources</code></td><td><code>false</code></td><td>Also enforce <code>validateUrl</code> on Chromium subresource requests</td></tr>
              <tr><td><code>allowClientContextExport</code></td><td><code>true</code></td><td>Allow client-initiated <code>export_context</code> (default <code>true</code> for <code>0.1.x</code> compat; recommend <code>false</code> when persisting server-side only)</td></tr>
              <tr><td><code>allowMirrorScripts</code></td><td><code>false</code></td><td>Allow scripts inside the mirror iframe (required for <code>darkreader</code> injection via <code>&lt;script&gt;</code>)</td></tr>
              <tr><td><code>resolveInitialContext</code></td><td>—</td><td>Pre-hydrate new sessions with saved <code>PortableUserContext</code></td></tr>
              <tr><td><code>logger</code></td><td>—</td><td>Optional structured <code>BibLogger</code> (<code>debug</code>, <code>info</code>, <code>warn</code>, <code>error</code>)</td></tr>
              <tr><td><code>onSessionEvent</code></td><td>—</td><td>Lifecycle observer for <code>created</code>, <code>resumed</code>, <code>disconnected</code>, <code>navigated</code>, <code>popup</code>, <code>stream_mode</code>, <code>context_exported</code>, <code>context_imported</code>, <code>destroyed</code> (includes <code>browser_crash</code> reason)</td></tr>
            </tbody>
          </table>
        </div>

        <h3>BibServer instance &amp; utilities</h3>
        <ul>
          <li><code>server.wsPath</code> / <code>server.assetPath</code> / <code>server.downloadPath</code> — Resolved WebSocket, asset proxy, and download paths.</li>
          <li><code>server.attach(httpServer)</code> — Attaches HTTP asset/download proxying and WS upgrades; returns <code>detach()</code>.</li>
          <li><code>server.handleHttpRequest(req, res)</code> / <code>server.handleUpgrade(req, socket, head?)</code> — Manual framework wiring.</li>
          <li><code>server.exportSessionContext(sessionId)</code> — Exports a live session&apos;s <code>PortableUserContext</code> on the backend.</li>
          <li><code>server.destroySession(sessionId)</code> / <code>server.getStats()</code> / <code>server.close()</code> — Session management &amp; graceful shutdown.</li>
          <li>SSRF &amp; low-level exports: <code>createUrlValidator</code>, <code>isPrivateIpAddress</code>, <code>BIB_PROTOCOL_VERSION</code>, <code>rewriteCssUrls</code>, <code>computeAcceptKey</code>, <code>createWsFrameDecoder</code>, <code>encodeWsFrame</code>, <code>encodeWsCloseFrame</code>, <code>validateUpgradeHeaders</code>, <code>WS_OPCODE</code>, <code>BibLogger</code>.</li>
        </ul>

        <h2>bib-browser/client — new BibClient(options)</h2>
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
              <tr><td><code>sessionId</code></td><td><code>&apos;&apos;</code></td><td>Existing session ID to attach or resume</td></tr>
              <tr><td><code>blockServerMedia</code></td><td>server default</td><td>Override server media blocking on connect</td></tr>
              <tr><td><code>popupPolicy</code></td><td>server default</td><td>Override popup policy (<code>&apos;same-page&apos;</code>, <code>&apos;notify-only&apos;</code>, <code>&apos;block&apos;</code>)</td></tr>
              <tr><td><code>streamMode</code></td><td>server default</td><td>Override offload strategy (<code>&apos;auto&apos;</code>, <code>&apos;client&apos;</code>, <code>&apos;server&apos;</code>, <code>&apos;server-webrtc&apos;</code>, <code>&apos;server-canvas&apos;</code>, <code>&apos;off&apos;</code>)</td></tr>
              <tr><td><code>canvasStreamFps</code></td><td>server default</td><td>Override target FPS for adaptive live <code>&lt;canvas&gt;</code> streaming (<code>0</code> disables)</td></tr>
              <tr><td><code>canvasQuality</code></td><td>server default</td><td>Override WebP/JPEG quality (<code>0.1</code>–<code>1.0</code>) for streamed <code>&lt;canvas&gt;</code> frames</td></tr>
              <tr><td><code>colorScheme</code></td><td>server default</td><td>Emulate <code>prefers-color-scheme</code> (<code>&apos;light&apos;</code>, <code>&apos;dark&apos;</code>, <code>&apos;no-preference&apos;</code>)</td></tr>
              <tr><td><code>forceDark</code></td><td><code>false</code></td><td>Zero-server-cost client-side smart dark-mode CSS filter on this viewport</td></tr>
              <tr><td><code>allowMirrorScripts</code></td><td><code>false</code></td><td>When <code>false</code>, mirror iframe sets CSP <code>script-src &apos;none&apos;; object-src &apos;none&apos;; base-uri &apos;none&apos;;</code> (keeps <code>allow-scripts</code> in <code>sandbox</code> strictly for <code>&lt;canvas&gt;</code> rendering); set <code>true</code> to omit that CSP <code>&lt;meta&gt;</code> for explicit <code>&lt;script&gt;</code> injection such as <code>darkreader</code></td></tr>
              <tr><td><code>autoReconnect</code></td><td><code>true</code></td><td>Reconnect automatically on unexpected WS close</td></tr>
              <tr><td><code>reconnectBaseDelayMs</code></td><td><code>400</code></td><td>Initial exponential backoff delay (ms)</td></tr>
              <tr><td><code>reconnectMaxDelayMs</code></td><td><code>8000</code></td><td>Maximum backoff delay (ms)</td></tr>
              <tr><td><code>heartbeatIntervalMs</code></td><td><code>15000</code></td><td>Heartbeat ping interval in ms (<code>0</code> disables)</td></tr>
              <tr><td><code>heartbeatTimeoutMs</code></td><td><code>10000</code></td><td>Pong wait timeout in ms before forcing reconnect</td></tr>
              <tr><td><code>WebSocket</code></td><td><code>globalThis.WebSocket</code></td><td>Custom WebSocket constructor (useful in tests or custom runtimes)</td></tr>
            </tbody>
          </table>
        </div>

        <h3>BibClient methods, getters &amp; low-level exports</h3>
        <ul>
          <li><strong>Lifecycle:</strong> <code>mount(container)</code>, <code>unmount()</code>, <code>connect(sessionId?)</code>, <code>disconnect({'{ keepSessionAlive?, autoReconnect? }'})</code>, <code>destroy()</code></li>
          <li><strong>Navigation &amp; styling:</strong> <code>navigate(url)</code>, <code>back()</code>, <code>forward()</code>, <code>reload()</code>, <code>resize(w, h)</code>, <code>setForceDark(enabled)</code>, <code>setOptions(opts)</code>, <code>getDocument()</code></li>
          <li><strong>Dialogs, uploads &amp; clipboard:</strong> <code>respondToDialog(dialogId, accept, promptText?)</code>, <code>respondToFileChooser(chooserId, files, cancelled?)</code>, <code>uploadFiles(chooserId, files)</code>, <code>writeClipboard(text)</code></li>
          <li><strong>Context:</strong> <code>exportContext(timeoutMs?)</code>, <code>importContext(ctx, {'{ navigateToLastUrl?, freshSession?, timeoutMs? }'})</code></li>
          <li><strong>Getters:</strong> <code>status</code>, <code>sessionId</code>, <code>url</code>, <code>title</code>, <code>canGoBack</code>, <code>canGoForward</code>, <code>streamMode</code>, <code>forceDark</code>, <code>resumedCount</code>, <code>stats</code></li>
          <li><strong>Low-level exports:</strong> <code>reconcileHeadStyles</code>, <code>morphChildren</code>, <code>morphNode</code>, <code>hydrateNewSubtree</code>, <code>applyForceDarkStyle</code>, <code>paintCanvasFrame</code>, <code>findCanvasByFrameAndId</code>, <code>attachMirrorEventBridge</code></li>
        </ul>

        <h2>bib-browser/react — &lt;BibViewport /&gt; &amp; useBib()</h2>
        <ul>
          <li>
            <strong><code>&lt;BibViewport /&gt;</code> props:</strong> <code>url</code> (reactive — avoids duplicate <code>navigate</code> calls when controlled via <code>onUrlChange</code>), <code>className</code>, <code>style</code>, <code>id</code>, every <code>BibClientOptions</code> field (except <code>initialUrl</code>, including <code>allowMirrorScripts</code>; dynamic option changes sync live without reconnecting), and callbacks <code>onStatusChange</code>, <code>onReady</code>, <code>onUrlChange</code>, <code>onTitleChange</code>, <code>onLoad</code>, <code>onHistoryChange</code>, <code>onStats</code>, <code>onPopup</code>, <code>onStreamModeChange</code>, <code>onDownload</code>, <code>onDialog</code>, <code>onFileChooser</code>, <code>onClipboard</code>, <code>onContext</code>, <code>onLog</code>, <code>onError</code>.
          </li>
          <li>
            <strong><code>BibViewportHandle</code> (<code>ref.current</code>):</strong> <code>navigate</code>, <code>back</code>, <code>forward</code>, <code>reload</code>, <code>resize</code>, <code>setForceDark</code>, <code>setOptions</code>, <code>getDocument</code>, <code>respondToDialog</code>, <code>respondToFileChooser</code>, <code>uploadFiles</code>, <code>writeClipboard</code>, <code>exportContext</code>, <code>importContext</code>, <code>connect</code>, <code>disconnect</code>, <code>destroy</code>, <code>getClient</code>.
          </li>
          <li>
            <strong><code>useBib(options)</code> returns:</strong> <code>containerRef</code>, reactive state (<code>status</code>, <code>sessionId</code>, <code>url</code>, <code>title</code>, <code>canGoBack</code>, <code>canGoForward</code>, <code>activeStreamMode</code>, <code>forceDark</code>, <code>resumedCount</code>, <code>stats</code>, <code>error</code>), and all imperative actions listed above.
          </li>
        </ul>

        <h2>bib-browser/protocol helpers</h2>
        <ul>
          <li><code>BIB_PROTOCOL_VERSION</code> — Current wire protocol version (<code>1</code>).</li>
          <li><code>createEmptyContext(lastUrl?)</code> — Creates a blank v1 <code>PortableUserContext</code>.</li>
          <li><code>isValidPortableContext(value)</code> — Strict runtime schema validator.</li>
          <li><code>serializeContext(ctx)</code> / <code>parseContext(raw)</code> — Validated JSON encoding and decoding.</li>
          <li><code>summarizeContext(ctx)</code> — Safe metadata counts without exposing cookie values.</li>
          <li><code>isServerMessage(value)</code> / <code>isClientMessage(value)</code> — Strict runtime guards for wire protocol frames.</li>
          <li><code>isSafeBibId(value)</code> / <code>isSafeFrameKey(value)</code> — Safe identifier validators.</li>
          <li>Additional wire types: <code>BibDialogType</code>, <code>BibDialogEvent</code>, <code>BibFileChooserEvent</code>, <code>BibUploadFile</code>, <code>BibScrollSyncEvent</code>, extended <code>BibDownloadEvent</code> (<code>downloadId?</code>, <code>downloadUrl?</code>).</li>
        </ul>

        <h2>Highlights &amp; limits</h2>
        <ul>
          <li>Nested <code>&lt;iframe&gt;</code> mirroring up to depth <strong>4</strong> (zero <code>&lt;script&gt;</code> tags injected into nested <code>srcdoc</code>; parent attaches direct event bridges).</li>
          <li>Open Shadow DOM <code>MutationObserver</code>, <code>stylesUnchanged</code> snapshot optimization, <code>scroll_sync</code>, IME composition, expanded keyboard forwarding, and canvas touch gestures.</li>
          <li>Native dialogs, file uploads, authenticated downloads (<code>/__bib_download__</code>), and bidirectional clipboard events.</li>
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
