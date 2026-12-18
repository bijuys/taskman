import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { getUserByEmail, hashPassword, hasSuperAdmin, isValidEmail, normalizeEmail } from './auth.js';
import { createDatabaseBox, seedDefaultCategories } from './db.js';
import { createImageStorageFromEnv } from './imageStorage.js';
import { createApp } from './routes.js';

function loadDotEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;

  const proc = process as typeof process & { loadEnvFile?: (filePath?: string) => void };
  if (typeof proc.loadEnvFile === 'function') {
    try {
      proc.loadEnvFile(envPath);
      return;
    } catch {
      // Fall back to lightweight parser below
    }
  }

  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function configureSystemTlsCertificates(): void {
  try {
    const tlsWithCa = tls as typeof tls & {
      getCACertificates?: (type?: 'default' | 'system' | 'extra' | 'bundled') => string[];
      setDefaultCACertificates?: (certs: string[]) => void;
    };
    if (
      typeof tlsWithCa.getCACertificates === 'function' &&
      typeof tlsWithCa.setDefaultCACertificates === 'function'
    ) {
      const merged = new Set([
        ...tlsWithCa.getCACertificates('default'),
        ...tlsWithCa.getCACertificates('system'),
      ]);
      tlsWithCa.setDefaultCACertificates([...merged]);
    }
  } catch {
    // Ignore on platforms where modifying default CA certificates is unsupported
  }
}

loadDotEnvIfPresent();
configureSystemTlsCertificates();

const box = createDatabaseBox();
const imageStorage = createImageStorageFromEnv();

// Optional non-interactive super admin bootstrap via environment variables
const envAdminEmail = process.env.MYTASKS_SUPER_ADMIN_EMAIL?.trim();
const envAdminPass = process.env.MYTASKS_SUPER_ADMIN_PASSWORD ?? '';
if (envAdminEmail && envAdminPass.length >= 8 && !hasSuperAdmin(box.db)) {
  const normalized = normalizeEmail(envAdminEmail);
  if (isValidEmail(normalized) && !getUserByEmail(box.db, normalized)) {
    const nowIso = new Date().toISOString();
    const res = box.db
      .prepare(
        `INSERT INTO users (email, password_hash, role, display_name, avatar_image_id, is_active, created_at, updated_at)
         VALUES (?, ?, 'super_admin', 'Super Admin', NULL, 1, ?, ?)`,
      )
      .run(normalized, hashPassword(envAdminPass), nowIso, nowIso);
    seedDefaultCategories(box.db, Number(res.lastInsertRowid));
    console.log(`Bootstrapped Super Admin account for ${normalized}.`);
  }
}

const app = createApp(box, { imageStorage });
if (imageStorage.mode === 's3') {
  console.log(`[MyTasks] Image storage active: S3 bucket "${imageStorage.bucketName}" (WebP).`);
} else {
  console.log('[MyTasks] Image storage active: SQLite (WebP).');
}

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

const rawPort = process.env.PORT?.trim();
const parsedPort = rawPort ? Number(rawPort) : 3000;
const port = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 3000;
const hostname = process.env.HOST?.trim() || '0.0.0.0';

serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(
    `MyTasks server listening on http://localhost:${info.port} (network: ${hostname}:${info.port})`,
  );
});
