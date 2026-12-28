import { useState } from 'react';
import { CodeBlock } from '../components/CodeBlock';
import {
  ContextPersistenceMockup,
  DomVsVideoMockup,
  LiveFlowPreview,
  ScaleComparisonCard,
  UseCaseWireframes,
} from '../components/HomeMockups';

interface HomePageProps {
  repoUrl: string;
  onOpenDocs: (pageId?: string) => void;
}

const SNIPPETS = {
  server: {
    label: 'server.mjs',
    code: `import http from 'node:http';
import express from 'express';
import { createBibServer } from 'bibi-browser/server';

const app = express();
const httpServer = http.createServer(app);

const bib = createBibServer();
bib.attach(httpServer);

httpServer.listen(3001);`,
  },
  react: {
    label: 'App.tsx',
    code: `import { useRef } from 'react';
import { BibViewport, type BibViewportHandle } from 'bibi-browser/react';

export function App() {
  const ref = useRef<BibViewportHandle>(null);

  return (
    <div style={{ width: '100%', height: '640px' }}>
      <BibViewport
        ref={ref}
        endpoint="ws://localhost:3001/__bib_ws__"
        url="https://example.com/"
      />
    </div>
  );
}`,
  },
  vanilla: {
    label: 'main.ts',
    code: `import { BibClient } from 'bibi-browser/client';

const client = new BibClient({
  endpoint: 'ws://localhost:3001/__bib_ws__',
  initialUrl: 'https://example.com/',
});

client.mount(document.getElementById('viewport')!);`,
  },
} as const;

