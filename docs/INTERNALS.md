# Codebase Internals

This document explains how `bib` works under the hood, module by module, for
developers reading the source code, debugging edge cases, or contributing changes.

## Repository Layout

```text
src/
├── index.ts                  # Browser-safe root barrel (protocol + client)
├── protocol/
│   ├── context.ts            # PortableUserContext schema, validator & serializer
│   ├── messages.ts           # Typed WS messages & strict runtime envelope guards
│   └── index.ts
├── server/
│   ├── types.ts              # Public server interfaces, logger & lifecycle hook types
│   ├── browserPool.ts        # Shared lazy Chromium launcher, sandbox flag & crash callback
│   ├── ssrf.ts               # createUrlValidator() & isPrivateIpAddress() SSRF helpers
│   ├── wsFrame.ts            # Zero-dependency RFC 6455 WS framing + Origin/header validation
│   ├── assetProxy.ts         # Token-gated /__bib_asset__ streamer, redirect checks & CSS rewriter
│   ├── downloadStore.ts      # Token-gated /__bib_download__ temporary download server
│   ├── serializer.ts         # Live DOM + CSSOM + Shadow DOM + nested iframe serializer
│   ├── sessionManager.ts     # Session registry, FIFO queue, dialogs, uploads, MutationObserver, grace window
│   └── index.ts              # createBibServer() & httpServer.attach() dispatcher
├── client/
│   ├── domMorph.ts           # Incremental <head> reconciler + keyed data-bib-id morpher
│   ├── eventBridge.ts        # Mirror iframe DOM event listeners, IME, touch & pre-action input flush
│   ├── client.ts             # Headless BibClient, CSP/sandbox mirror, reconnect, dialogs/uploads & context API
│   └── index.ts
└── react/
    ├── useBib.ts             # Headless React hook wrapping BibClient
    ├── BibViewport.tsx       # Zero-chrome viewport container component + imperative ref
    └── index.ts
```

---

## 1. Wire Protocol (`src/protocol/`)

All messages exchanged between `bib/client` and `bib/server` are UTF-8 JSON
envelopes tagged with a `type` discriminator (`ServerToClientMessage` and
`ClientToServerMessage`).

- **`context.ts`** defines `PortableUserContext` v1. Its `storageState` field
  matches Playwright's `context.storageState()` format directly so no lossy
  conversion is needed on export/import, while `sessionStorageByOrigin` extends
  it with per-origin `sessionStorage` maps that Playwright's built-in
  `storageState` does not capture.
- **`isValidPortableContext()`** performs strict structural validation on every
  cookie field (`name`, `value`, `domain`, `path`, finite `expires`, `httpOnly`,
  `secure`, valid `sameSite`), every `localStorage` entry, and every
  `sessionStorage` entry before handing untrusted JSON to Chromium.
- **`isClientMessage()`** performs strict runtime field validation on incoming
  client envelopes (including safe identifier checks via `isSafeBibId` /
  `isSafeFrameKey`, upload file caps, clipboard length limits, and finite numeric
  bounds).

---

## 2. Server Engine (`src/server/`)

### Shared Browser Process, Isolated Contexts (`browserPool.ts`)

Launching a separate Chromium OS process per user would consume ~250–400 MB each.
Instead, `BrowserPool` lazily launches **one** Chromium process per Node worker
and deduplicates concurrent `acquire()` calls via `this.launching`. Every user
session runs inside its own `browser.newContext(...)` (supporting corporate
options such as `ignoreHTTPSErrors`, `proxy`, `httpCredentials`, `timezoneId`,
`extraHTTPHeaders`, and `deviceScaleFactor`), which gives full cookie, storage,
and cache isolation at roughly ~50–80 MB per active context.

`sandbox` defaults to `false` for Docker/CI compatibility where Linux user
namespaces are often unavailable; set `sandbox: true` on hosts that support
Chromium's OS sandbox. If Chromium disconnects unexpectedly,
`onBrowserDisconnected` tears down affected sessions with
`reason: 'browser_crash'` so clients can reconnect cleanly.

Executable resolution order:
1. Explicit `options.executablePath`
2. Playwright's downloaded Chromium (`chromium.executablePath()`)
3. Well-known system Chrome/Chromium binary paths for Linux, macOS, and Windows

### HTTP & WebSocket Attachment (`index.ts`, `wsFrame.ts`)

