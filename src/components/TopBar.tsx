import {
  ChevronLeft,
  ChevronRight,
  Menu,
  Moon,
  Plus,
  Sun,
  UserPlus,
} from 'lucide-react';
import type { Account, UiEvent, View } from '../types.ts';
import { accountColor } from '../colors.ts';
import {
  formatDayLong,
  formatMonthYear,
  formatWeekTitle,
  initials,
  isSameDay,
} from '../dates.ts';
import { SearchBox } from './SearchBox.tsx';

interface TopBarProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  accounts: Account[];
  activeAccountId: number | null;
  cursor: Date;
  view: View;
  onView: (view: View) => void;
  onPrev: () => void;
  onNext: () => void;
  onToday: () => void;
  onNewEvent: () => void;
  onAddAccount: () => void;
  onActivateAccount: (id: number) => void;
  onOpenSidebar: () => void;
  onOpenSearchResult: (event: UiEvent) => void;
}

export function TopBar(props: TopBarProps) {
  const {
    theme,
    onToggleTheme,
    accounts,
    activeAccountId,
    cursor,
    view,
    onView,
    onPrev,
    onNext,
    onToday,
    onNewEvent,
    onAddAccount,
    onActivateAccount,
    onOpenSidebar,
    onOpenSearchResult,
  } = props;

  const topAccounts = [...accounts]
    .sort((a, b) =>
      a.user.id === activeAccountId ? -1 : b.user.id === activeAccountId ? 1 : 0,
    )
    .slice(0, 4);

  const title =
    view === 'year'
      ? String(cursor.getFullYear())
      : view === 'month'
        ? formatMonthYear(cursor)
        : view === 'week'
          ? formatWeekTitle(cursor)
          : formatDayLong(cursor);
  const subtitle =
    view === 'month' ? 'Month' : view === 'week' ? 'Week' : view === 'day' ? 'Day' : 'Year';

  return (
    <header className="topbar">
      <button
        type="button"
        className="btn btn-ghost btn-sm btn-square mobile-only"
        onClick={onOpenSidebar}
        aria-label="Open sidebar"
      >
        <Menu size={18} />
      </button>

      <div className="topbar-heading min-w-0">
        <div className="topbar-title">{title}</div>
        <div className="topbar-sub">
          {subtitle}
          {isSameDay(cursor, new Date()) ? ' · Today' : ''}
        </div>
      </div>

      <div className="nav-cluster">
        <button type="button" className="nav-icon" onClick={onPrev} aria-label="Previous period">
          <ChevronLeft size={16} />
        </button>
        <button
          type="button"
          className="rounded-md px-2 py-1 text-[11px] font-medium text-base-content/65 hover:bg-base-100 hover:text-base-content"
          onClick={onToday}
        >
          Today
        </button>
        <button type="button" className="nav-icon" onClick={onNext} aria-label="Next period">
          <ChevronRight size={16} />
        </button>
      </div>

      <div className="flex-1" />

      <div className="hide-mobile w-[220px] max-w-[24vw] shrink-0">
        <SearchBox accounts={accounts} onSelect={onOpenSearchResult} />
      </div>

      <div className="view-switch" role="tablist" aria-label="Calendar view">
        {(['day', 'week', 'month', 'year'] as View[]).map((option) => (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={view === option}
            className={view === option ? 'active' : ''}
            onClick={() => onView(option)}
          >
            {option[0].toUpperCase() + option.slice(1)}
          </button>
        ))}
      </div>

      <div className="mx-1 hidden h-6 w-px bg-base-300 sm:block" />

      <button
        type="button"
        className="nav-icon bordered"
        onClick={onToggleTheme}
        title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      >
        {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
      </button>

      <div className="avatar-stack hide-mobile">
        {topAccounts.map((account) => (
          <button
            type="button"
            key={account.user.id}
            className="avatar-badge"
            style={{
              background: account.user.avatarColor ?? accountColor(account.user.id),
              outline:
                activeAccountId === account.user.id
                  ? `2px solid ${account.user.avatarColor ?? accountColor(account.user.id)}`
                  : 'none',
              outlineOffset: 2,
            }}
            onClick={() => onActivateAccount(account.user.id)}
            title={`${account.user.displayName} (@${account.user.username})`}
            aria-label={`Switch default account to ${account.user.displayName}`}
          >
            {initials(account.user.displayName || account.user.username)}
          </button>
        ))}
        {accounts.length > 4 ? (
          <span
            className="avatar-badge !border-0 bg-base-300 !text-base-content/60"
            title={`${accounts.length - 4} more accounts in the sidebar`}
          >
            +{accounts.length - 4}
          </span>
        ) : null}
        <button
          type="button"
          className="ml-1 grid h-7 w-7 place-items-center rounded-full border border-base-300 bg-base-100 text-base-content/45 hover:text-primary"
          onClick={onAddAccount}
          title="Add account"
          aria-label="Add account"
        >
          <UserPlus size={13} />
        </button>
      </div>

      <button
        type="button"
        className="btn btn-primary btn-sm ml-1 hidden md:inline-flex"
        onClick={onNewEvent}
      >
        <Plus size={15} />
        New event
      </button>
      <button
        type="button"
        className="btn btn-primary btn-sm btn-square mobile-only"
        onClick={onNewEvent}
        aria-label="New event"
      >
        <Plus size={16} />
      </button>
    </header>
  );
}
