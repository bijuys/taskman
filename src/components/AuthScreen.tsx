import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Camera, CheckSquare, Download, Eye, EyeOff, Lock, Shield, ShieldCheck, Smartphone, UserPlus, WifiOff } from 'lucide-react';
import { api, ApiError } from '../api';
import { useSyncStatus } from '../offline/sync';
import type { UserAccount } from '../types';
import { prepareImageForUpload } from '../utils/image';
import { usePwaInstall } from '../utils/pwaInstall';
import { initAccessibleValidation } from '../utils/validation';

interface AuthScreenProps {
  hasSuperAdmin: boolean;
  userCount: number;
  onAuthenticated: (user: UserAccount) => void;
}

type AuthMode = 'signin' | 'signup' | 'setup_admin';

export function AuthScreen({ hasSuperAdmin, userCount, onAuthenticated }: AuthScreenProps) {
  const containerRef = useRef<HTMLElement>(null);
  const avatarFileRef = useRef<HTMLInputElement>(null);
  const syncStatus = useSyncStatus();
  const pwa = usePwaInstall();

  const initialInvite =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('invite') || '' : '';

  const [mode, setMode] = useState<AuthMode>(() => {
    if (initialInvite) return 'signup';
    if (!hasSuperAdmin && userCount === 0) return 'setup_admin';
    return 'signin';
  });

  const [inviteToken, setInviteToken] = useState(initialInvite);
  const [inviteLockedEmail, setInviteLockedEmail] = useState<string | null>(null);
  const [inviteNote, setInviteNote] = useState('');
  const [inviteValid, setInviteValid] = useState<boolean | null>(initialInvite ? null : null);

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [signupAvatarFile, setSignupAvatarFile] = useState<File | null>(null);
  const [signupAvatarPreview, setSignupAvatarPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!containerRef.current) return;
    return initAccessibleValidation(containerRef.current);
  }, [mode]);

  useEffect(() => {
    return () => {
      if (signupAvatarPreview) URL.revokeObjectURL(signupAvatarPreview);
    };
  }, [signupAvatarPreview]);

  useEffect(() => {
    const trimmed = inviteToken.trim();
    if (!trimmed || mode !== 'signup') {
      setInviteLockedEmail(null);
      setInviteNote('');
      setInviteValid(null);
      return;
    }
    let active = true;
    api
      .validateInvite(trimmed)
      .then((res) => {
        if (!active) return;
        setInviteValid(res.valid);
        setInviteLockedEmail(res.emailLocked ?? null);
        setInviteNote(res.note ?? '');
        if (res.emailLocked) setEmail(res.emailLocked);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setInviteValid(false);
        setInviteLockedEmail(null);
        setError(err instanceof ApiError ? err.message : 'Invalid or expired invitation.');
      });
    return () => {
      active = false;
    };
  }, [inviteToken, mode]);

  const handleAvatarChoice = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const prepared = await prepareImageForUpload(file);
      setSignupAvatarFile(prepared);
      if (signupAvatarPreview) URL.revokeObjectURL(signupAvatarPreview);
      setSignupAvatarPreview(URL.createObjectURL(prepared));
    } catch {
      setError('Could not process the selected image.');
    } finally {
      if (avatarFileRef.current) avatarFileRef.current.value = '';
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    const form = e.currentTarget;
    if (!form.checkValidity()) {
      form.reportValidity();
      const firstInvalid = form.querySelector<HTMLElement>(':invalid');
      firstInvalid?.focus();
      return;
    }

    setSubmitting(true);
    try {
      let signedUser: UserAccount;

      if (mode === 'setup_admin') {
        const res = await api.setupSuperAdmin(email.trim(), password, displayName.trim());
        signedUser = res.user;
      } else if (mode === 'signup') {
        const res = await api.signupWithInvite({
          token: inviteToken.trim(),
          email: email.trim(),
          password,
          displayName: displayName.trim(),
        });
        signedUser = res.user;
        if (signupAvatarFile) {
          try {
            const img = await api.uploadImage(signupAvatarFile);
            const prof = await api.updateProfile({ avatarImageId: img.imageId });
            signedUser = prof.user;
          } catch {
            // Signup already succeeded; user can retry avatar upload inside Profile settings
          }
        }
      } else {
        const res = await api.login(email.trim(), password);
        signedUser = res.user;
      }

      if (window.location.search.includes('invite=')) {
        window.history.replaceState(null, '', window.location.pathname);
      }
      onAuthenticated(signedUser);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Unable to sign in right now. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const isPasswordNew = mode === 'signup' || mode === 'setup_admin';

  return (
    <main ref={containerRef} className="auth-viewport">
      <section className="auth-card" aria-labelledby="auth-heading">
        <div className="auth-brand">
          <div className="brand-mark" aria-hidden="true">
            <CheckSquare size={22} strokeWidth={2.5} />
          </div>
          <div>
            <h1 id="auth-heading" className="auth-title">
              MyTasks
            </h1>
            <p className="auth-subtitle">
              {mode === 'setup_admin'
                ? 'Create your Super Admin account'
                : mode === 'signup'
                  ? 'Accept invitation & create your workspace'
                  : 'Private workspace — sign in to continue'}
            </p>
          </div>
        </div>

        <div className="segmented-tabs" role="tablist" aria-label="Authentication mode" style={{ inlineSize: '100%' }}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signin'}
            className="segmented-tab"
            style={{
              flex: 1,
              backgroundColor: mode === 'signin' ? 'var(--accent)' : undefined,
              color: mode === 'signin' ? 'var(--accent-contrast)' : undefined,
            }}
            onClick={() => {
              setMode('signin');
              setError(null);
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            className="segmented-tab"
            style={{
              flex: 1,
              backgroundColor: mode === 'signup' ? 'var(--accent)' : undefined,
              color: mode === 'signup' ? 'var(--accent-contrast)' : undefined,
            }}
            onClick={() => {
              setMode('signup');
              setError(null);
            }}
          >
            Invite Sign Up
          </button>
          {!hasSuperAdmin ? (
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'setup_admin'}
              className="segmented-tab"
              style={{
                flex: 1,
                backgroundColor: mode === 'setup_admin' ? 'var(--accent)' : undefined,
                color: mode === 'setup_admin' ? 'var(--accent-contrast)' : undefined,
              }}
              onClick={() => {
                setMode('setup_admin');
                setError(null);
              }}
            >
              Super Admin
            </button>
          ) : null}
        </div>

        {mode === 'setup_admin' ? (
          <div className="alert-banner alert-info" style={{ marginTop: '0.875rem' }}>
            <Shield size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              {userCount > 0
                ? `Existing database detected (${userCount} user account${userCount === 1 ? '' : 's'} retained as standard users). Create a new Super Admin account using a separate email.`
                : 'Initial setup: create the Super Admin account to invite users and manage database backups.'}
            </span>
          </div>
        ) : null}

        {mode === 'signup' && inviteValid ? (
          <div className="alert-banner alert-success" style={{ marginTop: '0.875rem' }}>
            <UserPlus size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              Invitation verified{inviteNote ? ` — ${inviteNote}` : ''}. Free private access included.
            </span>
          </div>
        ) : null}

        {mode === 'signin' && !hasSuperAdmin && userCount > 0 ? (
          <div className="alert-banner alert-info" style={{ marginTop: '0.875rem' }}>
            <ShieldCheck size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              Existing users can sign in below. Switch to <strong>Super Admin</strong> above to create the new Super Admin account.
            </span>
          </div>
        ) : null}

        {!syncStatus.online ? (
          <div className="alert-banner alert-danger" role="status" style={{ marginTop: '0.875rem' }}>
            <WifiOff size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>You are currently offline. Connect to your server to sign in or register.</span>
          </div>
        ) : null}

        {error ? (
          <div className="alert-banner alert-danger" role="alert" style={{ marginTop: '0.875rem' }}>
            <Lock size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{error}</span>
          </div>
        ) : null}

        <form className="auth-form" method="post" onSubmit={handleSubmit} noValidate>
          {mode === 'signup' ? (
            <div className="field">
              <label htmlFor="auth-invite-code">
                Invitation Code <span aria-hidden="true">*</span>
              </label>
              <input
                id="auth-invite-code"
                name="inviteToken"
                type="text"
                className="input"
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value)}
                placeholder="Paste invitation code or open invite link"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
              />
            </div>
          ) : null}

          {mode !== 'signin' ? (
            <div className="field">
              <label htmlFor="auth-display-name">Display Name (Optional)</label>
              <input
                id="auth-display-name"
                name="displayName"
                type="text"
                className="input"
                autoComplete="name"
                maxLength={80}
                placeholder="Your name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
          ) : null}

          {mode === 'signup' ? (
            <div className="field">
              <span style={{ fontSize: '0.875rem', fontWeight: 600 }}>Profile Picture (Optional)</span>
              <input
                ref={avatarFileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="visually-hidden"
                aria-label="Choose profile picture"
                onChange={(e) => void handleAvatarChoice(e)}
              />
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                {signupAvatarPreview ? (
                  <img
                    src={signupAvatarPreview}
                    alt="Selected profile preview"
                    className="user-avatar-img"
                    style={{ inlineSize: 48, blockSize: 48 }}
                  />
                ) : null}
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => avatarFileRef.current?.click()}
                >
                  <Camera size={15} aria-hidden="true" />
                  <span>{signupAvatarPreview ? 'Change Photo' : 'Add Profile Photo'}</span>
                </button>
              </div>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="auth-email">
              Email <span aria-hidden="true">*</span>
            </label>
            <span id="auth-email-hint" className="field-hint">
              Format: you@example.com
            </span>
            <input
              id="auth-email"
              name="email"
              type="email"
              className="input"
              value={email}
              readOnly={Boolean(mode === 'signup' && inviteLockedEmail)}
              onChange={(e) => {
                setEmail(e.target.value);
                e.target.setCustomValidity('');
              }}
              onInvalid={(e) => {
                e.currentTarget.setCustomValidity('Enter a valid email address.');
              }}
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="next"
              aria-describedby="auth-email-hint"
              data-error="auth-email-error"
              required
              autoFocus={mode === 'signin'}
            />
            <div id="auth-email-error" className="field-error">
              <span role="img" aria-label="Error">⚠</span> Enter a valid email address such as you@example.com.
            </div>
          </div>

          <div className="field">
            <label htmlFor="auth-password">
              Password <span aria-hidden="true">*</span>
            </label>
            <span id="auth-password-hint" className="field-hint">
              {isPasswordNew ? 'Minimum 8 characters.' : 'Enter your password.'}
            </span>
            <div className="password-wrap">
              <input
                id="auth-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                className="input"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  e.target.setCustomValidity('');
                }}
                onInvalid={(e) => {
                  e.currentTarget.setCustomValidity(
                    isPasswordNew
                      ? 'Password must be at least 8 characters.'
                      : 'Please enter your password.',
                  );
                }}
                autoComplete={isPasswordNew ? 'new-password' : 'current-password'}
                minLength={isPasswordNew ? 8 : 1}
                enterKeyHint="done"
                aria-describedby="auth-password-hint"
                data-error="auth-password-error"
                required
              />
              <button
                type="button"
                className="password-toggle"
                aria-pressed={showPassword}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
              >
                {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
            <div id="auth-password-error" className="field-error">
              <span role="img" aria-label="Error">⚠</span>{' '}
              {isPasswordNew
                ? 'Password must be at least 8 characters.'
                : 'Please enter your password.'}
            </div>
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? mode === 'setup_admin'
                ? 'Creating Super Admin…'
                : mode === 'signup'
                  ? 'Creating account…'
                  : 'Signing in…'
              : mode === 'setup_admin'
                ? 'Create Super Admin & Enter'
                : mode === 'signup'
                  ? 'Create Account & Enter'
                  : 'Sign In'}
          </button>
        </form>

        {!pwa.standalone && pwa.canInstallPrompt ? (
          <div style={{ marginTop: '0.875rem', display: 'grid' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void pwa.triggerInstall()}
            >
              <Download size={16} aria-hidden="true" />
              <span>Save MyTasks App to Device</span>
            </button>
          </div>
        ) : !pwa.standalone && pwa.isIos ? (
          <p className="field-hint" style={{ marginTop: '0.875rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
            <Smartphone size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
            <span>
              iPhone/iPad: tap <strong>Share → Add to Home Screen</strong> to install as an app.
            </span>
          </p>
        ) : null}
      </section>
    </main>
  );
}
