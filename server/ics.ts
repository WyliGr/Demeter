import { createHash } from 'node:crypto';
import ICAL from 'ical.js';
import { getVtimezoneComponent } from '@touch4it/ical-timezones';
import type { EventMeta } from './store.ts';
import {
  addDaysToDateString,
  dateStringToUtc,
  formatCompactDate,
  formatCompactWall,
  formatDateString,
  formatUtcIcsDate,
  isValidTimeZone,
  utcToWall,
  zonedWallToUtc,
} from './time.ts';

const CRLF = '\r\n';

export interface Occurrence {
  startMs: number;
  endMs: number;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  isOverride: boolean;
}

const timezoneCache = new Map<string, string | null>();

export function vtimezoneComponent(timeZone: string): string | null {
  if (!timeZone || timeZone === 'UTC' || timeZone === 'Etc/UTC') return null;
  if (timezoneCache.has(timeZone)) return timezoneCache.get(timeZone) ?? null;
  let block: string | null = null;
  try {
    if (isValidTimeZone(timeZone)) block = getVtimezoneComponent(timeZone);
  } catch {
    block = null;
  }
  timezoneCache.set(timeZone, block);
  return block;
}

export function icsEscape(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

function foldLine(line: string): string {
  if (Buffer.byteLength(line, 'utf8') <= 75) return line;
  const bytes = Buffer.from(line, 'utf8');
  const chunks: string[] = [];
  let start = 0;
  let limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
    if (end === start) end = Math.min(start + limit, bytes.length);
    chunks.push(bytes.subarray(start, end).toString('utf8'));
    start = end;
    limit = 74;
  }
  return chunks.join(`${CRLF} `);
}

