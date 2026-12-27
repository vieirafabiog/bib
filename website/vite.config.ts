import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Uses `VITE_BASE_PATH` when built by GitHub Actions for GitHub Pages
 * (e.g. `/bib/`), and defaults to `/` for local development or custom domains.
 */
export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react()],
});
