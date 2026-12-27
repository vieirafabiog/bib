# Changelog

All notable changes to `bib` are documented in this file.
This project follows [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-27

### Added
- **Shared protocol (`bib/protocol`)**: Strongly typed WebSocket message contracts (`ServerToClientMessage`, `ClientToServerMessage`) and `PortableUserContext` v1 helpers (`createEmptyContext`, `isValidPortableContext`, `serializeContext`, `parseContext`, `summarizeContext`).
- **Node.js server engine (`bib/server`)**: `createBibServer()` with `attach(httpServer)`, zero-dependency RFC 6455 WebSocket transport with fragmentation reassembly, shared Chromium process with isolated `BrowserContext` sessions, real-time `MutationObserver` DOM + CSSOM serializer, Open Shadow DOM and `<canvas>` support, recursive nested `<iframe>` support (bypassing `X-Frame-Options` and `CSP: frame-ancestors`), FIFO action queue, authenticated `/__bib_asset__` streaming proxy, Low-RAM `blockServerMedia` mode, 120s disconnect grace window, idle session reaper, and raw security/lifecycle hooks (`authorizeUpgrade`, `validateUrl`, `resolveInitialContext`, `onSessionEvent`).
- **Headless browser client (`bib/client`)**: Framework-agnostic `BibClient`, incremental `<head>` style reconciler (`reconcileHeadStyles`), keyed `data-bib-id` DOM morpher (`morphChildren`/`morphNode`), direct mirror event bridge with pre-action input flush, heartbeat `ping`/`pong`, exponential backoff reconnect with transparent `?sid=` resume, and `exportContext()`/`importContext()`.
- **Headless React bindings (`bib/react`)**: Zero-chrome `<BibViewport />` component with imperative `BibViewportHandle` ref and `useBib()` hook.
- **Tests, examples, and documentation**: 17 Vitest unit tests, 8-scenario self-contained Playwright E2E suite, Express+React and intranet context persistence examples, master GitHub `README.md`, `docs/INTERNALS.md`, and documentation website.
