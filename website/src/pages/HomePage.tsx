import { useState } from 'react';
import { CodeBlock } from '../components/CodeBlock';

interface HomePageProps {
  repoUrl: string;
  onOpenDocs: (pageId?: string) => void;
}

const SNIPPETS = {
  server: {
    label: 'server.mjs',
    code: `import http from 'node:http';
import express from 'express';
import { createBibServer } from 'bib/server';

const app = express();
const httpServer = http.createServer(app);

const bib = createBibServer();
bib.attach(httpServer);

httpServer.listen(3001);`,
  },
  react: {
    label: 'App.tsx',
    code: `import { useRef } from 'react';
import { BibViewport, type BibViewportHandle } from 'bib/react';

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
    code: `import { BibClient } from 'bib/client';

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
    navigator.clipboard?.writeText('npm install bib playwright-core').then(() => {
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1600);
    });
  };

  return (
    <main className="home-container">
      <section className="hero">
        <h1>Embed any website inside your web app.</h1>
        <p>
          Most sites block iframes, and streaming remote video is heavy and blurry. <code>bib</code>{' '}
          runs pages in isolated Chromium sessions on your server and streams live HTML and CSS over
          WebSocket into a bare viewport box in your frontend.
        </p>
        <div className="hero-actions">
          <button type="button" className="btn-primary" onClick={() => onOpenDocs('getting-started')}>
            Read the Docs
          </button>
          <button type="button" className="install-cmd" onClick={copyInstall}>
            <span>npm install bib playwright-core</span>
            <span className="install-copy">{copiedCmd ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      </section>

      <section className="home-section">
        <h2>Minimal by default</h2>
        <p>
          No baked-in toolbars or labels on the frontend, and no forced authentication or database on
          the backend. Plug it into your existing stack in a few lines.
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
        <h2>How it works</h2>
        <div className="steps-grid">
          <div className="step-item">
            <div className="step-num">01</div>
            <h3>Real domain on the server</h3>
            <p>
              Each session runs inside an isolated Playwright context on the site&apos;s real
              origin, so SAML, Microsoft Entra ID, reCAPTCHA, and strict cookies work normally.
            </p>
          </div>
          <div className="step-item">
            <div className="step-num">02</div>
            <h3>Live DOM &amp; CSS over WebSocket</h3>
            <p>
              Instead of video frames, the server sends structured stylesheets and keyed HTML only
              when the page changes. The client patches the DOM in place without flicker.
            </p>
          </div>
          <div className="step-item">
            <div className="step-num">03</div>
            <h3>You own the UI and sessions</h3>
            <p>
              Build your own tabs, address bars, and access controls. Save and restore complete
              authenticated user contexts (including <code>HttpOnly</code> cookies) as JSON.
            </p>
          </div>
        </div>
      </section>

      <section className="home-section">
        <h2>Compared to alternatives</h2>
        <div className="table-wrap">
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
                <td>Yes</td>
                <td>No</td>
                <td>Yes</td>
              </tr>
              <tr>
                <td>Real logins, SAML &amp; reCAPTCHA</td>
                <td>Yes</td>
                <td>Blocked by framing / SameSite</td>
                <td>Yes</td>
              </tr>
              <tr>
                <td>Text clarity on HiDPI screens</td>
                <td>Native browser text</td>
                <td>Native browser text</td>
                <td>Compressed video</td>
              </tr>
              <tr>
                <td>Idle bandwidth</td>
                <td>0 B/s</td>
                <td>0 B/s</td>
                <td>Continuous video bitrate</td>
              </tr>
              <tr>
                <td>Server video encoding CPU</td>
                <td>None</td>
                <td>None</td>
                <td>High</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section className="home-section">
        <h2>Built for production portals and intranets</h2>
        <ul className="plain-list">
          <li>
            <strong>Portable user contexts:</strong> Export cookies (including{' '}
            <code>HttpOnly</code>), <code>localStorage</code>, and <code>sessionStorage</code> as
            JSON and restore them cleanly in a new session.
          </li>
          <li>
            <strong>Automatic reconnection:</strong> Disconnected WebSockets stay alive in a 2-minute
            grace window and resume with live form and page state intact.
          </li>
          <li>
            <strong>Modern web support:</strong> Handles open Shadow DOM, nested iframes (even when
            nested frames also block embedding), <code>&lt;canvas&gt;</code>, hover menus, inner
            scroll containers, popups, and native Back/Forward history.
          </li>
          <li>
            <strong>Low-RAM server mode:</strong> Server Chromium skips fonts and media while the
            user&apos;s browser fetches real authenticated assets directly.
          </li>
          <li>
            <strong>Zero lock-in:</strong> Works with React, Vue, Svelte, Angular, or plain HTML on
            the frontend, and raw <code>node:http</code>, Express, Fastify, or Koa on the backend.
          </li>
        </ul>
        <p style={{ marginTop: 24 }}>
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
