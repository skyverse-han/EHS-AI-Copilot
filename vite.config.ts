import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron';
import path from 'path';

export default defineConfig({
  base: './',
  plugins: [
    react(),
    electron([
      {
        entry: {
          main: 'src/main/main.ts',
          ocrWorker: 'src/main/ocrWorker.ts',
        },
        vite: {
          build: {
            outDir: 'dist',
            rollupOptions: {
              external: [
                'electron',
                'better-sqlite3',
                'onnxruntime-node',
                'electron-log',
                'fs-extra',
                'archiver',
                'extract-zip',
                'exceljs',
                'pptxgenjs',
                'tesseract.js',
              ],
            },
          },
        },
      },
      {
        entry: 'src/preload/preload.ts',
        onstart(args) {
          args.reload();
        },
        vite: {
          build: {
            outDir: 'dist',
            rollupOptions: {
              external: ['electron'],
            },
          },
        },
      },
    ]),
  ],
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
  optimizeDeps: {
    include: ['lucide-react'],
  },
  server: {
    port: 3000,
    headers: {
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