export function foldIcsLines(text: string): string {
  return text
    .replace(/\r\n|\r|\n/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map(foldLine)
    .join(CRLF) + CRLF;
}

export function parseIcs(raw: string): ICAL.Component {
  const parsed = ICAL.parse(raw.replace(/^\uFEFF/, ''));
  const component = new ICAL.Component(parsed);
  if (component.name !== 'vcalendar') throw new Error('Not a VCALENDAR object');
  return component;
}

function propertyText(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function timeZoneOf(time: ICAL.Time, fallbackTz: string): string {
  if (time.isDate) return 'UTC';
  const zone = time.zone?.tzid;
  if (zone === 'UTC' || zone === 'Z') return 'UTC';
  if (zone && isValidTimeZone(zone)) return zone;
  return isValidTimeZone(fallbackTz) ? fallbackTz : 'UTC';
}

function icalTimeToMs(time: ICAL.Time, fallbackTz: string): number {
  if (time.isDate) {
    return Date.UTC(time.year, time.month - 1, time.day);
  }
  const zone = time.zone?.tzid;
  if (zone === 'UTC' || zone === 'Z') {
    return Date.UTC(
      time.year,
      time.month - 1,
      time.day,
      time.hour,
      time.minute,
      time.second,
    );
  }
  if (zone && isValidTimeZone(zone)) {
    return zonedWallToUtc(
      {
        year: time.year,
        month: time.month,
        day: time.day,
        hour: time.hour,
        minute: time.minute,
        second: time.second,
      },
      zone,
    );
  }
  if (zone && zone !== 'floating' && ICAL.TimezoneService.has(zone)) {
    try {
      return time.toJSDate().getTime();
    } catch {
      // fall through to the calendar timezone
    }
  }
  return zonedWallToUtc(
    {
      year: time.year,
      month: time.month,
      day: time.day,
      hour: time.hour,
      minute: time.minute,
      second: time.second,
    },
    isValidTimeZone(fallbackTz) ? fallbackTz : 'UTC',
  );
}

function registerCalendarTimezones(calendar: ICAL.Component): void {
  for (const zone of calendar.getAllSubcomponents('vtimezone')) {
    try {
      const tzid = zone.getFirstPropertyValue('tzid');
      if (typeof tzid === 'string' && tzid) ICAL.TimezoneService.register(zone);
    } catch {
      // ignore a malformed VTIMEZONE and fall back to the calendar timezone
    }
  }
}

function dateStringOf(time: ICAL.Time): string {
  return formatDateString(time.year, time.month, time.day);
}

/** Minutes before start for the first DISPLAY/AUDIO alarm, or null. */
export function eventReminderMinutes(raw: string): number | null {
  try {
    const calendar = parseIcs(raw);
    const master =
      calendar
        .getAllSubcomponents('vevent')
        .find((component) => !component.getFirstPropertyValue('recurrence-id')) ??
      calendar.getFirstSubcomponent('vevent');
    if (!master) return null;
    const alarms = master.getAllSubcomponents('valarm');
    if (alarms.length === 0) return null;
    for (const alarm of alarms) {
      const trigger = alarm.getFirstPropertyValue('trigger');
      let seconds: number | null = null;
      if (trigger && typeof (trigger as ICAL.Duration).toSeconds === 'function') {
        seconds = (trigger as ICAL.Duration).toSeconds();
      } else if (typeof trigger === 'string') {
        try {
          seconds = ICAL.Duration.fromString(trigger).toSeconds();
        } catch {
          seconds = null;
        }
      }
      if (seconds !== null) return Math.round(-seconds / 60);
    }
    return null;
  } catch {
    return null;
  }
}

function alarmDuration(minutes: number): string {
  if (minutes % 1440 === 0) return `-P${minutes / 1440}D`;
  if (minutes % 60 === 0) return `-PT${minutes / 60}H`;
  return `-PT${minutes}M`;
}

export function alarmLines(minutes: number | null, title: string): string[] | null {
  if (minutes === null || minutes < 0) return null;
  return [
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `TRIGGER:${alarmDuration(minutes)}`,
    `DESCRIPTION:${icsEscape((title || 'Event') + ' reminder')}`,
    'END:VALARM',
  ];
}

export function wrapVCalendar(blocks: string[]): string {
  return foldIcsLines(
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Demeter//CalDAV Server//EN',
      'CALSCALE:GREGORIAN',
      ...blocks,
      'END:VCALENDAR',
    ].join(CRLF),
  );
}

function componentDurationSeconds(master: ICAL.Component): number {
  const event = new ICAL.Event(master);
  const seconds = event.duration?.toSeconds?.() ?? 0;
  const dtstart = master.getFirstPropertyValue('dtstart') as ICAL.Time | null;
  return seconds > 0 ? seconds : dtstart?.isDate ? 86_400 : 3600;
}

export function extractMeta(raw: string, fallbackTz: string): EventMeta {
  const calendar = parseIcs(raw);
  registerCalendarTimezones(calendar);
  const vevents = calendar.getAllSubcomponents('vevent');
  if (vevents.length === 0) throw new Error('No VEVENT found');
  const master =
    vevents.find((component) => !component.getFirstPropertyValue('recurrence-id')) ?? vevents[0];
  const dtstart = master.getFirstPropertyValue('dtstart') as ICAL.Time | null;
  if (!dtstart) throw new Error('VEVENT has no DTSTART');

  const uid = propertyText(master.getFirstPropertyValue('uid')) || crypto.randomUUID() + '@demeter';
  const summary = propertyText(master.getFirstPropertyValue('summary'));
  const description = propertyText(master.getFirstPropertyValue('description'));
  const location = propertyText(master.getFirstPropertyValue('location'));
  const status = (propertyText(master.getFirstPropertyValue('status')) || 'CONFIRMED').toUpperCase();
  const rawSeq = master.getFirstPropertyValue('sequence');
  const parsedSeq = Number.parseInt(String(rawSeq ?? ''), 10);
  const sequence = Number.isFinite(parsedSeq) ? parsedSeq : 0;
  const rr = master.getFirstPropertyValue('rrule');
  const rrule = rr ? rr.toString() : null;
  const allDay = Boolean(dtstart.isDate);
  const tzid = allDay ? 'UTC' : timeZoneOf(dtstart, fallbackTz);
  const startLocal = allDay
    ? null
    : `${dateStringOf(dtstart)}T${String(dtstart.hour).padStart(2, '0')}:${String(dtstart.minute).padStart(2, '0')}:${String(dtstart.second).padStart(2, '0')}`;
  const startDate = allDay ? dateStringOf(dtstart) : null;
  const startUtc = allDay ? dateStringToUtc(startDate!) : icalTimeToMs(dtstart, tzid);

  let endUtc: number;
  let endDate: string | null = null;
  let endLocal: string | null = null;
  const dtend = master.getFirstPropertyValue('dtend') as ICAL.Time | null;
  if (allDay) {
    if (dtend?.isDate) {
      endDate = dateStringOf(dtend);
    } else {
      const days = Math.max(1, Math.ceil(componentDurationSeconds(master) / 86_400));
      endDate = addDaysToDateString(startDate!, days);
    }
    if (endDate <= startDate!) endDate = addDaysToDateString(startDate!, 1);
    endUtc = dateStringToUtc(endDate);
  } else if (dtend) {
    endUtc = icalTimeToMs(dtend, tzid);
    if (endUtc <= startUtc) endUtc = startUtc + 3_600_000;
    const endWall = utcToWall(endUtc, tzid);
    endLocal = `${formatDateString(endWall.year, endWall.month, endWall.day)}T${String(endWall.hour).padStart(2, '0')}:${String(endWall.minute).padStart(2, '0')}:${String(endWall.second).padStart(2, '0')}`;
  } else {
    endUtc = startUtc + componentDurationSeconds(master) * 1000;
    const endWall = utcToWall(endUtc, tzid);
    endLocal = `${formatDateString(endWall.year, endWall.month, endWall.day)}T${String(endWall.hour).padStart(2, '0')}:${String(endWall.minute).padStart(2, '0')}:${String(endWall.second).padStart(2, '0')}`;
  }

  const lastModifiedProperty = master.getFirstPropertyValue('last-modified') as ICAL.Time | null;
  const lastModified = lastModifiedProperty
    ? icalTimeToMs(lastModifiedProperty, 'UTC')
    : Date.now();

  return {
    uid,
    summary,
    description,
    location,
    startUtc,
    endUtc,
    startDate,
    endDate,
    startLocal,
    endLocal,
    allDay,
    tzid,
    recurring: Boolean(rrule) || vevents.length > 1,
    rrule,
    status,
    sequence,
    componentCount: vevents.length,
    reminderMinutes: eventReminderMinutes(raw),
    lastModified,
  };
}

function occurrenceFromTime(
  startTime: ICAL.Time,
  durationSeconds: number,
  tzid: string,
  isOverride: boolean,
): Occurrence {
  if (startTime.isDate) {
    const startDate = dateStringOf(startTime);
    const days = Math.max(1, Math.ceil(durationSeconds / 86_400));
    const endDate = addDaysToDateString(startDate, days);
    return {
      startMs: dateStringToUtc(startDate),
      endMs: dateStringToUtc(endDate),
      allDay: true,
      startDate,
      endDate,
      isOverride,
    };
  }
  const startMs = icalTimeToMs(startTime, tzid);
  return {
    startMs,
    endMs: startMs + Math.max(1, durationSeconds) * 1000,
    allDay: false,
    startDate: null,
    endDate: null,
    isOverride,
  };
}

function overrideKey(time: ICAL.Time, fallbackTz: string): number {
  return icalTimeToMs(time, fallbackTz);
}

export function expandOccurrences(
  raw: string,
  rangeStartMs: number,
  rangeEndMs: number,
  fallbackTz: string,
  options: { includeCancelled?: boolean } = {},
): Occurrence[] {
  let calendar: ICAL.Component;
  try {
    calendar = parseIcs(raw);
  } catch {
    return [];
  }
  registerCalendarTimezones(calendar);
  const vevents = calendar.getAllSubcomponents('vevent');
  if (vevents.length === 0) return [];

  const masters: ICAL.Component[] = [];
  const overrideEntries: { component: ICAL.Component; recurrenceId: ICAL.Time }[] = [];
  for (const component of vevents) {
    const recurrenceId = component.getFirstPropertyValue('recurrence-id') as ICAL.Time | null;
    if (recurrenceId) overrideEntries.push({ component, recurrenceId });
    else masters.push(component);
  }

  // Floating RECURRENCE-ID values must resolve in the master event's TZID,
  // not the calendar fallback, so override keys match master occurrence keys.
  let masterTzid = fallbackTz;
  if (masters.length > 0) {
    const firstDtstart = masters[0].getFirstPropertyValue('dtstart') as ICAL.Time | null;
    if (firstDtstart) masterTzid = timeZoneOf(firstDtstart, fallbackTz);
  }

  const overrides = new Map<number, ICAL.Component>();
  for (const { component, recurrenceId } of overrideEntries) {
    overrides.set(overrideKey(recurrenceId, masterTzid), component);
  }

  const occurrences: Occurrence[] = [];
  const maxOccurrences = 10_000;

  for (const master of masters) {
    const dtstart = master.getFirstPropertyValue('dtstart') as ICAL.Time | null;
    if (!dtstart) continue;
    const status = propertyText(master.getFirstPropertyValue('status')).toUpperCase();
    if (status === 'CANCELLED' && !options.includeCancelled) continue;
    const tzid = timeZoneOf(dtstart, fallbackTz);
    const duration = componentDurationSeconds(master);
    const event = new ICAL.Event(master);
    let count = 0;
    try {
      const iterator = event.iterator();
      let next: ICAL.Time | null;
      while ((next = iterator.next())) {
        if (++count > maxOccurrences) break;
        const startMs = next.isDate ? dateStringToUtc(dateStringOf(next)) : icalTimeToMs(next, tzid);
        if (startMs >= rangeEndMs) break;
        if (overrides.has(startMs)) continue;
        const occurrence = occurrenceFromTime(next, duration, tzid, false);
        if (occurrence.endMs > rangeStartMs) occurrences.push(occurrence);
      }
    } catch {
      if (count === 0) {
        const occurrence = occurrenceFromTime(dtstart, duration, tzid, false);
        if (occurrence.endMs > rangeStartMs && occurrence.startMs < rangeEndMs) {
          occurrences.push(occurrence);
        }
      }
    }
  }

  for (const [key, component] of overrides) {
    const status = propertyText(component.getFirstPropertyValue('status')).toUpperCase();
    if (status === 'CANCELLED' && !options.includeCancelled) continue;
    const dtstart = component.getFirstPropertyValue('dtstart') as ICAL.Time | null;
    if (!dtstart) continue;
    const tzid = timeZoneOf(dtstart, fallbackTz);
    const occurrence = occurrenceFromTime(
      dtstart,
      componentDurationSeconds(component),
      tzid,
      true,
    );
    if (occurrence.endMs > rangeStartMs && occurrence.startMs < rangeEndMs) {
      occurrences.push(occurrence);
    }
    void key;
  }

  occurrences.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return occurrences;
}

export function eventOverlaps(
  raw: string,
  rangeStartMs: number,
  rangeEndMs: number,
  fallbackTz: string,
): boolean {
  return expandOccurrences(raw, rangeStartMs, rangeEndMs, fallbackTz).length > 0;
}

const EXPAND_DROPPED_PROPERTIES = new Set([
  'DTSTART',
  'DTEND',
  'DURATION',
  'RRULE',
  'RDATE',
  'EXDATE',
  'EXRULE',
  'RECURRENCE-ID',
]);

function unfoldLines(raw: string): string[] {
  return raw
    .replace(/\r\n|\r|\n/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .reduce<string[]>((lines, line) => {
      if (/^[ \t]/.test(line) && lines.length > 0) {
        lines[lines.length - 1] += line.slice(1);
      } else {
        lines.push(line);
      }
      return lines;
    }, []);
}

function propertyNameOf(line: string): string {
  const separator = line.indexOf(';');
  const colon = line.indexOf(':');
  let end = line.length;
  if (separator >= 0 && separator < end) end = separator;
  if (colon >= 0 && colon < end) end = colon;
  return line.slice(0, end).toUpperCase();
}

function compactDate(value: string): string {
  return value.replace(/-/g, '');
}

function utcStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Recurring-series expansion for CALDAV:expand (RFC 4791 section 9.6.5).
 * Returns one VCALENDAR holding every occurrence inside the requested window,
 * with the recurrence properties stripped, or null when nothing falls in range.
 */
export function expandResourceIcs(
  raw: string,
  rangeStartMs: number,
  rangeEndMs: number,
  fallbackTz: string,
): string | null {
  const occurrences = expandOccurrences(raw, rangeStartMs, rangeEndMs, fallbackTz);
  if (occurrences.length === 0) return null;

  const lines = unfoldLines(raw);
  const veventBlocks: { start: number; end: number; hasRecurrenceId: boolean }[] = [];
  let depth = 0;
  let start = -1;
  let hasRecurrenceId = false;
  for (let index = 0; index < lines.length; index += 1) {
    const upper = lines[index].toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      if (depth === 0) {
        start = index;
        hasRecurrenceId = false;
      }
      depth += 1;
    } else if (upper === 'END:VEVENT') {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        veventBlocks.push({ start, end: index, hasRecurrenceId });
        start = -1;
      }
    } else if (depth === 1 && propertyNameOf(lines[index]) === 'RECURRENCE-ID') {
      hasRecurrenceId = true;
    }
  }
  if (veventBlocks.length === 0) return null;
  // The master VEVENT has no RECURRENCE-ID; overrides may appear before it.
  const master = veventBlocks.find((block) => !block.hasRecurrenceId) ?? veventBlocks[0];

  // Overrides (RECURRENCE-ID components) are emitted with the master's properties:
  // the dates are right, a per-instance title change is not carried over yet.
  const kept = lines.slice(master.start + 1, master.end).filter((line) => {
    const name = propertyNameOf(line);
    return name !== '' && !EXPAND_DROPPED_PROPERTIES.has(name);
  });

  const blocks: string[] = [];
  for (const occurrence of occurrences) {
    const dates =
      occurrence.allDay && occurrence.startDate && occurrence.endDate
        ? [
            `DTSTART;VALUE=DATE:${compactDate(occurrence.startDate)}`,
            `DTEND;VALUE=DATE:${compactDate(occurrence.endDate)}`,
          ]
        : [`DTSTART:${utcStamp(occurrence.startMs)}`, `DTEND:${utcStamp(occurrence.endMs)}`];
    blocks.push(['BEGIN:VEVENT', ...kept, ...dates, 'END:VEVENT'].join('\n'));
  }

  return foldIcsLines(
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Demeter//CalDAV Server//EN',
      'CALSCALE:GREGORIAN',
      ...blocks,
      'END:VCALENDAR',
    ].join('\n'),
  );
}

