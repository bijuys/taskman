import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  Mail,
  Monitor,
  Moon,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Sun,
  WifiOff,
} from 'lucide-react';
import { api, ApiError } from '../api';
import { clearSyncErrors, type SyncStatus } from '../offline/sync';
import type { ThemePreference, UserAccount } from '../types';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface SettingsViewProps {
  user: UserAccount;
  themePreference: ThemePreference;
  systemScheme: 'light' | 'dark';
  syncStatus: SyncStatus;
  onSyncNow: () => void;
  onChangeTheme: (pref: ThemePreference) => void;
  onUserUpdated: (user: UserAccount) => void;
  onLogout: () => void;
  onLoggedOutAll: () => void;
  onNotify: (msg: string) => void;
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    nav.standalone === true
  );
}

export function SettingsView({
  user,
  themePreference,
  systemScheme,
  syncStatus,
  onSyncNow,
  onChangeTheme,
  onUserUpdated,
  onLogout,
  onLoggedOutAll,
  onNotify,
}: SettingsViewProps) {
  const pwFormRef = useRef<HTMLFormElement>(null);
  const emailFormRef = useRef<HTMLFormElement>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [showCurrentPw, setShowCurrentPw] = useState(false);
  const [showNewPw, setShowNewPw] = useState(false);
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMessage, setPwMessage] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);

  const [newEmail, setNewEmail] = useState(user.email);
  const [emailConfirmPw, setEmailConfirmPw] = useState('');
  const [emailSaving, setEmailSaving] = useState(false);
  const [emailMessage, setEmailMessage] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);

  const [standalone, setStandalone] = useState(() => isStandaloneMode());
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    setNewEmail(user.email);
  }, [user.email]);

  useEffect(() => {
    const mq = window.matchMedia('(display-mode: standalone)');
    const onDisplayChange = () => setStandalone(isStandaloneMode());
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstallPrompt(null);
      setStandalone(true);
      onNotify('MyTasks installed on this device.');
    };

    mq.addEventListener('change', onDisplayChange);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      mq.removeEventListener('change', onDisplayChange);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [onNotify]);

  const handleInstallApp = async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const result = await installPrompt.userChoice;
    if (result.outcome === 'accepted') {
      setInstallPrompt(null);
    }
  };

  const handlePasswordSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setPwMessage(null);
    if (newPassword.length < 8) {
      setPwMessage({ type: 'danger', text: 'New password must be at least 8 characters.' });
      return;
    }

    setPwSaving(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      pwFormRef.current?.reset();
      setPwMessage({
        type: 'success',
        text: 'Password updated. All other devices have been signed out for security.',
      });
      onNotify('Password updated.');
    } catch (err) {
      setPwMessage({
        type: 'danger',
        text: err instanceof ApiError ? err.message : 'Failed to update password.',
      });
    } finally {
      setPwSaving(false);
    }
  };

  const handleEmailSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setEmailMessage(null);
    setEmailSaving(true);
    try {
      const res = await api.changeEmail(emailConfirmPw, newEmail.trim());
      setEmailConfirmPw('');
      emailFormRef.current?.reset();
      onUserUpdated(res.user);
      setEmailMessage({ type: 'success', text: 'Account email updated.' });
      onNotify('Account email updated.');
    } catch (err) {
      setEmailMessage({
        type: 'danger',
        text: err instanceof ApiError ? err.message : 'Failed to update email.',
      });
    } finally {
      setEmailSaving(false);
    }
  };

  const handleExport = async () => {
    try {
      const payload = await api.exportBackup();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mytasks-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify('Downloaded MyTasks JSON backup.');
    } catch {
      onNotify('Failed to export backup.');
    }
  };

  const handleLogoutAll = async () => {
    try {
      await api.logoutAll();
      onLoggedOutAll();
    } catch (err) {
      onNotify(err instanceof ApiError ? err.message : 'Connect to the internet to lock all devices.');
    }
  };

  const formattedLastSync = syncStatus.lastSyncAt
    ? new Date(syncStatus.lastSyncAt).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : 'Not yet synced';

  return (
    <section aria-labelledby="settings-heading" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div className="page-header">
        <div>
          <h1 id="settings-heading" className="page-title">
            Security &amp; App Preferences
          </h1>
          <p className="page-subtitle">
            Manage offline sync, mobile installation, private login credentials, appearance, and backups.
          </p>
        </div>
      </div>

      <div className="settings-grid">
        {/* Mobile PWA & Offline Sync */}
        <div id="sync-settings-card" className="card settings-card">
          <h2 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Smartphone size={19} aria-hidden="true" />
            <span>Mobile App &amp; Offline Sync</span>
          </h2>

          <p className="field-hint" style={{ margin: 0 }}>
            Tasks, categories, projects, and attached photos work offline and automatically sync with your server when internet connectivity returns.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
            <span className={`badge ${syncStatus.online ? 'badge-success' : 'badge-due-soon'}`}>
              {syncStatus.online ? <CheckCircle2 size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
              <span>{syncStatus.online ? 'Online' : 'Offline Mode'}</span>
            </span>
            <span className={`badge ${syncStatus.pendingCount > 0 ? 'badge-due-soon' : 'badge-neutral'}`}>
              <CloudUpload size={12} aria-hidden="true" />
              <span>
                {syncStatus.pendingCount === 0
                  ? 'All changes synced'
                  : `${syncStatus.pendingCount} pending change${syncStatus.pendingCount === 1 ? '' : 's'}`}
              </span>
            </span>
            <span className="badge badge-neutral">
              <span>{standalone ? 'Installed App' : 'Browser Mode'}</span>
            </span>
          </div>

          <p className="field-hint" style={{ margin: 0 }}>
            Last server sync: <strong>{formattedLastSync}</strong>
          </p>

          {syncStatus.errors.length > 0 ? (
            <div className="alert-banner alert-danger" role="alert" style={{ flexDirection: 'column', gap: '0.4rem' }}>
              <strong>Sync notices ({syncStatus.errors.length})</strong>
              <ul style={{ margin: 0, paddingInlineStart: '1.1rem' }}>
                {syncStatus.errors.map((err) => (
                  <li key={err.id}>
                    {err.opType}: {err.message}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => void clearSyncErrors()}
              >
                Dismiss notices
              </button>
            </div>
          ) : null}

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.625rem' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!syncStatus.online || syncStatus.syncing}
              onClick={onSyncNow}
            >
              <RefreshCw size={16} className={syncStatus.syncing ? 'spin-icon' : undefined} aria-hidden="true" />
              <span>{syncStatus.syncing ? 'Syncing…' : 'Sync Now'}</span>
            </button>

            {installPrompt && !standalone ? (
              <button type="button" className="btn btn-secondary" onClick={() => void handleInstallApp()}>
                <Download size={16} aria-hidden="true" />
                <span>Install App on Device</span>
              </button>
            ) : null}
          </div>

          {!standalone && !installPrompt ? (
            <p className="field-hint" style={{ margin: 0 }}>
              Install on mobile: on <strong>iPhone/iPad Safari</strong> tap <strong>Share → Add to Home Screen</strong>; on <strong>Android Chrome/Edge</strong> open the browser menu and tap <strong>Install app</strong>.
            </p>
          ) : null}
        </div>

        {/* Theme Preference */}
        <div className="card settings-card">
          <h2 style={{ margin: 0, fontSize: '1.125rem' }}>Appearance</h2>
          <p className="field-hint" style={{ margin: 0 }}>
            Follow your device theme automatically or pin Light or Dark mode.
          </p>

          <div className="segmented-tabs" role="radiogroup" aria-label="Color theme">
            <button
              type="button"
              role="radio"
              aria-checked={themePreference === 'system'}
              className="segmented-tab"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                backgroundColor: themePreference === 'system' ? 'var(--accent)' : undefined,
                color: themePreference === 'system' ? 'var(--accent-contrast)' : undefined,
              }}
              onClick={() => onChangeTheme('system')}
            >
              <Monitor size={15} aria-hidden="true" />
              <span>System ({systemScheme})</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={themePreference === 'light'}
              className="segmented-tab"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                backgroundColor: themePreference === 'light' ? 'var(--accent)' : undefined,
                color: themePreference === 'light' ? 'var(--accent-contrast)' : undefined,
              }}
              onClick={() => onChangeTheme('light')}
            >
              <Sun size={15} aria-hidden="true" />
              <span>Light</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={themePreference === 'dark'}
              className="segmented-tab"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                backgroundColor: themePreference === 'dark' ? 'var(--accent)' : undefined,
                color: themePreference === 'dark' ? 'var(--accent-contrast)' : undefined,
              }}
              onClick={() => onChangeTheme('dark')}
            >
              <Moon size={15} aria-hidden="true" />
              <span>Dark</span>
            </button>
          </div>
        </div>

        {/* Change Password */}
        <form ref={pwFormRef} className="card settings-card" onSubmit={handlePasswordSubmit}>
          <h2 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <KeyRound size={19} aria-hidden="true" />
            <span>Change Password</span>
          </h2>

          {pwMessage ? (
            <div className={`alert-banner alert-${pwMessage.type}`} role="alert">
              <span>{pwMessage.text}</span>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="pw-current">Current Password</label>
            <div className="password-wrap">
              <input
                id="pw-current"
                name="currentPassword"
                type={showCurrentPw ? 'text' : 'password'}
                className="input"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="password-toggle"
                aria-pressed={showCurrentPw}
                aria-label={showCurrentPw ? 'Hide current password' : 'Show current password'}
                onClick={() => setShowCurrentPw((p) => !p)}
              >
                {showCurrentPw ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
          </div>

          <div className="field">
            <label htmlFor="pw-new">New Password</label>
            <span id="pw-new-hint" className="field-hint">
              Minimum 8 characters. Changing password signs out other devices.
            </span>
            <div className="password-wrap">
              <input
                id="pw-new"
                name="newPassword"
                type={showNewPw ? 'text' : 'password'}
                className="input"
                autoComplete="new-password"
                aria-describedby="pw-new-hint"
                minLength={8}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
              <button
                type="button"
                className="password-toggle"
                aria-pressed={showNewPw}
                aria-label={showNewPw ? 'Hide new password' : 'Show new password'}
                onClick={() => setShowNewPw((p) => !p)}
              >
                {showNewPw ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
          </div>

          <button type="submit" className="btn btn-primary" disabled={pwSaving || !syncStatus.online}>
            {pwSaving ? 'Updating Password…' : 'Update Password'}
          </button>
        </form>

        {/* Update Email */}
        <form ref={emailFormRef} className="card settings-card" onSubmit={handleEmailSubmit}>
          <h2 style={{ margin: 0, fontSize: '1.125rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Mail size={19} aria-hidden="true" />
            <span>Login Email</span>
          </h2>

          {emailMessage ? (
            <div className={`alert-banner alert-${emailMessage.type}`} role="alert">
              <span>{emailMessage.text}</span>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="settings-email">Owner Email</label>
            <input
              id="settings-email"
              name="email"
              type="email"
              className="input"
              autoComplete="username"
              spellCheck={false}
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="settings-email-pw">Confirm Current Password</label>
            <input
              id="settings-email-pw"
              name="confirmPassword"
              type="password"
              className="input"
              autoComplete="current-password"
              value={emailConfirmPw}
              onChange={(e) => setEmailConfirmPw(e.target.value)}
              required
            />
          </div>

          <button type="submit" className="btn btn-secondary" disabled={emailSaving || !syncStatus.online}>
            {emailSaving ? 'Saving Email…' : 'Update Email'}
          </button>
        </form>

        {/* Session & Export */}
        <div className="card settings-card">
          <h2 style={{ margin: 0, fontSize: '1.125rem' }}>Session &amp; Data</h2>
          <p className="field-hint" style={{ margin: 0 }}>
            Download a JSON backup of your tasks and categories, or lock your active sessions across web and mobile.
          </p>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.625rem' }}>
            <button type="button" className="btn btn-secondary" onClick={handleExport}>
              <Download size={16} aria-hidden="true" />
              <span>Export JSON Backup</span>
            </button>

            <button type="button" className="btn btn-secondary" onClick={onLogout}>
              <LogOut size={16} aria-hidden="true" />
              <span>Sign Out</span>
            </button>

            <button
              type="button"
              className="btn btn-danger"
              disabled={!syncStatus.online}
              onClick={handleLogoutAll}
            >
              <ShieldAlert size={16} aria-hidden="true" />
              <span>Lock All Devices</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
