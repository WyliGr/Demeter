import { useMemo } from 'react';
import type { UiEvent } from '../types.ts';
import {
  addDays,
  dateKey,
  eventDaySpan,
  isSameDay,
  isToday,
  startOfMonth,
  startOfWeek,
  WEEKDAYS,
} from '../dates.ts';

interface YearViewProps {
  cursor: Date;
  events: UiEvent[];
  loading?: boolean;
  onShowDay: (day: Date) => void;
  onShowMonth: (month: Date) => void;
}

export function YearView({ cursor, events, loading, onShowDay, onShowMonth }: YearViewProps) {
  const year = cursor.getFullYear();
  const today = new Date();

  const dayColors = useMemo(() => {
    const map = new Map<string, string[]>();
    const viewStart = startOfWeek(new Date(year, 0, 1));
    const viewEnd = addDays(startOfWeek(new Date(year, 11, 1)), 42);
    for (const event of events) {
      const span = eventDaySpan(event, viewStart, viewEnd);
      if (!span) continue;
      let day = addDays(viewStart, span.firstIdx);
      const lastDay = addDays(viewStart, span.lastIdx);
      while (day <= lastDay && day < viewEnd) {
        const key = dateKey(day);
        const colors = map.get(key) ?? [];
        if (!colors.includes(event.calendar.color)) colors.push(event.calendar.color);
        map.set(key, colors);
        day = addDays(day, 1);
      }
    }
    return map;
  }, [events, year]);

  const months = Array.from({ length: 12 }, (_, month) => new Date(year, month, 1));

  return (
    <div className="calendar-panel week-panel year-panel">
      {loading ? (
        <div className="calendar-loading">
          <span className="loading loading-spinner loading-xs text-primary/70" />
        </div>
      ) : null}
      <div className="year-scroll">
        <div className="year-grid">
          {months.map((month) => {
            const first = startOfWeek(startOfMonth(month));
            const days = Array.from({ length: 42 }, (_, index) => addDays(first, index));
            const isCurrentMonth = isSameDay(month, new Date(today.getFullYear(), today.getMonth(), 1));
            return (
              <section key={month.getMonth()} className="year-month">
                <button
                  type="button"
                  className={`year-month-title ${isCurrentMonth ? 'current' : ''}`}
                  onClick={() => onShowMonth(month)}
                >
                  {new Intl.DateTimeFormat(undefined, { month: 'long' }).format(month)}
                </button>
                <div className="mini-grid year-month-grid">
                  {WEEKDAYS.map((day) => (
                    <div key={day} className="mini-dow">
                      {day[0]}
                    </div>
                  ))}
                  {days.map((day) => {
                    const key = dateKey(day);
                    const outside = day.getMonth() !== month.getMonth();
                    const colors = dayColors.get(key);
                    return (
                      <button
                        type="button"
                        key={key}
                        className={`mini-cell year-cell ${outside ? 'outside' : ''} ${isToday(day) ? 'today' : ''}`}
                        onClick={() => onShowDay(day)}
                        aria-label={day.toDateString()}
                      >
                        <span className="year-cell-num">{day.getDate()}</span>
                        {!outside && colors ? (
                          <span className="year-cell-dots" aria-hidden="true">
                            {colors.slice(0, 3).map((color) => (
                              <span key={color} className="year-dot" style={{ background: color }} />
                            ))}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
