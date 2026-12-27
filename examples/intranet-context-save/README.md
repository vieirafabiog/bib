# Intranet Persistent User Context Example

Zero-framework Node.js + vanilla `BibClient` example demonstrating how to
persist an authenticated user's `PortableUserContext` (including `HttpOnly`
cookies, `localStorage`, and `sessionStorage`) on the server and automatically
restore it whenever the user opens a fresh session.

## Run

Build `bib` once from the repository root (`npm run build`), then run:

```bash
node examples/intranet-context-save/server.mjs
```

Open `http://localhost:3002/?user=alice`:

1. Navigate to a site and sign in (or set cookies/storage).
2. Click **Save Context on Server** — the backend calls `bib.exportSessionContext(sessionId)`
   and saves the validated JSON to `examples/intranet-context-save/.contexts/alice.json`.
3. Click **Start Fresh Session** — the old `BrowserContext` is destroyed, a brand-new
   one is created, and `resolveInitialContext` automatically restores Alice's saved session.
