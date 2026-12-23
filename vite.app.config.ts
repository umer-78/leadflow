/**
 * Builds the dashboard demo for the marketing site (docs/app/): the real
 * clinic dashboard with an in-browser backend (client/demo-app/backend.ts),
 * so it opens with no server and no sign-in.
 * `npm run build:app`, then commit docs/app (GitHub Pages serves it as is).
 */
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'docs/app',
    emptyOutDir: true,
    target: 'es2020',
    rollupOptions: {
      input: { index: path.resolve(__dirname, 'app.html'), chat: path.resolve(__dirname, 'app-chat.html') },
    },
  },
});
