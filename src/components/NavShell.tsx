import {
  AlertTriangle,
  BarChart3,
  CalendarDays,
  Check,
  CheckSquare,
  CloudUpload,
  Download,
  FolderKanban,
  LogOut,
  Plus,
  RefreshCw,
  Settings,
  Shield,
  WifiOff,
} from 'lucide-react';
import type { SyncStatus } from '../offline/sync';
import type { UserAccount } from '../types';
import { usePwaInstall } from '../utils/pwaInstall';
import { UserAvatar } from './UserAvatar';

export type ActiveTab = 'tasks' | 'calendar' | 'analytics' | 'categories' | 'settings' | 'admin';

interface NavShellProps {
  activeTab: ActiveTab;
  onChangeTab: (tab: ActiveTab) => void;
  onQuickAddTask: () => void;
  onLogout: () => void;
  user: UserAccount;
  syncStatus: SyncStatus;
  onSyncNow: () => void;
  onOpenSyncSettings: () => void;
}

const BASE_NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  shortLabel: string;
  icon: typeof CheckSquare;
}> = [
  { id: 'tasks', label: 'Daily Tasks', shortLabel: 'Tasks', icon: CheckSquare },
  { id: 'calendar', label: 'Calendar', shortLabel: 'Calendar', icon: CalendarDays },
  { id: 'analytics', label: 'Performance', shortLabel: 'Reports', icon: BarChart3 },
  { id: 'categories', label: 'Categories & Projects', shortLabel: 'Organize', icon: FolderKanban },
  { id: 'settings', label: 'Profile & App', shortLabel: 'Profile', icon: Settings },
];

