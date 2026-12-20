import { useMemo, useState } from 'react';
import { Check, Globe, KeyRound, UserRound } from 'lucide-react';
import { api } from '../api.ts';
import { AVATAR_COLORS, accountColor } from '../colors.ts';
import { initials } from '../dates.ts';
import type { Account } from '../types.ts';
import { ColorSwatches } from './ColorSwatches.tsx';
import { Modal } from './Modal.tsx';

interface SettingsModalProps {
  account: Account;
  onClose: () => void;
  onSaved: (account: Account) => Promise<void>;
}

export function getTimezones(): string[] {
  try {
    const zones = Intl.supportedValuesOf('timeZone');
    return [...zones].sort();
  } catch {
    return ['UTC'];
  }
}

export function SettingsModal({ account, onClose, onSaved }: SettingsModalProps) {
  const [displayName, setDisplayName] = useState(account.user.displayName);
  const [avatarColor, setAvatarColor] = useState<string | null>(account.user.avatarColor ?? null);
  const [timezoneValue, setTimezoneValue] = useState(
    account.user.timezone === 'UTC'
      ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
      : account.user.timezone,
  );
  const [tzQuery, setTzQuery] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const resolvedColor = avatarColor ?? accountColor(account.user.id);

  const timezones = useMemo(
    () =>
      tzQuery
        ? getTimezones()
            .filter((zone) => zone.toLowerCase().includes(tzQuery.toLowerCase()))
            .slice(0, 50)
        : getTimezones(),
    [tzQuery],
  );

  async function save() {
    setError('');
    setSaved(false);
    if (!displayName.trim()) {
      setError('Display name cannot be empty.');
      return;
    }
    if (newPassword || currentPassword || confirmPassword) {
      if (!currentPassword) {
        setError('Enter your current password to change it.');
        return;
      }
      if (newPassword.length < 8) {
        setError('New password must be at least 8 characters.');
        return;
      }
      if (newPassword !== confirmPassword) {
        setError('New passwords do not match.');
        return;
      }
    }
    setBusy(true);
    try {
      const result = await api.updateMe(account.token, {
        displayName: displayName.trim(),
        timezone: timezoneValue,
        avatarColor,
      });
      if (newPassword) {
        await api.changePassword(account.token, { currentPassword, newPassword });
      }
      await onSaved({ ...account, user: result.user });
      setSaved(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save your settings.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose} className="max-w-lg" labelledBy="settings-dialog-title">
      <h2 id="settings-dialog-title" className="text-lg font-semibold">
        Account settings
      </h2>
      <p className="mt-1 mb-2 text-xs text-base-content/50">@{account.user.username}</p>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
      <section className="settings-section">
        <h3 className="settings-heading">
          <UserRound size={13} /> Profile
        </h3>
        <div className="settings-rows">
          <div className="flex items-center gap-3">
            <span
              className="avatar-badge !h-11 !w-11 !border-0 !text-sm"
              style={{ background: resolvedColor }}
            >
              {initials(displayName || account.user.username)}
            </span>
            <div className="min-w-0 flex-1">
              <span className="field-label">Avatar colour</span>
              <div className="flex items-center gap-2">
                <ColorSwatches
                  colors={AVATAR_COLORS}
                  value={avatarColor ?? resolvedColor}
                  onChange={(color) => setAvatarColor(color)}
                  size="sm"
                />
                {avatarColor !== null ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setAvatarColor(null)}
                  >
                    Automatic
                  </button>
                ) : null}
              </div>
            </div>
          </div>
          <label className="block">
            <span className="field-label">Display name</span>
            <input
              className="input w-full"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              maxLength={80}
            />
          </label>
        </div>
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">
          <Globe size={13} /> Preferences
        </h3>
        <div className="settings-rows">
          <div className="block">
            <span className="field-label">Timezone</span>
            <input
              className="input w-full"
              list="demeter-tz"
              value={timezoneValue}
              onChange={(event) => {
                setTimezoneValue(event.target.value);
                setTzQuery(event.target.value);
              }}
              placeholder="Europe/Paris"
            />
            <datalist id="demeter-tz">
              {timezones.map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
            <p className="mt-1 text-[10px] text-base-content/40">
              Used as the default timezone for new calendars and floating feed times
            </p>
          </div>
        </div>
      </section>

      <section className="settings-section">
        <h3 className="settings-heading">
          <KeyRound size={13} /> Security
        </h3>
        <div className="settings-rows">
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              type="password"
              className="input w-full"
              placeholder="Current password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
            <input
              type="password"
              className="input w-full"
              placeholder="New password (8+ characters)"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
            <input
              type="password"
              className="input w-full"
              placeholder="Confirm new password"
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
            />
          </div>
          <p className="text-[10px] text-base-content/40">
            Changing your password signs out other devices; this session stays signed in
          </p>
        </div>
      </section>

      {error ? <div className="alert alert-error alert-soft mt-3 py-2 text-xs">{error}</div> : null}

      <div className="modal-action mt-4 items-center justify-between gap-2">
        <div className="min-h-5">
          {saved ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-success">
              <Check size={13} /> Saved
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            {busy ? <span className="loading loading-spinner loading-xs" /> : null}
            Save changes
          </button>
        </div>
      </div>
      </form>
    </Modal>
  );
}
