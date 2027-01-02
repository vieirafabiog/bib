# Basic Express + React Example

Minimal full-stack setup showing how to attach `bib-browser/server` to an Express HTTP
server and mount the headless `<BibViewport />` component inside a React app
with your own address bar and navigation controls.

## Run

From the repository root first build `bib`:

```bash
npm install
npm run build
```

Then install and run the example:

```bash
cd examples/basic-express-react
npm install
npm run dev:server   # Terminal 1: Express + bib-browser/server on http://localhost:3001
npm run dev:client   # Terminal 2: Vite + React on http://localhost:5174
```
