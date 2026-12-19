import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Search, X } from 'lucide-react';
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
  const [activeIndex, setActiveIndex] = useState(-1);
  const [searchError, setSearchError] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      setBusy(false);
      setSearchError('');
      setActiveIndex(-1);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setBusy(true);
      setSearchError('');
      try {
        const settled = await Promise.allSettled(
          accounts.map(async (account) => {
            const response = await api.search(account.token, query.trim(), controller.signal);
            return response.results.map((result) => ({ result, account }));
          }),
        );
        if (controller.signal.aborted) return;
        const found: FoundItem[] = [];
        let rejected = 0;
        for (const entry of settled) {
          if (entry.status === 'fulfilled') found.push(...entry.value);
          else rejected += 1;
        }
        found.sort(
          (a, b) => eventStart(a.result.start).getTime() - eventStart(b.result.start).getTime(),
        );
        if (rejected > 0 && found.length === 0) {
          setResults([]);
          setSearchError('Could not search events');
        } else {
          setResults(found.slice(0, 40));
          setSearchError('');
        }
        setActiveIndex(-1);
        setOpen(true);
      } catch {
        if (!controller.signal.aborted) {
          setResults([]);
          setSearchError('Could not search events');
        }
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
    setSearchError('');
    setActiveIndex(-1);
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

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown') {
      if (results.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActiveIndex((current) => Math.min(current + 1, results.length - 1));
    } else if (event.key === 'ArrowUp') {
      if (results.length === 0) return;
      event.preventDefault();
      setActiveIndex((current) => Math.max(current - 1, 0));
    } else if (event.key === 'Enter') {
      if (activeIndex >= 0 && activeIndex < results.length) {
        event.preventDefault();
        select(results[activeIndex]);
      }
    } else if (event.key === 'Escape') {
      setOpen(false);
      setActiveIndex(-1);
    }
  }

  function clearQuery() {
    setQuery('');
    setResults([]);
    setOpen(false);
    setSearchError('');
    setActiveIndex(-1);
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
        onKeyDown={handleKeyDown}
        role="combobox"
        aria-expanded={open && results.length > 0}
        aria-controls={listboxId}
        aria-activedescendant={
          open && activeIndex >= 0 ? `${listboxId}-option-${activeIndex}` : undefined
        }
        aria-autocomplete="list"
        aria-label="Search events"
      />
      {query.length > 0 ? (
        <button
          type="button"
          className="shrink-0 text-base-content/40 hover:text-base-content"
          onMouseDown={(event) => event.preventDefault()}
          onClick={clearQuery}
          aria-label="Clear search"
        >
          <X size={13} />
        </button>
      ) : null}
      {busy ? <span className="loading loading-spinner loading-xs text-base-content/40" /> : null}
      {open && results.length > 0 ? (
        <div className="search-results" role="listbox" id={listboxId} aria-label="Search results">
          {results.map((item, index) => {
            const result = item.result;
            const startDate = eventStart(result.start);
            return (
              <button
                type="button"
                key={`${item.result.id}:${String(result.start)}`}
                id={`${listboxId}-option-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                className={`search-result ${index === activeIndex ? 'bg-base-200' : ''}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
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
      {open && query.trim().length >= 2 && !busy && searchError ? (
        <div className="search-results">
          <div className="px-3 py-2 text-[11px] text-error/80">{searchError}</div>
        </div>
      ) : null}
      {open && query.trim().length >= 2 && !busy && !searchError && results.length === 0 ? (
        <div className="search-results">
          <div className="px-3 py-2 text-[11px] text-base-content/45">No matching events.</div>
        </div>
      ) : null}
    </div>
  );
}
