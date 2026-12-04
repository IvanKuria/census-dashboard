import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  // API_PORT=5537 points at the stand-in (scripts/devserver.py) while the real API (5535) is being built.
  server: { port: 5536, strictPort: true, proxy: { '/api': `http://localhost:${process.env.API_PORT ?? 5535}` } },
});
