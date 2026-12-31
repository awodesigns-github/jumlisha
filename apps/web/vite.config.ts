import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const trials = (process.env.TRIAL_PAGES ?? '').split(',');
const base = process.env.BASE_PATH ?? '/';
const api = { '/api': 'http://127.0.0.1:3300' };

export default defineConfig({
  // Where the app lives on its host, with a slash at both ends.
  base,
  define: {
    __SCAN_TRIAL__: trials.includes('scan'),
    __OFFLINE_TRIAL__: trials.includes('offline'),
    __SALE_TRIAL__: trials.includes('sale'),
  },
  server: { port: 3301, proxy: api },
  preview: { port: 3301, proxy: api },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      // Registered by the app (screens/update.tsx), which offers a new version when one is ready.
      injectRegister: false,
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png,wasm}'], navigateFallbackDenylist: [/^\/api\//] },
      manifest: {
        name: 'Jumlisha',
        short_name: 'Jumlisha',
        start_url: base,
        display: 'standalone',
        background_color: '#e6ece7',
        theme_color: '#12352c',
        icons: [
          { src: `${base}icon-192.png`, sizes: '192x192', type: 'image/png' },
          { src: `${base}icon-512.png`, sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      },
    }),
  ],
});
