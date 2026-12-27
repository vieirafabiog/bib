import { defineConfig } from 'tsup';

/**
 * Builds four isolated entrypoints plus a browser-safe root barrel.
 *
 * Keeping each entrypoint separate guarantees that browser bundles importing
 * `bib`, `bib/client`, or `bib/react` never pull Node.js built-ins or
 * `playwright-core`, while backend consumers importing `bib/server` never need
 * React installed.
 */
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    'protocol/index': 'src/protocol/index.ts',
    'server/index': 'src/server/index.ts',
    'client/index': 'src/client/index.ts',
    'react/index': 'src/react/index.ts',
  },
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  treeshake: true,
  target: 'es2022',
  external: ['react', 'react-dom', 'playwright-core'],
});
