import { useId, useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { api, ApiError } from '../api.ts';
import type { LoginResponse, ServerConfig } from '../types.ts';

interface LoginFormProps {
  config: ServerConfig;
  onSuccess: (result: LoginResponse) => void | Promise<void>;
  onCancel?: () => void;
  compact?: boolean;
  headingId?: string;
}

export function LoginForm({ config, onSuccess, onCancel, compact = false, headingId }: LoginFormProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const passwordId = useId();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (!username.trim() || !password) {
      setError('Enter a username and password.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      setError('Use at least 8 characters for your password.');
      return;
    }
    setBusy(true);
    try {
      const result =
        mode === 'login'
          ? await api.login(username.trim(), password)
          : await api.signup({
              username: username.trim(),
              password,
              displayName: displayName.trim() || username.trim(),
              timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
            });
      await onSuccess(result);
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not reach the server.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className={compact ? '' : 'mt-1'}>
      <div className={compact ? 'mb-4' : 'mb-6'}>
        <h2
          id={headingId}
          className={compact ? 'text-[20px] font-semibold tracking-[-0.03em]' : undefined}
        >
          {mode === 'login' ? (compact ? 'Add an account' : 'Sign in') : 'Create an account'}
        </h2>
        {compact ? (
          <p className="mt-1 text-xs text-base-content/50">
            {mode === 'login'
              ? 'Sign in to show its calendars alongside your others.'
              : 'Your account stays on your own server.'}
          </p>
        ) : null}
      </div>

      <div className="space-y-3.5">
        <label className="block">
          <span className="field-label">Username</span>
          <input
            className="input w-full"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            autoFocus
            placeholder="you"
          />
        </label>

        {mode === 'signup' ? (
          <label className="block">
            <span className="field-label">Display name</span>
            <input
              className="input w-full"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              autoComplete="name"
              placeholder="Your name"
            />
          </label>
        ) : null}

        <div className="block">
          <label className="field-label" htmlFor={passwordId}>Password</label>
          <span className="relative block">
            <input
              id={passwordId}
              className="input w-full pr-10"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              placeholder="••••••••"
            />
            <button
              type="button"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-base-content/40 hover:text-base-content"
              onClick={() => setShowPassword((value) => !value)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </span>
        </div>

        {error ? <div className="alert alert-error alert-soft py-2 text-xs">{error}</div> : null}

        <button type="submit" className="btn btn-primary w-full" disabled={busy}>
          {busy ? <span className="loading loading-spinner loading-xs" /> : null}
          {mode === 'login' ? 'Sign in' : 'Create account'}
          {!busy ? <ArrowRight size={15} /> : null}
        </button>
      </div>

      <div className="mt-5 flex items-center justify-between gap-3 text-xs">
        {config.allowSignup ? (
          <button
            type="button"
            className="link link-hover text-base-content/55"
            onClick={() => {
              setMode(mode === 'login' ? 'signup' : 'login');
              setError('');
            }}
          >
            {mode === 'login' ? 'Create an account' : 'I already have an account'}
          </button>
        ) : (
          <span className="text-base-content/40">Registration is disabled.</span>
        )}
        {onCancel ? (
          <button type="button" className="link link-hover text-base-content/55" onClick={onCancel}>
            Cancel
          </button>
        ) : null}
      </div>
    </form>
  );
}
