import { useCallback, useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { UiEvent } from '../types.ts';
import {
  addDays,
  dateKey,
  eventDaySpan,
  eventEnd,
  eventStart,
  formatMonthYear,
  formatTime,
  isToday,
  startOfDay,
} from '../dates.ts';

const MAX_PILLS = 3;

interface MonthViewProps {
  days: Date[];
  cursor: Date;
  events: UiEvent[];
  loading: boolean;
  onEvent: (event: UiEvent) => void;
  onCreate: (day: Date) => void;
  onShowDay: (day: Date) => void;
  onMoveEvent: (event: UiEvent, day: Date) => void;
}

export function MonthView({
  days,
  cursor,
  events,
  loading,
  onEvent,
  onCreate,
  onShowDay,
  onMoveEvent,
}: MonthViewProps) {
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overDay, setOverDay] = useState<string | null>(null);

  const byDay = useMemo(() => {
    const map = new Map<string, UiEvent[]>();
    for (const day of days) {
      map.set(dateKey(day), []);
    }
    if (days.length > 0) {
      const gridStart = startOfDay(days[0]);
      const gridEnd = addDays(startOfDay(days[days.length - 1]), 1);
      for (const event of events) {
        const span = eventDaySpan(event, gridStart, gridEnd);
        if (!span) continue;
        const firstIdx = span.firstIdx;
        const lastIdx = Math.min(days.length - 1, span.lastIdx);
        for (let i = firstIdx; i <= lastIdx; i += 1) {
          map.get(dateKey(days[i]))?.push(event);
        }
      }
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
        return eventStart(a.start).getTime() - eventStart(b.start).getTime();
      });
    }
    return map;
  }, [days, events]);

  const handleDrop = useCallback(
    (day: Date, dataKey: string) => {
      const event = events.find((entry) => entry.key === dataKey);
      setDragKey(null);
      setOverDay(null);
      if (!event || !event.editable) return;
      onMoveEvent(event, day);
    },
    [events, onMoveEvent],
  );

  return (
    <div className="calendar-panel relative" role="grid" aria-label={formatMonthYear(cursor)}>
      {loading ? (
        <div className="calendar-loading">
          <span className="loading loading-spinner loading-xs text-primary/70" />
        </div>
      ) : null}
      <div className="month-weekdays" role="row">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((day) => (
          <div key={day} role="columnheader">{day}</div>
        ))}
      </div>
      <div className="month-grid" role="rowgroup">
        {Array.from({ length: days.length / 7 }, (_, weekIndex) => (
          <div className="month-week" role="row" key={weekIndex}>
            {days.slice(weekIndex * 7, weekIndex * 7 + 7).map((day) => {
          const key = dateKey(day);
          const items = byDay.get(key) ?? [];
          const outside = day.getMonth() !== cursor.getMonth();
          const visible = items.slice(0, MAX_PILLS);
          const hiddenCount = items.length - visible.length;
          return (
            <div
              key={key}
              className={`month-cell ${outside ? 'outside' : ''} ${overDay === key ? 'drag-over' : ''}`}
              onClick={() => onCreate(day)}
              role="gridcell"
              aria-label={`Create event on ${day.toDateString()}`}
              onDragOver={(event) => {
                if (!dragKey) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                if (overDay !== key) setOverDay(key);
              }}
              onDragLeave={() => setOverDay(null)}
              onDrop={(event) => {
                event.preventDefault();
                handleDrop(day, event.dataTransfer.getData('text/plain'));
              }}
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  className={`month-daynum ${isToday(day) ? 'today' : ''}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onShowDay(day);
                  }}
                  title="Open day view"
                >
                  {day.getDate()}
                </button>
              </div>
              <button
                type="button"
                className="month-add"
                onClick={(event) => {
                  event.stopPropagation();
                  onCreate(day);
                }}
                title="New event"
                aria-label="New event"
              >
                <Plus size={12} />
              </button>
              <div className="month-events">
                {visible.map((event) => {
                  const start = eventStart(event.start);
                  const end = eventEnd(event.end);
                  const continuesBefore = start < startOfDay(day);
                  const continuesAfter = end > addDays(startOfDay(day), 1);
                  const showTime = !event.allDay && !continuesBefore;
                  const style = {
                    '--cal-color': event.calendar.color,
                  } as CSSProperties;
                  return (
                    <button
                      type="button"
                      key={`${event.key}:${key}`}
                      className={`month-pill ${event.allDay ? 'all-day' : 'timed'} ${continuesBefore ? 'continues-before' : ''} ${continuesAfter ? 'continues-after' : ''} ${dragKey === event.key ? 'dragging' : ''}`}
                      style={style}
                      draggable={event.editable}
                      data-event-key={event.key}
                      data-event-day={key}
                      onDragStart={(dragEvent) => {
                        dragEvent.dataTransfer.setData('text/plain', event.key);
                        dragEvent.dataTransfer.effectAllowed = 'move';
                        setDragKey(event.key);
                      }}
                      onDragEnd={() => {
                        setDragKey(null);
                        setOverDay(null);
                      }}
                      onClick={(clickEvent) => {
                        clickEvent.stopPropagation();
                        onEvent(event);
                      }}
                      onKeyDown={(keyEvent) => {
                        if (keyEvent.key === 'Enter') {
                          keyEvent.preventDefault();
                          onEvent(event);
                        }
                      }}
                      title={`${event.title}${event.allDay ? '' : ` · ${formatTime(start)}`}`}
                    >
                      {event.allDay ? null : <span className="dot" />}
                      {showTime ? <span className="time">{formatTime(start)}</span> : null}
                      <span className="label">{event.title}</span>
                    </button>
                  );
                })}
                {hiddenCount > 0 ? (
                  <button
                    type="button"
                    className="month-more"
                    onClick={(event) => {
                      event.stopPropagation();
                      onShowDay(day);
                    }}
                  >
                    +{hiddenCount} more
                  </button>
                ) : null}
              </div>
            </div>
          );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
