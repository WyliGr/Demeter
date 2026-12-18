const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function isValidTimeZone(timeZone: string | null | undefined): boolean {
  if (!timeZone) return false;
  try {
    formatter(timeZone).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export interface WallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function getOffsetMs(ms: number, timeZone: string): number {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC' || timeZone === 'GMT') return 0;
  const date = new Date(Math.floor(ms / 1000) * 1000);
  const parts = formatter(timeZone).formatToParts(date);
  const values: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  const asUtc = Date.UTC(
    values.year,
    values.month - 1,
    values.day,
    values.hour,
    values.minute,
    values.second,
  );
  return asUtc - date.getTime();
}

/**
 * Convert a wall-clock time in a named zone to a UTC timestamp.
 * The second lookup handles the hour on each side of a DST transition.
 */
export function zonedWallToUtc(parts: WallParts, timeZone: string): number {
  const guess = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC' || timeZone === 'GMT') return guess;
  const firstOffset = getOffsetMs(guess, timeZone);
  let ts = guess - firstOffset;
  const secondOffset = getOffsetMs(ts, timeZone);
  if (secondOffset !== firstOffset) {
    ts = guess - secondOffset;
    const thirdOffset = getOffsetMs(ts, timeZone);
    if (thirdOffset !== secondOffset) ts = guess - thirdOffset;
  }
  return ts;
}

export function utcToWall(ms: number, timeZone: string): WallParts {
  if (timeZone === 'UTC' || timeZone === 'Etc/UTC' || timeZone === 'GMT') {
    const d = new Date(ms);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
    };
  }
  const d = new Date(ms + getOffsetMs(ms, timeZone));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

const pad2 = (value: number): string => String(value).padStart(2, '0');

export function formatDateString(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

export function formatDateObject(date: Date): string {
  return formatDateString(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function formatWallString(parts: WallParts): string {
  return `${formatDateString(parts.year, parts.month, parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`;
}

export function parseWallString(value: string): WallParts {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid wall time: ${value}`);
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6]),
  };
}

export function wallStringToUtc(value: string, timeZone: string): number {
  return zonedWallToUtc(parseWallString(value), timeZone);
}

export function parseDateString(value: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid date: ${value}`);
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

export function dateStringToUtc(value: string): number {
  const { year, month, day } = parseDateString(value);
  return Date.UTC(year, month - 1, day);
}

export function addDaysToDateString(value: string, days: number): string {
  const { year, month, day } = parseDateString(value);
  const date = new Date(Date.UTC(year, month - 1, day) + days * 86_400_000);
  return formatDateObject(date);
}

export function daysBetweenDateStrings(start: string, end: string): number {
  return Math.round((dateStringToUtc(end) - dateStringToUtc(start)) / 86_400_000);
}

export function formatUtcIcsDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
}

export function formatCompactDate(value: string): string {
  return value.replaceAll('-', '');
}

export function formatCompactWall(value: string): string {
  return value.replaceAll('-', '').replaceAll(':', '');
}
