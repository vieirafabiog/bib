import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/__bib_ws__': {
        target: 'http://localhost:3001',
        ws: true,
      },
      '/__bib_asset__': {
        target: 'http://localhost:3001',
      },
      '/__bib_download__': {
        target: 'http://localhost:3001',
      },
    },
  },
});
