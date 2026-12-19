import type { EventDto, View } from './types.ts';

export const HOUR_HEIGHT = 52;
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function startOfDay(date: Date): Date {
  const next = new Date(date);
  next.setHours(0, 0, 0, 0);
  return next;
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

export function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setDate(1);
  next.setMonth(next.getMonth() + months);
  return next;
}

export function startOfWeek(date: Date): Date {
  const day = startOfDay(date);
  const weekday = (day.getDay() + 6) % 7;
  return addDays(day, -weekday);
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function endOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function isToday(date: Date): boolean {
  return isSameDay(date, new Date());
}

export function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDateKey(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day);
}

export function addDaysToKey(value: string, days: number): string {
  return dateKey(addDays(parseDateKey(value), days));
}

export function toLocalInput(value: Date): string {
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

export function toDateInput(value: Date): string {
  return dateKey(value);
}

export function fromLocalInput(value: string): Date {
  return new Date(value);
}

export function localInputDate(value: number): Date {
  return new Date(value);
}

export function eventStart(dateValue: number | string): Date {
  return typeof dateValue === 'number' ? new Date(dateValue) : parseDateKey(dateValue);
}

export function eventEnd(dateValue: number | string): Date {
  return typeof dateValue === 'number' ? new Date(dateValue) : parseDateKey(dateValue);
}

export function rangeForView(view: View, cursor: Date): { start: Date; end: Date; days: Date[] } {
  if (view === 'year') {
    const start = new Date(cursor.getFullYear(), 0, 1);
    return {
      start,
      end: new Date(cursor.getFullYear() + 1, 0, 1),
      days: Array.from({ length: 12 }, (_, month) => new Date(cursor.getFullYear(), month, 1)),
    };
  }
  if (view === 'day') {
    const start = startOfDay(cursor);
    return { start, end: addDays(start, 1), days: [start] };
  }
  if (view === 'week') {
    const start = startOfWeek(cursor);
    return {
      start,
      end: addDays(start, 7),
      days: Array.from({ length: 7 }, (_, index) => addDays(start, index)),
    };
  }
  const monthStart = startOfMonth(cursor);
  const monthEnd = endOfMonth(cursor);
  const start = startOfWeek(monthStart);
  const weeks = Math.ceil((addDays(monthEnd, 1).getTime() - start.getTime()) / (7 * 86_400_000));
  const end = addDays(start, weeks * 7);
  return {
    start,
    end,
    days: Array.from({ length: weeks * 7 }, (_, index) => addDays(start, index)),
  };
}

export function minuteOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

export function dayDiff(from: Date, to: Date): number {
  return Math.round(
    (startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000,
  );
}

export function dateAtMinutes(day: Date, minutes: number): Date {
  const next = startOfDay(day);
  next.setMinutes(minutes);
  return next;
}

export function roundToStep(minutes: number, step = 15): number {
  return Math.max(0, Math.min(1440, Math.round(minutes / step) * step));
}

export function formatMonthYear(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(date);
}

export function formatDayLong(date: Date): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function formatWeekTitle(date: Date): string {
  const start = startOfWeek(date);
  const end = addDays(start, 6);
  const startText = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  }).format(start);
  if (start.getFullYear() !== end.getFullYear()) {
    const endText = new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(end);
    return `${startText}, ${start.getFullYear()} – ${endText}`;
  }
  if (start.getMonth() === end.getMonth()) {
    return `${startText} – ${end.getDate()}, ${end.getFullYear()}`;
  }
  const endText = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
  }).format(end);
  return `${startText} – ${endText}, ${end.getFullYear()}`;
}

export function formatTime(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
}

export function formatShortDate(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
}

export function monthGridLabel(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { month: 'short' }).format(date);
}

export function eventOccursOn(event: EventDto, day: Date): boolean {
  const dayStart = startOfDay(day).getTime();
  const dayEnd = addDays(startOfDay(day), 1).getTime();
  const start = eventStart(event.start).getTime();
  const end = eventEnd(event.end).getTime();
  return start < dayEnd && end > dayStart;
}

/**
 * Returns the first and last day indexes (relative to gridStart) that an event
 * covers within a day grid, or null if the event is outside the grid or has a
 * negative duration. Zero-duration events (start === end) cover only their
 * start day.
 */
export function eventDaySpan(
  event: EventDto,
  gridStart: Date,
  gridEnd: Date,
): { firstIdx: number; lastIdx: number } | null {
  const start = eventStart(event.start);
  const end = eventEnd(event.end);
  if (end < start || end <= gridStart || start >= gridEnd) return null;
  const firstIdx = Math.max(0, dayDiff(gridStart, startOfDay(start)));
  const lastEndDay = end > start ? startOfDay(new Date(end.getTime() - 1)) : startOfDay(start);
  const lastIdx = dayDiff(gridStart, lastEndDay);
  if (lastIdx < firstIdx) return null;
  return { firstIdx, lastIdx };
}

export function eventSegmentForDay(
  event: EventDto,
  day: Date,
): { top: number; height: number; continuesBefore: boolean; continuesAfter: boolean; start: Date; end: Date } | null {
  if (event.allDay) return null;
  const dayStart = startOfDay(day);
  const dayEnd = addDays(dayStart, 1);
  const start = eventStart(event.start);
  const end = eventEnd(event.end);
  if (end <= dayStart || start >= dayEnd) return null;
  const clippedStart = start < dayStart ? dayStart : start;
  const clippedEnd = end > dayEnd ? dayEnd : end;
  const top = (clippedStart.getTime() - dayStart.getTime()) / 60_000;
  const height = Math.max(10, (clippedEnd.getTime() - clippedStart.getTime()) / 60_000);
  return {
    top,
    height,
    continuesBefore: start < dayStart,
    continuesAfter: end > dayEnd,
    start,
    end,
  };
}

export function eachDay(start: Date, end: Date): Date[] {
  const days: Date[] = [];
  let current = startOfDay(start);
  while (current < end) {
    days.push(current);
    current = addDays(current, 1);
  }
  return days;
}

export function timezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function formatInputDate(value: string): string {
  const [year, month, day] = value.split('-');
  return year && month && day ? `${day}/${month}/${year}` : value;
}

export function parseInputDate(value: string): string | null {
  const match = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4})$/.exec(value.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return dateKey(date);
}

export function formatYear(date: Date): string {
  return String(date.getFullYear());
}

export function relativeRefresh(timestamp: number | null): string {
  if (!timestamp) return 'Never refreshed';
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return 'Refreshed just now';
  if (diff < 3_600_000) return `Refreshed ${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `Refreshed ${Math.round(diff / 3_600_000)} h ago`;
  return `Refreshed ${new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(timestamp))}`;
}