`createBibServer().attach(httpServer)` solves a classic Node.js composition
problem: when attaching to `http.createServer(expressApp)`, Express has already
registered its `request` listener first and would reply `404` before a newly
added listener runs. `attach()` snapshots existing `request` listeners, replaces
them with a thin router that handles `assetPath` and `downloadPath` directly and
delegates all other paths to the original listeners, and restores them cleanly
on `detach()`.

WebSocket upgrades are handled with a self-contained RFC 6455 implementation in
`wsFrame.ts` (zero external `ws` dependency):
- Validates upgrade headers (`validateUpgradeHeaders`) and optional
  `allowedOrigins` against the request `Origin`.
- Supports 7-bit, 16-bit, and 64-bit payload lengths, close frames
  (`encodeWsCloseFrame`), and fragmented text message reassembly (`FIN=0` +
  `CONTINUATION`).
- Enforces `maxWsPayloadBytes` (default 16 MB) before allocating buffers.

### SSRF Protection (`ssrf.ts`)

`createUrlValidator(options)` and `isPrivateIpAddress(host)` provide reusable
SSRF defenses that block non-HTTP(S) schemes, loopback interfaces, RFC 1918
private ranges, link-local / cloud metadata endpoints (`169.254.169.254`), and
private IPv6 ranges.

### Live DOM + CSSOM Serialization (`serializer.ts`)

`serializeFrameRecursive()` runs inside the Playwright frame and produces a
structured snapshot (`styles[]` + `bodyHtml` + root attributes) rather than a
single monolithic HTML string:

1. **Nested iframes first**: Before evaluating the parent frame, any loaded child
   frames (up to `maxIframeDepth = 4`) are recursively serialized into standalone
   HTML documents (`fullDocumentHtml`) with **zero `<script>` tags injected** —
   client-side event bridges attach directly to nested `contentDocument`s from
   the parent mirror window.
2. **Persistent monotonic IDs**: Each frame maintains `window.__bibNextId`. Every
   element (including elements inside open `shadowRoot`s) receives a `data-bib-id`
   once (`f0_1`, `f0_2`, ...) and keeps that exact ID across subsequent updates.
   Because IDs never renumber on DOM insertions, the client morpher can match
   surviving elements by key.
3. **Structured stylesheets + `stylesUnchanged` optimization**: Iterates
   `document.styleSheets` in exact cascade order followed by
   `document.adoptedStyleSheets`:
   - Accessible stylesheets are read via `sheet.cssRules`, rewritten with
     `assetPath` (including per-session `tok=<assetToken>`), and emitted as
     `{ kind: 'style', key, content }`.
   - Cross-origin stylesheets that throw `SecurityError` on `sheet.cssRules` are
     emitted as `{ kind: 'link', key, content: '<assetPath>?sid=...&tok=...&url=...' }`
     so the server's `assetProxy.ts` fetches and rewrites nested CSS URLs.
   - When the serialized stylesheet signature matches the previous snapshot, the
     server omits redundant CSS payloads and sets `stylesUnchanged: true`.
4. **Sanitized cloning**: Walks `document.body`, preserving HTML vs. SVG/MathML
   namespaces (`createElement` vs. `createElementNS`), stripping `<script>`,
   `<noscript>`, CSP `<meta>`, `on*` attributes, `integrity`, `nonce`, `target`
   on `<a>`/`<form>` (moved to `data-bib-target` so mirrored clicks never escape
   into host browser tabs), and top-level `<style>`/`<link rel="stylesheet">`
   inside `<body>` (already extracted into `styles[]`).
5. **Live browser state**: Copies live `.value` / `.checked` / selected
   `<option>` values into attributes (since DOM attributes do not reflect user
   edits), serializes open Shadow DOM trees into `<template data-bib-shadow="open">`,
   captures `<canvas>` elements as scaled WebP data URLs (`data-bib-canvas-img`),
   adds `tabindex="0"` for canvas keyboard focus, and returns `hasStreamCanvas`
   whenever the frame or a nested child frame contains a large streaming `<canvas>`.

### Session Lifecycle, FIFO Queue & Real-Time Updates (`sessionManager.ts`)

Each `LiveSession` coordinates:

