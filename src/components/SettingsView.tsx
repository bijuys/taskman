import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  Mail,
  Monitor,
  Moon,
  ShieldAlert,
  Sun,
} from 'lucide-react';
import { api, ApiError } from '../api';
import type { ThemePreference, UserAccount } from '../types';

interface SettingsViewProps {
  user: UserAccount;
  themePreference: ThemePreference;
  systemScheme: 'light' | 'dark';
  onChangeTheme: (pref: ThemePreference) => void;
  onUserUpdated: (user: UserAccount) => void;
  onLogout: () => void;
  onLoggedOutAll: () => void;
  onNotify: (msg: string) => void;
}

export function SettingsView({
  user,
  themePreference,
  systemScheme,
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

  useEffect(() => {
    setNewEmail(user.email);
  }, [user.email]);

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
    await api.logoutAll();
    onLoggedOutAll();
  };

  return (
    <section aria-labelledby="settings-heading" style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
      <div className="page-header">
        <div>
          <h1 id="settings-heading" className="page-title">
            Security &amp; Preferences
          </h1>
          <p className="page-subtitle">
            Manage your private login credentials, appearance, and backups.
          </p>
        </div>
      </div>

      <div className="settings-grid">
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

          <button type="submit" className="btn btn-primary" disabled={pwSaving}>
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

          <button type="submit" className="btn btn-secondary" disabled={emailSaving}>
            {emailSaving ? 'Saving Email…' : 'Update Email'}
          </button>
        </form>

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
              <span>System (Currently {systemScheme})</span>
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

            <button type="button" className="btn btn-danger" onClick={handleLogoutAll}>
              <ShieldAlert size={16} aria-hidden="true" />
              <span>Lock All Devices</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
