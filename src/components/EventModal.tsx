import { useMemo, useState, type CSSProperties } from 'react';
import {
  AlignLeft,
  Bell,
  CalendarDays,
  Clock,
  Lock,
  MapPin,
  Repeat,
  Trash2,
} from 'lucide-react';
import type { Account, EventDraft } from '../types.ts';
import { addDaysToKey, dateKey, timezone } from '../dates.ts';
import { DateField } from './DateField.tsx';
import { TimeField } from './TimeField.tsx';
import { Modal } from './Modal.tsx';

interface EventModalProps {
  draft: EventDraft;
  accounts: Account[];
  onClose: () => void;
  onSave: (draft: EventDraft) => Promise<void>;
  onDelete: (draft: EventDraft) => Promise<void>;
}

function splitLocal(value: string): { date: string; time: string } {
  const [date, time = '09:00'] = value.split('T');
  return { date: date.slice(0, 10), time: time.slice(0, 5) };
}

export function EventModal({ draft, accounts, onClose, onSave, onDelete }: EventModalProps) {
  const [title, setTitle] = useState(draft.title);
  const [description, setDescription] = useState(draft.description);
  const [location, setLocation] = useState(draft.location);
  const [allDay, setAllDay] = useState(draft.allDay);
  const [startParts, setStartParts] = useState(() => splitLocal(draft.startInput));
  const [endParts, setEndParts] = useState(() => splitLocal(draft.endInput));
  const [repeat, setRepeat] = useState(draft.repeat);
  const [reminder, setReminder] = useState<string>(draft.reminder === null ? '' : String(draft.reminder));
  const [calendarId, setCalendarId] = useState(draft.calendarId);
  const [accountId, setAccountId] = useState(draft.accountId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const readOnly = Boolean(draft.readOnly);
  const isSeries = draft.repeat !== 'none';
  const calendars = accounts.flatMap((account) =>
    account.calendars
      .filter((calendar) => calendar.type === 'local')
      .map((calendar) => ({ calendar, account })),
  );
  const selectedOwner = accounts.find((account) =>
    account.calendars.some((calendar) => calendar.id === calendarId),
  );
  const selected = selectedOwner?.calendars.find((calendar) => calendar.id === calendarId);

  const durationMs = useMemo(() => {
    const start = new Date(`${startParts.date}T${startParts.time}`);
    const end = new Date(`${endParts.date}T${endParts.time}`);
    const diff = end.getTime() - start.getTime();
    return Number.isFinite(diff) && diff > 0 ? diff : 3_600_000;
    // Baseline duration captured once: shifting the start moves the end by the same amount
  }, []);

  function changeStart(next: { date?: string; time?: string }) {
    const nextStart = { ...startParts, ...next };
    // Changing the start moves the end by the same amount, so an event never ends before it starts
    if (allDay) {
      const shift = Date.parse(`${nextStart.date}T00:00`) - Date.parse(`${startParts.date}T00:00`);
      const endMs = Date.parse(`${endParts.date}T00:00`);
      setEndParts({
        ...endParts,
        date: dateKey(new Date(endMs + (Number.isFinite(shift) ? shift : 0))),
      });
    } else {
      const startMs = new Date(`${nextStart.date}T${nextStart.time}`).getTime();
      if (Number.isFinite(startMs)) {
        const end = new Date(startMs + durationMs);
        setEndParts({ date: dateKey(end), time: splitLocalFromDate(end).time });
      }
    }
    setStartParts(nextStart);
  }

  function splitLocalFromDate(date: Date): { time: string } {
    return {
      time: `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`,
    };
  }

  function toggleAllDay(next: boolean) {
    if (next) {
      setAllDay(true);
      if (endParts.date < startParts.date) setEndParts({ ...endParts, date: startParts.date });
    } else {
      setAllDay(false);
      setStartParts({ ...startParts, time: '09:00' });
      setEndParts({ date: startParts.date, time: '10:00' });
    }
  }

  async function save() {
    setError('');
    if (!calendarId) {
      setError('Choose a calendar first.');
      return;
    }
    if (!title.trim()) {
      setError('Give the event a title.');
      return;
    }
    let payloadStart: string;
    let payloadEnd: string;
    if (allDay) {
      if (endParts.date < startParts.date) {
        setError('The end date cannot be before the start date.');
        return;
      }
      payloadStart = startParts.date;
      payloadEnd = addDaysToKey(endParts.date, 1);
    } else {
      const start = new Date(`${startParts.date}T${startParts.time}`);
      const end = new Date(`${endParts.date}T${endParts.time}`);
      if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) {
        setError('That date or time is not valid.');
        return;
      }
      if (end <= start) {
        setError('The event must end after it starts.');
        return;
      }
      payloadStart = start.toISOString();
      payloadEnd = end.toISOString();
    }
    setBusy(true);
    try {
      await onSave({
        ...draft,
        accountId,
        calendarId,
        title: title.trim(),
        description,
        location,
        allDay,
        startInput: payloadStart,
        endInput: payloadEnd,
        repeat,
        reminder: reminder === '' ? null : Number(reminder),
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the event.');
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onDelete(draft);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not delete the event.');
      setBusy(false);
      setConfirmDelete(false);
    }
  }

  return (
    <Modal onClose={onClose} className="max-w-xl" labelledBy="event-dialog-title">
      <h2 id="event-dialog-title" className="sr-only">
        {draft.mode === 'create' ? 'New event' : 'Edit event'}
      </h2>

      {readOnly ? (
        <div className="subscription-note mb-3">
          <Lock size={14} className="mt-0.5 shrink-0" />
          <span>
            {draft.source === 'subscription'
              ? 'This event comes from an ICS subscription. It is mirrored read-only on the server and in your CalDAV clients.'
              : 'This event has custom recurrence overrides attached by a CalDAV client. Edit it from that client to keep the series intact.'}
          </span>
        </div>
      ) : null}

      <input
        className="event-title-input"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Add a title"
        autoFocus={!readOnly}
        disabled={readOnly}
        maxLength={500}
      />
      <div className="flex flex-wrap items-center gap-2 pb-3">
        {selected ? (
          <span
            className="calendar-chip"
            style={{ '--cal-color': selected.color } as CSSProperties}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: selected.color }} />
            {selected.name}
          </span>
        ) : null}
        {draft.mode === 'edit' && draft.source === 'subscription' ? (
          <span className="badge badge-ghost badge-xs text-base-content/50">Read-only</span>
        ) : null}
        {repeat !== 'none' && repeat !== 'custom' ? (
          <span className="badge badge-ghost badge-xs text-base-content/50">Repeats {repeat}</span>
        ) : null}
      </div>

      <div className="border-t border-base-300/70">
        <div className="field-row">
          <span className="field-icon">
            <CalendarDays size={14} />
          </span>
          <div className="flex-1">
            <span className="field-label">Calendar</span>
            {readOnly ? (
              <div className="py-1 text-sm font-medium">
                {selectedOwner?.user.displayName ?? 'Unknown account'} ·{' '}
                {selected?.name ?? 'Calendar'}
              </div>
            ) : (
              <select
                className="select select-sm w-full border-0 bg-transparent px-0 font-medium shadow-none focus:outline-none"
                value={calendarId}
                onChange={(event) => {
                  const next = calendars.find((item) => item.calendar.id === event.target.value);
                  setCalendarId(event.target.value);
                  if (next && draft.mode === 'create') setAccountId(next.account.user.id);
                }}
                disabled={draft.mode === 'edit'}
              >
                {calendars.map((item) => (
                  <option key={item.calendar.id} value={item.calendar.id}>
                    {item.account.user.displayName} · {item.calendar.name}
                  </option>
                ))}
              </select>
            )}
          </div>
          {!readOnly ? (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-base-content/60">
              <input
                type="checkbox"
                className="checkbox checkbox-sm checkbox-primary rounded-[4px]"
                checked={allDay}
                onChange={(event) => toggleAllDay(event.target.checked)}
              />
              All day
            </label>
          ) : null}
        </div>

        <div className="field-row !items-start">
          <span className="field-icon mt-1">
            <Clock size={14} />
          </span>
          <div className="flex-1 space-y-2.5 py-1">
            <div className="when-row">
              <span className="field-label when-label">Starts</span>
              <DateField
                value={startParts.date}
                onChange={(date) => changeStart({ date })}
                disabled={readOnly}
                label="Start date"
              />
              {!allDay ? (
                <TimeField
                  value={startParts.time}
                  onChange={(time) => changeStart({ time })}
                  disabled={readOnly}
                  label="Start time"
                />
              ) : null}
            </div>
            <div className="when-row">
              <span className="field-label when-label">Ends</span>
              <DateField
                value={endParts.date}
                onChange={(date) => setEndParts({ ...endParts, date })}
                disabled={readOnly}
                label="End date"
              />
              {!allDay ? (
                <TimeField
                  value={endParts.time}
                  onChange={(time) => setEndParts({ ...endParts, time })}
                  disabled={readOnly}
                  label="End time"
                />
              ) : null}
            </div>
          </div>
        </div>

        <div className="field-row">
          <span className="field-icon">
            <Repeat size={14} />
          </span>
          <div className="flex-1">
            <span className="field-label">Repeat</span>
            <select
              className="select select-sm w-full border-0 bg-transparent px-0 font-medium shadow-none focus:outline-none"
              value={repeat}
              onChange={(event) => setRepeat(event.target.value)}
              disabled={readOnly}
            >
              <option value="none">Does not repeat</option>
              <option value="daily">Every day</option>
              <option value="weekly">Every week</option>
              <option value="monthly">Every month</option>
              <option value="yearly">Every year</option>
              {repeat === 'custom' ? (
                <option value="custom">Custom (keep existing rule)</option>
              ) : null}
            </select>
          </div>
          {draft.mode === 'edit' && draft.repeat !== 'none' && !readOnly ? (
            <span className="text-[10px] text-base-content/40">Changes apply to the series</span>
          ) : null}
        </div>

        <div className="field-row">
          <span className="field-icon">
            <Bell size={14} />
          </span>
          <div className="flex-1">
            <span className="field-label">Reminder</span>
            <select
              className="select select-sm w-full border-0 bg-transparent px-0 font-medium shadow-none focus:outline-none"
              value={reminder}
              onChange={(event) => setReminder(event.target.value)}
              disabled={readOnly}
            >
              <option value="">No reminder</option>
              <option value="0">At the time of the event</option>
              <option value="5">5 minutes before</option>
              <option value="10">10 minutes before</option>
              <option value="15">15 minutes before</option>
              <option value="30">30 minutes before</option>
              <option value="60">1 hour before</option>
              <option value="120">2 hours before</option>
              <option value="1440">1 day before</option>
            </select>
            {draft.mode === 'edit' &&
            draft.reminder !== null &&
            reminder !== '' &&
            Number(reminder) !== draft.reminder ? (
              <p className="mt-1 text-[10px] text-base-content/40">
                Changing the reminder replaces the alarm for the whole series.
              </p>
            ) : null}
          </div>
        </div>

        <div className="field-row">
          <span className="field-icon">
            <MapPin size={14} />
          </span>
          <div className="flex-1">
            <span className="field-label">Location</span>
            <input
              className="input input-sm w-full border-0 bg-transparent px-0 shadow-none"
              value={location}
              onChange={(event) => setLocation(event.target.value)}
              placeholder="Add a place"
              disabled={readOnly}
            />
          </div>
        </div>

        <div className="field-row !items-start">
          <span className="field-icon">
            <AlignLeft size={14} />
          </span>
          <div className="flex-1">
            <span className="field-label">Description</span>
            <textarea
              className="textarea textarea-ghost w-full resize-none px-0 text-sm"
              rows={4}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="Add notes, links or an agenda"
              disabled={readOnly}
            />
          </div>
        </div>
      </div>

      {error ? <div className="alert alert-error alert-soft mt-3 py-2 text-xs">{error}</div> : null}

      <div className="modal-action mt-4 items-center justify-between gap-2">
        <div>
          {draft.mode === 'edit' && !readOnly ? (
            <button
              type="button"
              className={`btn btn-sm ${confirmDelete ? 'btn-error' : 'btn-ghost text-error/80'}`}
              onClick={remove}
              disabled={busy}
            >
              <Trash2 size={14} />
              {confirmDelete
                ? isSeries
                  ? 'Delete this series?'
                  : 'Delete this event?'
                : isSeries
                  ? 'Delete series'
                  : 'Delete'}
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={busy}>
            {readOnly ? 'Close' : 'Cancel'}
          </button>
          {!readOnly ? (
            <button type="button" className="btn btn-primary btn-sm" onClick={save} disabled={busy}>
              {busy ? <span className="loading loading-spinner loading-xs" /> : null}
              {draft.mode === 'create' ? 'Create event' : 'Save changes'}
            </button>
          ) : null}
        </div>
      </div>

      {!readOnly && !allDay ? (
        <p className="mt-3 text-right text-[10px] text-base-content/30">
          Times are in {timezone()}.
        </p>
      ) : null}
    </Modal>
  );
}
