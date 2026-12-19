import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import { getUserByEmail, getUserCount, hashPassword, hasSuperAdmin, isValidEmail, normalizeEmail } from './auth.js';
import {
  adoptDatabaseIfPresent,
  createDatabaseBox,
  isDatabaseOutsideAppDir,
  resolveRuntimeDatabasePath,
  seedDefaultCategories,
} from './db.js';
import { createDbCloudSyncFromEnv, createNoopDbCloudSync } from './dbCloudSync.js';
import { createImageStorageFromEnv, createSqliteImageStorage } from './imageStorage.js';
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

process.on('unhandledRejection', (reason) => {
  console.error('[Taskman] Unhandled promise rejection:', reason);
});

loadDotEnvIfPresent();
configureSystemTlsCertificates();

const targetDbPath = resolveRuntimeDatabasePath();
const legacyCwdDbPath = path.join(process.cwd(), 'data', 'mytasks.db');
if (isDatabaseOutsideAppDir(targetDbPath)) {
  adoptDatabaseIfPresent(legacyCwdDbPath, targetDbPath);
}

const box = createDatabaseBox(targetDbPath, { allowFallback: true });
const imageStorage = (() => {
  try {
    return createImageStorageFromEnv();
  } catch (err) {
    console.warn('[Taskman] Failed to initialize S3 image storage, using SQLite:', err);
    return createSqliteImageStorage();
  }
})();
const dbCloudSync = (() => {
  try {
    return createDbCloudSyncFromEnv();
  } catch (err) {
    console.warn('[Taskman] Failed to initialize S3 DB cloud sync, continuing without it:', err);
    return createNoopDbCloudSync();
  }
})();

if (!isDatabaseOutsideAppDir(box.dbPath)) {
  console.warn(
    `[Taskman] WARNING: Database path "${box.dbPath}" is inside the app directory. Set MYTASKS_DB_PATH=~/mytasks-data/mytasks.db so auto-deploys never overwrite user data.`,
  );
} else {
  console.log(`[Taskman] Persistent database path active (outside app dir): ${box.dbPath}`);
}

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

const app = createApp(box, { imageStorage, dbCloudSync });
if (imageStorage.mode === 's3') {
  console.log(`[Taskman] Image storage active: S3 bucket "${imageStorage.bucketName}" (WebP).`);
} else {
  console.log('[Taskman] Image storage active: SQLite (WebP).');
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

// Listen immediately so hosting reverse proxies (Hostinger / LiteSpeed) never time out with 503.
const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.log(
    `Taskman server listening on http://localhost:${info.port} (network: ${hostname}:${info.port})`,
  );
});

// If local DB started empty and S3 cloud sync is active, recover in the background without blocking boot.
if (dbCloudSync.enabled && getUserCount(box.db) === 0) {
  void dbCloudSync.restoreEmptyLiveBoxFromS3IfPresent(box).catch((err) => {
    console.warn('[Taskman] Background S3 startup DB restore skipped:', err);
  });
}

let shuttingDown = false;
const handleShutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Taskman] Received ${signal}; closing server...`);
  try {
    (server as { closeAllConnections?: () => void }).closeAllConnections?.();
    server.close();
  } catch {
    // Ignore close errors
  }
  if (dbCloudSync.enabled) {
    await Promise.race([
      dbCloudSync.flush(() => box.db),
      new Promise((resolve) => setTimeout(resolve, 1200)),
    ]);
  }
  try {
    if (box.db.open) {
      box.db.pragma('wal_checkpoint(TRUNCATE)');
      box.db.close();
    }
  } catch {
    // Ignore close errors during exit
  }
  process.exit(0);
};

process.on('SIGINT', () => void handleShutdown('SIGINT'));
process.on('SIGTERM', () => void handleShutdown('SIGTERM'));
