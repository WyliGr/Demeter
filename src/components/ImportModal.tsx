import { useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { api } from '../api.ts';
import type { Account, Calendar } from '../types.ts';
import { Modal } from './Modal.tsx';

interface ImportModalProps {
  accounts: Account[];
  calendar: Calendar;
  accountId: number;
  onClose: () => void;
  onDone: () => void;
}

export function ImportModal({ accounts, calendar, accountId, onClose, onDone }: ImportModalProps) {
  const [calendarId, setCalendarId] = useState(calendar.id);
  const [accountIdState, setAccountIdState] = useState(accountId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ added: number; updated: number; skipped: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const writable = accounts.flatMap((account) =>
    account.calendars
      .filter((entry) => entry.type === 'local')
      .map((entry) => ({ entry, account })),
  );

  async function runImport(file: File) {
    setError('');
    setBusy(true);
    try {
      const text = await file.text();
      const account = accounts.find((entry) => entry.user.id === accountIdState);
      if (!account) throw new Error('Account not connected');
      const response = await api.importIcs(account.token, calendarId, text);
      setResult(response.result);
      if (response.result.added + response.result.updated > 0) onDone();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Import failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose} className="max-w-lg" labelledBy="import-dialog-title">
      <h2 id="import-dialog-title" className="text-lg font-semibold tracking-[-0.02em]">
        Import an .ics file
      </h2>
      <p className="mt-1 mb-4 text-xs text-base-content/50">
        Events are added or updated. Nothing is removed. Safe to import the same file twice.
      </p>

      <div className="space-y-3.5">
        <label className="block">
          <span className="field-label">Calendar</span>
          <select
            className="select w-full"
            value={calendarId}
            onChange={(event) => {
              const next = writable.find((item) => item.entry.id === event.target.value);
              setCalendarId(event.target.value);
              if (next) setAccountIdState(next.account.user.id);
            }}
          >
            {writable.map((item) => (
              <option key={item.entry.id} value={item.entry.id}>
                {item.account.user.displayName} · {item.entry.name}
              </option>
            ))}
          </select>
        </label>

        <input
          ref={fileRef}
          type="file"
          accept=".ics,text/calendar"
          className="file-input w-full"
          disabled={busy}
          onChange={(event) => {
            const input = event.target;
            const file = input.files?.[0];
            if (!file) return;
            void runImport(file).finally(() => {
              input.value = '';
            });
          }}
        />

        {busy ? (
          <div className="flex items-center gap-2 text-xs text-base-content/55">
            <span className="loading loading-spinner loading-xs" /> Importing…
          </div>
        ) : null}

        {result ? (
          <div className="alert alert-success alert-soft py-2 text-xs">
            <Upload size={13} /> Imported: {result.added} added, {result.updated} updated
            {result.skipped > 0 ? `, ${result.skipped} unchanged` : ''}.
          </div>
        ) : null}
        {error ? <div className="alert alert-error alert-soft py-2 text-xs">{error}</div> : null}
      </div>

      <div className="modal-action mt-5">
        <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}

export function downloadText(filename: string, contents: string): void {
  const blob = new Blob([contents], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