1. **Event-driven updates (`MutationObserver`)**: `attachPageHooks()` exposes a
   Node callback `__bibMutationPing` via `page.exposeFunction` and installs a
   `MutationObserver` via `page.addInitScript` on both the main document and
   **open Shadow DOM roots** (`shadowRoot` observation). Mutations touching
   `data-bib-*` attributes are ignored to prevent serialization feedback loops.
   Valid changes are debounced (`65ms`) and deduplicated by an MD5 hash of URL +
   root classes + styles + `bodyHtml`. Scroll events emit `scroll_sync` messages
   when the remote page scrolls programmatically.
2. **Mid-navigation blank-flash guard**: If a snapshot runs while
   `document.readyState === 'loading'` or `url === 'about:blank'` and `bodyHtml`
   is empty (`< 20` chars), `pushSnapshot()` skips sending it so the client
   keeps rendering the previous page cleanly until `domcontentloaded` / `load`
   produces real markup.
3. **Page stack & same-page popup adoption (`session.pages`)**: Instead of
   closing popups and re-navigating with `goto()` (which breaks `<form
   method="POST" target="_blank">`, delayed `about:blank` redirects, and
   `window.opener` OAuth popups), `attachPopupHandler()` evaluates `popupPolicy`
   (and optional `onPopup` override). Under `'same-page'`, the new Playwright
   `Page` is pushed onto `session.pages`, promoted to `session.page`, sized to
   `session.viewport`, wired via `attachPageHooks()` + `installObserverNow()`,
   and guarded by `session.page === page` so background opener pages never
   overwrite the active popup. If the popup calls `window.close()`, its `close`
   listener automatically restores the opener page; if the user clicks `back()`
   at the start of an adopted popup's history, `session.pages` pops back to the
   opener cleanly.
4. **Native dialogs, file uploads, downloads & clipboard**:
   - `page.on('dialog')` emits `{ type: 'dialog', dialogId, dialogType, message, defaultValue? }`
     (or calls optional server `onDialog` hook) and waits for `dialog_response`.
   - `page.on('filechooser')` emits `{ type: 'file_chooser', chooserId, multiple, accept? }`
     and accepts base64 files via `file_chooser_response` (bounded by `maxUploadBytes`).
   - `page.on('download')` registers completed downloads in `DownloadStore` and
     emits `download` with an authenticated `downloadId` and `downloadUrl`
     pointing at `/__bib_download__?sid=...&tok=...&id=...`.
   - Clipboard events emit `{ type: 'clipboard', text }`, and `clipboard_write`
     updates the remote clipboard / active input selection.
5. **Strict FIFO `actionQueue`**: Interactive and storage messages (`navigate`,
   `click`, `input`, `change`, `keydown`, `back`, `forward`, `reload`,
   `export_context`, `import_context`) chain onto `session.actionQueue`. This
   guarantees that rapid `input` followed by `click` or `Enter` always executes
   in exact arrival order without race conditions. Fast control messages (`ping`,
   `resize`, `set_options`, `dialog_response`, `file_chooser_response`,
   `clipboard_write`, `destroy`) bypass the queue. Client-initiated
   `export_context` respects `allowClientContextExport` (default `true`; set
   `false` to restrict exports to server-side `exportSessionContext`).
6. **Network interception (`context.route` + CDP `Fetch.enable`)**:
   - `context.route` enforces `validateUrl` on document navigations (and on
     subresources when `validateSubresources` is enabled), passes `blob:`/`data:`
     URLs straight through, and when `blockServerMedia` is `true` (and no live
     `<canvas>` stream is active), aborts `font`/`media` requests and fulfills
     HTTP `image` requests with `TINY_PNG`.
   - `attachCdpSubframeUnblocker()` attaches a CDP `Fetch.enable` session at
     `requestStage: 'Response'` on every `Page`. Redirects (`3xx`) and unblocked
     responses pass through `Fetch.continueResponse` untouched, while ONLY `2xx`
     subframe responses carrying `X-Frame-Options` or `CSP: frame-ancestors`
     have those framing headers stripped cleanly via `Fetch.fulfillRequest`.
