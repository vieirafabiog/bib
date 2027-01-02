# Security Policy

## Scope and Threat Model

`bib/server` runs remote web pages in Chromium on your backend and streams sanitized DOM/CSS snapshots to clients. Because the server initiates outbound HTTP requests on behalf of connected users, deploying `bib` safely requires configuring access controls in your host application:

1. **Authenticate WebSocket upgrades and restrict Origins**:
   - Use `authorizeUpgrade(req)` so unauthorized clients cannot spawn server Chromium contexts. Return `ownerId` to bind sessions to an authenticated user and prevent session hijacking on reconnect.
   - Configure `allowedOrigins` to enforce WebSocket `Origin` header validation and restrict CORS headers on `/__bib_asset__` and `/__bib_download__`.
2. **Protect asset and download proxy endpoints**:
   - `/__bib_asset__` and `/__bib_download__` enforce a per-session secret `assetToken` (`tok=`) automatically generated for every session.
   - Supply `authorizeAssetRequest(req, sessionId)` when you also want to verify host session cookies or JWTs on every asset and download request.
3. **Prevent SSRF (including redirects and subresources)**:
   - Use the built-in `createUrlValidator()` helper (and `isPrivateIpAddress()`) from `bib-browser/server` as your `validateUrl` hook to block loopback, RFC 1918 private ranges, link-local / cloud metadata endpoints (`169.254.169.254`, IPv6 ULA/link-local), and non-HTTP(S) schemes.
   - `assetProxy` re-validates every HTTP redirect hop against `validateUrl` before following it, and `validateSubresources` extends `validateUrl` checks to subresource requests inside Chromium.
4. **Harden browser sandboxing and mirror script isolation**:
   - `allowMirrorScripts` defaults to `false`: the client mirror `<iframe>` enforces zero script execution via `<meta http-equiv="Content-Security-Policy" content="script-src 'none'; object-src 'none'; base-uri 'none';">` (while keeping `allow-scripts` in `sandbox="allow-scripts allow-same-origin allow-forms"` strictly so Chromium renders `<canvas>` bitmaps per the HTML Living Standard), and nested `srcdoc` iframes inject zero `<script>` tags (events attach directly via the parent DOM bridge). Only enable `allowMirrorScripts: true` (which omits that CSP `<meta>`) when you explicitly need client-side script injection (such as `darkreader`).
   - Chromium's OS sandbox option (`sandbox`) defaults to `false` for Docker/CI compatibility where user namespaces may be restricted; set `sandbox: true` on Linux hosts where user namespaces are available.
5. **Protect exported contexts**:
   - `PortableUserContext` contains live cookies (including `HttpOnly` session tokens) and storage data. Encrypt serialized contexts at rest and bind them strictly to the owning user ID.
   - `allowClientContextExport` defaults to `true` for `0.1.x` compatibility; set `allowClientContextExport: false` in production when persisting contexts exclusively server-side via `exportSessionContext(sessionId)` and `resolveInitialContext`.
6. **Bound resource usage**:
   - Configure `maxSessions`, `maxViewport`, `idleTimeoutMs`, `disconnectGraceMs`, `maxWsPayloadBytes`, `maxUploadBytes`, `maxAssetBytes`, and `assetTimeoutMs` according to your server's memory and network budget.

## Supported Versions

| Version | Supported |
|---|---|
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report security issues privately via GitHub Security Advisories on this repository with:
- A clear description of the vulnerability and affected entrypoint (`bib-browser/server`, `bib-browser/client`, `bib-browser/react`, or `bib-browser/protocol`)
- Steps to reproduce or a minimal proof of concept
- Any suggested remediation if known

You can expect an acknowledgement within 72 hours and a coordinated disclosure timeline once a fix is verified.