export function repeatFromRrule(rrule: string | null): string {
  if (!rrule) return 'none';
  const parts = new Map<string, string>();
  for (const piece of rrule.split(';')) {
    const index = piece.indexOf('=');
    if (index > 0) parts.set(piece.slice(0, index).toUpperCase(), piece.slice(index + 1).toUpperCase());
  }
  const freq = parts.get('FREQ');
  if (!freq) return 'custom';
  const simple =
    (!parts.get('INTERVAL') || parts.get('INTERVAL') === '1') &&
    !parts.get('BYDAY') &&
    !parts.get('BYMONTHDAY') &&
    !parts.get('BYMONTH') &&
    !parts.get('COUNT') &&
    !parts.get('UNTIL');
  if (!simple) return 'custom';
  const map: Record<string, string> = {
    DAILY: 'daily',
    WEEKLY: 'weekly',
    MONTHLY: 'monthly',
    YEARLY: 'yearly',
  };
  return map[freq] ?? 'custom';
}

export function rruleForRepeat(repeat: string): string | null {
  switch (repeat) {
    case 'daily':
      return 'FREQ=DAILY';
    case 'weekly':
      return 'FREQ=WEEKLY';
    case 'monthly':
      return 'FREQ=MONTHLY';
    case 'yearly':
      return 'FREQ=YEARLY';
    default:
      return null;
  }
}

