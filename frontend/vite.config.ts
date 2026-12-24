import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { releaseInfo } from '../shared/releaseInfo.mjs';

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'private-share-release-info',
      apply: 'build',
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'release.json',
          source: JSON.stringify(releaseInfo(process.env.VERCEL_GIT_COMMIT_SHA)) + '\n',
        });
      },
    },
  ],
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://127.0.0.1:3001',
        ws: true,
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
