import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Plus, RefreshCw } from 'lucide-react';
import { api, ApiError, loadStoredAccounts, saveStoredAccounts } from './api.ts';
import type {
  Account,
  Calendar,
  EventDraft,
  LoginResponse,
  ServerConfig,
  UiEvent,
  View,
} from './types.ts';
import {
  addDays,
  addDaysToKey,
  addMonths,
  dateKey,
  dayDiff,
  eventStart,
  formatDayLong,
  formatMonthYear,
  formatWeekTitle,
  parseDateKey,
  rangeForView,
  startOfDay,
  toLocalInput,
  timezone,
} from './dates.ts';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { MonthView } from './components/MonthView.tsx';
import { TimeGridView } from './components/TimeGridView.tsx';
import { YearView } from './components/YearView.tsx';
import { EventModal } from './components/EventModal.tsx';
import { CalendarModal, type CalendarTab } from './components/CalendarModal.tsx';
import { AddAccountModal } from './components/AddAccountModal.tsx';
import { ConnectionModal } from './components/ConnectionModal.tsx';
import { LoginScreen } from './components/LoginScreen.tsx';
import { Logo } from './components/Logo.tsx';
import { Toasts, type ToastMessage } from './components/Toasts.tsx';
import { SettingsModal } from './components/SettingsModal.tsx';
import { UsersModal } from './components/UsersModal.tsx';
import { ImportModal, downloadText } from './components/ImportModal.tsx';

const VIEW_KEY = 'demeter.view.v1';
const HIDDEN_KEY = 'demeter.hidden.v1';
const ACTIVE_KEY = 'demeter.active.v1';
const THEME_KEY = 'demeter.theme.v1';

type Theme = 'light' | 'dark';

function storedTheme(): Theme | null {
  const value = localStorage.getItem(THEME_KEY);
  return value === 'light' || value === 'dark' ? value : null;
}

function initialTheme(): Theme {
  return (
    storedTheme() ??
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  );
}

function storedView(): View {
  const value = localStorage.getItem(VIEW_KEY);
  return value === 'day' || value === 'week' || value === 'month' || value === 'year'
    ? value
    : 'month';
}

