import { useEffect, useState, type MouseEvent } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FileDown,
  FileUp,
  Lock,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  Settings,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import type { Account, Calendar, UiEvent } from '../types.ts';
import { accountColor } from '../colors.ts';
import {
  addDays,
  addMonths,
  dateKey,
  formatMonthYear,
  initials,
  isToday,
  startOfMonth,
  startOfWeek,
  WEEKDAYS,
} from '../dates.ts';
import { Logo } from './Logo.tsx';
import { SearchBox } from './SearchBox.tsx';

interface SidebarProps {
  accounts: Account[];
  hidden: string[];
  activeAccountId: number | null;
  cursor: Date;
  onToggleCalendar: (calendarId: string) => void;
  onNewEvent: () => void;
  onNewCalendar: (accountId?: number) => void;
  onEditCalendar: (calendar: Calendar) => void;
  onRefreshCalendar: (calendar: Calendar) => void;
  onDeleteCalendar: (calendar: Calendar) => void;
  onOpenConnection: (account: Account) => void;
  onOpenSettings: (account: Account) => void;
  onOpenUsers: (account: Account) => void;
  onExportCalendar: (calendar: Calendar) => void;
  onImportCalendar: (accountId: number, calendarId: string) => void;
  onAddAccount: () => void;
  onRemoveAccount: (account: Account) => void;
  onLogout: (account: Account) => void;
  onSelectDate: (date: Date) => void;
  onActivateAccount: (accountId: number) => void;
  onOpenSearchResult: (event: UiEvent) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

function closeMenu(event: MouseEvent<HTMLElement>) {
  const details = event.currentTarget.closest('details');
  details?.removeAttribute('open');
}

function MiniMonth({
  cursor,
  onSelectDate,
}: {
  cursor: Date;
  onSelectDate: (date: Date) => void;
}) {
  const [month, setMonth] = useState(() => startOfMonth(cursor));

  useEffect(() => {
    setMonth(startOfMonth(cursor));
  }, [cursor.getFullYear(), cursor.getMonth()]);

  const first = startOfWeek(startOfMonth(month));
  const days = Array.from({ length: 42 }, (_, index) => addDays(first, index));

  return (
    <div className="mini-month">
      <div className="mini-head">
        <span className="mini-title">{formatMonthYear(month)}</span>
        <div className="flex items-center">
          <button
            type="button"
            className="nav-icon !h-6 !w-6"
            onClick={() => setMonth(addMonths(month, -1))}
            aria-label="Previous month"
          >
            <ChevronLeft size={13} />
          </button>
          <button
            type="button"
            className="nav-icon !h-6 !w-6"
            onClick={() => setMonth(addMonths(month, 1))}
            aria-label="Next month"
          >
            <ChevronRight size={13} />
          </button>
        </div>
      </div>
      <div className="mini-grid">
        {WEEKDAYS.map((day) => (
          <div key={day} className="mini-dow">
            {day[0]}
          </div>
        ))}
        {days.map((day) => {
          const outside = day.getMonth() !== month.getMonth();
          const selected =
            day.getFullYear() === cursor.getFullYear() &&
            day.getMonth() === cursor.getMonth() &&
            day.getDate() === cursor.getDate();
          return (
            <button
              type="button"
              key={dateKey(day)}
              className={`mini-cell ${outside ? 'outside' : ''} ${isToday(day) ? 'today' : ''} ${selected ? 'selected' : ''}`}
              onClick={() => onSelectDate(day)}
            >
              {day.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function CalendarRow({
  calendar,
  hidden,
  onToggle,
  onEdit,
  onRefresh,
  onDelete,
  onExport,
  onImport,
}: {
  calendar: Calendar;
  hidden: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onRefresh: () => void;
  onDelete: () => void;
  onExport: () => void;
  onImport: () => void;
}) {
  return (
    <div
      className={`calendar-row ${hidden ? 'hidden-calendar' : ''}`}
      onClick={onToggle}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onToggle();
        }
      }}
    >
      <span
        className="cal-toggle"
        style={{
          borderColor: calendar.color,
          background: hidden ? 'transparent' : calendar.color,
        }}
        aria-hidden="true"
      >
        {hidden ? null : (
          <svg viewBox="0 0 12 12" fill="none">
            <path d="M2.5 6.2 4.7 8.4 9.5 3.6" stroke="currentColor" strokeLinecap="round" />
          </svg>
        )}
      </span>
      <span className="cal-name" title={calendar.name}>
        {calendar.name}
      </span>
      {calendar.type === 'subscription' ? (
        <Lock
          size={10}
          className="shrink-0 text-base-content/30"
          aria-label="Read-only subscription"
        />
      ) : null}
      {calendar.lastRefreshError ? (
        <span className="calendar-error-dot" title={calendar.lastRefreshError} />
      ) : null}
      <details className="dropdown dropdown-end calendar-menu" onClick={(event) => event.stopPropagation()}>
        <summary aria-label={`Options for ${calendar.name}`}>
          <MoreHorizontal size={14} />
        </summary>
        <div className="dropdown-content dropdown-panel">
          {calendar.type === 'subscription' ? (
            <button
              type="button"
              onClick={(event) => {
                closeMenu(event);
                onRefresh();
              }}
            >
              <RefreshCw size={13} /> Refresh feed
            </button>
          ) : (
            <button
              type="button"
              onClick={(event) => {
                closeMenu(event);
                onImport();
              }}
            >
              <FileUp size={13} /> Import .ics
            </button>
          )}
          <button
            type="button"
            onClick={(event) => {
              closeMenu(event);
              onExport();
            }}
          >
            <FileDown size={13} /> Export .ics
          </button>
          <button
            type="button"
            onClick={(event) => {
              closeMenu(event);
              onEdit();
            }}
          >
            <Pencil size={13} /> Edit calendar
          </button>
          <button
            type="button"
            className="danger"
            onClick={(event) => {
              closeMenu(event);
              onDelete();
            }}
          >
            <Trash2 size={13} /> Delete calendar
          </button>
        </div>
      </details>
    </div>
  );
}

export function Sidebar(props: SidebarProps) {
  const {
    accounts,
    hidden,
    activeAccountId,
    cursor,
    onToggleCalendar,
    onNewCalendar,
    onEditCalendar,
    onRefreshCalendar,
    onDeleteCalendar,
    onOpenConnection,
    onOpenSettings,
    onOpenUsers,
    onExportCalendar,
    onImportCalendar,
    onAddAccount,
    onRemoveAccount,
    onLogout,
    onSelectDate,
    onActivateAccount,
    onOpenSearchResult,
    mobileOpen,
    onCloseMobile,
  } = props;

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      document.querySelectorAll<HTMLDetailsElement>('details.dropdown[open]').forEach((details) => {
        if (!target || !details.contains(target)) details.removeAttribute('open');
      });
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      document
        .querySelectorAll<HTMLDetailsElement>('details.dropdown[open]')
        .forEach((details) => details.removeAttribute('open'));
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <>
      {mobileOpen ? (
        <button
          type="button"
          className="sidebar-overlay"
          aria-label="Close sidebar"
          onClick={onCloseMobile}
        />
      ) : null}
      <aside className={`app-sidebar ${mobileOpen ? 'open' : ''}`}>
        <div className="brand">
          <span className="brand-mark">
            <Logo size={19} />
          </span>
          <div className="flex-1">
            <div className="brand-name">Demeter</div>
            <div className="brand-sub">Calendar</div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs btn-square mobile-only"
            onClick={onCloseMobile}
            aria-label="Close sidebar"
          >
            <ChevronLeft size={16} />
          </button>
        </div>

        <div className="px-1 pb-2 [@media(min-width:961px)]:hidden">
          <SearchBox accounts={accounts} onSelect={onOpenSearchResult} />
        </div>

        <MiniMonth cursor={cursor} onSelectDate={onSelectDate} />

        <div className="sidebar-scroll">
          <div className="section-label">
            <span>Calendars</span>
            <button
              type="button"
              className="nav-icon !h-5 !w-5"
              onClick={() => onNewCalendar(activeAccountId ?? undefined)}
              title="Add calendar"
              aria-label="Add calendar"
            >
              <Plus size={13} />
            </button>
          </div>

          {accounts.map((account) => (
            <div className="account-block" key={account.user.id}>
              <div className="account-header">
                <span
                  className="avatar-badge !h-5 !w-5 !text-[8px] !border-0"
                  style={{ background: account.user.avatarColor ?? accountColor(account.user.id) }}
                  title={account.user.username}
                >
                  {initials(account.user.displayName || account.user.username)}
                </span>
                <span className="account-name" title={account.user.username}>
                  {account.user.displayName}
                </span>
                {activeAccountId === account.user.id ? (
                  <span className="h-1.5 w-1.5 rounded-full bg-primary" title="Default account" />
                ) : null}
                <details className="dropdown dropdown-end calendar-menu">
                  <summary aria-label={`Options for ${account.user.displayName}`}>
                    <MoreHorizontal size={14} />
                  </summary>
                  <div className="dropdown-content dropdown-panel">
                    <button
                      type="button"
                      onClick={(event) => {
                        closeMenu(event);
                        onActivateAccount(account.user.id);
                      }}
                    >
                      <UserPlus size={13} /> Use as default
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        closeMenu(event);
                        onOpenSettings(account);
                      }}
                    >
                      <Settings size={13} /> Account settings
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        closeMenu(event);
                        onNewCalendar(account.user.id);
                      }}
                    >
                      <Plus size={13} /> New calendar
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        closeMenu(event);
                        onOpenConnection(account);
                      }}
                    >
                      <Server size={13} /> Connect CalDAV
                    </button>
                    <div className="my-1 h-px bg-base-300" />
                    <button
                      type="button"
                      onClick={(event) => {
                        closeMenu(event);
                        onLogout(account);
                      }}
                    >
                      <LogOut size={13} /> Sign out
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={(event) => {
                        closeMenu(event);
                        onRemoveAccount(account);
                      }}
                    >
                      <Trash2 size={13} /> Remove from view
                    </button>
                  </div>
                </details>
              </div>

              {account.calendars.length === 0 ? (
                <button
                  type="button"
                  className="px-3 py-2 text-left text-[11px] text-base-content/40 hover:text-primary"
                  onClick={() => onNewCalendar(account.user.id)}
                >
                  No calendars yet. Add one.
                </button>
              ) : (
                account.calendars.map((calendar) => (
                  <CalendarRow
                    key={calendar.id}
                    calendar={calendar}
                    hidden={hidden.includes(calendar.id)}
                    onToggle={() => onToggleCalendar(calendar.id)}
                    onEdit={() => onEditCalendar(calendar)}
                    onRefresh={() => onRefreshCalendar(calendar)}
                    onDelete={() => onDeleteCalendar(calendar)}
                    onExport={() => onExportCalendar(calendar)}
                    onImport={() => onImportCalendar(account.user.id, calendar.id)}
                  />
                ))
              )}
            </div>
          ))}
        </div>

        <div className="sidebar-footer">
          <button type="button" className="sidebar-link" onClick={onAddAccount}>
            <UserPlus size={14} /> Add account
          </button>
          {accounts.length > 0 ? (
            <button
              type="button"
              className="sidebar-link"
              onClick={() => {
                const active =
                  accounts.find((account) => account.user.id === activeAccountId) ?? accounts[0];
                onOpenConnection(active);
              }}
            >
              <Server size={14} /> CalDAV connection
            </button>
          ) : null}
          {accounts.map((account) =>
            account.user.isAdmin ? (
              <button
                type="button"
                key={`admin-${account.user.id}`}
                className="sidebar-link"
                onClick={() => onOpenUsers(account)}
              >
                <Users size={14} /> Manage users
              </button>
            ) : null,
          )}
          <div className="px-2 pt-1 text-[9.5px] text-base-content/30">
            {accounts.length} account{accounts.length === 1 ? '' : 's'} connected
          </div>
        </div>
      </aside>
    </>
  );
}
