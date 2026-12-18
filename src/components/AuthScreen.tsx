import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckSquare, Eye, EyeOff, Lock, ShieldCheck, WifiOff } from 'lucide-react';
import { api, ApiError } from '../api';
import { useSyncStatus } from '../offline/sync';
import type { UserAccount } from '../types';
import { initAccessibleValidation } from '../utils/validation';

interface AuthScreenProps {
  initialized: boolean;
  onAuthenticated: (user: UserAccount) => void;
}

export function AuthScreen({ initialized, onAuthenticated }: AuthScreenProps) {
  const containerRef = useRef<HTMLElement>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const syncStatus = useSyncStatus();

  useEffect(() => {
    if (!containerRef.current) return;
    return initAccessibleValidation(containerRef.current);
  }, [initialized]);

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
      const result = initialized
        ? await api.login(email.trim(), password)
        : await api.setupAccount(email.trim(), password);
      onAuthenticated(result.user);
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
              {initialized
                ? 'Private workspace — sign in to continue'
                : 'First-time setup — create your private access'}
            </p>
          </div>
        </div>

        {!initialized ? (
          <div className="alert-banner alert-info">
            <ShieldCheck size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              Single-user private mode: set your email and password once. You can change your password anytime inside your private area.
            </span>
          </div>
        ) : null}

        {!syncStatus.online ? (
          <div className="alert-banner alert-danger" role="status" style={{ marginTop: '0.875rem' }}>
            <WifiOff size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>You are currently offline. Connect to your server to sign in on this device.</span>
          </div>
        ) : null}

        {error ? (
          <div className="alert-banner alert-danger" role="alert" style={{ marginTop: '0.875rem' }}>
            <Lock size={17} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
            <span>{error}</span>
          </div>
        ) : null}

        <form className="auth-form" method="post" onSubmit={handleSubmit} noValidate>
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
              autoFocus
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
              {initialized ? 'Enter your private password.' : 'Minimum 8 characters.'}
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
                    initialized ? 'Please enter your password.' : 'Password must be at least 8 characters.',
                  );
                }}
                autoComplete={initialized ? 'current-password' : 'new-password'}
                minLength={initialized ? 1 : 8}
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
              {initialized ? 'Please enter your password.' : 'Password must be at least 8 characters.'}
            </div>
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? initialized
                ? 'Signing in…'
                : 'Creating workspace…'
              : initialized
                ? 'Sign In'
                : 'Create & Enter MyTasks'}
          </button>
        </form>
      </section>
    </main>
  );
}