7. **4-tier adaptive `<canvas>` streaming offload (`syncCanvasStreamState`, `startServerWebRtc`, `captureAndPushCanvasFrames`, `canvasInputQueue`)**:
   - Stays completely off (`'dom'`, `0` timers, `0 B/s`) on normal HTML pages (`hasStreamCanvas === false`).
   - When a page or nested `<iframe>` renders a large `<canvas>` (e.g. Windows
     HTML5 RDP / Guacamole / noVNC), `syncCanvasStreamState()` runs the cascade
     based on `streamMode` (default `'auto'`) and optional `shouldOffloadStream`:
     - **`server-webrtc` (default first step in `'auto'`)**: preserves 100% of
       server cookies, `localStorage`, popups, and storage while establishing an
       `RTCPeerConnection` from `canvas.captureStream()` to the client over
       `/__bib_ws__` signaling. A 3s ICE watchdog (or `captureStream()` failure
       on `OffscreenCanvas`) triggers automatic `stream_fallback` to `server-canvas`.
     - **`server-canvas` (universal TCP/WebSocket fallback)**: non-overlapping
       loop at `canvasStreamFps` (default 12 FPS, backing off when idle),
       encoding changed canvases as WebP (or Playwright `locator.screenshot()`
       fallback) and sending `{ type: 'canvas_frame' }` only when pixels change
       (`0 B/s` when static).
     - **`native-iframe` (100% client offload, opt-in via `streamMode: 'client'`)**:
       chosen only when explicitly requested via `streamMode: 'client'` (or
       `shouldOffloadStream` returning `'client'`) and CDP response inspection
       confirmed no `X-Frame-Options` / restrictive `frame-ancestors`. Client
       mounts a direct `<iframe src="<url>">` and server pauses capture (`0%`
       CPU, `0 B/s`). Mixed-content or load errors trigger `stream_fallback`.
   - `preserveWebGLDrawingBuffer` wraps `HTMLCanvasElement.prototype.getContext`
     to enable `preserveDrawingBuffer: true` for WebGL contexts, and
     `context.route` always passes `blob:`/`data:` URLs through untouched.
   - Canvas `pointer`, touch, `wheel`, and keyboard (`keydown`/`keyup`) events
     run on a dedicated low-latency `canvasInputQueue` using normalized
     `relX`/`relY` bounding-box coordinates.
8. **Grace window & idle reaper**: Closing a WebSocket detaches `session.socket`
   and starts a `disconnectGraceMs` timer (default 120s). If the client
   reconnects with `?sid=<id>` (and matching `ownerId` if configured) before
   expiry, the timer cancels, `resumed: true` is sent, and an immediate snapshot
   resyncs the client. A background unref'd interval reaps sessions inactive
   longer than `idleTimeoutMs`.

### Authenticated Asset & Download Proxies (`assetProxy.ts`, `downloadStore.ts`)

When the client renders `<img src="/__bib_asset__?sid=...&tok=...&url=...">` or
loads a proxied font/stylesheet, `handleAssetRequest()`:
1. Enforces per-session `assetToken` (`tok=`), optional `allowedOrigins` CORS
   policy, and optional `authorizeAssetRequest(req, sessionId)`.
2. Validates the initial URL and **every HTTP redirect hop** against `http:`/`https:`
   and `validateUrl`.
3. Looks up the live session by `sid` and calls `session.context.cookies(target)`
   to attach matching session cookies plus `Referer: session.lastUrl`.
4. Enforces `assetTimeoutMs` and `maxAssetBytes`, streams binary responses
   directly via `Readable.fromWeb(upstream.body)` (preserving
   `Range`/`Content-Range`), or rewrites `url(...)` and `@import` references
   when `Content-Type` is `text/css`.
5. Marks cookie-authenticated responses `Cache-Control: private, max-age=60` so
   shared caches never serve one user's private assets to another.

`DownloadStore` serves completed browser downloads from `downloadPath`
(default `'/__bib_download__'`) with the exact same `sid`, `tok`,
`allowedOrigins`, and `authorizeAssetRequest` guards.

---

## 3. Headless Client (`src/client/`)

### Persistent Mirror Shell (`client.ts`)

`BibClient.mount(container)` inserts a single bare sandboxed `<iframe>` loaded
once with a static empty `SHELL_SRCDOC` (`sandbox="allow-scripts allow-same-origin allow-forms"`).
By default (`allowMirrorScripts: false`), the shell embeds
`<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none';">`
to block all script execution — keeping `allow-scripts` in `sandbox` strictly
because Chromium (per the HTML Living Standard) otherwise treats `<canvas>` as
non-replaced and collapses it to a `0x0` / blank bitmap. Consumers who
explicitly inject client-side scripts (such as `darkreader`) via
`getDocument()` can opt in with `allowMirrorScripts: true`, which omits that
CSP `<meta>`.

