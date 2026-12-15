import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// Two pages: the main window and the right-edge panel. Relative paths, because Electron loads them from disk.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rollupOptions: { input: { index: resolve(import.meta.dirname, 'index.html'), panel: resolve(import.meta.dirname, 'panel.html') } },
  },
});
