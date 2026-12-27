# Security Policy

## Scope and Threat Model

`bib/server` runs remote web pages in Chromium on your backend and streams sanitized DOM/CSS snapshots to clients. Because the server initiates outbound HTTP requests on behalf of connected users, deploying `bib` safely requires configuring access controls in your host application:

1. **Authenticate WebSocket upgrades** using `authorizeUpgrade(req)` so unauthorized clients cannot spawn server Chromium contexts.
2. **Prevent SSRF** using `validateUrl(url, sessionId)` to block private IP ranges, loopback interfaces, and cloud metadata endpoints (such as `169.254.169.254`) unless explicitly allowed.
3. **Protect exported contexts**: `PortableUserContext` contains live cookies (including `HttpOnly` session tokens) and storage data. Encrypt serialized contexts at rest and bind them strictly to the owning user ID.
4. **Bound resource usage**: configure `maxSessions`, `idleTimeoutMs`, `disconnectGraceMs`, and `maxWsPayloadBytes` according to your server's memory budget.

## Supported Versions

| Version | Supported |
|---|---|
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report security issues privately via GitHub Security Advisories on this repository with:
- A clear description of the vulnerability and affected entrypoint (`bib/server`, `bib/client`, `bib/react`, or `bib/protocol`)
- Steps to reproduce or a minimal proof of concept
- Any suggested remediation if known

You can expect an acknowledgement within 72 hours and a coordinated disclosure timeline once a fix is verified.