Because `srcdoc` never changes after mount, the top-level mirror `<iframe>`
never reloads or flashes white across navigations, and the direct DOM event
bridge stays attached for the lifetime of the mount.

### Incremental `<head>` Reconciliation (`domMorph.ts` — `reconcileHeadStyles`)

Replacing `doc.head.innerHTML` tears down every `<style>` and `<link>` for one
paint frame, causing visible CSS flickering. Instead, `reconcileHeadStyles()`:
- Skips `<head>` churn completely when `msg.stylesUnchanged` is `true`.
- Indexes existing `[data-bib-sk]` nodes by key.
- Updates changed `<style>.textContent` or `<link href>` in place without moving
  already-ordered nodes (re-inserting a `<link>` forces Chromium to reload it).
- `applyForceDarkStyle()` manages a standalone `<style data-bib-force-dark="1">`
  (outside `data-bib-sk`, so `reconcileHeadStyles` preserves it across snapshots)
  and counter-inverts media inside nested iframes with zero server overhead.

### Keyed DOM Morphing (`domMorph.ts` — `morphChildren` / `morphNode`)

`morphChildren()` reconciles `doc.body` (and any hydrated `shadowRoot`) against
the parsed incoming `<template>`:
- Indexes existing element children by their persistent `data-bib-id`, only
  reusing a matched element when both `tagName` and `namespaceURI` match.
- Deletes obsolete keyed nodes ahead of the cursor *before* matching the next
  surviving sibling — this ensures that deleting a banner above a focused input
  or `<iframe>` never moves or blurs the surviving element.
- Protects the deep active element (`getDeepActiveElement`, traversing open
  Shadow DOM) from having its `.value` overwritten while the user is typing.
- Hydrates `<template data-bib-shadow="open">` into `el.shadowRoot`, draws
  `<canvas data-bib-canvas-img>` snapshots cleanly, and morphs already-booted
  nested `<iframe data-bib-frame-key>` documents **in-place** (`DOMParser` +
  `reconcileHeadStyles` + `morphChildren`) — attaching direct parent-driven
  event bridges instead of injecting `<script>` tags into nested `srcdoc`.

### Mirror Event Bridge (`eventBridge.ts`)

`attachMirrorEventBridge()` listens in the capture phase on the mirror
`<iframe>`'s `Document` and `Window` (and directly on nested mirrored
`<iframe>` documents):
- Uses `e.composedPath()` to resolve `data-bib-id` even when the user clicks or
  types inside an open Shadow DOM web component.
- Handles IME composition (`compositionstart` / `compositionend`) cleanly so
  CJK/accented input does not commit half-composed characters.
- Supports expanded keyboard forwarding and canvas touch-to-pointer gestures
  (`touchstart`, `touchmove`, `touchend`, `touchcancel`).
- Debounces text `input` events (`40ms`) across `<input>`, `<textarea>`, and
  `contenteditable`, skipping `<select>`, `checkbox`, and `radio` (which are
  handled deterministically by `change`).
- Flushes any pending `input` immediately whenever the user switches to a
  different field or triggers `click`, `dblclick`, `change`, or navigation
  `keydown` (`Enter`, `Escape`, `Tab`, `ArrowUp`, `ArrowDown`, etc.).

---

## 4. React Bindings (`src/react/`)

- **`useBib.ts`** instantiates a single `BibClient` per mount, bridges its
  typed events (including `dialog`, `file_chooser`, and `clipboard`) into React
  state and callbacks, stores handler props inside `callbacksRef` so inline
  functions never cause reconnects or stale closures, exposes `containerRef`
  and imperative actions (`respondToDialog`, `respondToFileChooser`,
  `uploadFiles`, `writeClipboard`, etc.), and calls `client.destroy()` on
  unmount.
- **`BibViewport.tsx`** wraps `useBib` into a zero-chrome `<div>` with
  declarative `url` syncing (comparing against `lastEmittedUrlRef` so controlled
  `<BibViewport url={url} onUrlChange={setUrl} />` usage never triggers
  duplicate `navigate` commands when remote URLs echo back), dynamic option
  syncing, and an imperative `BibViewportHandle` ref.

---

## 5. End-to-End Verification (`tests/e2e/run.mjs`)

`npm run test:e2e` spins up a self-contained local HTTP server serving the real
compiled `dist/client/index.js` bundle alongside `dist/server/index.js` and
launches headless Chrome to verify end-to-end scenarios deterministically
without relying on external internet availability.
