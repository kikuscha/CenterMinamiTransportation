import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vite.dev/config/
export default defineConfig({
  base: process.env.VITE_BASE_PATH || './',
  plugins: [react()],
  optimizeDeps: {
    // MapLibre GL v6 ESM resolves its sibling worker (`maplibre-gl-worker.mjs`)
    // via import.meta.url; excluding it from Vite dep pre-bundling preserves that path.
    exclude: ['maplibre-gl'],
  },
});