export interface BuildEventInput {
  uid: string;
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  startLocal: string | null;
  endLocal: string | null;
  tzid: string;
  rrule: string | null;
  sequence: number;
  createdAt: number;
  lastModified: number;
  extraLines?: string[];
}

export function buildEventIcs(input: BuildEventInput): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Demeter//CalDAV Server//EN',
    'CALSCALE:GREGORIAN',
  ];
  const tzBlock = input.allDay ? null : vtimezoneComponent(input.tzid);
  if (tzBlock) lines.push(tzBlock.replace(/\r\n|\r|\n/g, CRLF).replace(/\r?\n?$/, ''));
  lines.push(
    'BEGIN:VEVENT',
    `UID:${icsEscape(input.uid)}`,
    `DTSTAMP:${formatUtcIcsDate(Date.now())}`,
    `CREATED:${formatUtcIcsDate(input.createdAt)}`,
    `LAST-MODIFIED:${formatUtcIcsDate(input.lastModified)}`,
    `SEQUENCE:${input.sequence}`,
    `SUMMARY:${icsEscape(input.title)}`,
  );
  if (input.allDay) {
    lines.push(
      `DTSTART;VALUE=DATE:${formatCompactDate(input.startDate!)}`,
      `DTEND;VALUE=DATE:${formatCompactDate(input.endDate!)}`,
    );
  } else if (!input.tzid || input.tzid === 'UTC' || input.tzid === 'Etc/UTC') {
    lines.push(
      `DTSTART:${formatCompactWall(input.startLocal!)}Z`,
      `DTEND:${formatCompactWall(input.endLocal!)}Z`,
    );
  } else {
    const tzid = `;TZID=${input.tzid}`;
    lines.push(
      `DTSTART${tzid}:${formatCompactWall(input.startLocal!)}`,
      `DTEND${tzid}:${formatCompactWall(input.endLocal!)}`,
    );
  }
  if (input.rrule) lines.push(`RRULE:${input.rrule}`);
  if (input.location) lines.push(`LOCATION:${icsEscape(input.location)}`);
  if (input.description) lines.push(`DESCRIPTION:${icsEscape(input.description)}`);
  lines.push('STATUS:CONFIRMED', 'TRANSP:OPAQUE');
  if (input.extraLines?.length) lines.push(...input.extraLines);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return foldIcsLines(lines.join(CRLF));
}

