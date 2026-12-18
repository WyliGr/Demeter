import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '../api.ts';
import type { Account, SearchResult, UiEvent } from '../types.ts';
import { eventStart, formatShortDate, formatTime } from '../dates.ts';

interface SearchBoxProps {
  accounts: Account[];
  onSelect: (event: UiEvent, account: Account) => void;
}

interface FoundItem {
  result: SearchResult;
  account: Account;
}

export function SearchBox({ accounts, onSelect }: SearchBoxProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<FoundItem[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      setBusy(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setBusy(true);
      try {
        const settled = await Promise.allSettled(
          accounts.map(async (account) => {
            const response = await api.search(account.token, query.trim(), controller.signal);
            return response.results.map((result) => ({ result, account }));
          }),
        );
        if (controller.signal.aborted) return;
        const found: FoundItem[] = [];
        for (const entry of settled) {
          if (entry.status === 'fulfilled') found.push(...entry.value);
        }
        found.sort(
          (a, b) => eventStart(a.result.start).getTime() - eventStart(b.result.start).getTime(),
        );
        setResults(found.slice(0, 40));
        setOpen(true);
      } catch {
        if (!controller.signal.aborted) setResults([]);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, 220);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, accounts]);

  useEffect(() => {
    const onClick = (event: globalThis.MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  function select(item: FoundItem) {
    const calendar = item.account.calendars.find(
      (entry) => entry.id === item.result.calendarId,
    );
    if (!calendar) return;
    setOpen(false);
    setQuery('');
    setResults([]);
    onSelect(
      {
        ...item.result,
        key: `${item.result.calendarId}:${item.result.id}:${String(item.result.start)}`,
        accountId: item.account.user.id,
        token: item.account.token,
        calendar,
      },
      item.account,
    );
  }

  return (
    <div className="search-box" ref={rootRef}>
      <span className="search-icon">
        <Search size={13} />
      </span>
      <input
        className="search-input"
        placeholder="Search events"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onFocus={() => results.length > 0 && setOpen(true)}
        aria-label="Search events"
      />
      {busy ? <span className="loading loading-spinner loading-xs text-base-content/40" /> : null}
      {open && results.length > 0 ? (
        <div className="search-results">
          {results.map((item) => {
            const result = item.result;
            const startDate = eventStart(result.start);
            return (
              <button
                type="button"
                key={`${item.result.id}:${String(result.start)}`}
                className="search-result"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => select(item)}
              >
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ background: item.account.calendars.find((c) => c.id === result.calendarId)?.color ?? '#888' }}
                />
                <span className="search-result-main">
                  <span className="search-result-title">{result.title}</span>
                  <span className="search-result-meta">
                    {result.allDay ? formatShortDate(startDate) : `${formatShortDate(startDate)} · ${formatTime(startDate)}`}
                    {' · '}
                    {item.account.calendars.find((c) => c.id === result.calendarId)?.name ?? 'Calendar'}
                    {' · '}
                    {item.account.user.displayName}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {open && query.trim().length >= 2 && results.length === 0 && !busy ? (
        <div className="search-results">
          <div className="px-3 py-2 text-[11px] text-base-content/45">No matching events.</div>
        </div>
      ) : null}
    </div>
  );
}
