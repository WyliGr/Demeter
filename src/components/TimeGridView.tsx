import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import type { UiEvent } from '../types.ts';
import {
  HOUR_HEIGHT,
  addDays,
  dateAtMinutes,
  eventEnd,
  eventSegmentForDay,
  eventStart,
  formatTime,
  isToday,
  minuteOfDay,
  roundToStep,
  startOfDay,
} from '../dates.ts';

interface TimeGridViewProps {
  days: Date[];
  view: 'week' | 'day';
  events: UiEvent[];
  loading: boolean;
  onEvent: (event: UiEvent) => void;
  onCreate: (start: Date, end: Date) => void;
  onShowDay: (day: Date) => void;
  onMoveEvent: (event: UiEvent, deltaMinutes: number) => void;
}

interface Segment {
  event: UiEvent;
  top: number;
  height: number;
  col: number;
  cols: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

function layoutSegments(day: Date, events: UiEvent[]): Segment[] {
  const base: Omit<Segment, 'col' | 'cols'>[] = [];
  for (const event of events) {
    const segment = eventSegmentForDay(event, day);
    if (!segment) continue;
    base.push({
      event,
      top: segment.top,
      height: segment.height,
      continuesBefore: segment.continuesBefore,
      continuesAfter: segment.continuesAfter,
    });
  }
  base.sort((a, b) => a.top - b.top || b.height - a.height);

  const groups: (typeof base)[] = [];
  let current: typeof base = [];
  let currentEnd = -1;
  for (const segment of base) {
    if (current.length > 0 && segment.top >= currentEnd) {
      groups.push(current);
      current = [];
      currentEnd = -1;
    }
    current.push(segment);
    currentEnd = Math.max(currentEnd, segment.top + segment.height);
  }
  if (current.length > 0) groups.push(current);

  const result: Segment[] = [];
  for (const group of groups) {
    const ends: number[] = [];
    const placed: Segment[] = [];
    for (const segment of group) {
      let column = ends.findIndex((end) => end <= segment.top);
      if (column < 0) {
        column = ends.length;
        ends.push(segment.top + segment.height);
      } else {
        ends[column] = segment.top + segment.height;
      }
      placed.push({ ...segment, col: column, cols: 1 });
    }
    for (const segment of placed) {
      segment.cols = ends.length;
      result.push(segment);
    }
  }
  return result;
}

function dayEvents(events: UiEvent[], day: Date): UiEvent[] {
  const start = startOfDay(day).getTime();
  const end = addDays(startOfDay(day), 1).getTime();
  return events
    .filter((event) => {
      const eventStartTime = eventStart(event.start).getTime();
      const eventEndTime = eventEnd(event.end).getTime();
      return eventStartTime < end && eventEndTime > start;
    })
    .sort((a, b) => {
      if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
      return eventStart(a.start).getTime() - eventStart(b.start).getTime();
    });
}

interface MoveDrag {
  eventKey: string;
  topMin: number;
  grabOffsetMin: number;
  durationMin: number;
  deltaMin: number;
  moved: boolean;
}

export function TimeGridView({
  days,
  view,
  events,
  loading,
  onEvent,
  onCreate,
  onShowDay,
  onMoveEvent,
}: TimeGridViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{
    dayIndex: number;
    anchor: number;
    current: number;
  } | null>(null);
  const [moveDrag, setMoveDrag] = useState<MoveDrag | null>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const dayKey = days.map((day) => day.toDateString()).join('|');
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const today = days.find((day) => isToday(day));
    const targetHour = today ? Math.max(0, new Date().getHours() - 2) : 7;
    element.scrollTop = targetHour * HOUR_HEIGHT;
  }, [view, dayKey]);

  const perDay = useMemo(
    () => days.map((day) => layoutSegments(day, events)),
    [days, events],
  );
  const allDayPerDay = useMemo(
    () => days.map((day) => dayEvents(events, day).filter((event) => event.allDay)),
    [days, events],
  );
  const hasAllDay = allDayPerDay.some((list) => list.length > 0);
  const style = { '--day-count': days.length } as CSSProperties;

  function minutesAt(pointerEvent: PointerEvent<HTMLDivElement>): number {
    const rect = pointerEvent.currentTarget.getBoundingClientRect();
    const offset = pointerEvent.clientY - rect.top;
    return roundToStep((offset / HOUR_HEIGHT) * 60, 15);
  }

  function startDrag(pointerEvent: PointerEvent<HTMLDivElement>, dayIndex: number) {
    if (pointerEvent.button !== 0) return;
    const minute = minutesAt(pointerEvent);
    pointerEvent.currentTarget.setPointerCapture(pointerEvent.pointerId);
    setDrag({ dayIndex, anchor: minute, current: minute });
  }

  function moveDrag_(pointerEvent: PointerEvent<HTMLDivElement>, dayIndex: number) {
    if (!drag || drag.dayIndex !== dayIndex) return;
    const minute = minutesAt(pointerEvent);
    setDrag((current) => (current ? { ...current, current: minute } : current));
  }

  function finishDrag(dayIndex: number) {
    if (!drag || drag.dayIndex !== dayIndex) return;
    let startMinute = Math.min(drag.anchor, drag.current);
    let endMinute = Math.max(drag.anchor, drag.current);
    if (endMinute - startMinute < 15) {
      endMinute = Math.min(1440, startMinute + 60);
      if (endMinute - startMinute < 60) startMinute = Math.max(0, endMinute - 60);
    }
    const day = days[dayIndex];
    setDrag(null);
    onCreate(dateAtMinutes(day, startMinute), dateAtMinutes(day, endMinute));
  }

  function ghostFor(dayIndex: number): { top: number; height: number } | null {
    if (!drag || drag.dayIndex !== dayIndex) return null;
    const start = Math.min(drag.anchor, drag.current);
    const end = Math.max(drag.anchor, drag.current);
    return {
      top: (start / 60) * HOUR_HEIGHT,
      height: Math.max(10, ((end - start) / 60) * HOUR_HEIGHT),
    };
  }

  // --- drag an existing event up/down in the time grid ---

  function startEventDrag(
    pointerEvent: PointerEvent<HTMLButtonElement>,
    segment: Segment,
  ): void {
    if (pointerEvent.button !== 0) return;
    pointerEvent.stopPropagation();
    if (!segment.event.editable || segment.event.allDay) return;
    const target = pointerEvent.currentTarget;
    const rect = target.closest('.time-day')?.getBoundingClientRect();
    if (!rect) return;
    const pointMin = ((pointerEvent.clientY - rect.top) / HOUR_HEIGHT) * 60;
    target.setPointerCapture(pointerEvent.pointerId);
    setMoveDrag({
      eventKey: segment.event.key,
      topMin: segment.top,
      grabOffsetMin: pointMin - segment.top,
      durationMin: segment.height,
      deltaMin: 0,
      moved: false,
    });
  }

  function moveEventDrag(
    pointerEvent: PointerEvent<HTMLButtonElement>,
    segment: Segment,
  ): void {
    if (!moveDrag || moveDrag.eventKey !== segment.event.key) return;
    const rect = pointerEvent.currentTarget.closest('.time-day')?.getBoundingClientRect();
    if (!rect) return;
    const pointMin = ((pointerEvent.clientY - rect.top) / HOUR_HEIGHT) * 60;
    const nextTop = roundToStep(
      Math.max(0, Math.min(1440 - moveDrag.durationMin, pointMin - moveDrag.grabOffsetMin)),
      15,
    );
    const delta = nextTop - moveDrag.topMin;
    setMoveDrag((current) =>
      current
        ? { ...current, deltaMin: delta, moved: current.moved || delta !== 0 }
        : current,
    );
  }

  function finishEventDrag(pointerEvent: PointerEvent<HTMLButtonElement>): void {
    if (!moveDrag) return;
    pointerEvent.stopPropagation();
    if (pointerEvent.currentTarget.hasPointerCapture(pointerEvent.pointerId)) {
      pointerEvent.currentTarget.releasePointerCapture(pointerEvent.pointerId);
    }
    const { event } = currentDraggedEvent(moveDrag.eventKey);
    const delta = moveDrag.deltaMin;
    setMoveDrag(null);
    if (!event) return;
    if (delta === 0) {
      onEvent(event);
      return;
    }
    onMoveEvent(event, delta);
  }

  function currentDraggedEvent(key: string): { event: UiEvent | null } {
    return { event: events.find((entry) => entry.key === key) ?? null };
  }

  return (
    <div className="calendar-panel week-panel relative" style={style}>
      {loading ? (
        <div className="calendar-loading">
          <span className="loading loading-spinner loading-xs text-primary/70" />
        </div>
      ) : null}

      <div className="week-header">
        <div className="week-corner">GMT{formatTimezone()}</div>
        {days.map((day) => (
          <button
            type="button"
            key={day.toDateString()}
            className={`week-dayhead ${isToday(day) ? 'is-today' : ''}`}
            onClick={() => onShowDay(day)}
            title={`Open ${day.toDateString()}`}
          >
            <span className="week-dow">
              {day.toLocaleDateString(undefined, { weekday: 'short' })}
            </span>
            <span className={`week-num ${isToday(day) ? 'today' : ''}`}>{day.getDate()}</span>
          </button>
        ))}
      </div>

      {hasAllDay ? (
        <div className="allday-row">
          <div className="allday-label">all-day</div>
          {days.map((day, index) => (
            <div className="allday-cell" key={`allday-${day.toDateString()}`}>
              {allDayPerDay[index].map((event) => (
                <button
                  type="button"
                  key={`${event.key}:${day.toDateString()}`}
                  className="allday-pill"
                  style={{ '--cal-color': event.calendar.color } as CSSProperties}
                  onClick={() => onEvent(event)}
                  title={event.title}
                  aria-label={`${event.title}, all day, ${event.calendar.name}`}
                >
                  {event.title}
                </button>
              ))}
            </div>
          ))}
        </div>
      ) : null}

      <div className="time-scroll" ref={scrollRef}>
        <div className="time-canvas" role="grid" aria-label="Time grid">
          <div className="time-gutter" aria-hidden="true">
            {Array.from({ length: 23 }, (_, index) => index + 1).map((hour) => (
              <div
                key={hour}
                className="time-gutter-label"
                style={{ top: hour * HOUR_HEIGHT }}
              >
                {formatHour(dayAtHour(hour))}
              </div>
            ))}
          </div>
          <div className="time-days" role="row">
            {days.map((day, dayIndex) => {
              const ghost = ghostFor(dayIndex);
              const today = isToday(day);
              const currentMinutes = minuteOfDay(now);
              return (
                <div
                  key={day.toDateString()}
                  className={`time-day ${[0, 6].includes(day.getDay()) ? 'is-weekend' : ''}`}
                  role="gridcell"
                  aria-label={day.toDateString()}
                  onPointerDown={(event) => startDrag(event, dayIndex)}
                  onPointerMove={(event) => moveDrag_(event, dayIndex)}
                  onPointerUp={() => finishDrag(dayIndex)}
                  onPointerCancel={() => setDrag(null)}
                >
                  {perDay[dayIndex].map((segment) => {
                    const isDraggingThis = moveDrag?.eventKey === segment.event.key;
                    const dragTop = segment.top + (isDraggingThis ? moveDrag!.deltaMin : 0);
                    const heightPx = (segment.height / 60) * HOUR_HEIGHT - 2;
                    const showTime = heightPx >= 30 && !segment.continuesBefore;
                    const showLocation = heightPx >= 46 && Boolean(segment.event.location);
                    const eventStyle: CSSProperties = {
                      top: (dragTop / 60) * HOUR_HEIGHT + 1,
                      height: Math.max(17, heightPx),
                      left: `calc(${(segment.col / segment.cols) * 100}% + 2px)`,
                      width: `calc(${100 / segment.cols}% - 4px)`,
                      '--cal-color': segment.event.calendar.color,
                    } as CSSProperties;
                    return (
                      <button
                        type="button"
                        key={segment.event.key}
                        className={`time-event ${heightPx < 30 ? 'compact' : ''} ${segment.continuesBefore ? 'continues-before' : ''} ${segment.continuesAfter ? 'continues-after' : ''} ${segment.event.editable ? 'draggable' : ''} ${isDraggingThis ? 'is-dragging' : ''}`}
                        style={eventStyle}
                        onPointerDown={(event) => startEventDrag(event, segment)}
                        onPointerMove={(event) => moveEventDrag(event, segment)}
                        onPointerUp={finishEventDrag}
                        onPointerCancel={(event) => {
                          event.currentTarget.releasePointerCapture(event.pointerId);
                          setMoveDrag(null);
                        }}
                        title={`${segment.event.title} · ${formatTime(eventStart(segment.event.start))}`}
                        aria-label={`${segment.event.title}, ${segment.event.allDay ? 'all day' : `${formatTime(eventStart(segment.event.start))} – ${formatTime(eventEnd(segment.event.end))}`}, ${segment.event.calendar.name}`}
                      >
                        <div className="te-title">{segment.event.title}</div>
                        {showTime ? (
                          <div className="te-time">
                            {formatTime(eventStart(segment.event.start))}
                            {segment.event.location && !showLocation ? ` · ${segment.event.location}` : ''}
                          </div>
                        ) : null}
                        {showLocation ? (
                          <div className="te-location">{segment.event.location}</div>
                        ) : null}
                      </button>
                    );
                  })}
                  {ghost ? (
                    <div
                      className="time-ghost"
                      style={{ top: ghost.top, height: ghost.height }}
                    >
                      {formatTime(dateAtMinutes(day, Math.min(drag!.anchor, drag!.current)))}
                    </div>
                  ) : null}
                  {today ? (
                    <div className="now-line" style={{ top: (currentMinutes / 60) * HOUR_HEIGHT }} />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function dayAtHour(hour: number): Date {
  const date = new Date();
  date.setHours(hour, 0, 0, 0);
  return date;
}

function formatHour(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).format(date);
}

function formatTimezone(): string {
  const offset = new Date().getTimezoneOffset();
  const sign = offset <= 0 ? '+' : '-';
  const hours = Math.floor(Math.abs(offset) / 60);
  const minutes = Math.abs(offset) % 60;
  return `${sign}${hours}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''}`;
}