export function buildImportedResource(
  vevents: ICAL.Component[],
  sourceCalendar: ICAL.Component,
): string {
  const tzBlocks: string[] = [];
  const seen = new Set<string>();
  for (const zone of sourceCalendar.getAllSubcomponents('vtimezone')) {
    const text = zone.toString();
    const match = /^TZID:(.+)$/im.exec(text);
    if (match && !seen.has(match[1].trim())) {
      seen.add(match[1].trim());
      tzBlocks.push(text);
    }
  }
  const usedZones = new Set<string>();
  const visit = (component: ICAL.Component): void => {
    for (const property of component.getAllProperties()) {
      const tzid = property.getParameter('tzid');
      if (typeof tzid === 'string' && tzid) usedZones.add(tzid);
    }
    for (const child of component.getAllSubcomponents()) visit(child);
  };
  for (const event of vevents) visit(event);
  for (const tzid of usedZones) {
    if (seen.has(tzid)) continue;
    const block = vtimezoneComponent(tzid);
    if (block) {
      seen.add(tzid);
      tzBlocks.push(block);
    }
  }
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Demeter//CalDAV Server//EN',
    'CALSCALE:GREGORIAN',
    ...tzBlocks,
    ...vevents.map((event) => event.toString()),
    'END:VCALENDAR',
  ];
  return foldIcsLines(lines.join(CRLF));
}


