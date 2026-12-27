# Contributing to bib

Thanks for your interest in contributing to `bib`.

## Before You Start

- Read [`docs/INTERNALS.md`](./docs/INTERNALS.md) to understand the wire protocol, server serializer, and client DOM morpher.
- Keep the library **headless and minimal**: avoid adding opinionated UI chrome to `bib/client` or `bib/react`, and avoid coupling `bib/server` to a specific web framework, auth provider, or database.
- Keep `bib`, `bib/protocol`, `bib/client`, and `bib/react` strictly free of Node.js built-ins and `playwright-core` imports.

## Local Setup

Requirements:
- Node.js `>= 18.18`
- A local Chromium or Google Chrome installation (or `npx playwright install chromium`)

```bash
npm install
npm run typecheck
npm test
npm run build
npm run test:e2e
```

## Pull Request Checklist

1. Add or update unit tests under `tests/unit/` (and E2E scenarios in `tests/e2e/run.mjs` for browser behavior changes).
2. Ensure all four checks pass cleanly:
   - `npm run typecheck`
   - `npm test`
   - `npm run build`
   - `npm run test:e2e`
3. Update `README.md`, `docs/INTERNALS.md`, and `website/` documentation if public APIs or protocol behavior changed.
4. Keep commits and pull requests focused on one logical change.

## Reporting Bugs

When filing a bug report, include:
- Node.js version, OS, and Chromium version
- Whether the issue occurs in `bib/server`, `bib/client`, or `bib/react`
- Minimal reproduction HTML or URL and relevant console/server logs