export function HomePage({ repoUrl, onOpenDocs }: HomePageProps) {
  const [activeTab, setActiveTab] = useState<'server' | 'react' | 'vanilla'>('react');
  const [copiedCmd, setCopiedCmd] = useState(false);

  const copyInstall = () => {
    navigator.clipboard?.writeText('npm install bibi-browser playwright-core').then(() => {
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1600);
    });
  };

  return (
    <main className="home-container">
      <section className="hero">
        <h1>Embed any website inside your web app — without streaming video.</h1>
        <p>
          Built for <strong>performance</strong> and <strong>native rendering quality</strong>.{' '}
          <code>bib</code> runs pages on their real domain on your server and streams live HTML and
          CSS over WebSocket — giving your users sharp native text and smooth scrolling instead of
          heavy, blurry remote video.
        </p>
        <div className="hero-actions">
          <button type="button" className="btn-primary" onClick={() => onOpenDocs('getting-started')}>
            Read the Docs
          </button>
          <button type="button" className="install-cmd" onClick={copyInstall}>
            <span>npm install bibi-browser playwright-core</span>
            <span className="install-copy">{copiedCmd ? 'Copied' : 'Copy'}</span>
          </button>
        </div>

        <div className="hero-metrics" aria-label="Performance and quality highlights">
          <div className="hero-metric">
            <span className="hm-value txt-green">Up to 95% less bandwidth</span>
            <span className="hm-label">0 B/s idle · 3–15 KB DOM patches vs. 2–4 Mbps video</span>
          </div>
          <div className="hero-metric">
            <span className="hm-value txt-blue">0% video encoding CPU</span>
            <span className="hm-label">No H.264/WebRTC capture loops or server GPUs</span>
          </div>
          <div className="hero-metric">
            <span className="hm-value txt-violet">Native HiDPI quality</span>
            <span className="hm-label">Crisp real text, native selection &amp; smooth scroll</span>
          </div>
          <div className="hero-metric">
            <span className="hm-value txt-amber">2–3x lower server RAM</span>
            <span className="hm-label">~50–80 MB/session · bypasses XFO: DENY &amp; keeps SSO</span>
          </div>
        </div>
      </section>

      <section className="hero-preview">
        <LiveFlowPreview />
      </section>

      <section className="home-section">
        <h2>Why stream DOM &amp; CSS instead of video?</h2>
        <p>
          Traditional remote browsers capture the screen 30–60 times per second and encode a video
          feed for every user. <code>bib</code> skips pixels completely and sends only real HTML
          and CSS when the page actually changes — giving you dramatic savings in infrastructure
          and a much sharper user experience.
        </p>

        <div className="gains-grid">
          <div className="gain-card gain-green">
            <div className="gain-metric">Up to 95% less bandwidth</div>
            <h3>0 B/s while reading</h3>
            <p>
              An open dashboard sitting idle uses zero network traffic. A click or form update sends
              only a few kilobytes of HTML instead of a continuous 2–4 Mbps video stream.
            </p>
          </div>
          <div className="gain-card gain-blue">
            <div className="gain-metric">0% video encoding CPU</div>
            <h3>No GPUs or WebRTC servers</h3>
            <p>
              Skipping H.264/VP8 encoding and frame capture removes the biggest server bottleneck,
              letting standard CPU-only Node.js servers host far more users.
            </p>
          </div>
          <div className="gain-card gain-violet">
            <div className="gain-metric">2–3x lower server RAM</div>
            <h3>Low-RAM media offloading</h3>
            <p>
              Server Chromium skips downloading images, fonts, and media (~50–80 MB per session)
              while your user&apos;s browser fetches real authenticated assets directly.
            </p>
          </div>
          <div className="gain-card gain-amber">
            <div className="gain-metric">Native HiDPI clarity</div>
            <h3>Real text, real scrolling</h3>
            <p>
              Users read crisp browser fonts at any zoom level, select and copy text natively, and
              scroll smoothly without video compression blur or rebuffering.
            </p>
          </div>
        </div>

        <ScaleComparisonCard />

        <div style={{ marginTop: 22 }}>
          <DomVsVideoMockup />
        </div>

        <div className="table-wrap" style={{ marginTop: 28 }}>
          <table>
            <thead>
              <tr>
                <th></th>
                <th>bib (DOM/CSS Stream)</th>
                <th>Standard iframe</th>
                <th>Video / WebRTC Stream</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Works with X-Frame-Options: DENY</td>
                <td><strong className="txt-green">Yes</strong></td>
                <td>No</td>
                <td>Yes</td>
              </tr>
              <tr>
                <td>Real logins, SAML &amp; reCAPTCHA</td>
                <td><strong className="txt-green">Yes</strong></td>
                <td>Blocked by framing / SameSite</td>
                <td>Yes</td>
              </tr>
              <tr>
                <td>Text clarity on HiDPI screens</td>
                <td><strong className="txt-green">Native browser text</strong></td>
                <td>Native browser text</td>
                <td>Compressed video</td>
              </tr>
              <tr>
                <td>Idle bandwidth per user</td>
                <td><strong className="txt-green">0 B/s</strong></td>
                <td>0 B/s</td>
                <td>1.5–4 Mbps nonstop</td>
              </tr>
              <tr>
                <td>Server video encoding / GPU</td>
                <td><strong className="txt-green">None</strong></td>
                <td>None</td>
                <td>High</td>
              </tr>
              <tr>
                <td>Copy text &amp; native scrollbars</td>
                <td><strong className="txt-green">Native</strong></td>
                <td>Native</td>
                <td>Requires clipboard / canvas hacks</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="home-section">
        <h2>Where teams use bib</h2>
        <p>
          Built for applications that need external or internal web tools to run seamlessly inside
          their own product shell.
        </p>
        <UseCaseWireframes />
      </section>

      <section className="home-section">
        <h2>Minimal and headless by default</h2>
        <p>
          No baked-in toolbars, status labels, or branding on the frontend, and no forced login
          system or database on the backend. Drop it into your stack in a few lines and build the
          exact interface you want.
        </p>
        <div className="code-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'react'}
            className={`code-tab ${activeTab === 'react' ? 'active' : ''}`}
            onClick={() => setActiveTab('react')}
          >
            React
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'server'}
            className={`code-tab ${activeTab === 'server' ? 'active' : ''}`}
            onClick={() => setActiveTab('server')}
          >
            Node.js Server
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'vanilla'}
            className={`code-tab ${activeTab === 'vanilla' ? 'active' : ''}`}
            onClick={() => setActiveTab('vanilla')}
          >
            Vanilla JS
          </button>
        </div>
        <CodeBlock
          attachedTop
          label={SNIPPETS[activeTab].label}
          code={SNIPPETS[activeTab].code}
        />
      </section>

      <section className="home-section">
        <h2>Save a user&apos;s login once, reuse it across sessions</h2>
        <p>
          Export a live session&apos;s complete state — including <code>HttpOnly</code> cookies,{' '}
          <code>localStorage</code>, and <code>sessionStorage</code> — as plain JSON. Encrypt and
          store it in your own database, then hydrate new sessions automatically when the user comes
          back.
        </p>
        <ContextPersistenceMockup />
      </section>

      <section className="home-section">
        <h2>Everything included in one small package</h2>
        <ul className="plain-list">
          <li>
            <strong>Four clean entrypoints:</strong> <code>bib/server</code> for Node.js,{' '}
            <code>bib/client</code> for vanilla JS, <code>bib/react</code> for React 18/19, and{' '}
            <code>bib/protocol</code> for shared TypeScript types.
          </li>
          <li>
            <strong>Zero-flicker updates:</strong> Active stylesheets are reconciled by key without
            reloading, and DOM nodes match by persistent IDs so focused inputs and images never jump.
          </li>
          <li>
            <strong>Modern web support:</strong> Open Shadow DOM, nested iframes (even when nested
            frames also block embedding), <code>&lt;canvas&gt;</code>, hover menus, inner scroll
            containers, <code>contenteditable</code>, popups, and native Back/Forward history.
          </li>
          <li>
            <strong>Automatic reconnection:</strong> Disconnected WebSockets stay alive in a
            2-minute grace window on the server and resume seamlessly without losing open forms.
          </li>
          <li>
            <strong>Security hooks built in:</strong> Plug your existing auth into{' '}
            <code>authorizeUpgrade</code> and enforce SSRF/domain rules with{' '}
            <code>validateUrl</code>.
          </li>
        </ul>
        <p style={{ marginTop: 28 }}>
          <button type="button" className="btn-primary" onClick={() => onOpenDocs('introduction')}>
            Explore Full Documentation
          </button>{' '}
          <a
            href={`${repoUrl}/blob/main/docs/INTERNALS.md`}
            target="_blank"
            rel="noreferrer"
            style={{ marginLeft: 14, fontSize: 14 }}
          >
            Read Codebase Internals &rarr;
          </a>
        </p>
      </section>
    </main>
  );
}