function storedHidden(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function storedActive(): number | null {
  const value = Number(localStorage.getItem(ACTIVE_KEY));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export default function App() {
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [bootState, setBootState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [bootError, setBootError] = useState('');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [activeAccountId, setActiveAccountId] = useState<number | null>(storedActive);
  const [view, setView] = useState<View>(storedView);
  const [cursor, setCursor] = useState(() => new Date());
  const [hidden, setHidden] = useState<string[]>(storedHidden);
  const [events, setEvents] = useState<UiEvent[]>([]);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [eventsError, setEventsError] = useState('');
  const [eventsVersion, setEventsVersion] = useState(0);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [eventDraft, setEventDraft] = useState<EventDraft | null>(null);
  const [calendarModal, setCalendarModal] = useState<{
    accountId?: number;
    editingId?: string;
    tab: CalendarTab;
  } | null>(null);
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [connectionAccountId, setConnectionAccountId] = useState<number | null>(null);
  const [settingsAccountId, setSettingsAccountId] = useState<number | null>(null);
  const [usersAccountId, setUsersAccountId] = useState<number | null>(null);
  const [importTarget, setImportTarget] = useState<{ accountId: number; calendarId: string } | null>(null);

  const addToast = useCallback(
    (message: string, type: ToastMessage['type'] = 'info') => {
      const id = Date.now() + Math.random();
      setToasts((current) => [...current.slice(-2), { id, message, type }]);
      window.setTimeout(() => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
      }, 5200);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const serverConfig = await api.getConfig();
        if (cancelled) return;
        setConfig(serverConfig);
        const stored = loadStoredAccounts();
        const settled = await Promise.allSettled(
          stored.map(async (session) => {
            const [me, calendars] = await Promise.all([
              api.me(session.token),
              api.calendars(session.token),
            ]);
            return {
              token: session.token,
              user: me.user,
              calendars: calendars.calendars,
            } as Account;
          }),
        );
        if (cancelled) return;
        const valid: Account[] = [];
        let failed = 0;
        let expired = 0;
        settled.forEach((result) => {
          if (result.status === 'fulfilled') {
            valid.push(result.value);
          } else if (result.reason instanceof ApiError && result.reason.status === 401) {
            expired += 1;
          } else {
            failed += 1;
          }
        });
        if (expired > 0) addToast('Your session expired. Please sign in again.', 'info');
        if (failed > 0) addToast('Some accounts could not be loaded.', 'error');
        setAccounts(valid);
        if (valid.length > 0) {
          setActiveAccountId((current) =>
            current && valid.some((account) => account.user.id === current)
              ? current
              : valid[0].user.id,
          );
        }
        setBootState('ready');
      } catch (error) {
        if (cancelled) return;
        setBootError(
          error instanceof ApiError ? error.message : 'Could not reach the Demeter server.',
        );
        setBootState('error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (bootState !== 'ready') return;
    saveStoredAccounts(accounts.map(({ token, user }) => ({ token, user })));
  }, [accounts, bootState]);

  useEffect(() => {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(hidden));
  }, [hidden]);

  useEffect(() => {
    localStorage.setItem(VIEW_KEY, view);
  }, [view]);

  useEffect(() => {
    if (activeAccountId) localStorage.setItem(ACTIVE_KEY, String(activeAccountId));
  }, [activeAccountId]);

  useEffect(() => {
    if (accounts.length === 0) {
      setActiveAccountId(null);
      return;
    }
    if (!activeAccountId || !accounts.some((account) => account.user.id === activeAccountId)) {
      setActiveAccountId(accounts[0].user.id);
    }
  }, [accounts, activeAccountId]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme === 'dark' ? 'demeter-dark' : 'demeter';
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const range = useMemo(() => rangeForView(view, cursor), [view, cursor]);
  const rangeStart = range.start.getTime();
  const rangeEnd = range.end.getTime();
  const hiddenKey = useMemo(() => [...hidden].sort().join(','), [hidden]);
  const viewTitle =
    view === 'year'
      ? String(cursor.getFullYear())
      : view === 'month'
        ? formatMonthYear(cursor)
        : view === 'week'
          ? formatWeekTitle(cursor)
          : formatDayLong(cursor);

  useEffect(() => {
    if (bootState !== 'ready' || accounts.length === 0) {
      setEvents([]);
      setEventsError('');
      return;
    }
    const hiddenSet = new Set(hiddenKey ? hiddenKey.split(',') : []);
    let cancelled = false;
    setLoadingEvents(true);
    setEventsError('');
    (async () => {
      const unauthorized: Account[] = [];
      const settled = await Promise.allSettled(
        accounts.map(async (account) => {
          const calendars = account.calendars.filter((calendar) => !hiddenSet.has(calendar.id));
          if (calendars.length === 0) return [] as UiEvent[];
          const response = await api.events(
            account.token,
            new Date(rangeStart).toISOString(),
            new Date(rangeEnd).toISOString(),
            calendars.map((calendar) => calendar.id),
          );
          return response.events.flatMap((event) => {
            const calendar = account.calendars.find((item) => item.id === event.calendarId);
            if (!calendar) return [];
            return [
              {
                ...event,
                calendar,
                accountId: account.user.id,
                token: account.token,
                key: `${event.calendarId}:${event.id}:${String(event.start)}`,
              } satisfies UiEvent,
            ];
          });
        }),
      );
      if (cancelled) return;
      const nextEvents: UiEvent[] = [];
      let failure = '';
      settled.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          nextEvents.push(...result.value);
        } else {
          const error = result.reason;
          if (error instanceof ApiError && error.status === 401) {
            unauthorized.push(accounts[index]);
          } else {
            failure = error instanceof Error ? error.message : 'Could not load events.';
          }
        }
      });
      nextEvents.sort((a, b) => {
        return eventStart(a.start).getTime() - eventStart(b.start).getTime();
      });
      setEvents(nextEvents);
      setLoadingEvents(false);
      if (unauthorized.length > 0) {
        setAccounts((current) =>
          current.filter(
            (account) => !unauthorized.some((expired) => expired.user.id === account.user.id),
          ),
        );
        addToast('A connected account signed out. Add it again to keep its events.', 'error');
      }
      if (failure) setEventsError(failure);
    })();
    return () => {
      cancelled = true;
    };
  }, [accounts, hiddenKey, rangeStart, rangeEnd, eventsVersion, bootState, addToast]);

  useEffect(() => {
    if (accounts.length === 0) return;
    const refresh = () => setEventsVersion((value) => value + 1);
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 60_000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accounts.length]);

  const allCalendars = useMemo(
    () => accounts.flatMap((account) => account.calendars),
    [accounts],
  );
  const writable = useMemo(
    () =>
      accounts.flatMap((account) =>
        account.calendars
          .filter((calendar) => calendar.type === 'local')
          .map((calendar) => ({ account, calendar })),
      ),
    [accounts],
  );
  const preferredCalendar = useMemo(
    () =>
      writable.find((item) => item.account.user.id === activeAccountId) ?? writable[0] ?? null,
    [writable, activeAccountId],
  );
  const editingCalendar = calendarModal?.editingId
    ? allCalendars.find((calendar) => calendar.id === calendarModal.editingId)
    : undefined;
  const connectionAccount = connectionAccountId
    ? accounts.find((account) => account.user.id === connectionAccountId) ?? null
    : null;
  const settingsAccount = settingsAccountId
    ? accounts.find((account) => account.user.id === settingsAccountId) ?? null
    : null;
  const usersAccount = usersAccountId
    ? accounts.find((account) => account.user.id === usersAccountId) ?? null
    : null;
  const importCalendar = importTarget
    ? allCalendars.find((calendar) => calendar.id === importTarget.calendarId)
    : null;

  const shiftPeriod = useCallback(
    (direction: number) => {
      if (view === 'month') setCursor((current) => addMonths(current, direction));
      else if (view === 'year') setCursor((current) => addMonths(current, 12 * direction));
      else if (view === 'week') setCursor((current) => addDays(current, 7 * direction));
      else setCursor((current) => addDays(current, direction));
    },
    [view],
  );

  const openCreate = useCallback(
    (start: Date, end: Date, allDay = false) => {
      if (!preferredCalendar) {
        setCalendarModal({ accountId: activeAccountId ?? undefined, tab: 'calendar' });
        addToast('Create a local calendar before adding an event.', 'info');
        return;
      }
      const endDate = allDay
        ? dateKey(addDays(start, Math.max(1, Math.round((end.getTime() - start.getTime()) / 86_400_000)) - 1))
        : toLocalInput(end);
      setEventDraft({
        mode: 'create',
        accountId: preferredCalendar.account.user.id,
        calendarId: preferredCalendar.calendar.id,
        title: '',
        description: '',
        location: '',
        allDay,
        startInput: allDay ? dateKey(start) : toLocalInput(start),
        endInput: allDay ? endDate : toLocalInput(end),
        repeat: 'none',
        reminder: null,
      });
      setSidebarOpen(false);
    },
    [preferredCalendar, activeAccountId, addToast],
  );

  const createNow = useCallback(() => {
    const today = new Date();
    const now = new Date();
    now.setSeconds(0, 0);
    now.setMinutes(Math.ceil(now.getMinutes() / 30) * 30);
    let start = now;
    if (now.getHours() >= 23 || now.getDate() !== today.getDate()) {
      start = addDays(today, 1);
      start.setHours(9, 0, 0, 0);
    }
    openCreate(start, new Date(start.getTime() + 3_600_000));
  }, [openCreate]);

  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('dialog[open]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 't') {
        setCursor(new Date());
      } else if (event.key === '1') {
        setView('day');
      } else if (event.key === '2') {
        setView('week');
      } else if (event.key === '3') {
        setView('month');
      } else if (event.key === '4') {
        setView('year');
      } else if (event.key === 'ArrowLeft') {
        shiftPeriod(-1);
      } else if (event.key === 'ArrowRight') {
        shiftPeriod(1);
      } else if (event.key === 'n' || event.key === 'c') {
        createNow();
      } else if (event.key === '/') {
        event.preventDefault();
        const input = Array.from(
          document.querySelectorAll<HTMLInputElement>('.search-input'),
        ).find((element) => element.getClientRects().length > 0);
        input?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [shiftPeriod, createNow]);

  async function handleLogin(result: LoginResponse) {
    const calendars = await api.calendars(result.token);
    setAccounts((current) => {
      const nextAccount: Account = {
        token: result.token,
        user: result.user,
        calendars: calendars.calendars,
      };
      const existing = current.find((account) => account.user.id === result.user.id);
      if (existing) {
        return current.map((account) =>
          account.user.id === result.user.id ? nextAccount : account,
        );
      }
      return [...current, nextAccount];
    });
    setActiveAccountId((current) => current ?? result.user.id);
    setAddAccountOpen(false);
    setBootState('ready');
    addToast(`Connected ${result.user.displayName}`, 'success');
  }

  function replaceCalendar(accountId: number, calendar: Calendar) {
    setAccounts((current) =>
      current.map((account) =>
        account.user.id === accountId
          ? {
              ...account,
              calendars: account.calendars.map((item) =>
                item.id === calendar.id ? calendar : item,
              ),
            }
          : account,
      ),
    );
  }

  function removeAccount(account: Account, revoke: boolean) {
    if (revoke) {
      void api.logout(account.token).catch(() => undefined);
    }
    setAccounts((current) => current.filter((item) => item.user.id !== account.user.id));
    if (activeAccountId === account.user.id) setActiveAccountId(null);
    addToast(
      revoke ? `Signed out ${account.user.displayName}` : `Removed ${account.user.displayName}`,
      'info',
    );
  }

  function toggleCalendar(calendarId: string) {
    setHidden((current) =>
      current.includes(calendarId)
        ? current.filter((id) => id !== calendarId)
        : [...current, calendarId],
    );
  }

  function createOnDay(day: Date) {
    const start = new Date(day);
    start.setHours(9, 0, 0, 0);
    openCreate(start, new Date(start.getTime() + 3_600_000));
  }

  function editEvent(event: UiEvent) {
    const showThisOccurrence = !event.editable && event.recurring;
    const allDay = showThisOccurrence ? event.allDay : event.masterAllDay;
    const startValue = showThisOccurrence ? event.start : event.masterStart;
    const endValue = showThisOccurrence ? event.end : event.masterEnd;
    let startInput: string;
    let endInput: string;
    if (allDay) {
      const start = typeof startValue === 'string' ? startValue : dateKey(new Date(Number(startValue)));
      const endExclusive = typeof endValue === 'string' ? endValue : dateKey(new Date(Number(endValue)));
      startInput = start;
      endInput = endExclusive > start ? addDaysToKey(endExclusive, -1) : start;
    } else {
      startInput = toLocalInput(new Date(Number(startValue)));
      endInput = toLocalInput(new Date(Number(endValue)));
    }
    setEventDraft({
      mode: 'edit',
      accountId: event.accountId,
      calendarId: event.calendarId,
      eventId: event.id,
      title: event.title,
      description: event.description,
      location: event.location,
      allDay,
      startInput,
      endInput,
      repeat: event.repeat,
      reminder: event.reminder ?? null,
      readOnly: !event.editable,
      source: event.calendar.type === 'subscription' ? 'subscription' : event.editable ? undefined : 'complex',
      originalTzid: event.tzid,
    });
  }

  async function saveEventDraft(draft: EventDraft) {
    const account = accounts.find((item) => item.user.id === draft.accountId);
    if (!account) throw new Error('The selected account is no longer connected.');
    if (!draft.calendarId) throw new Error('Choose a calendar first.');
    if (draft.mode === 'create') {
      await api.createEvent(account.token, {
        calendarId: draft.calendarId,
        title: draft.title,
        description: draft.description,
        location: draft.location,
        allDay: draft.allDay,
        start: draft.startInput,
        end: draft.endInput,
        tzid: timezone(),
        repeat: draft.repeat,
        reminder: draft.reminder,
      });
      addToast('Event created', 'success');
    } else {
      if (!draft.eventId) throw new Error('This event cannot be edited.');
      await api.updateEvent(account.token, draft.eventId, {
        title: draft.title,
        description: draft.description,
        location: draft.location,
        allDay: draft.allDay,
        start: draft.startInput,
        end: draft.endInput,
        tzid: draft.originalTzid || timezone(),
        repeat: draft.repeat,
        reminder: draft.reminder,
        calendarId: draft.calendarId,
      });
      addToast('Event updated', 'success');
    }
    setHidden((current) => current.filter((id) => id !== draft.calendarId));
    setEventDraft(null);
    setEventsVersion((value) => value + 1);
  }

  async function deleteEventDraft(draft: EventDraft) {
    const account = accounts.find((item) => item.user.id === draft.accountId);
    if (!account || !draft.eventId) throw new Error('This event cannot be deleted.');
    await api.deleteEvent(account.token, draft.eventId);
    setEventDraft(null);
    addToast('Event deleted', 'info');
    setEventsVersion((value) => value + 1);
  }

  async function applyEventMove(
    event: UiEvent,
    start: Date,
    end: Date,
    allDay: boolean,
  ) {
    const account = accounts.find((item) => item.user.id === event.accountId);
    if (!account) return;
    try {
      await api.updateEvent(account.token, event.id, {
        title: event.title,
        description: event.description,
        location: event.location,
        allDay,
        start: allDay ? dateKey(start) : start.toISOString(),
        end: allDay ? dateKey(end) : end.toISOString(),
        tzid: event.tzid || timezone(),
        repeat: 'keep',
      });
      setEventsVersion((value) => value + 1);
      addToast('Event moved', 'success');
    } catch (caught) {
      addToast(caught instanceof Error ? caught.message : 'Could not move the event.', 'error');
    }
  }

  async function moveEventToDay(event: UiEvent, day: Date) {
    if (!event.editable) return;
    const deltaDays = dayDiff(startOfDay(eventStart(event.start)), startOfDay(day));
    if (deltaDays === 0) {
      editEvent(event);
      return;
    }
    if (event.masterAllDay) {
      const start = addDays(parseDateKey(String(event.masterStart)), deltaDays);
      const end = addDays(parseDateKey(String(event.masterEnd)), deltaDays);
      await applyEventMove(event, start, end, true);
    } else {
      const start = addDays(new Date(Number(event.masterStart)), deltaDays);
      const end = addDays(new Date(Number(event.masterEnd)), deltaDays);
      await applyEventMove(event, start, end, false);
    }
  }

  async function moveEventByMinutes(event: UiEvent, deltaMinutes: number) {
    if (!event.editable || event.masterAllDay) return;
    const start = new Date(Number(event.masterStart) + deltaMinutes * 60_000);
    const end = new Date(Number(event.masterEnd) + deltaMinutes * 60_000);
    await applyEventMove(event, start, end, false);
  }

  function openSearchResult(result: UiEvent) {
    setCursor(startOfDay(eventStart(result.start)));
    setView('day');
    editEvent(result);
  }

  async function exportCalendar(calendar: Calendar) {
    const owner = accounts.find((account) =>
      account.calendars.some((item) => item.id === calendar.id),
    );
    if (!owner) return;
    try {
      const contents = await api.exportCalendar(owner.token, calendar.id);
      downloadText(`${calendar.slug}.ics`, contents);
      addToast(`Exported ${calendar.name}`, 'success');
    } catch (caught) {
      addToast(caught instanceof Error ? caught.message : 'Export failed.', 'error');
    }
  }

  function openImport(accountId: number, calendarId: string) {
    setImportTarget({ accountId, calendarId });
  }

  async function handleSettingsSaved(account: Account) {
    setAccounts((current) =>
      current.map((item) => (item.user.id === account.user.id ? account : item)),
    );
    addToast('Settings saved', 'success');
  }

  async function createCalendar(
    accountId: number,
    input: {
      type: 'local' | 'subscription';
      name: string;
      color: string;
      description: string;
      url?: string;
    },
  ) {
    const account = accounts.find((item) => item.user.id === accountId);
    if (!account) throw new Error('Account not found.');
    if (input.type === 'subscription') {
      const result = await api.createSubscription(account.token, {
        name: input.name,
        url: input.url!,
        color: input.color,
        timezone: account.user.timezone,
      });
      setAccounts((current) =>
        current.map((item) =>
          item.user.id === accountId
            ? { ...item, calendars: [...item.calendars, result.calendar] }
            : item,
        ),
      );
      setHidden((current) => current.filter((id) => id !== result.calendar.id));
      setEventsVersion((value) => value + 1);
      if (result.refresh.ok) {
        addToast(`Subscribed to ${input.name}`, 'success');
      } else {
        addToast(
          `Calendar added, but the feed failed: ${result.refresh.error ?? 'unknown error'}`,
          'error',
        );
      }
    } else {
      const result = await api.createCalendar(account.token, {
        name: input.name,
        color: input.color,
        description: input.description,
        timezone: account.user.timezone,
      });
      setAccounts((current) =>
        current.map((item) =>
          item.user.id === accountId
            ? { ...item, calendars: [...item.calendars, result.calendar] }
            : item,
        ),
      );
      setHidden((current) => current.filter((id) => id !== result.calendar.id));
      addToast('Calendar created', 'success');
    }
    setCalendarModal(null);
  }

  async function updateCalendar(
    accountId: number,
    calendar: Calendar,
    input: { name: string; color: string; description: string },
  ) {
    const account = accounts.find((item) => item.user.id === accountId);
    if (!account) throw new Error('Account not found.');
    const result = await api.updateCalendar(account.token, calendar.id, input);
    replaceCalendar(accountId, result.calendar);
    setCalendarModal(null);
    addToast('Calendar updated', 'success');
  }

  async function deleteCalendar(accountId: number, calendar: Calendar) {
    const account = accounts.find((item) => item.user.id === accountId);
    if (!account) throw new Error('Account not found.');
    await api.deleteCalendar(account.token, calendar.id);
    setAccounts((current) =>
      current.map((item) =>
        item.user.id === accountId
          ? { ...item, calendars: item.calendars.filter((entry) => entry.id !== calendar.id) }
          : item,
      ),
    );
    setHidden((current) => current.filter((id) => id !== calendar.id));
    setCalendarModal(null);
    setEventsVersion((value) => value + 1);
    addToast(`Deleted ${calendar.name}`, 'info');
  }

  async function refreshCalendar(
    accountId: number,
    calendar: Calendar,
  ): Promise<{ ok: boolean; error?: string }> {
    const account = accounts.find((item) => item.user.id === accountId);
    if (!account) throw new Error('Account not found.');
    const result = await api.refreshCalendar(account.token, calendar.id);
    replaceCalendar(accountId, result.calendar);
    if (result.refresh.ok) setEventsVersion((value) => value + 1);
    return result.refresh;
  }

  function selectDate(date: Date) {
    setCursor(date);
    setSidebarOpen(false);
  }

  function showDay(day: Date) {
    setCursor(day);
    setView('day');
  }

  if (bootState === 'loading') {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-base-200">
        <div className="flex flex-col items-center gap-4">
          <span className="brand-mark !h-12 !w-12 !rounded-2xl">
            <Logo size={26} />
          </span>
          <div className="text-sm font-semibold tracking-[-0.02em]">Demeter</div>
          <span className="loading loading-dots loading-sm text-primary/60" />
        </div>
      </div>
    );
  }

  if (bootState === 'error' || !config) {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-base-200 p-6">
        <div className="w-full max-w-md rounded-2xl border border-base-300 bg-base-100 p-7 shadow-xl">
          <div className="mb-3 flex items-center gap-2 text-error">
            <AlertTriangle size={18} />
            <h1 className="text-base font-semibold">Cannot reach Demeter</h1>
          </div>
          <p className="text-sm text-base-content/60">{bootError}</p>
          <button
            type="button"
            className="btn btn-primary btn-sm mt-5"
            onClick={() => window.location.reload()}
          >
            <RefreshCw size={14} /> Try again
          </button>
        </div>
      </div>
    );
  }

  if (accounts.length === 0) {
    return (
      <>
        <LoginScreen config={config} onSuccess={handleLogin} />
        <Toasts toasts={toasts} onDismiss={(id) => setToasts((items) => items.filter((t) => t.id !== id))} />
      </>
    );
  }

  return (
    <div className="app-shell">
      <div className="sr-only" role="status" aria-live="polite">
        {`${view} view, ${viewTitle}`}
      </div>
      <Sidebar
        accounts={accounts}
        hidden={hidden}
        activeAccountId={activeAccountId}
        cursor={cursor}
        onToggleCalendar={toggleCalendar}
        onNewEvent={createNow}
        onNewCalendar={(accountId) => setCalendarModal({ accountId, tab: 'calendar' })}
        onEditCalendar={(calendar) =>
          setCalendarModal({ editingId: calendar.id, tab: calendar.type === 'subscription' ? 'subscription' : 'calendar' })
        }
        onRefreshCalendar={(calendar) => {
          const owner = accounts.find((account) =>
            account.calendars.some((item) => item.id === calendar.id),
          );
          if (!owner) return;
          void refreshCalendar(owner.user.id, calendar)
            .then((result) => {
              addToast(
                result.ok ? `${calendar.name} refreshed` : result.error ?? 'Refresh failed',
                result.ok ? 'success' : 'error',
              );
            })
            .catch((error) => addToast(error instanceof Error ? error.message : 'Refresh failed', 'error'));
        }}
        onDeleteCalendar={(calendar) =>
          setCalendarModal({ editingId: calendar.id, tab: calendar.type === 'subscription' ? 'subscription' : 'calendar' })
        }
        onOpenConnection={(account) => setConnectionAccountId(account.user.id)}
        onOpenSettings={(account) => setSettingsAccountId(account.user.id)}
        onOpenUsers={(account) => setUsersAccountId(account.user.id)}
        onExportCalendar={(calendar) => void exportCalendar(calendar)}
        onImportCalendar={openImport}
        onAddAccount={() => setAddAccountOpen(true)}
        onRemoveAccount={(account) => removeAccount(account, false)}
        onLogout={(account) => removeAccount(account, true)}
        onSelectDate={selectDate}
        onActivateAccount={(id) => setActiveAccountId(id)}
        onOpenSearchResult={openSearchResult}
        mobileOpen={sidebarOpen}
        onCloseMobile={() => setSidebarOpen(false)}
      />

      <main className="app-main">
        <TopBar
          theme={theme}
          onToggleTheme={() => setTheme((current) => (current === 'dark' ? 'light' : 'dark'))}
          accounts={accounts}
          activeAccountId={activeAccountId}
          cursor={cursor}
          view={view}
          onView={setView}
          onPrev={() => shiftPeriod(-1)}
          onNext={() => shiftPeriod(1)}
          onToday={() => setCursor(new Date())}
          onNewEvent={createNow}
          onAddAccount={() => setAddAccountOpen(true)}
          onActivateAccount={(id) => setActiveAccountId(id)}
          onOpenSidebar={() => setSidebarOpen(true)}
          onOpenSearchResult={openSearchResult}
        />

        <div className="calendar-area">
          {eventsError ? (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-error/30 bg-error/10 px-3 py-1.5 text-xs">
              <span className="min-w-0 flex-1 truncate">{eventsError}</span>
              <button
                type="button"
                className="btn btn-ghost btn-xs shrink-0"
                onClick={() => {
                  setEventsError('');
                  setEventsVersion((value) => value + 1);
                }}
              >
                Retry
              </button>
            </div>
          ) : null}
          {allCalendars.length > 0 && hidden.length === allCalendars.length ? (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-base-300 bg-base-200/60 px-3 py-1.5 text-xs text-base-content/60">
              <span>All calendars are hidden.</span>
              <button
                type="button"
                className="btn btn-ghost btn-xs shrink-0"
                onClick={() => setHidden([])}
              >
                Show all
              </button>
            </div>
          ) : null}
          {allCalendars.length === 0 ? (
            <div className="calendar-panel items-center justify-center p-10">
              <div className="empty-state">
                <div className="brand-mark mx-auto mb-3 !h-10 !w-10 !rounded-xl">
                  <Logo size={22} />
                </div>
                <h2 className="text-base font-semibold tracking-[-0.02em]">
                  No calendars yet
                </h2>
                <p className="mt-1 mb-4 text-xs text-base-content/50">
                  Create your first calendar or subscribe to an ICS feed.
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setCalendarModal({ accountId: activeAccountId ?? undefined, tab: 'calendar' })}
                >
                  <Plus size={15} /> Add calendar
                </button>
              </div>
            </div>
          ) : view === 'year' ? (
            <YearView
              cursor={cursor}
              events={events}
              loading={loadingEvents}
              onShowDay={showDay}
              onShowMonth={(month) => {
                setCursor(month);
                setView('month');
              }}
            />
          ) : view === 'month' ? (
            <MonthView
              days={range.days}
              cursor={cursor}
              events={events}
              loading={loadingEvents}
              onEvent={editEvent}
              onCreate={createOnDay}
              onShowDay={showDay}
              onMoveEvent={moveEventToDay}
            />
          ) : (
            <TimeGridView
              days={range.days}
              view={view}
              events={events}
              loading={loadingEvents}
              onEvent={editEvent}
              onCreate={(start, end) => openCreate(start, end)}
              onShowDay={showDay}
              onMoveEvent={moveEventByMinutes}
            />
          )}
        </div>
      </main>

      {eventDraft ? (
        <EventModal
          key={`${eventDraft.mode}:${eventDraft.eventId ?? ''}:${eventDraft.startInput}:${eventDraft.calendarId}`}
          draft={eventDraft}
          accounts={accounts}
          onClose={() => setEventDraft(null)}
          onSave={saveEventDraft}
          onDelete={deleteEventDraft}
        />
      ) : null}

      {calendarModal ? (
        <CalendarModal
          key={`${calendarModal.editingId ?? 'new'}-${calendarModal.accountId ?? 'active'}-${calendarModal.tab}`}
          accounts={accounts}
          defaultAccountId={calendarModal.accountId ?? activeAccountId}
          editing={editingCalendar}
          initialTab={calendarModal.tab}
          onClose={() => setCalendarModal(null)}
          onCreate={createCalendar}
          onUpdate={updateCalendar}
          onDelete={deleteCalendar}
          onRefresh={refreshCalendar}
        />
      ) : null}

      {addAccountOpen ? (
        <AddAccountModal
          config={config}
          onClose={() => setAddAccountOpen(false)}
          onSuccess={handleLogin}
        />
      ) : null}

      {connectionAccount ? (
        <ConnectionModal
          account={connectionAccount}
          config={config}
          onClose={() => setConnectionAccountId(null)}
          onNotify={(message, type) => addToast(message, type === 'warning' ? 'info' : type)}
        />
      ) : null}

      {settingsAccount ? (
        <SettingsModal
          account={settingsAccount}
          onClose={() => setSettingsAccountId(null)}
          onSaved={handleSettingsSaved}
        />
      ) : null}

      {usersAccount ? (
        <UsersModal account={usersAccount} onClose={() => setUsersAccountId(null)} />
      ) : null}

      {importTarget && importCalendar ? (
        <ImportModal
          accounts={accounts}
          calendar={importCalendar}
          accountId={importTarget.accountId}
          onClose={() => setImportTarget(null)}
          onDone={() => {
            setEventsVersion((value) => value + 1);
          }}
        />
      ) : null}

      <Toasts
        toasts={toasts}
        onDismiss={(id) => setToasts((items) => items.filter((toast) => toast.id !== id))}
      />
    </div>
  );
}