function SyncStatusPill({
  syncStatus,
  onSyncNow,
  onOpenSyncSettings,
  compact = false,
}: {
  syncStatus: SyncStatus;
  onSyncNow: () => void;
  onOpenSyncSettings: () => void;
  compact?: boolean;
}) {
  const { online, syncing, pendingCount, errors } = syncStatus;

  if (!online) {
    return (
      <button
        type="button"
        className={`sync-pill is-offline ${compact ? 'is-compact' : ''}`}
        onClick={onOpenSyncSettings}
        title={
          pendingCount > 0
            ? `Offline with ${pendingCount} pending change${pendingCount === 1 ? '' : 's'} queued for sync`
            : 'Working offline from cached data'
        }
      >
        <WifiOff size={14} aria-hidden="true" />
        <span>{pendingCount > 0 ? `Offline · ${pendingCount}` : 'Offline'}</span>
      </button>
    );
  }

  if (syncing) {
    return (
      <span className={`sync-pill is-syncing ${compact ? 'is-compact' : ''}`} aria-live="polite">
        <RefreshCw size={14} className="spin-icon" aria-hidden="true" />
        <span>Syncing…</span>
      </span>
    );
  }

  if (pendingCount > 0) {
    return (
      <button
        type="button"
        className={`sync-pill is-pending ${compact ? 'is-compact' : ''}`}
        onClick={onSyncNow}
        title="Tap to sync pending offline changes now"
      >
        <CloudUpload size={14} aria-hidden="true" />
        <span>{compact ? `Sync ${pendingCount}` : `Sync ${pendingCount} pending`}</span>
      </button>
    );
  }

  if (errors.length > 0) {
    return (
      <button
        type="button"
        className={`sync-pill is-error ${compact ? 'is-compact' : ''}`}
        onClick={onOpenSyncSettings}
        title="Some offline changes could not sync — view details"
      >
        <AlertTriangle size={14} aria-hidden="true" />
        <span>Sync issue</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className={`sync-pill is-synced ${compact ? 'is-compact' : ''}`}
      onClick={onSyncNow}
      title="Connected and synced — tap to refresh from server"
      aria-label="Connected and synced, refresh from server"
    >
      <Check size={14} aria-hidden="true" />
      <span>Synced</span>
    </button>
  );
}

export function NavShell({
  activeTab,
  onChangeTab,
  onQuickAddTask,
  onLogout,
  user,
  syncStatus,
  onSyncNow,
  onOpenSyncSettings,
}: NavShellProps) {
  const pwa = usePwaInstall();
  const navItems =
    user.role === 'super_admin'
      ? [
          ...BASE_NAV_ITEMS,
          { id: 'admin' as const, label: 'Super Admin', shortLabel: 'Admin', icon: Shield },
        ]
      : BASE_NAV_ITEMS;

  return (
    <>
      <header className="mobile-topbar">
        <div className="mobile-brand">
          <div className="brand-mark" style={{ inlineSize: 34, blockSize: 34, borderRadius: 10 }} aria-hidden="true">
            <CheckSquare size={18} strokeWidth={2.5} />
          </div>
          <span>MyTasks</span>
        </div>

        <div className="mobile-topbar-actions">
          <SyncStatusPill
            syncStatus={syncStatus}
            onSyncNow={onSyncNow}
            onOpenSyncSettings={onOpenSyncSettings}
            compact
          />
          {pwa.canInstallPrompt && !pwa.standalone ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void pwa.triggerInstall()}
              aria-label="Install app on device"
            >
              <Download size={15} aria-hidden="true" />
              <span>Install</span>
            </button>
          ) : null}
          <button type="button" className="btn btn-primary btn-sm" onClick={onQuickAddTask}>
            <Plus size={16} aria-hidden="true" />
            <span>New</span>
          </button>
        </div>
      </header>

      <aside className="desktop-sidebar">
        <div className="sidebar-brand">
          <div className="brand-mark" aria-hidden="true">
            <CheckSquare size={22} strokeWidth={2.5} />
          </div>
          <div>
            <p className="sidebar-brand-title">MyTasks</p>
            <p className="sidebar-brand-sub">
              {user.role === 'super_admin' ? 'Super Admin Workspace' : 'Private Workspace'}
            </p>
          </div>
        </div>

        <button type="button" className="btn btn-primary" onClick={onQuickAddTask}>
          <Plus size={18} aria-hidden="true" />
          <span>New Task</span>
        </button>

        <nav aria-label="Primary">
          <ul className="sidebar-nav-list">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isCurrent = activeTab === item.id;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="sidebar-nav-btn"
                    aria-current={isCurrent ? 'page' : undefined}
                    onClick={() => onChangeTab(item.id)}
                  >
                    <Icon size={18} aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="sidebar-footer">
          <SyncStatusPill
            syncStatus={syncStatus}
            onSyncNow={onSyncNow}
            onOpenSyncSettings={onOpenSyncSettings}
          />
          {pwa.canInstallPrompt && !pwa.standalone ? (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void pwa.triggerInstall()}
            >
              <Download size={15} aria-hidden="true" />
              <span>Install App</span>
            </button>
          ) : null}
          <div className="sidebar-user-row">
            <UserAvatar
              avatarUrl={user.avatarUrl}
              displayName={user.displayName}
              email={user.email}
              size={34}
            />
            <div style={{ minInlineSize: 0 }}>
              {user.displayName ? (
                <div className="sidebar-user-name" title={user.displayName}>
                  {user.displayName}
                </div>
              ) : null}
              <div className="sidebar-user-email" title={user.email}>
                {user.email}
              </div>
            </div>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onLogout}>
            <LogOut size={16} aria-hidden="true" />
            <span>Lock &amp; Sign Out</span>
          </button>
        </div>
      </aside>

      <nav className="mobile-bottom-nav" aria-label="Mobile Navigation">
        <ul
          className="mobile-nav-list"
          style={{ '--nav-count': navItems.length } as React.CSSProperties}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isCurrent = activeTab === item.id;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="mobile-nav-btn"
                  aria-current={isCurrent ? 'page' : undefined}
                  onClick={() => onChangeTab(item.id)}
                >
                  <Icon size={20} aria-hidden="true" />
                  <span>{item.shortLabel}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