const MANAGED_EVENT_PROPERTIES = new Set([
  'uid',
  'dtstamp',
  'created',
  'last-modified',
  'sequence',
  'summary',
  'dtstart',
  'dtend',
  'duration',
  'rrule',
  'exdate',
  'rdate',
  'recurrence-id',
  'location',
  'description',
  'status',
  'transp',
]);

/**
 * Keep alarms, attendees, categories and other client properties when the web
 * UI regenerates an event. Recurrence exception dates only survive when the
 * recurrence rule itself is unchanged.
 */
export function preservedEventParts(raw: string, keepRecurrenceExtras: boolean): string[] {
  try {
    const calendar = parseIcs(raw);
    const master =
      calendar
        .getAllSubcomponents('vevent')
        .find((component) => !component.getFirstPropertyValue('recurrence-id')) ??
      calendar.getFirstSubcomponent('vevent');
    if (!master) return [];
    const parts: string[] = [];
    for (const property of master.getAllProperties()) {
      const name = property.name.toLowerCase();
      if (MANAGED_EVENT_PROPERTIES.has(name)) {
        if ((name === 'exdate' || name === 'rdate') && keepRecurrenceExtras) {
          parts.push(property.toICALString());
        }
        continue;
      }
      parts.push(property.toICALString());
    }
    for (const component of master.getAllSubcomponents()) {
      parts.push(component.toString());
    }
    return parts;
  } catch {
    return [];
  }
}

