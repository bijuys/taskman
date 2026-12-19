# Taskman

A multi-user invite-only SaaS & mobile offline-capable PWA for daily task planning, calendar heatmaps, motivational daily quotes, and performance growth analytics.

## Features

- **Invite-Only Multi-User SaaS & Super Admin Area**:
  - **Super Admin Setup & Legacy Retention**: Upgrading an existing database retains existing accounts as standard `user`s while creating a new `super_admin` account.
  - **Invitations & User Management**: Super Admin can generate targeted or open invite links/codes, edit/suspend/reactivate accounts, reset user passwords, revoke sessions, and delete accounts.
  - **Full Database Backup & Restore**: Super Admin can download consistent hot SQLite `.db` backups and restore `.db` files safely (with automatic `.pre-restore-*.bak` safety backups and legacy schema migration).
- **User Profile, Avatar & Task Completion Photos**:
  - Each user can upload a profile picture, update their display name/email/password, and export or restore personal JSON backups (including images).
  - Tasks support an attachment image on creation/edit plus a dedicated **Completion Photo** upload when completing tasks.
- **Offline Mobile PWA & Automatic Sync**:
  - Precached app shell, PNG/SVG home screen icons, IndexedDB local storage (`mytasks-offline-v1`), and background/reconnect sync queue (`outbox`) for tasks, categories, projects, and attached photos.
- **Calendar Heatmap & Performance Analytics**:
  - Monthly completion heatmap (100% green vs scaled red intensity), auto-rollover, manual rescheduling, and Days/Weeks/Months/Years analytics.

## Commands

- **Development (Backend + Vite)**: `npm run dev`
- **Production Build**: `npm run build`
- **Production Start**: `npm start` (serves on `http://localhost:3000` and network `0.0.0.0:3000`)
- **Run Tests**: `npm test`
- **Typecheck**: `npm run typecheck`
- **Emergency Password Reset (CLI)**: `npm run reset-password`

## Persistent Database & Smooth Feature Upgrades (Hostinger / Git Auto-Deploy)

Git auto-deployments (such as Hostinger shared hosting) replace or reset files inside the repository folder on every push. Keep SQLite outside the deployment folder and enable cloud safety snapshots:

1. **Set `MYTASKS_DB_PATH=~/mytasks-data/mytasks.db`** in your Hostinger Environment Variables (`~` expands automatically to your home folder outside the deploy directory). On Linux production runtimes outside dev mode, MyTasks also defaults to `~/mytasks-data/mytasks.db` automatically if unset and adopts any existing `./data/mytasks.db` on first startup.
2. **Automatic S3 Cloud DB Sync & Recovery**: When Amazon S3 credentials are configured, Linux production builds automatically sync hot SQLite snapshots (`db/mytasks-latest.db` and daily archives `db/daily/mytasks-YYYY-MM-DD.db`) and auto-restore if a deploy starts with a missing or empty local database (override with `MYTASKS_S3_DB_SYNC=1` or `0`).
3. **Versioned Schema Migrations & Pre-Upgrade Backups**: Every new feature adds an immutable versioned migration in `server/migrations.ts` (`PRAGMA user_version` + `schema_migrations`). Whenever pending migrations run on an existing database, MyTasks automatically writes a local pre-upgrade `.bak` file before upgrading tables.

Optional one-time bootstrap variables: `MYTASKS_SUPER_ADMIN_EMAIL` and `MYTASKS_SUPER_ADMIN_PASSWORD`.


## Image Storage (Amazon S3 + WebP)

When Amazon S3 environment variables are set (see `.env.example`), uploaded task images, task completion photos, and profile pictures are automatically converted to **WebP** (`image/webp`) and stored privately in S3, while still being served through the authenticated `/api/images/:id` endpoint and cached offline in IndexedDB by the PWA service worker.

- `AWS_ACCESS_KEY_ID` — IAM access key ID (set in `.env`, never commit live keys)
- `AWS_SECRET_ACCESS_KEY` — IAM secret access key
- `AWS_REGION` / `AWS_DEFAULT_REGION` — bucket AWS region (e.g. `us-east-1`)
- `S3_BUCKET` — S3 bucket name (e.g. `indig-taskman`)
- `S3_PREFIX` — optional object key prefix (defaults to `mytasks`)

If `S3_BUCKET` or credentials are omitted, the server falls back to storing images inside SQLite while reading any existing SQLite-stored rows seamlessly.
