import { randomUUID } from 'node:crypto';
import { Router, json, type Request, type Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import {
  authenticateApiToken,
  bearerToken,
  type AuthenticatedApiToken,
  type PublicUser,
} from './auth.ts';
import type { AppConfig } from './config.ts';
import type { Database } from './db.ts';
import {
  deleteEventRecord,
  getCalendarById,
  getEventByIdForUser,
  getEventByResource,
  listActiveEvents,
  listEventsInRange,
  listCalendars,
  moveEventToCalendar,
  saveEvent,
  searchEvents,
  updateEventRecord,
  withTransaction,
  type ApiTokenScope,
  type CalendarRow,
  type EventRow,
} from './store.ts';
import {
  alarmLines,
  buildEventIcs,
  expandOccurrences,
  extractMeta,
  preservedEventParts,
  repeatFromRrule,
  rruleForRepeat,
} from './ics.ts';
import { isValidTimeZone, utcToWall, type WallParts } from './time.ts';

const MAX_RANGE_MS = 400 * 86_400_000;
const MAX_REMINDER_MINUTES = 40_320;
const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'] as const;

interface ToolResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

function jsonRpcError(code: number, message: string, status: number, res: Response): void {
  res.status(status).json({ jsonrpc: '2.0', error: { code, message }, id: null });
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function wallText(parts: WallParts): string {
  const pad = (value: number, size = 2): string => String(value).padStart(size, '0');
  return `${pad(parts.year, 4)}-${pad(parts.month)}-${pad(parts.day)}T${pad(parts.hour)}:${pad(parts.minute)}:${pad(parts.second)}`;
}

function isDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

interface RangeResult {
  startMs: number;
  endMs: number;
}

function parseRange(start: string, end: string): RangeResult | { error: string } {
  const startMs = Date.parse(start);
  const endMs = Date.parse(end);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { error: 'start and end must be ISO-8601 date-time strings' };
  }
  if (endMs <= startMs) return { error: 'end must be after start' };
  if (endMs - startMs > MAX_RANGE_MS) {
    return { error: 'Requested range is too large (maximum is 400 days)' };
  }
  return { startMs, endMs };
}

interface Timing {
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  startLocal: string | null;
  endLocal: string | null;
  startUtc: number;
  endUtc: number;
  tzid: string;
}

function eventTiming(
  input: { allDay: boolean; start: string; end: string; tzid: string },
  calendar: CalendarRow,
): Timing | { error: string } {
  if (input.allDay) {
    if (!isDateOnly(input.start) || !isDateOnly(input.end)) {
      return { error: 'All-day events need valid YYYY-MM-DD start and end dates' };
    }
    if (input.end <= input.start) return { error: 'end must be after start' };
    return {
      allDay: true,
      startDate: input.start,
      endDate: input.end,
      startLocal: null,
      endLocal: null,
      startUtc: Date.parse(`${input.start}T00:00:00Z`),
      endUtc: Date.parse(`${input.end}T00:00:00Z`),
      tzid: 'UTC',
    };
  }
  const startUtc = Date.parse(input.start);
  const endUtc = Date.parse(input.end);
  if (!Number.isFinite(startUtc) || !Number.isFinite(endUtc)) {
    return { error: 'Timed events need ISO-8601 start and end values' };
  }
  if (endUtc <= startUtc) return { error: 'end must be after start' };
  const tzid = isValidTimeZone(input.tzid)
    ? input.tzid
    : isValidTimeZone(calendar.timezone)
      ? calendar.timezone
      : 'UTC';
  return {
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: wallText(utcToWall(startUtc, tzid)),
    endLocal: wallText(utcToWall(endUtc, tzid)),
    startUtc,
    endUtc,
    tzid,
  };
}

function isEditable(event: EventRow, calendar: CalendarRow): boolean {
  return (
    calendar.type === 'local' &&
    Number(event.component_count) <= 1 &&
    event.status !== 'CANCELLED'
  );
}

interface OccurrenceLike {
  startMs: number;
  endMs: number;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
}

function masterOccurrence(event: EventRow): OccurrenceLike {
  return {
    startMs: event.dtstart_utc,
    endMs: event.dtend_utc,
    allDay: Boolean(event.all_day),
    startDate: event.start_date,
    endDate: event.end_date,
  };
}

function eventDto(event: EventRow, calendar: CalendarRow, occurrence: OccurrenceLike) {
  return {
    id: event.id,
    calendarId: event.calendar_id,
    calendarName: calendar.name,
    uid: event.uid,
    title: event.summary || 'Untitled event',
    description: event.description,
    location: event.location,
    start: occurrence.allDay
      ? (occurrence.startDate ?? isoDate(occurrence.startMs))
      : iso(occurrence.startMs),
    end: occurrence.allDay
      ? (occurrence.endDate ?? isoDate(occurrence.endMs))
      : iso(occurrence.endMs),
    allDay: occurrence.allDay,
    recurring: Boolean(event.recurring),
    repeat: repeatFromRrule(event.rrule),
    reminder: event.reminder_minutes,
    tzid: event.tzid,
    editable: isEditable(event, calendar),
  };
}

function eventDetails(event: EventRow, calendar: CalendarRow) {
  return {
    ...eventDto(event, calendar, masterOccurrence(event)),
    status: event.status,
    sequence: event.sequence,
    componentCount: event.component_count,
    createdAt: iso(event.created_at),
    updatedAt: iso(event.updated_at),
    resource: event.resource,
    etag: event.etag,
    calendarTimezone: calendar.timezone,
    rawIcs: event.raw,
  };
}

interface LocatedOccurrence extends OccurrenceLike {
  event: EventRow;
  calendar: CalendarRow;
}

function gatherOccurrences(
  db: Database,
  calendars: CalendarRow[],
  startMs: number,
  endMs: number,
): LocatedOccurrence[] {
  const rows: LocatedOccurrence[] = [];
  for (const calendar of calendars) {
    for (const event of listEventsInRange(db, calendar.id, startMs, endMs)) {
      if (event.status === 'CANCELLED') continue;
      if (!event.recurring) {
        rows.push({ event, calendar, ...masterOccurrence(event) });
        continue;
      }
      for (const occurrence of expandOccurrences(event.raw, startMs, endMs, calendar.timezone)) {
        rows.push({
          event,
          calendar,
          startMs: occurrence.startMs,
          endMs: occurrence.endMs,
          allDay: occurrence.allDay,
          startDate: occurrence.startDate,
          endDate: occurrence.endDate,
        });
      }
    }
  }
  rows.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  return rows;
}

function accessibleCalendars(
  db: Database,
  userId: number,
  allowedCalendarIds: string[] | null,
): CalendarRow[] {
  const all = listCalendars(db, userId);
  if (allowedCalendarIds === null) return all;
  const allowed = new Set(allowedCalendarIds);
  return all.filter((calendar) => allowed.has(calendar.id));
}

function isCalendarAllowed(calendarId: string, allowedCalendarIds: string[] | null): boolean {
  return allowedCalendarIds === null || allowedCalendarIds.includes(calendarId);
}

function selectCalendars(
  db: Database,
  userId: number,
  calendarIds: string[] | undefined,
  allowedCalendarIds: string[] | null,
): CalendarRow[] | { error: string } {
  const all = accessibleCalendars(db, userId, allowedCalendarIds);
  if (!calendarIds || calendarIds.length === 0) return all;
  const unique = [...new Set(calendarIds)];
  const selected = all.filter((calendar) => unique.includes(calendar.id));
  if (selected.length !== unique.length) {
    return { error: 'One or more calendars are not available' };
  }
  return selected;
}

function mergeBusy(
  intervals: Array<{ start: number; end: number }>,
  startMs: number,
  endMs: number,
): Array<{ start: number; end: number }> {
  const clamped = intervals
    .map((interval) => ({
      start: Math.max(interval.start, startMs),
      end: Math.min(interval.end, endMs),
    }))
    .filter((interval) => interval.end > interval.start)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Array<{ start: number; end: number }> = [];
  for (const interval of clamped) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end) {
      last.end = Math.max(last.end, interval.end);
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

function freeGaps(
  busy: Array<{ start: number; end: number }>,
  startMs: number,
  endMs: number,
): Array<{ start: number; end: number }> {
  const gaps: Array<{ start: number; end: number }> = [];
  let cursor = startMs;
  for (const interval of busy) {
    if (interval.start > cursor) gaps.push({ start: cursor, end: interval.start });
    cursor = Math.max(cursor, interval.end);
  }
  if (cursor < endMs) gaps.push({ start: cursor, end: endMs });
  return gaps;
}

function registerTools(
  server: McpServer,
  db: Database,
  user: PublicUser,
  scope: ApiTokenScope,
  allowedCalendarIds: string[] | null,
): void {
  const readOnly = (): ToolResult | null =>
    scope === 'read_write'
      ? null
      : fail(
          'This API token is read-only. Create a token with the read_write scope to modify calendars.',
        );

  server.registerTool(
    'list_calendars',
    {
      description:
        "List the calendars accessible to this API token. Use the calendar `id` values as `calendarId` arguments to the other tools. `writable` is false for read-only subscription feeds.",
      annotations: { readOnlyHint: true },
      inputSchema: {},
    },
    async () => {
      const calendars = accessibleCalendars(db, user.id, allowedCalendarIds).map((calendar) => ({
        id: calendar.id,
        slug: calendar.slug,
        name: calendar.name,
        description: calendar.description,
        color: calendar.color,
        timezone: calendar.timezone,
        type: calendar.type,
        writable: calendar.type === 'local',
      }));
      return ok({ calendars });
    },
  );

  server.registerTool(
    'list_events',
    {
      description:
        'List events between two instants, expanding recurring events into individual occurrences. `start` and `end` are ISO-8601 date-times; the range may cover at most 400 days. Cancelled events are skipped. All-day events report their start and end as YYYY-MM-DD dates, timed events as ISO-8601 instants.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        start: z.string().describe('Range start as an ISO-8601 date-time, e.g. 2025-03-01T00:00:00Z'),
        end: z.string().describe('Range end as an ISO-8601 date-time, e.g. 2025-03-31T00:00:00Z'),
        calendarIds: z
          .array(z.string())
          .optional()
          .describe('Only include these calendar ids. Defaults to every calendar.'),
      },
    },
    async ({ start, end, calendarIds }) => {
      const range = parseRange(start, end);
      if ('error' in range) return fail(range.error);
      const selected = selectCalendars(db, user.id, calendarIds, allowedCalendarIds);
      if ('error' in selected) return fail(selected.error);
      const occurrences = gatherOccurrences(db, selected, range.startMs, range.endMs);
      return ok({
        start: iso(range.startMs),
        end: iso(range.endMs),
        count: occurrences.length,
        events: occurrences.map((occurrence) =>
          eventDto(occurrence.event, occurrence.calendar, occurrence),
        ),
      });
    },
  );

  server.registerTool(
    'get_event',
    {
      description:
        'Fetch a single event by its id, including the raw iCalendar resource. Returns an error when the event does not exist, belongs to someone else, or has been deleted.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        eventId: z.string().min(1).describe('The event id returned by list_events or search_events'),
      },
    },
    async ({ eventId }) => {
      const found = getEventByIdForUser(db, eventId, user.id);
      if (!found || found.event.deleted || !isCalendarAllowed(found.calendar.id, allowedCalendarIds)) {
        return fail('Event not found');
      }
      return ok({ event: eventDetails(found.event, found.calendar) });
    },
  );

  server.registerTool(
    'search_events',
    {
      description:
        'Search events by text across title, description and location. Recurring matches report their next occurrence. `limit` defaults to 20 and is capped at 50.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        query: z.string().min(1).describe('Text to look for in the title, description or location'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe('Maximum number of results (1-50, default 20)'),
      },
    },
    async ({ query, limit }) => {
      const trimmed = query.trim();
      if (!trimmed) return fail('query must not be empty');
      const now = Date.now();
      const results = searchEvents(db, user.id, trimmed, limit, allowedCalendarIds).map((row) => {
        const { calendar, ...event } = row;
        let occurrence: OccurrenceLike = masterOccurrence(event);
        if (event.recurring) {
          const next = expandOccurrences(
            event.raw,
            now - 7 * 86_400_000,
            now + 2 * 365 * 86_400_000,
            calendar.timezone,
          ).find((entry) => entry.endMs > now);
          if (next) occurrence = next;
        }
        return eventDto(event, calendar, occurrence);
      });
      return ok({ query: trimmed, count: results.length, results });
    },
  );

  server.registerTool(
    'get_free_busy',
    {
      description:
        'Compute busy and free intervals between two instants across the given calendars. Recurring events are expanded, cancelled events are skipped, and overlapping intervals are merged. Every boundary is returned as an ISO-8601 instant.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        start: z.string().describe('Range start as an ISO-8601 date-time'),
        end: z.string().describe('Range end as an ISO-8601 date-time'),
        calendarIds: z
          .array(z.string())
          .optional()
          .describe('Only consider these calendar ids. Defaults to every calendar.'),
      },
    },
    async ({ start, end, calendarIds }) => {
      const range = parseRange(start, end);
      if ('error' in range) return fail(range.error);
      const selected = selectCalendars(db, user.id, calendarIds, allowedCalendarIds);
      if ('error' in selected) return fail(selected.error);
      const busy = mergeBusy(
        gatherOccurrences(db, selected, range.startMs, range.endMs).map((occurrence) => ({
          start: occurrence.startMs,
          end: occurrence.endMs,
        })),
        range.startMs,
        range.endMs,
      );
      const free = freeGaps(busy, range.startMs, range.endMs);
      return ok({
        start: iso(range.startMs),
        end: iso(range.endMs),
        busy: busy.map((interval) => ({ start: iso(interval.start), end: iso(interval.end) })),
        free: free.map((interval) => ({ start: iso(interval.start), end: iso(interval.end) })),
      });
    },
  );

  server.registerTool(
    'create_event',
    {
      description:
        'Create a new event in one of the user\'s own calendars. Requires a read_write token and a local calendar; subscription calendars are read-only. All-day events take YYYY-MM-DD dates, timed events take ISO-8601 date-times. `reminder` is minutes before the start (0-40320, null for no alarm).',
      inputSchema: {
        calendarId: z.string().min(1).describe('Target calendar id from list_calendars'),
        title: z.string().min(1).max(500).describe('Event title'),
        start: z.string().describe('ISO-8601 start, or YYYY-MM-DD when allDay is true'),
        end: z.string().describe('ISO-8601 end, or YYYY-MM-DD when allDay is true'),
        allDay: z.boolean().default(false).describe('Create an all-day event (default false)'),
        description: z.string().max(20_000).optional().describe('Event description'),
        location: z.string().max(500).optional().describe('Event location'),
        tzid: z.string().max(64).optional().describe('IANA time zone, defaults to the calendar timezone'),
        repeat: z
          .enum(REPEATS)
          .default('none')
          .describe('Recurrence rule: none, daily, weekly, monthly or yearly'),
        reminder: z
          .number()
          .int()
          .min(0)
          .max(MAX_REMINDER_MINUTES)
          .nullable()
          .optional()
          .describe('Reminder in minutes before the start (0-40320), null to disable'),
      },
    },
    async (input) => {
      const denied = readOnly();
      if (denied) return denied;
      const calendar = getCalendarById(db, input.calendarId);
      if (
        !calendar ||
        calendar.user_id !== user.id ||
        !isCalendarAllowed(calendar.id, allowedCalendarIds)
      ) {
        return fail('Calendar not found');
      }
      if (calendar.type !== 'local') return fail('Subscription calendars are read-only');
      const timing = eventTiming(
        {
          allDay: input.allDay,
          start: input.start,
          end: input.end,
          tzid: input.tzid ?? '',
        },
        calendar,
      );
      if ('error' in timing) return fail(timing.error);
      const now = Date.now();
      const title = input.title.trim() || 'Untitled event';
      const alarm = alarmLines(input.reminder ?? null, title);
      const raw = buildEventIcs({
        uid: `${randomUUID()}@demeter`,
        title,
        description: input.description ?? '',
        location: input.location ?? '',
        allDay: timing.allDay,
        startDate: timing.startDate,
        endDate: timing.endDate,
        startLocal: timing.startLocal,
        endLocal: timing.endLocal,
        tzid: timing.tzid,
        rrule: rruleForRepeat(input.repeat),
        sequence: 0,
        createdAt: now,
        lastModified: now,
        extraLines: alarm ?? undefined,
      });
      const meta = extractMeta(raw, timing.tzid);
      meta.startUtc = timing.startUtc;
      meta.endUtc = timing.endUtc;
      const resource = `${randomUUID()}.ics`;
      const { event } = saveEvent(db, calendar.id, resource, raw, meta);
      return ok({ event: eventDetails(event, calendar) });
    },
  );

  server.registerTool(
    'update_event',
    {
      description:
        'Update an existing event. Every field is optional: omitted fields keep their stored value. Requires a read_write token. Pass `calendarId` to move the event to another local calendar. Subscription calendars and events with custom recurrence overrides cannot be edited.',
      inputSchema: {
        eventId: z.string().min(1).describe('The event id to update'),
        title: z.string().min(1).max(500).optional().describe('New title'),
        start: z.string().optional().describe('New ISO-8601 start, or YYYY-MM-DD when allDay'),
        end: z.string().optional().describe('New ISO-8601 end, or YYYY-MM-DD when allDay'),
        allDay: z.boolean().optional().describe('Switch between all-day and timed'),
        description: z.string().max(20_000).optional().describe('New description'),
        location: z.string().max(500).optional().describe('New location'),
        tzid: z.string().max(64).optional().describe('New IANA time zone'),
        repeat: z
          .enum(REPEATS)
          .optional()
          .describe('New recurrence rule: none, daily, weekly, monthly or yearly'),
        reminder: z
          .number()
          .int()
          .min(0)
          .max(MAX_REMINDER_MINUTES)
          .nullable()
          .optional()
          .describe('Reminder in minutes before the start, null to remove it'),
        calendarId: z.string().optional().describe('Move the event to this local calendar id'),
      },
    },
    async (input) => {
      const denied = readOnly();
      if (denied) return denied;
      const found = getEventByIdForUser(db, input.eventId, user.id);
      if (!found || found.event.deleted || !isCalendarAllowed(found.calendar.id, allowedCalendarIds)) {
        return fail('Event not found');
      }
      const { event, calendar } = found;
      if (calendar.type !== 'local') return fail('Subscription calendars are read-only');
      if (event.component_count > 1) {
        return fail('This event has custom recurrence overrides and is read-only here');
      }
      const allDay = input.allDay ?? Boolean(event.all_day);
      const start =
        input.start ??
        (event.all_day ? (event.start_date ?? isoDate(event.dtstart_utc)) : iso(event.dtstart_utc));
      const end =
        input.end ??
        (event.all_day ? (event.end_date ?? isoDate(event.dtend_utc)) : iso(event.dtend_utc));
      const timing = eventTiming(
        {
          allDay,
          start,
          end,
          tzid: input.tzid ?? event.tzid ?? calendar.timezone,
        },
        calendar,
      );
      if ('error' in timing) return fail(timing.error);
      const title = input.title ?? event.summary ?? 'Untitled event';
      let rrule: string | null;
      if (input.repeat === undefined) rrule = event.rrule;
      else if (input.repeat === 'none') rrule = null;
      else rrule = rruleForRepeat(input.repeat);
      let extraLines = preservedEventParts(event.raw, rrule === event.rrule);
      if (input.reminder !== undefined) {
        extraLines = extraLines.filter((line) => !line.startsWith('BEGIN:VALARM'));
        const alarm = alarmLines(input.reminder, title);
        if (alarm) extraLines = [...extraLines, ...alarm];
      }
      const raw = buildEventIcs({
        uid: event.uid,
        title,
        description: input.description ?? event.description,
        location: input.location ?? event.location,
        allDay: timing.allDay,
        startDate: timing.startDate,
        endDate: timing.endDate,
        startLocal: timing.startLocal,
        endLocal: timing.endLocal,
        tzid: timing.tzid,
        rrule,
        sequence: Number(event.sequence) + 1,
        createdAt: event.created_at,
        lastModified: Date.now(),
        extraLines,
      });
      const meta = extractMeta(raw, timing.tzid);
      meta.startUtc = timing.startUtc;
      meta.endUtc = timing.endUtc;

      if (input.calendarId && input.calendarId !== calendar.id) {
        const target = getCalendarById(db, input.calendarId);
        if (
          !target ||
          target.user_id !== user.id ||
          !isCalendarAllowed(target.id, allowedCalendarIds)
        ) {
          return fail('Target calendar not found');
        }
        if (target.type !== 'local') return fail('Cannot move into a read-only calendar');
        const conflict = getEventByResource(db, target.id, event.resource);
        if (conflict && !conflict.deleted) {
          return fail('The target calendar already has this event');
        }
        const moved = withTransaction(db, () => {
          updateEventRecord(db, event.id, raw, meta);
          const newest = getEventByIdForUser(db, event.id, user.id)!.event;
          return moveEventToCalendar(db, newest, target);
        });
        return ok({ event: eventDetails(moved, target) });
      }

      updateEventRecord(db, event.id, raw, meta);
      const updated = getEventByIdForUser(db, event.id, user.id)!;
      return ok({ event: eventDetails(updated.event, updated.calendar) });
    },
  );

  server.registerTool(
    'delete_event',
    {
      description:
        'Delete an event. Requires a read_write token. The event is soft-deleted so CalDAV clients sync the removal; subscription calendars are read-only.',
      annotations: { destructiveHint: true },
      inputSchema: {
        eventId: z.string().min(1).describe('The event id to delete'),
      },
    },
    async ({ eventId }) => {
      const denied = readOnly();
      if (denied) return denied;
      const found = getEventByIdForUser(db, eventId, user.id);
      if (!found || found.event.deleted || !isCalendarAllowed(found.calendar.id, allowedCalendarIds)) {
        return fail('Event not found');
      }
      if (found.calendar.type !== 'local') return fail('Subscription calendars are read-only');
      deleteEventRecord(db, found.event);
      return ok({ deleted: true, eventId: found.event.id });
    },
  );
}

export function createMcpRouter(db: Database, config: AppConfig): Router {
  const router = Router();

  router.use((req, res, next) => {
    const token = bearerToken(req);
    const auth = token ? authenticateApiToken(db, token) : undefined;
    if (!auth) {
      res.status(401).json({ error: 'Invalid or missing API token' });
      return;
    }
    res.locals.mcpAuth = auth;
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.use(json({ limit: '1mb' }));

  router.post('/', (req: Request, res: Response) => {
    const auth = res.locals.mcpAuth as AuthenticatedApiToken;
    const server = new McpServer({ name: 'demeter', version: config.appVersion });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    registerTools(server, db, auth.user, auth.scope, auth.calendarIds);
    server
      .connect(transport)
      .then(() => transport.handleRequest(req, res, req.body))
      .catch((error: unknown) => {
        console.error('MCP request failed:', error);
        if (res.headersSent) return;
        jsonRpcError(-32603, 'Internal server error', 500, res);
      });
  });

  const methodNotAllowed = (_req: Request, res: Response): void => {
    jsonRpcError(-32000, 'Method not allowed. Use POST for the Streamable HTTP transport.', 405, res);
  };

  router.get('/', methodNotAllowed);
  router.delete('/', methodNotAllowed);

  return router;
}
