import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import fs from 'node:fs';
import path from 'node:path';
import { createDatabase } from './db.js';
import { createApp } from './routes.js';

const db = createDatabase();
const app = createApp(db);

const clientDist = path.join(process.cwd(), 'dist', 'client');
const legacyDist = path.join(process.cwd(), 'dist');
const hasClientDist = fs.existsSync(path.join(clientDist, 'index.html'));
const staticDir = hasClientDist ? clientDist : legacyDist;
const staticRoot = hasClientDist ? './dist/client' : './dist';

if (fs.existsSync(path.join(staticDir, 'index.html'))) {
  app.use('/*', async (c, next) => {
    await next();
    if (c.req.path.startsWith('/api/')) return;
    if (c.req.path === '/sw.js' || c.req.path === '/' || c.req.path === '/index.html') {
      c.header('Cache-Control', 'no-cache');
    } else if (c.req.path.startsWith('/assets/')) {
      c.header('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (c.req.path === '/manifest.webmanifest') {
      c.header('Cache-Control', 'public, max-age=3600');
    }
  });
  app.use('/*', serveStatic({ root: staticRoot }));
  app.get('*', async (c) => {
    if (c.req.path.startsWith('/api/')) {
      return c.json({ error: 'Not found.' }, 404);
    }
    c.header('Cache-Control', 'no-cache');
    const indexHtml = fs.readFileSync(path.join(staticDir, 'index.html'), 'utf-8');
    return c.html(indexHtml);
  });
}

const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? '0.0.0.0';

serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(`MyTasks server listening on http://localhost:${info.port} (network: 0.0.0.0:${info.port})`);
});
