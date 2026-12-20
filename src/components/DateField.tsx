import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  addDays,
  addMonths,
  dateKey,
  formatInputDate,
  formatMonthYear,
  isToday,
  parseDateKey,
  parseInputDate,
  startOfMonth,
  startOfWeek,
  WEEKDAYS,
} from '../dates.ts';

interface DateFieldProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  label?: string;
}

export function DateField({ value, onChange, disabled = false, label }: DateFieldProps) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(() => startOfMonth(parseDateKey(value || dateKey(new Date()))));
  const [text, setText] = useState(() => formatInputDate(value));
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setText(formatInputDate(value));
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const first = startOfWeek(startOfMonth(month));
  const days = Array.from({ length: 42 }, (_, index) => addDays(first, index));

  function commitText() {
    const parsed = parseInputDate(text);
    if (parsed) {
      onChange(parsed);
    } else {
      setText(formatInputDate(value));
    }
  }

  function openPicker() {
    setMonth(startOfMonth(parseDateKey(value || dateKey(new Date()))));
    setOpen(true);
  }

  return (
    <div className={`date-field ${open ? 'open' : ''}`} ref={rootRef}>
      <input
        className="date-field-input"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={commitText}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commitText();
        }}
        onFocus={() => setOpen(false)}
        placeholder="dd/mm/yyyy"
        inputMode="numeric"
        disabled={disabled}
        aria-label={label ?? 'Date'}
      />
      <button
        type="button"
        className="date-field-button"
        onClick={() => (open ? setOpen(false) : openPicker())}
        disabled={disabled}
        aria-label="Pick a date"
        aria-expanded={open}
      >
        <CalendarDays size={14} />
      </button>
      {open ? (
        <div className="date-popover" role="dialog" aria-label="Date picker">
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
              const key = dateKey(day);
              const outside = day.getMonth() !== month.getMonth();
              return (
                <button
                  type="button"
                  key={key}
                  className={`mini-cell ${outside ? 'outside' : ''} ${isToday(day) ? 'today-ring' : ''} ${key === value ? 'picked' : ''}`}
                  onClick={() => {
                    onChange(key);
                    setOpen(false);
                  }}
                >
                  {day.getDate()}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
