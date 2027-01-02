# bib

[![npm version](https://img.shields.io/npm/v/bib-browser.svg)](https://www.npmjs.com/package/bib-browser)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D18.18-brightgreen.svg)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6.svg)](https://www.typescriptlang.org)
[![Docs](https://img.shields.io/badge/docs-vieirafabiog.github.io%2Fbib-0d9488.svg)](https://vieirafabiog.github.io/bib/)

Headless browser-in-browser library for Node.js and the web — focused on **low-overhead performance** and **native rendering quality**.

`bib` runs remote pages on their real domain inside isolated Chromium contexts on your server and streams live HTML and CSS over WebSocket to a bare viewport box in your frontend. Instead of encoding heavy, blurry video frames, your users get native browser text and scrolling at a fraction of the bandwidth and server cost.

| Metric | `bib` (DOM + CSS Stream) | Video / WebRTC Remote Browser |
|---|---|---|
| **Bandwidth (idle)** | **0 B/s** (event-driven) | 1.5–4 Mbps per user nonstop |
| **Bandwidth (active)** | **3–15 KB** keyed DOM patches (**up to 95% less**) | Continuous video stream |
| **Server CPU / GPU** | **0% video encoding**, no GPU required | Continuous 30–60 FPS H.264/VP8 encoding |
| **Server RAM / session** | **~50–80 MB** (Low-RAM skips server media) | ~150–250 MB + encoder buffers |
| **Visual & UX quality** | **Native HiDPI text**, real selection & scroll | Compressed pixels, softer text on Retina |
| **Framing & Auth** | Works with **`X-Frame-Options: DENY`**, SAML/SSO & reCAPTCHA | Works, but at high infra cost |

**Why use `bib` in 3 lines:**
- **Performance first:** Zero video encoding, zero idle traffic, and 2–3x lower server RAM per session.
- **Native stream quality:** Real HTML and CSS rendered at native DPI — crisp fonts, zero compression blur, zero flicker.
- **Headless & yours to control:** A bare viewport box on the frontend, raw auth/URL hooks on the backend, and portable JSON session persistence.

**Documentation & Website:** [vieirafabiog.github.io/bib](https://vieirafabiog.github.io/bib/) · **Codebase Internals:** [`docs/INTERNALS.md`](./docs/INTERNALS.md)

## Table of Contents

- [Why bib](#why-bib)
- [How It Works](#how-it-works)
- [DOM/CSS Streaming vs. Video Streaming](#domcss-streaming-vs-video-streaming)
- [Package Entrypoints](#package-entrypoints)
- [Installation](#installation)
- [Quick Start](#quick-start)
  - [1. Server (Node.js / Express)](#1-server-nodejs--express)
  - [2. React (`bib/react`)](#2-react-bibreact)
  - [3. Vanilla JavaScript (`bib/client`)](#3-vanilla-javascript-bibclient)
- [User Context Persistence](#user-context-persistence)
- [New Tabs, Popups & Login Redirects](#new-tabs-popups--login-redirects)
- [Adaptive Live `<canvas>` Streaming (RDP / VDI / Remote Desktops)](#adaptive-live-canvas-streaming-rdp--vdi--remote-desktops)
- [Per-Page Dark Mode & Custom Styling](#per-page-dark-mode--custom-styling)
- [Reconnection and Fault Tolerance](#reconnection-and-fault-tolerance)
- [Security and Access Control](#security-and-access-control)
- [Low-RAM Server Optimization](#low-ram-server-optimization)
- [API Reference](#api-reference)
  - [`bib/server`](#bibserver)
  - [`bib/client`](#bibclient)
  - [`bib/react`](#bibreact)
  - [`bib/protocol`](#bibprotocol)
- [Supported Web Features and Known Limitations](#supported-web-features-and-known-limitations)
- [Examples](#examples)
- [Architecture and Internals](#architecture-and-internals)
- [Development and Testing](#development-and-testing)
- [Contributing](#contributing)
- [License](#license)

## Why bib

Embedding third-party sites or internal corporate portals inside another web application runs into three walls:

1. **Framing headers**: Sites send `X-Frame-Options: DENY` or `Content-Security-Policy: frame-ancestors 'none'`, blocking standard `<iframe>` tags.
2. **Rewriting proxies break modern auth**: Reverse proxies that rewrite URLs onto `localhost` or your host domain break domain-bound mechanisms such as Google reCAPTCHA site keys, SAML/OIDC IdP redirects (Microsoft Entra ID, Okta, Keycloak), and strict `SameSite` cookie flows.
3. **Remote video streaming is heavy**: Streaming a remote browser via WebRTC/H.264 or JPEG screenshots requires high bandwidth, server-side GPU/CPU encoding, and produces blurry text when scaled.

`bib` takes a different path:

- Pages execute on their **real origin** inside an isolated Playwright `BrowserContext`, so SAML, SSO, reCAPTCHA, SPAs, and strict cookies work as intended.
- Instead of pixels, the server streams **structured HTML + CSSOM** over WebSocket whenever a `MutationObserver` sees a change.
- The client applies **keyed DOM morphing** and **incremental `<head>` stylesheet reconciliation**, so text stays crisp at native DPI, unchanged images and styles never flicker, and bandwidth stays in the tens of kilobytes per interaction.
- Both sides are intentionally **raw and headless**: `<BibViewport />` renders only an empty box with no toolbars, borders, or labels; `createBibServer()` ships with no built-in login system or database driver so you plug in your own.

## How It Works

```mermaid
flowchart LR
  subgraph Client["Host Browser (bib/client or bib/react)"]
    VP["Bare sandboxed iframe<br/>(Keyed DOM Morph + Head Reconciler)"]
    EB["Event Bridge<br/>(click, input, keydown, scroll, hover)"]
  end

  subgraph Server["Your Node.js Server (bib/server)"]
    WS["RFC 6455 WebSocket<br/>/__bib_ws__"]
    AP["Token-Gated Asset & Download Proxy<br/>/__bib_asset__ & /__bib_download__"]
    SM["Session Manager<br/>(FIFO Queue + 120s Grace Window)"]
    CR["Isolated Chromium BrowserContext<br/>(MutationObserver + DOM/CSS Serializer)"]
  end

  Site["Target Site (Real Domain)<br/>Google, ERP, SSO, Intranet"]

  EB -- "JSON actions (WS)" --> WS --> SM --> CR
  CR -- "Real HTTPS + cookies" --> Site
  CR -- "Structured styles[] + bodyHtml" --> SM --> WS --> VP
  VP -- "Images / fonts / CSS (?sid=...&tok=...)" --> AP -- "Attaches session cookies" --> Site
```

1. A client opens a WebSocket connection to `/__bib_ws__` (optionally passing `?sid=<sessionId>` to resume a dropped session).
2. `bib/server` creates an isolated `BrowserContext` inside a single shared Chromium process and installs a `MutationObserver` on every loaded page and open Shadow DOM root.
3. On load or DOM mutation, the server serializes the live DOM tree (assigning persistent `data-bib-id` keys), active CSSOM (`document.styleSheets` + `document.adoptedStyleSheets`, skipping redundant CSS with `stylesUnchanged`), open Shadow DOM trees, `<canvas>` snapshots, form values, and nested `<iframe>` documents (up to depth 4, zero `<script>` tags injected).
4. The client reconciles `<head>` stylesheets by key without tearing down unchanged `<style>`/`<link>` nodes, and morphs `<body>` in place using `data-bib-id` keys so focused inputs, images, and scroll positions remain undisturbed.
5. User interactions (`click`, `dblclick`, `hover`, `input`, IME composition, `contenteditable`, `change`, expanded `keydown`/`keyup`, touch-to-pointer canvas gestures, `scroll`) are forwarded over WebSocket and executed in strict FIFO order on the server frame.
6. Static assets (images, fonts, external stylesheets) are fetched directly by the client browser through `/__bib_asset__?sid=<id>&tok=<token>&url=...`, which attaches the session's real cookies and `Referer` header without exposing them to the host page. Completed downloads are served through `/__bib_download__?sid=<id>&tok=<token>&id=...`.

## DOM/CSS Streaming vs. Video Streaming

| Dimension | `bib` (DOM/CSS Streaming) | Video / Screenshot Streaming (WebRTC, VNC, CDP) |
|---|---|---|
| Bandwidth while idle | `0 B/s` (event-driven via `MutationObserver`) | Continuous video bitrate (`0.5–4 Mbps` per user) |
| Text sharpness & DPI | Native browser font rendering at any zoom/DPI | Lossy compression artifacts and blur on HiDPI |
| Server CPU per session | Low (no H.264/VP8 video encoding) | High (continuous frame capture + video encoding) |
| Server RAM per session | ~50–80 MB per active `BrowserContext` (shared process, media skipped) | ~120–250 MB (full decoded media + encoder buffers) |
| Accessibility & selection | Native DOM text selection, crisp forms, native scrollbars | Canvas/video bitmap only |
| Best suited for | Corporate portals, ERPs, intranets, dashboards, SaaS, search, docs | 60 FPS WebGL games, DRM video playback |

## Package Entrypoints

`bib-browser` ships as a single package with strict subpath isolation (ESM, CJS, and TypeScript declarations):

| Entrypoint | Runtime | Exports |
|---|---|---|
| `bib-browser` | Browser / Shared | Re-exports `bib-browser/protocol` and `bib-browser/client` (never imports `node:*` or `playwright-core`) |
| `bib-browser/protocol` | Shared | `BIB_PROTOCOL_VERSION`, `PortableUserContext` helpers (`createEmptyContext`, `isValidPortableContext`, `serializeContext`, `parseContext`, `summarizeContext`), `isServerMessage`, `isClientMessage`, `isSafeBibId`, `isSafeFrameKey`, and wire types (`BibDialogEvent`, `BibFileChooserEvent`, `BibUploadFile`, `BibScrollSyncEvent`, etc.) |
| `bib-browser/server` | Node.js >= 18.18 | `createBibServer`, `createUrlValidator`, `isPrivateIpAddress`, `rewriteCssUrls`, RFC 6455 framing utilities (`computeAcceptKey`, `createWsFrameDecoder`, `encodeWsFrame`, `encodeWsCloseFrame`, `validateUpgradeHeaders`, `WS_OPCODE`), and server types |
| `bib-browser/client` | Browser | `BibClient`, `reconcileHeadStyles`, `morphChildren`, `morphNode`, `hydrateNewSubtree`, `applyForceDarkStyle`, `paintCanvasFrame`, `findCanvasByFrameAndId`, `attachMirrorEventBridge` |
| `bib-browser/react` | React 18 / 19 | `<BibViewport />`, `useBib`, `BibViewportHandle`, `BibViewportProps`, `UseBibOptions`, `UseBibResult` |

`playwright-core` and `react` are **optional peer dependencies**:
- Backend projects need `playwright-core` (and Chromium installed via `npx playwright install chromium` or a system Chrome binary).
- Frontend React projects need `react` and do not need `playwright-core`.
- Vanilla frontend projects need no peer dependencies at all.

## Installation

Backend + React frontend in the same workspace:

```bash
npm install bib-browser playwright-core react react-dom
npx playwright install chromium
```

Or install only what each side needs:

```bash
# Backend service
npm install bib-browser playwright-core
npx playwright install chromium

# Frontend-only React app
npm install bib-browser react react-dom

# Frontend-only vanilla JS/TS app
npm install bib-browser
```

> If Google Chrome or Chromium is already installed on your server (for example `/usr/bin/google-chrome` on Linux), `bib/server` automatically falls back to it if Playwright's bundled Chromium is not present. You can also pass an explicit `executablePath` to `createBibServer()`.

## Quick Start

### 1. Server (Node.js / Express)

`bib.attach(httpServer)` attaches `/__bib_asset__`, `/__bib_download__`, and `/__bib_ws__` to any Node `http.Server` (including Express, Fastify, Koa, or raw `node:http`).

```ts
import http from 'node:http';
import express from 'express';
import { createBibServer } from 'bib-browser/server';

const app = express();
const httpServer = http.createServer(app);

const bib = createBibServer({
  blockServerMedia: true,
  disconnectGraceMs: 120_000,
});

bib.attach(httpServer);

httpServer.listen(3001, () => {
  console.log('Listening on http://localhost:3001');
});
```

If you prefer manual middleware wiring instead of `attach()`, use `bib.handleHttpRequest(req, res)` and `bib.handleUpgrade(req, socket)`:

```ts
app.use((req, res, next) => {
  bib.handleHttpRequest(req, res).then((handled) => {
    if (!handled) next();
  });
});

httpServer.on('upgrade', (req, socket) => {
  bib.handleUpgrade(req, socket);
});
```

### 2. React (`bib/react`)

`<BibViewport />` renders only an empty `<div>` containing the mirrored viewport — no toolbar, no status text, no borders. Build whatever shell your app needs around it:

```tsx
import { useRef, useState } from 'react';
import { BibViewport, type BibViewportHandle } from 'bib-browser/react';

export function BrowserBox() {
  const ref = useRef<BibViewportHandle>(null);
  const [url, setUrl] = useState('https://example.com/');
  const [input, setInput] = useState(url);
  const [canGoBack, setCanGoBack] = useState(false);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setUrl(input);
        }}
      >
        <button type="button" disabled={!canGoBack} onClick={() => ref.current?.back()}>
          Back
        </button>
        <button type="button" onClick={() => ref.current?.reload()}>
          Reload
        </button>
        <input value={input} onChange={(e) => setInput(e.target.value)} />
        <button type="submit">Go</button>
      </form>

      <div style={{ flex: 1, minHeight: 0 }}>
        <BibViewport
          ref={ref}
          endpoint="ws://localhost:3001/__bib_ws__"
          url={url}
          onUrlChange={setInput}
          onHistoryChange={(back) => setCanGoBack(back)}
        />
      </div>
    </div>
  );
}
```

If you want full reactive state (`status`, `title`, `url`, `stats`, `canGoBack`, `canGoForward`, `sessionId`) without managing separate `useState` hooks, use `useBib()`:

```tsx
import { useBib } from 'bib-browser/react';

export function EmbeddedPortal() {
  const bib = useBib({
    endpoint: '/__bib_ws__',
    initialUrl: 'https://portal.company.internal/',
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <div>
        <button disabled={!bib.canGoBack} onClick={bib.back}>Back</button>
        <button disabled={!bib.canGoForward} onClick={bib.forward}>Forward</button>
        <span>{bib.title || bib.url}</span>
      </div>
      <div ref={bib.containerRef} style={{ flex: 1, minHeight: 0 }} />
    </div>
  );
}
```

### 3. Vanilla JavaScript (`bib/client`)

`BibClient` has zero framework dependencies and works with plain HTML, Vue, Svelte, or Angular:

```ts
import { BibClient } from 'bib-browser/client';

const client = new BibClient({
  endpoint: '/__bib_ws__',
  initialUrl: 'https://example.com/',
});

client.on('load', ({ url, title }) => {
  console.log('Loaded:', title, url);
});

client.mount(document.getElementById('viewport')!);

// Later:
client.navigate('https://github.com/');
client.back();
client.destroy();
```

## User Context Persistence

A common requirement for corporate intranets and multi-tenant workspaces is letting a user sign in once inside the virtual browser, saving their authenticated context, and restoring it cleanly in future sessions.

`bib` models this through **`PortableUserContext`** — a plain JSON object containing:

- All cookies for every visited domain, **including `HttpOnly`, `Secure`, and `SameSite` cookies**
- Per-origin `localStorage` entries
- Per-origin `sessionStorage` entries (re-injected via `context.addInitScript()` before page scripts run)
- `lastUrl` and `exportedAt` metadata

### Exporting and restoring from the backend (recommended for production)

Keep sensitive `HttpOnly` cookies on your backend by exporting via `bib.exportSessionContext(sessionId)` and hydrating new sessions via `resolveInitialContext`:

```ts
import { createBibServer } from 'bib-browser/server';
import { parseContext, serializeContext } from 'bib-browser/protocol';

const bib = createBibServer({
  async resolveInitialContext(req) {
    const userId = getAuthenticatedUserId(req);
    const encryptedRow = await db.getUserBrowserContext(userId);
    return encryptedRow ? parseContext(decrypt(encryptedRow)) : null;
  },
});

// Save on demand (e.g. POST /api/browser/save-context or on logout):
const ctx = await bib.exportSessionContext(sessionId);
if (ctx) {
  await db.saveUserBrowserContext(userId, encrypt(serializeContext(ctx)));
}
```

### Exporting and restoring from the client

You can also export and restore directly through `BibClient` or `BibViewportHandle`:

```ts
// Export from current session
const ctx = await viewportRef.current?.exportContext();

// Later, destroy the old session and restore into a brand-new isolated BrowserContext
if (ctx) {
  await viewportRef.current?.importContext(ctx, {
    freshSession: true,
    navigateToLastUrl: true,
  });
}
```

> **Security note**: `PortableUserContext` contains live authentication tokens and `HttpOnly` cookies. Always encrypt serialized contexts at rest (e.g. AES-256-GCM), scope access strictly per authenticated user, and set `allowClientContextExport: false` on `createBibServer` when persisting exclusively server-side.

## New Tabs, Popups & Login Redirects

Many enterprise portals, ERPs, and SSO logins force a new tab or popup window (`target="_blank"`, `<form method="POST" target="_blank">`, `window.open(...)`, or delayed `about:blank` redirects) right after sign-in.

By default (`popupPolicy: 'same-page'`), `bib` captures every new tab inside the same viewport using a real Chromium page stack rather than closing the popup and re-navigating:

- **`<a target="_blank">` and `window.open()`** open cleanly inside the same viewport; calling `back()` closes the adopted tab and returns to the opener page.
- **`<form method="POST" target="_blank">`** keeps its `POST` payload intact (common in SAML/SSO handoffs).
- **Delayed `window.open('about:blank')` redirects** wait until the destination renders instead of flashing a blank page.
- **Self-closing OAuth popups** keep `window.opener` alive so `window.opener.postMessage(...)` succeeds; when the popup calls `window.close()`, `bib` automatically restores the opener page.

You can configure the policy globally on the server, override it per URL with `onPopup`, or change it per viewport on the client:

| Policy | Behavior |
|---|---|
| `'same-page'` *(default)* | Adopts the new tab into the active viewport while keeping the opener page alive on the session stack |
| `'notify-only'` | Closes the server popup, keeps the current page active, and emits a `popup` event with the target URL (useful if your UI opens a new custom tab) |
| `'block'` | Closes the server popup, keeps the current page active, and reports the blocked popup |

```ts
// Server: default policy + optional per-URL override
const bib = createBibServer({
  popupPolicy: 'same-page',
  onPopup({ url }) {
    if (url.includes('ads.example')) return 'block';
    return 'same-page';
  },
});
```

```tsx
// React: observe or switch popup policy per viewport
<BibViewport
  url="https://portal.company.internal/"
  popupPolicy="same-page"
  onPopup={({ url, policy, adopted }) => {
    console.log('Popup captured:', { url, policy, adopted });
  }}
/>
```

## Adaptive Live `<canvas>` Streaming (RDP / VDI / Remote Desktops)

For ordinary web pages (search engines, ERPs, dashboards, portals), `bib` streams **zero video** — only event-driven HTML and CSS patches (`0 B/s` when idle).

When a target site legitimately renders a live remote desktop or video stream inside a large `<canvas>` (such as HTML5 Windows RDP, Apache Guacamole, noVNC, TSplus, or WebGL viewers), `bib` runs an **adaptive 4-tier offload cascade** (`streamMode: 'auto'`, configurable per server, per URL, or per viewport):

| Tier | Mode | Backend Load | When Selected |
|---|---|---|---|
| **0** | `dom` | `0` video / `0 B/s` idle | Every regular HTML/CSS page without an active streaming `<canvas>` |
| **1** | `server-webrtc` | Low (direct Chromium WebRTC, **0% Node encoding**) | Default first step in `streamMode: 'auto'` — preserves 100% of server cookies, `localStorage`, popups, and storage while streaming `canvas.captureStream()` directly to the client |
| **2** | `server-canvas` | Moderate (WebP/GPU over WebSocket, `0 B/s` idle) | Automatic fallback in `'auto'` if corporate firewall blocks UDP/WebRTC, canvas uses `OffscreenCanvas`/tainted source, or `streamMode: 'server-canvas'` is set |
| **3** | `native-iframe` | **0% CPU / 0 B/s** (100% client) | Opt-in via `streamMode: 'client'` (or `shouldOffloadStream` returning `'client'`) when the streaming URL allows framing and does not depend on server session state |

Every server-backed tier includes:
- **`blob:` & WebGL compatibility:** Never intercepts in-memory `blob:` URLs (used by HTML5 RDP/VNC clients to decode tiles), preserves WebGL drawing buffers (`preserveWebGLDrawingBuffer`, default `true`), and pauses server-side image blocking while an active streaming `<canvas>` is on screen.
- **Full remote-desktop input on `<canvas>`:** Clicking or tapping a `<canvas>` focuses it and forwards `mousedown`, `mouseup`, `mousemove`, touch gestures, right-click, `wheel`, and expanded keyboard input with modifier keys (`Ctrl`, `Shift`, `Alt`, `Meta`) using normalized coordinates so scaled desktop and mobile screens click the exact target pixel.

```ts
// Server: default auto cascade (server-webrtc -> server-canvas) with optional STUN/TURN or per-URL override
const bib = createBibServer({
  streamMode: 'auto', // 'auto' | 'client' | 'server' | 'server-webrtc' | 'server-canvas' | 'off'
  streamIceServers: [{ urls: 'stun:stun.l.google.com:19302' }], // optional for cloud deployments
  shouldOffloadStream({ url, canNativeIframe }) {
    if (url.includes('legacy-rdp.internal')) return 'server-canvas';
    return canNativeIframe ? 'client' : 'auto';
  },
});
```

```tsx
// React: observe active tier or override per viewport
<BibViewport
  url="https://portal.company.internal/"
  streamMode="auto"
  onStreamModeChange={({ mode, reason }) => {
    console.log('Active stream tier:', mode, reason);
  }}
/>
```

## Per-Page Dark Mode & Custom Styling

`bib-browser` stays 100% headless (no built-in theme button), while giving you three composable primitives to enable dark mode per viewport — without touching other users or tabs:

1. **Native `colorScheme` (`'light' | 'dark' | 'no-preference'`)**: Emulates `prefers-color-scheme` on that session's Chromium pages so modern sites switch to their official dark theme.
2. **Zero-server-cost `forceDark` (`boolean`)**: Injects a lightweight smart inversion stylesheet directly inside the client mirror `<iframe>` (and counter-inverts `<img>`, `<video>`, `<picture>`, and `<canvas>` across top-level and nested frames so photos and media keep their natural colors). Toggles in `0 ms` with zero server CPU/RAM overhead.
3. **Full dynamic dark mode with [`darkreader`](https://www.npmjs.com/package/darkreader) via `getDocument()`**: For extension-grade dark mode that analyzes every CSS rule, preserves already-dark headers/sidebars, and keeps brand colors natural (instead of inverting pixels), inject `darkreader` strictly inside the mirrored `<iframe>`'s `Document` (and nested `iframe[data-bib-frame-key]` documents). `bib`'s DOM morpher automatically preserves `data-darkreader-*` attributes and `<style class="darkreader">` tags across live snapshots.

```tsx
// Option 1 & 2: Built-in primitives
<BibViewport
  ref={ref}
  url="https://erp.company.internal/"
  colorScheme={useNativeDark ? 'dark' : 'light'}
  forceDark={useFastInvert}
/>

// Toggle instantaneously on a single viewport:
ref.current?.setForceDark(true);
```

### Pluggable Dark Reader recipe (client-side, per tab, 0 server cost)

> **Important (`allowMirrorScripts`):** By default, `bib` blocks all script execution inside the mirror `<iframe>` via `<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none';">` (while keeping `allow-scripts` in `sandbox` strictly so `<canvas>` elements render their bitmaps). Injecting `darkreader` via `<script>` inside `getDocument()` requires passing `allowMirrorScripts={true}` on `<BibViewport />` (or `allowMirrorScripts: true` on `new BibClient(...)` and `createBibServer(...)`), which omits that CSP `<meta>`.

Because the mirrored viewport runs inside an `about:srcdoc` `<iframe>`, inject `darkreader/darkreader.js` into `doc.defaultView` (so it never touches your host React app) and pass a `setFetchMethod` wrapper that resolves relative `/__bib_asset__?...` URLs against `window.location.href`:

```ts
// Requires <BibViewport allowMirrorScripts={true} ... /> (and allowMirrorScripts: true on server/client)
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

    // Propagate into nested mirrored iframes (e.g. micro-frontends / ERPs)
    doc.querySelectorAll('iframe[data-bib-frame-key]').forEach((ifr) => {
      const childDoc = (ifr as HTMLIFrameElement).contentDocument;
      if (childDoc?.head && childDoc.body) applyToDoc(childDoc);
    });
  };

  applyToDoc(rootDoc);
}
```

> **Tip:** Avoid enabling both `colorScheme="dark"` and `forceDark={true}` (or Dark Reader) simultaneously on a site that already has native dark mode.

## Reconnection and Fault Tolerance

WebSocket drops (Wi-Fi switches, laptop sleep, proxy timeouts) are handled on both sides without losing the user's open page or in-memory JavaScript state:

1. **Server grace window (`disconnectGraceMs`, default `120_000 ms`)**: When a WebSocket closes unexpectedly, the server does not immediately kill the `BrowserContext`. It keeps the live session waiting for up to 2 minutes.
2. **Client heartbeat (`heartbeatIntervalMs: 15_000`, `heartbeatTimeoutMs: 10_000`)**: Detects half-open TCP connections proactively via application-level `ping`/`pong`.
3. **Exponential backoff reconnect**: The client retries automatically (`400ms`, `800ms`, `1.6s`, `3.2s`, `6.4s`, capped at `8s`) passing `?sid=<sessionId>`.
4. **Transparent resume (`resumed: true`)**: If the server session is still inside its grace window, the socket reattaches to the exact live `BrowserContext`, sends a fresh snapshot, and preserves 100% of open forms, scroll position, and JS state.
5. **Expired-session fallback (`resumed: false`)**: If the server restarted or the grace window elapsed, the client receives a fresh session and automatically navigates back to the user's last live URL (with `resolveInitialContext` restoring saved auth if configured).

To intentionally destroy the remote session immediately (for example, when closing a tab), call `client.destroy()` or unmount `<BibViewport />`, which sends `{ type: 'destroy' }` and frees server memory right away.

## Security and Access Control

`bib/server` does not hardcode an authentication scheme. Instead, it provides defense-in-depth hooks and built-in SSRF helpers so you can enforce your own security policy:

```ts
import { createBibServer, createUrlValidator } from 'bib-browser/server';

const bib = createBibServer({
  maxSessions: 50,
  idleTimeoutMs: 30 * 60_000,
  allowedOrigins: ['https://app.company.com'],
  sandbox: true, // recommended on Linux hosts where user namespaces are available
  allowClientContextExport: false, // recommended when persisting exclusively server-side
  allowMirrorScripts: false, // default: CSP script-src 'none'; object-src 'none'; base-uri 'none' (keeps allow-scripts for <canvas>)
  validateSubresources: true,

  // 1. Gate every WebSocket connection & bind session ownership
  async authorizeUpgrade(req) {
    const user = await verifySessionCookieOrJwt(req);
    if (!user) {
      return { allowed: false, statusCode: 401, reason: 'Authentication required' };
    }
    return { allowed: true, ownerId: user.id };
  },

  // 2. Optionally gate /__bib_asset__ and /__bib_download__ in addition to per-session assetToken (tok=)
  async authorizeAssetRequest(req, sessionId) {
    const user = await verifySessionCookieOrJwt(req);
    return Boolean(user && userOwnsSession(user.id, sessionId));
  },

  // 3. Built-in SSRF validator (blocks loopback, RFC 1918, link-local, 169.254.169.254, private IPv6)
  validateUrl: createUrlValidator({
    allowedProtocols: ['http:', 'https:'],
    allowPrivateNetworks: false,
    resolveDns: true,
  }),
});
```

Additional built-in isolation guarantees:

- Every session runs in its own Playwright `BrowserContext` — cookies, `localStorage`, `sessionStorage`, and HTTP cache are never shared across sessions.
- The mirrored document strips all `<script>`, `<noscript>`, CSP `<meta>`, and inline `on*` event handler attributes. With `allowMirrorScripts: false` (default), the mirror `<iframe>` enforces CSP `script-src 'none'; object-src 'none'; base-uri 'none';` (keeping `allow-scripts` in `sandbox` strictly so Chromium renders `<canvas>` bitmaps), and nested `srcdoc` iframes inject zero `<script>` tags (event bridges attach directly from the parent window).
- Every session generates a unique `assetToken` (`tok=`) required on `/__bib_asset__` and `/__bib_download__`, plus optional `authorizeAssetRequest` and `allowedOrigins` enforcement (WebSocket `Origin` check + CORS restriction).
- `validateUrl` (assisted by `createUrlValidator` / `isPrivateIpAddress`) is checked before top-level navigation, subframe/document requests, `window.open` popups, `import_context` URLs, `/__bib_asset__` requests, **every HTTP redirect hop** in the asset proxy, and subresources when `validateSubresources` is enabled.
- Chromium `sandbox` defaults to `false` for Docker/CI compatibility; enable `sandbox: true` on Linux hosts where user namespaces are available.
- `allowClientContextExport` defaults to `true` for `0.1.x` compatibility; set `allowClientContextExport: false` when persisting contexts solely on the backend.
- `maxWsPayloadBytes` (default 16 MB), `maxUploadBytes`, `maxAssetBytes`, `assetTimeoutMs`, and `maxViewport` bound resource consumption per connection.

## Low-RAM Server Optimization

By default, `blockServerMedia` is `true`:

- Server Chromium aborts `font` and `media` requests and fulfills `image` requests with a 68-byte 1x1 transparent PNG (so page `img.onload` handlers still run normally).
- The client browser downloads the real high-resolution images, SVGs, and web fonts directly through `/__bib_asset__?sid=<id>&tok=<token>&url=...`.

If a specific site draws images onto a server-side `<canvas>` using `ctx.drawImage(img, ...)` and needs real image bytes inside Chromium, you can disable media blocking globally (`createBibServer({ blockServerMedia: false })`) or per session (`client.setOptions({ blockServerMedia: false })`).

## API Reference

### `bib/server`

#### `createBibServer(options?: BibServerOptions): BibServer`

| Option | Type | Default | Description |
|---|---|---|---|
| `wsPath` | `string` | `'/__bib_ws__'` | WebSocket upgrade path |
| `assetPath` | `string` | `'/__bib_asset__'` | Token-gated asset streaming endpoint (`?sid=...&tok=...`) |
| `downloadPath` | `string` | `'/__bib_download__'` | Token-gated completed download endpoint (`?sid=...&tok=...&id=...`) |
| `executablePath` | `string` | auto-detected | Explicit Chrome/Chromium binary path |
| `launchArgs` | `string[]` | `[]` | Extra CLI arguments appended to Chromium launch flags |
| `headless` | `boolean` | `true` | Run Chromium in headless mode |
| `sandbox` | `boolean` | `false` | Enable Chromium OS sandbox (default `false` for Docker/CI compatibility; recommend `true` on Linux hosts where user namespaces are available) |
| `defaultViewport` | `{ width: number; height: number }` | `{ width: 1280, height: 800 }` | Initial viewport assigned to new sessions |
| `maxViewport` | `{ width: number; height: number }` | bounded default | Maximum viewport dimensions accepted from client `resize` |
| `deviceScaleFactor` | `number` | `1` | HiDPI scale factor configured on new Chromium contexts |
| `locale` | `string` | `'en-US'` | Browser locale |
| `timezoneId` | `string` | system | Optional IANA timezone ID (e.g. `'America/Sao_Paulo'`) emulated per session |
| `colorScheme` | `'light' \| 'dark' \| 'no-preference'` | browser default | Initial `prefers-color-scheme` emulated per session |
| `userAgent` | `string` | Chrome 131 UA | User-Agent used by Chromium and `/__bib_asset__` |
| `ignoreHTTPSErrors` | `boolean` | `false` | Accept self-signed / internal corporate TLS certificates inside Chromium |
| `proxy` | `{ server: string; bypass?: string; username?: string; password?: string }` | `undefined` | Playwright proxy configuration for corporate egress |
| `httpCredentials` | `{ username: string; password: string }` | `undefined` | HTTP Basic/Digest auth credentials for intranet portals |
| `extraHTTPHeaders` | `Record<string, string>` | `undefined` | Extra HTTP headers sent on requests inside each `BrowserContext` |
| `blockServerMedia` | `boolean` | `true` | Skip fonts/media and return 1x1 PNG for HTTP images on server Chromium (`blob:`/`data:` always allowed; auto-paused during active `<canvas>` streaming) |
| `preserveWebGLDrawingBuffer` | `boolean` | `true` | Wrap WebGL `getContext` with `preserveDrawingBuffer: true` for `<canvas>` capture compatibility |
| `streamMode` | `'auto' \| 'client' \| 'server' \| 'server-webrtc' \| 'server-canvas' \| 'off'` | `'auto'` | `'auto'` tries `server-webrtc` -> `server-canvas` (preserving auth/popups/storage); `'client'` opts into `native-iframe` first |
| `streamIceServers` | `BibIceServer[]` | `[]` | Optional STUN/TURN ICE servers for `server-webrtc` (empty array works on localhost/LAN) |
| `shouldOffloadStream` | `(info) => BibStreamModePreference \| void \| Promise<...>` | `undefined` | Optional per-URL hook to override `streamMode` dynamically |
| `canvasStreamFps` | `number` | `12` | Adaptive target FPS for live `<canvas>` streaming (`0` disables; active only when a large `<canvas>` is on screen) |
| `canvasQuality` | `number` | `0.75` | WebP/JPEG encoding quality (`0.1`–`1.0`) for streamed `<canvas>` frames |
| `popupPolicy` | `'same-page' \| 'notify-only' \| 'block'` | `'same-page'` | How new-tab redirects (`target="_blank"`, `window.open`) are handled |
| `onPopup` | `(info: { sessionId, url, policy }) => BibPopupPolicy \| void \| Promise<...>` | `undefined` | Optional hook to inspect or override `popupPolicy` per new-tab URL |
| `onDialog` | `(info) => ...` | `undefined` | Optional server hook to handle native JS dialogs (`alert`/`confirm`/`prompt`/`beforeunload`) before forwarding to the client |
| `disconnectGraceMs` | `number` | `120_000` | Grace window (ms) before destroying a disconnected session |
| `idleTimeoutMs` | `number` | `1_800_000` | Inactivity timeout (ms) before reaping a session (`0` disables) |
| `maxSessions` | `number` | `50` | Maximum concurrent live `BrowserContext` sessions |
| `fallbackPollMs` | `number` | `3_000` | Fallback snapshot check interval (ms) for `<canvas>`/child frames |
| `maxWsPayloadBytes` | `number` | `16_777_216` | Maximum incoming WebSocket message size in bytes |
| `maxUploadBytes` | `number` | bounded default | Maximum decoded upload size allowed via `file_chooser_response` |
| `maxAssetBytes` | `number` | bounded default | Maximum bytes streamed per proxied `/__bib_asset__` response |
| `assetTimeoutMs` | `number` | bounded default | Timeout (ms) for upstream asset proxy fetches |
| `allowedOrigins` | `string[]` | `undefined` | Origin allowlist enforced on WebSocket upgrades and CORS headers for asset/download routes |
| `authorizeUpgrade` | `(req) => UpgradeAuthResult \| Promise<...>` | `undefined` | Optional auth gate executed before accepting WS upgrades |
| `authorizeAssetRequest` | `(req, sessionId) => boolean \| Promise<boolean>` | `undefined` | Optional auth gate on `/__bib_asset__` and `/__bib_download__` (layered with per-session `tok=`) |
| `validateUrl` | `(url, sessionId) => boolean \| Promise<boolean>` | `undefined` | Optional URL allow/deny policy (SSRF protection; re-checked on every redirect hop) |
| `validateSubresources` | `boolean` | `false` | Extend `validateUrl` enforcement to Chromium subresource requests |
| `allowClientContextExport` | `boolean` | `true` | Allow client-initiated `export_context` (default `true` for `0.1.x` compat; recommend `false` when persisting exclusively server-side) |
| `allowMirrorScripts` | `boolean` | `false` | Allow scripts inside the mirror `<iframe>` (required if injecting `darkreader` via `<script>`) |
| `resolveInitialContext` | `(req, sessionId) => PortableUserContext \| null \| Promise<...>` | `undefined` | Pre-hydrates new sessions with a stored `PortableUserContext` |
| `logger` | `BibLogger` | `undefined` | Optional structured logger (`debug`, `info`, `warn`, `error`) |
| `onSessionEvent` | `(event: BibSessionLifecycleEvent) => void` | `undefined` | Observer for `created`, `resumed`, `disconnected`, `navigated`, `popup`, `stream_mode`, `context_exported`, `context_imported`, `destroyed` |

#### `UpgradeAuthResult` (returned by `authorizeUpgrade`)

Return a `boolean`, or an object `{ allowed: boolean; sessionId?: string; ownerId?: string; statusCode?: number; reason?: string }`. Supplying `sessionId` lets your backend pin or override the client's `?sid=` query parameter, and `ownerId` binds the session to an authenticated user to prevent session hijacking on reconnect.

#### `BibSessionLifecycleEvent` (passed to `onSessionEvent`)

| `type` | Fields |
|---|---|
| `'created'` | `{ sessionId }` |
| `'resumed'` | `{ sessionId }` |
| `'disconnected'` | `{ sessionId, graceMs }` |
| `'navigated'` | `{ sessionId, url }` |
| `'popup'` | `{ sessionId, url, policy, adopted }` |
| `'stream_mode'` | `{ sessionId, mode, url?, reason? }` |
| `'context_exported'` | `{ sessionId, cookieCount, originCount }` |
| `'context_imported'` | `{ sessionId, cookieCount, originCount }` |
| `'destroyed'` | `{ sessionId, reason: 'client' \| 'grace_expired' \| 'idle' \| 'api' \| 'shutdown' \| 'browser_crash' }` |

#### `BibServer` properties & methods

- `server.wsPath` / `server.assetPath` / `server.downloadPath` — Resolved WebSocket, asset proxy, and download paths.
- `server.attach(httpServer)` — Attaches HTTP asset/download proxying (ahead of existing Express/Fastify listeners) and WebSocket upgrade handling. Returns a `detach()` function.
- `server.handleHttpRequest(req, res)` — Returns `Promise<boolean>` (`true` if handled).
- `server.handleUpgrade(req, socket, head?)` — Returns `boolean` (`true` if handled).
- `server.exportSessionContext(sessionId)` — Exports a live session's `PortableUserContext` directly on the server.
- `server.destroySession(sessionId)` — Immediately closes and removes a session.
- `server.getStats()` — Returns `BibServerStats`: `{ activeSessions, connectedSessions, disconnectedGraceSessions, browserConnected }`.
- `server.close()` — Destroys all active sessions, stops timers, and shuts down Chromium.

#### Additional `bib-browser/server` utility exports

- `createUrlValidator(options?: BibUrlValidatorOptions)` / `isPrivateIpAddress(hostnameOrIp)` — Built-in SSRF validation helpers blocking private, loopback, link-local, and metadata IP ranges.
- `BIB_PROTOCOL_VERSION`
- `rewriteCssUrls(cssText, baseUrl, assetPrefix, sessionId)` — Rewrites `url(...)` and `@import` references in CSS stylesheets to route through the authenticated asset proxy.
- `computeAcceptKey`, `createWsFrameDecoder`, `encodeWsFrame`, `encodeWsCloseFrame`, `validateUpgradeHeaders`, `WS_OPCODE` — Zero-dependency RFC 6455 WebSocket framing & upgrade validation primitives.
- `BibLogger` — Structured logger interface.

### `bib/client`

#### `new BibClient(options?: BibClientOptions)`

| Option | Type | Default | Description |
|---|---|---|---|
| `endpoint` | `string` | `'/__bib_ws__'` | Relative WS path or full `ws://` / `wss://` URL |
| `initialUrl` | `string` | `undefined` | URL opened automatically once connected |
| `initialContext` | `PortableUserContext` | `undefined` | Context imported immediately on first fresh connect |
| `sessionId` | `string` | `''` | Optional session ID to attach or resume |
| `blockServerMedia` | `boolean` | server default | Override server media blocking on connect |
| `popupPolicy` | `'same-page' \| 'notify-only' \| 'block'` | server default | Override server new-tab / popup handling policy on connect |
| `streamMode` | `BibStreamModePreference` | server default | Override streaming offload strategy (`'auto'`, `'client'`, `'server'`, `'server-webrtc'`, `'server-canvas'`, `'off'`) |
| `canvasStreamFps` | `number` | server default | Override target FPS for adaptive live `<canvas>` streaming (`0` disables) |
| `canvasQuality` | `number` | server default | Override WebP/JPEG encoding quality (`0.1`–`1.0`) for `<canvas>` frames |
| `colorScheme` | `'light' \| 'dark' \| 'no-preference'` | server default | Emulate `prefers-color-scheme` for this session |
| `forceDark` | `boolean` | `false` | Apply zero-server-cost client-side smart dark-mode CSS filter on this viewport |
| `allowMirrorScripts` | `boolean` | `false` | When `false`, mirror iframe sets CSP `script-src 'none'; object-src 'none'; base-uri 'none';` (keeps `allow-scripts` in `sandbox` strictly for `<canvas>` rendering); set `true` to omit that CSP `<meta>` for explicit `<script>` injection (such as `darkreader`) |
| `autoReconnect` | `boolean` | `true` | Reconnect automatically on unexpected disconnects |
| `reconnectBaseDelayMs` | `number` | `400` | Initial exponential backoff delay |
| `reconnectMaxDelayMs` | `number` | `8_000` | Maximum backoff delay |
| `heartbeatIntervalMs` | `number` | `15_000` | Heartbeat ping interval (`0` disables) |
| `heartbeatTimeoutMs` | `number` | `10_000` | Pong timeout before forcing reconnect |
| `WebSocket` | `typeof WebSocket` | `globalThis.WebSocket` | Custom WebSocket constructor (e.g. for tests) |

#### `BibClient` methods

- **Lifecycle**:
  - `mount(container: HTMLElement): this` — Mounts the bare sandboxed mirror `<iframe>` and connects.
  - `unmount(): void` — Detaches the DOM `<iframe>` without destroying the server session.
  - `connect(sessionId?: string): void` — Opens or resumes a WebSocket connection.
  - `disconnect(options?: { keepSessionAlive?: boolean; autoReconnect?: boolean }): void` — Closes the WebSocket transport (keeps server session alive inside grace window by default).
  - `destroy(): void` — Permanently destroys the client, terminates the remote session, and clears listeners/timers.
- **Navigation & Viewport**:
  - `navigate(url: string): void`
  - `back(): void` / `forward(): void` / `reload(): void`
  - `resize(width: number, height: number): void` (also driven automatically by `ResizeObserver`)
  - `setForceDark(enabled: boolean): void` — Instant `0 ms` client-side toggle.
  - `setOptions({ blockServerMedia?, popupPolicy?, streamMode?, colorScheme?, forceDark?, canvasStreamFps?, canvasQuality? }): void`
  - `getDocument(): Document | null` — Returns the live mirrored `<iframe>`'s `Document` for custom CSS or `darkreader` integration.
- **Dialogs, File Uploads & Clipboard**:
  - `respondToDialog(dialogId: string, accept: boolean, promptText?: string): void`
  - `respondToFileChooser(chooserId: string, files: BibUploadFile[], cancelled?: boolean): void`
  - `uploadFiles(chooserId: string, files: FileList | File[]): Promise<void>`
  - `writeClipboard(text: string): void`
- **Context Persistence**:
  - `exportContext(timeoutMs = 10_000): Promise<PortableUserContext | null>`
  - `importContext(context: PortableUserContext, options?: { navigateToLastUrl?: boolean; freshSession?: boolean; timeoutMs?: number }): Promise<boolean>`
- **Getters**: `status`, `sessionId`, `url`, `title`, `canGoBack`, `canGoForward`, `streamMode`, `forceDark`, `resumedCount`, `stats`.

#### `BibClient` events (`client.on(event, listener)`)

Returns an unsubscribe function `() => void`.

| Event | Payload | Description |
|---|---|---|
| `'status'` | `{ status: BibConnectionStatus; attempt?: number }` | Connection lifecycle change (`idle`, `connecting`, `ready`, `reconnecting`, `closed`, `error`) |
| `'ready'` | `{ sessionId: string; resumed: boolean; url?: string }` | Session ready or transparently resumed after a drop |
| `'navigate'` | `{ url: string }` | Top-level navigation started |
| `'load'` | `{ url: string; title: string; isNavigation: boolean }` | Snapshot applied to the mirror viewport |
| `'history'` | `{ canGoBack: boolean; canGoForward: boolean }` | Navigation history state updated |
| `'popup'` | `{ url: string; policy: BibPopupPolicy; adopted: boolean }` | New tab / popup triggered by remote page |
| `'stream_mode'` | `{ mode: BibActiveStreamMode; url?: string; reason?: string }` | Active tier changed (`dom`, `native-iframe`, `server-webrtc`, `server-canvas`) |
| `'stats'` | `{ bytes, nodeCount, serializeMs, updates, mediaBlockedCount }` | Per-snapshot performance telemetry |
| `'download'` | `{ filename: string; url: string; downloadId?: string; downloadUrl?: string }` | Remote page triggered a file download (served via token-gated `/__bib_download__`) |
| `'dialog'` | `{ dialogId: string; dialogType: BibDialogType; message: string; defaultValue?: string }` | Remote page opened an `alert`, `confirm`, `prompt`, or `beforeunload` dialog |
| `'file_chooser'` | `{ chooserId: string; multiple: boolean; accept?: string }` | Remote page opened a file chooser |
| `'clipboard'` | `{ text: string }` | Text copied on the remote page |
| `'context'` | `{ action: 'exported' \| 'imported'; cookieCount; originCount; context?; ok? }` | Context export/import completion |
| `'log'` | `{ level: 'info' \| 'warn' \| 'error'; message: string }` | Diagnostic messages (reconnection, fallbacks, etc.) |
| `'error'` | `{ code?: string; message: string }` | Server or transport error |

#### Low-level `bib-browser/client` exports

For advanced custom renderers, `bib-browser/client` also exports: `reconcileHeadStyles`, `morphChildren`, `morphNode`, `hydrateNewSubtree`, `applyForceDarkStyle`, `paintCanvasFrame`, `findCanvasByFrameAndId`, and `attachMirrorEventBridge`.

### `bib/react`

#### `<BibViewport />` props (`BibViewportProps`)

Renders a single bare `<div>` (`width: 100%; height: 100%`) with zero UI chrome:

- **Layout & Navigation**: `url` (reactive — safe for controlled `<BibViewport url={url} onUrlChange={setUrl} />` without triggering duplicate `navigate` calls), `className`, `style`, `id`
- **All `BibClientOptions` (except `initialUrl`)**: `endpoint`, `initialContext`, `sessionId`, `blockServerMedia`, `popupPolicy`, `streamMode`, `colorScheme`, `forceDark`, `allowMirrorScripts`, `canvasStreamFps`, `canvasQuality`, `autoReconnect`, `reconnectBaseDelayMs`, `reconnectMaxDelayMs`, `heartbeatIntervalMs`, `heartbeatTimeoutMs`, `WebSocket`. Changing `blockServerMedia`, `popupPolicy`, `streamMode`, `colorScheme`, `forceDark`, `canvasStreamFps`, or `canvasQuality` updates the live session dynamically without reconnecting.
- **Callbacks**: `onStatusChange(status, attempt?)`, `onReady(payload)`, `onUrlChange(url)`, `onTitleChange(title)`, `onLoad(payload)`, `onHistoryChange(canGoBack, canGoForward)`, `onStats(stats)`, `onPopup(popup)`, `onStreamModeChange(event)`, `onDownload(download)`, `onDialog(dialog)`, `onFileChooser(chooser)`, `onClipboard(ev)`, `onContext(event)`, `onLog(level, message)`, `onError(error)`.

#### `BibViewportHandle` (`ref.current`)

Exposes all imperative controls: `navigate(url)`, `back()`, `forward()`, `reload()`, `resize(width, height)`, `setForceDark(enabled)`, `setOptions(opts)`, `getDocument()`, `respondToDialog(dialogId, accept, promptText?)`, `respondToFileChooser(chooserId, files, cancelled?)`, `uploadFiles(chooserId, files)`, `writeClipboard(text)`, `exportContext(timeoutMs?)`, `importContext(context, options?)`, `connect(sessionId?)`, `disconnect(options?)`, `destroy()`, and `getClient()`.

#### `useBib(options?: UseBibOptions): UseBibResult`

Accepts all `BibClientOptions` plus callbacks (`onStatusChange`, `onReady`, `onNavigate`, `onLoad`, `onHistoryChange`, `onStats`, `onPopup`, `onStreamModeChange`, `onDownload`, `onDialog`, `onFileChooser`, `onClipboard`, `onContext`, `onLog`, `onError`) and returns:

- **Ref**: `containerRef` — attach to any empty container `<div>`.
- **Reactive state**: `status`, `sessionId`, `url`, `title`, `canGoBack`, `canGoForward`, `activeStreamMode`, `forceDark`, `resumedCount`, `stats`, `error`.
- **Actions**: `navigate`, `back`, `forward`, `reload`, `resize`, `setForceDark`, `setOptions`, `getDocument`, `respondToDialog`, `respondToFileChooser`, `uploadFiles`, `writeClipboard`, `exportContext`, `importContext`, `connect`, `disconnect`, `destroy`, `getClient`.

### `bib/protocol`

- `BIB_PROTOCOL_VERSION` (`1`)
- `createEmptyContext(lastUrl?: string): PortableUserContext`
- `isValidPortableContext(value: unknown): value is PortableUserContext`
- `serializeContext(context: PortableUserContext): string`
- `parseContext(raw: string): PortableUserContext`
- `summarizeContext(context: PortableUserContext): PortableContextSummary` (`{ exportedAt, lastUrl?, cookieCount, localStorageOriginCount, sessionStorageOriginCount }`)
- `isServerMessage(value: unknown)` / `isClientMessage(value: unknown)` (strict runtime field guards)
- `isSafeBibId(value: unknown)` / `isSafeFrameKey(value: unknown)`
- Shared types: `PortableUserContext`, `PortableCookie`, `PortableOriginStorage`, `PortableStorageState`, `BibConnectionStatus`, `BibColorScheme`, `BibPopupPolicy`, `BibPopupEvent`, `BibStreamModePreference`, `BibActiveStreamMode`, `BibStreamModeEvent`, `BibIceServer`, `BibStreamStats`, `BibDownloadEvent`, `BibDialogType`, `BibDialogEvent`, `BibFileChooserEvent`, `BibUploadFile`, `BibScrollSyncEvent`, `BibLogLevel`, `SerializedStyleEntry`, `ClientToServerMessage`, `ServerToClientMessage`.

## Supported Web Features and Known Limitations

### Supported
- Full modern HTML5, CSS3, CSS Grid/Flexbox, SVG, web fonts, responsive layouts
- JavaScript frameworks (React, Angular, Vue, Svelte, Lit, Web Components) running natively on their real domain
- Bypassing `X-Frame-Options` (`DENY` / `SAMEORIGIN`) and `Content-Security-Policy: frame-ancestors`
- Nested `<iframe>` documents (up to **4** levels deep), including nested XFO/CSP-blocked iframes with direct parent-attached event bridges (zero `<script>` tags injected in nested `srcdoc`)
- Open Shadow DOM (`mode: 'open'`) including `adoptedStyleSheets`, live `MutationObserver` tracking, and shadow DOM interactions
- `stylesUnchanged` snapshot optimization (skips redundant CSS payloads across DOM-only updates) and `scroll_sync` for programmatic remote scrolls
- Adaptive live `<canvas>` streaming (`server-webrtc` -> `server-canvas` by default; opt-in `native-iframe` via `streamMode: 'client'`), full pointer/touch/right-click/wheel/expanded keyboard input for HTML5 RDP/VNC/Windows remote desktops, `<input>`, `<textarea>`, `<select>`, checkboxes, radios, `contenteditable`, and IME composition
- Click, double-click, hover menus, expanded keyboard forwarding, window and inner container scrolling
- Native dialogs (`alert`, `confirm`, `prompt`, `beforeunload`), file uploads (`file_chooser` / `uploadFiles`), authenticated downloads (`downloadUrl` on `/__bib_download__`), and clipboard sync (`clipboard` / `writeClipboard`)
- `window.open` / `target="_blank"` / `<form method="POST" target="_blank">` same-page popup adoption (configurable via `popupPolicy` and `onPopup`), self-closing OAuth popup return, and native `back()`/`forward()`/`reload()`
- Full session persistence (`HttpOnly` cookies + `localStorage` + `sessionStorage`)

### Known Limitations
- **Closed Shadow DOM (`mode: 'closed'`)**: Not inspectable by standard DOM APIs, so closed shadow roots cannot be serialized from inside the page.
- **60 FPS WebGL / DRM Video**: Live `<canvas>` streaming targets responsive desktop/VDI work (~10–15 FPS WebP, `0 B/s` idle) rather than 60 FPS gaming streams, and Widevine/FairPlay DRM media is out of scope.
- **Server-side Chromium footprint**: Each active session holds a Playwright `BrowserContext` (~50–80 MB RAM). Use `maxSessions`, `idleTimeoutMs`, and `disconnectGraceMs` to size capacity for your deployment.
- **Same-origin host proxying**: When deploying behind a reverse proxy (Nginx, Caddy, Cloudflare, ALB), make sure WebSocket upgrades are enabled on `wsPath` (`/__bib_ws__`) and HTTP requests to `assetPath` (`/__bib_asset__`) and `downloadPath` (`/__bib_download__`) are routed to the same server instance (sticky sessions if scaling horizontally across multiple Node instances).

## Examples

- [`examples/basic-express-react`](./examples/basic-express-react) — Minimal Express backend + React `<BibViewport />` with a custom address bar.
- [`examples/intranet-context-save`](./examples/intranet-context-save) — Zero-framework Node.js + vanilla `BibClient` saving and auto-restoring per-user `PortableUserContext` JSON on the server.

## Architecture and Internals

For a detailed module-by-module walkthrough of the codebase — including the wire protocol, RFC 6455 frame decoder, live DOM/CSSOM serializer, keyed morphing algorithm, and session lifecycle — see [`docs/INTERNALS.md`](./docs/INTERNALS.md).

## Development and Testing

```bash
npm install
npm run typecheck   # Strict TypeScript check
npm test            # Vitest unit tests (protocol, server, client, react)
npm run build       # Dual ESM + CJS + .d.ts build via tsup
npm run test:e2e    # Self-contained 11-scenario Playwright E2E suite
```

## Contributing

Bug reports, test cases, and pull requests are welcome. Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`docs/INTERNALS.md`](./docs/INTERNALS.md) before opening a PR. For security vulnerabilities, see [`SECURITY.md`](./SECURITY.md).

## License

MIT — see [`LICENSE`](./LICENSE).
