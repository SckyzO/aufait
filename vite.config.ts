import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: 'src/web/public',
  build: {
    outDir: 'dist/web',
    // The content policy only accepts files of the instance, not `data:` addresses.
    assetsInlineLimit: 0,
  },
  server: {
    port: 5173,
    strictPort: true,
    // An object and not a plain address: that form rewrites the Host header, which the server
    // compares with the origin of the page.
    proxy: { '/api': { target: 'http://127.0.0.1:8080' } },
  },
});
