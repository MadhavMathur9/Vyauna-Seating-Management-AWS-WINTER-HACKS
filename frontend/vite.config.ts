import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shaadi/core-solver': fileURLToPath(
        new URL('../packages/core-solver/dist/index.js', import.meta.url),
      ),
    },
  },
  build: {
    rollupOptions: {
      maxParallelFileOps: 2,
    },
  },
});
