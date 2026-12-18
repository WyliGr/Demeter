import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:5232',
      '/mcp': 'http://localhost:5232',
      '/principals': 'http://localhost:5232',
      '/calendars': 'http://localhost:5232',
      '/.well-known': 'http://localhost:5232',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
