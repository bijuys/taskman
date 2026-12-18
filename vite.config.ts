import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function collectClientAssets(dir: string, baseDir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectClientAssets(full, baseDir, out);
    } else if (entry.name !== 'sw.js') {
      const rel = '/' + path.relative(baseDir, full).replace(/\\/g, '/');
      out.push(rel);
    }
  }
  return out;
}

function pwaPrecachePlugin(): Plugin {
  return {
    name: 'mytasks-pwa-precache',
    apply: 'build',
    closeBundle() {
      const outDir = path.resolve(process.cwd(), 'dist', 'client');
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(outDir) || !fs.existsSync(swPath)) return;

      const assets = Array.from(new Set(['/', ...collectClientAssets(outDir, outDir)])).sort();
      const hash = crypto.createHash('sha256');
      for (const rel of assets) {
        hash.update(rel);
        if (rel !== '/') {
          hash.update(fs.readFileSync(path.join(outDir, rel.slice(1))));
        }
      }
      const cacheName = `mytasks-shell-${hash.digest('hex').slice(0, 12)}`;

      let swSource = fs.readFileSync(swPath, 'utf-8');
      swSource = swSource
        .replace(/'__MYTASKS_CACHE_NAME__'/g, JSON.stringify(cacheName))
        .replace(/\['__MYTASKS_PRECACHE__'\]/g, JSON.stringify(assets));
      fs.writeFileSync(swPath, swSource, 'utf-8');
    },
  };
}

export default defineConfig({
  plugins: [react(), pwaPrecachePlugin()],
  build: {
    target: 'esnext',
    outDir: 'dist/client',
  },
  server: {
    port: 5173,
    host: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
});
