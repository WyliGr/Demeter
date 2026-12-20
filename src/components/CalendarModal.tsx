import { useState } from 'react';
import { Link2, Lock, RefreshCw, Trash2 } from 'lucide-react';
import type { Account, Calendar } from '../types.ts';
import { CALENDAR_COLORS } from '../colors.ts';
import { relativeRefresh, timezone } from '../dates.ts';
import { ColorSwatches } from './ColorSwatches.tsx';
import { Modal } from './Modal.tsx';

export type CalendarTab = 'calendar' | 'subscription';

interface CalendarModalProps {
  accounts: Account[];
  defaultAccountId: number | null;
  editing?: Calendar;
  initialTab?: CalendarTab;
  onClose: () => void;
  onCreate: (
    accountId: number,
    input: { type: 'local' | 'subscription'; name: string; color: string; description: string; url?: string },
  ) => Promise<void>;
  onUpdate: (
    accountId: number,
    calendar: Calendar,
    input: { name: string; color: string; description: string },
  ) => Promise<void>;
  onDelete: (accountId: number, calendar: Calendar) => Promise<void>;
  onRefresh: (accountId: number, calendar: Calendar) => Promise<{ ok: boolean; error?: string }>;
}

export function CalendarModal(props: CalendarModalProps) {
  const { accounts, defaultAccountId, editing, initialTab = 'calendar', onClose, onCreate, onUpdate, onDelete, onRefresh } = props;
  const editingAccount = editing
    ? accounts.find((account) => account.calendars.some((calendar) => calendar.id === editing.id))
    : undefined;

  const [tab, setTab] = useState<CalendarTab>(editing?.type === 'subscription' ? 'subscription' : initialTab);
  const [accountId, setAccountId] = useState<number>(
    editingAccount?.user.id ?? defaultAccountId ?? accounts[0]?.user.id ?? 0,
  );
  const [name, setName] = useState(editing?.name ?? '');
  const [color, setColor] = useState(editing?.color ?? CALENDAR_COLORS[0]);
  const [description, setDescription] = useState(editing?.description ?? '');
  const [url, setUrl] = useState(editing?.sourceUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const isEditing = Boolean(editing);
  const isSubscription = editing ? editing.type === 'subscription' : tab === 'subscription';

  async function save() {
    setError('');
    if (!name.trim()) {
      setError('Give the calendar a name.');
      return;
    }
    if (!accountId) {
      setError('Choose an account.');
      return;
    }
    if (!isEditing && isSubscription) {
      if (!url.trim()) {
        setError('Paste the ICS feed URL.');
        return;
      }
      try {
        const parsed = new URL(url.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error();
      } catch {
        setError('The feed URL must start with http:// or https://');
        return;
      }
    }
    setBusy(true);
    try {
      if (editing) {
        await onUpdate(accountId, editing, {
          name: name.trim(),
          color,
          description,
        });
      } else {
        await onCreate(accountId, {
          type: isSubscription ? 'subscription' : 'local',
          name: name.trim(),
          color,
          description,
          url: isSubscription ? url.trim() : undefined,
        });
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the calendar.');
      setBusy(false);
    }
  }

  async function refresh() {
    if (!editing || !editingAccount) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await onRefresh(editingAccount.user.id, editing);
      if (result.ok) setNotice('Feed refreshed.');
      else setError(result.error ?? 'Could not refresh the feed.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not refresh the feed.');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!editing || !editingAccount) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onDelete(editingAccount.user.id, editing);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the calendar.');
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose} className="max-w-lg" labelledBy="calendar-dialog-title">
      <h2 id="calendar-dialog-title" className="text-lg font-semibold tracking-[-0.02em]">
        {editing ? (editing.type === 'subscription' ? 'Subscription calendar' : 'Edit calendar') : 'Add a calendar'}
      </h2>
      <p className="mt-1 mb-4 text-xs text-base-content/50">
        {editing
          ? editing.type === 'subscription'
            ? 'This feed is mirrored into Demeter and published read-only over CalDAV.'
            : 'Calendars are published over CalDAV automatically.'
          : 'Create a local calendar or mirror an ICS feed. Both show up in CalDAV clients.'}
      </p>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
      {!isEditing ? (
        <div role="tablist" className="tabs tabs-box mb-4 w-full">
          <button
            type="button"
            role="tab"
            className={`tab flex-1 ${tab === 'calendar' ? 'tab-active' : ''}`}
            onClick={() => setTab('calendar')}
          >
            Local calendar
          </button>
          <button
            type="button"
            role="tab"
            className={`tab flex-1 ${tab === 'subscription' ? 'tab-active' : ''}`}
            onClick={() => setTab('subscription')}
          >
            ICS subscription
          </button>
        </div>
      ) : null}

      <div className="space-y-3.5">
        {!isEditing && accounts.length > 1 ? (
          <label className="block">
            <span className="field-label">Account</span>
            <select
              className="select w-full"
              value={accountId}
              onChange={(event) => setAccountId(Number(event.target.value))}
            >
              {accounts.map((account) => (
                <option key={account.user.id} value={account.user.id}>
                  {account.user.displayName} (@{account.user.username})
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <label className="block">
          <span className="field-label">Name</span>
          <input
            className="input w-full"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={isSubscription ? 'Holidays' : 'Work'}
            autoFocus
          />
        </label>

        {!isEditing && isSubscription ? (
          <label className="block">
            <span className="field-label">ICS feed URL</span>
            <span className="relative block">
              <input
                className="input w-full pl-9"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://example.com/calendar.ics"
                inputMode="url"
              />
              <Link2
                size={14}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-base-content/35"
              />
            </span>
            <span className="mt-1 block text-[10px] text-base-content/40">
              The server fetches the feed and refreshes it every {editing?.refreshMinutes ?? 15} minutes.
            </span>
          </label>
        ) : null}

        {editing?.type === 'subscription' ? (
          <div>
            <span className="field-label">Feed URL</span>
            <div className="copy-field">
              <Lock size={12} className="shrink-0 text-base-content/35" />
              <code title={editing.sourceUrl ?? ''}>{editing.sourceUrl}</code>
            </div>
            <div className="mt-2 flex items-center justify-between gap-2 text-[10.5px] text-base-content/45">
              <span>{relativeRefresh(editing.lastRefreshAt)}</span>
              <button type="button" className="btn btn-ghost btn-xs" onClick={refresh} disabled={busy}>
                <RefreshCw size={12} className={busy ? 'animate-spin' : ''} />
                Refresh now
              </button>
            </div>
            {editing.lastRefreshError ? (
              <div className="alert alert-warning alert-soft mt-2 py-1.5 text-[11px]">
                {editing.lastRefreshError}
              </div>
            ) : null}
          </div>
        ) : null}

        <div>
          <span className="field-label">Colour</span>
          <ColorSwatches colors={CALENDAR_COLORS} value={color} onChange={setColor} />
        </div>

        <label className="block">
          <span className="field-label">Description (optional)</span>
          <input
            className="input w-full"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="What belongs on this calendar?"
          />
        </label>

        {!isSubscription ? (
          <p className="text-[10px] leading-relaxed text-base-content/40">
            New events use {timezone()} for their recurring schedule. The calendar is available at{' '}
            <code className="rounded bg-base-200 px-1 py-0.5">/calendars/…/</code> in CalDAV.
          </p>
        ) : null}

        {notice ? <div className="alert alert-success alert-soft py-2 text-xs">{notice}</div> : null}
        {error ? <div className="alert alert-error alert-soft py-2 text-xs">{error}</div> : null}
      </div>

      <div className="modal-action mt-5 items-center justify-between gap-2">
        <div>
          {editing ? (
            <button
              type="button"
              className={`btn btn-sm ${confirmDelete ? 'btn-error' : 'btn-ghost text-error/80'}`}
              onClick={remove}
              disabled={busy}
            >
              <Trash2 size={14} />
              {confirmDelete ? 'Delete calendar and events?' : 'Delete'}
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            {busy ? <span className="loading loading-spinner loading-xs" /> : null}
            {editing ? 'Save' : isSubscription ? 'Add subscription' : 'Create calendar'}
          </button>
        </div>
      </div>
      </form>
    </Modal>
  );
}
