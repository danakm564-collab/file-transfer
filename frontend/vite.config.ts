import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { releaseInfo } from '../shared/releaseInfo.mjs';

const info = releaseInfo(process.env.VERCEL_GIT_COMMIT_SHA);
const meta = '<meta name="private-share-release" content="' + (info.releaseSha ?? '') + '">';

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
          source: JSON.stringify(info) + '\n',
        });
      },
      // OAuth lives in public/ and is copied unchanged by Vite. Stamp both
      // actual built HTML files after output, not the source or a query param.
      async writeBundle(output) {
        if (!output.dir) throw new Error('Missing build output directory');
        for (const file of ['index.html', 'oauth.html']) {
          const path = resolve(output.dir, file);
          const html = await readFile(path, 'utf8');
          if (!/<head\s*>/i.test(html) || /name=["']private-share-release["']/i.test(html)) {
            throw new Error('Cannot stamp release metadata in ' + file);
          }
          await writeFile(path, html.replace(/<head\s*>/i, (head) => head + '\n    ' + meta));
        }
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
