import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// The power cut test page, with a service worker like the app's, so it opens without internet.
const here = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  root: here,
  base: '/',
  define: { __SCAN_TRIAL__: false, __OFFLINE_TRIAL__: false, __SALE_TRIAL__: true },
  build: { outDir: `${here}dist`, emptyOutDir: true },
  preview: { host: '127.0.0.1', port: 3302, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3300' } },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: 'script-defer',
      workbox: { globPatterns: ['**/*.{js,css,html}'], navigateFallbackDenylist: [/^\/api\//] },
      manifest: false,
    }),
  ],
});