export function resourceNameForUid(uid: string): string {
  const slug = uid
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64) || 'event';
  const suffix = createHash('sha1').update(uid).digest('hex').slice(0, 10);
  return `${slug}-${suffix}.ics`;
}

export function getEventUid(raw: string): string | null {
  try {
    const calendar = parseIcs(raw);
    const event = calendar.getFirstSubcomponent('vevent');
    if (!event) return null;
    const uid = event.getFirstPropertyValue('uid');
    return uid ? String(uid) : null;
  } catch {
    return null;
  }
}


/** Merge stored calendar object resources into one VCALENDAR for export. */
export function mergeEventsToIcs(events: { raw: string; deleted?: number }[]): string {
  const tzBlocks: string[] = [];
  const seen = new Set<string>();
  const components: string[] = [];
  for (const event of events) {
    if (event.deleted) continue;
    let calendar: ICAL.Component;
    try {
      calendar = parseIcs(event.raw);
    } catch {
      continue;
    }
    for (const zone of calendar.getAllSubcomponents('vtimezone')) {
      const text = zone.toString();
      const match = /^TZID:(.+)$/im.exec(text);
      if (match && !seen.has(match[1].trim())) {
        seen.add(match[1].trim());
        tzBlocks.push(text);
      }
    }
    for (const component of calendar.getAllSubcomponents('vevent')) {
      components.push(component.toString());
    }
  }
  return wrapVCalendar([...tzBlocks, ...components]);
}

/** Build a VFREEBUSY reply for a calendar over a UTC time range. */
export function buildFreeBusy(
  events: {
    raw: string;
    all_day: number;
    dtstart_utc: number;
    dtend_utc: number;
    recurring: number;
    status: string;
  }[],
  fallbackTz: string,
  startMs: number,
  endMs: number,
  uidSeed: string,
): string {
  interface BusyPeriod {
    start: number;
    end: number;
    allDay: boolean;
  }
  const periods: BusyPeriod[] = [];
  for (const event of events) {
    if (event.status === 'CANCELLED') continue;
    if (/^TRANSP:TRANSPARENT/im.test(event.raw)) continue;
    if (event.recurring) {
      for (const occurrence of expandOccurrences(event.raw, startMs, endMs, fallbackTz)) {
        periods.push({
          start: occurrence.startMs,
          end: occurrence.endMs,
          allDay: occurrence.allDay,
        });
      }
      continue;
    }
    if (event.dtend_utc > startMs && event.dtstart_utc < endMs) {
      periods.push({
        start: event.dtstart_utc,
        end: event.dtend_utc,
        allDay: Boolean(event.all_day),
      });
    }
  }
  periods.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: BusyPeriod[] = [];
  for (const period of periods) {
    const last = merged[merged.length - 1];
    if (last && !last.allDay && !period.allDay && period.start <= last.end) {
      last.end = Math.max(last.end, period.end);
    } else {
      merged.push({ ...period });
    }
  }
  const lines: string[] = [];
  for (const period of merged) {
    if (period.allDay) {
      const value = `${formatUtcIcsDate(period.start).slice(0, 8)}/${formatUtcIcsDate(period.end).slice(0, 8)}`;
      lines.push(`FREEBUSY;FBTYPE=BUSY-UNAVAILABLE:${value}`);
    } else {
      lines.push(`FREEBUSY:${formatUtcIcsDate(period.start)}/${formatUtcIcsDate(period.end)}`);
    }
  }
  return wrapVCalendar([
    'BEGIN:VFREEBUSY',
    `UID:${uidSeed}@demeter-freebusy`,
    `DTSTAMP:${formatUtcIcsDate(Date.now())}`,
    `DTSTART:${formatUtcIcsDate(startMs)}`,
    `DTEND:${formatUtcIcsDate(endMs)}`,
    ...lines,
    'END:VFREEBUSY',
  ]);
}
