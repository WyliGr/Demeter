import { Router, json, text as expressText } from 'express';
import type { AppConfig } from './config.ts';
import { USERNAME_RE } from './config.ts';
import type { Database } from './db.ts';
import {
  DUMMY_PASSWORD_HASH,
  MAX_PASSWORD_LENGTH,
  authLimiter,
  hashPassword,
  issueApiToken,
  issueSession,
  requireApiUser,
  revokeSession,
  toPublicUser,
  verifyPassword,
} from './auth.ts';
import {
  countAdmins,
  createCalendar,
  createUser,
  deleteApiToken,
  deleteCalendarRecord,
  deleteEventRecord,
  deleteUserApiTokens,
  deleteUserById,
  deleteUserSessions,
  getCalendarById,
  getEventByIdForUser,
  getEventByResource,
  getUserById,
  getUserByUsername,
  hashToken,
  listActiveEvents,
  listEventsInRange,
  listApiTokens,
  listCalendars,
  listUsersForAdmin,
  moveEventToCalendar,
  parseTokenCalendarIds,
  saveEvent,
  searchEvents,
  updateApiTokenCalendars,
  updateCalendarRecord,
  updateEventRecord,
  updateUserAdmin,
  updateUserPassword,
  updateUserProfile,
  normalizeColor,
  withTransaction,
  type ApiTokenRow,
  type ApiTokenScope,
  type CalendarRow,
  type EventRow,
} from './store.ts';
import {
  alarmLines,
  buildEventIcs,
  expandOccurrences,
  extractMeta,
  mergeEventsToIcs,
  preservedEventParts,
  repeatFromRrule,
  rruleForRepeat,
} from './ics.ts';
import { isValidTimeZone, utcToWall } from './time.ts';
import { assertFeedUrl, refreshSubscription, type ValidatedFeedUrl } from './subscriptions.ts';
import { importIcsIntoCalendar } from './imports.ts';
import { randomUUID } from 'node:crypto';

const REPEATS = new Set(['none', 'daily', 'weekly', 'monthly', 'yearly', 'custom', 'keep']);

interface CalendarDto {
  id: string;
  slug: string;
  name: string;
  description: string;
  color: string;
  timezone: string;
  type: 'local' | 'subscription';
  sourceUrl: string | null;
  refreshMinutes: number;
  syncToken: number;
  sortOrder: number;
  lastRefreshAt: number | null;
  lastRefreshError: string | null;
  href: string;
}

function calendarDto(calendar: CalendarRow, username: string): CalendarDto {
  return {
    id: calendar.id,
    slug: calendar.slug,
    name: calendar.name,
    description: calendar.description,
    color: calendar.color,
    timezone: calendar.timezone,
    type: calendar.type,
    sourceUrl: calendar.source_url,
    refreshMinutes: calendar.refresh_minutes,
    syncToken: calendar.sync_token,
    sortOrder: calendar.sort_order ?? 0,
    lastRefreshAt: calendar.last_refresh_at,
    lastRefreshError: calendar.last_refresh_error,
    href: `/calendars/${encodeURIComponent(username)}/${encodeURIComponent(calendar.slug)}/`,
  };
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, max);
}

function parseInstant(value: unknown): number | null {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/** undefined = keep as-is, null = clear, number = reminder minutes before start. */
function reminderValue(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || !Number.isInteger(minutes) || minutes < 0 || minutes > 40_320) {
    throw new Error('Invalid reminder');
  }
  return minutes;
}

function repeatValue(value: unknown): string {
  return typeof value === 'string' && REPEATS.has(value) ? value : 'none';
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

interface EventPayload {
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  start: string;
  end: string;
  tzid: string;
  repeat: string;
  reminder?: number | null;
}

function parseEventPayload(body: Record<string, unknown>): EventPayload | { error: string } {
  const title = text(body.title, 500) || 'Untitled event';
  const description = text(body.description, 20_000);
  const location = text(body.location, 500);
  const allDay = Boolean(body.allDay);
  const start = typeof body.start === 'string' ? body.start : '';
  const end = typeof body.end === 'string' ? body.end : '';
  if (!start || !end) return { error: 'Start and end are required' };
  if (allDay) {
    if (!isDateOnly(start) || !isDateOnly(end)) {
      return { error: 'All-day events need valid YYYY-MM-DD dates' };
    }
    if (end <= start) return { error: 'End must be after start' };
  } else {
    const startMs = parseInstant(start);
    const endMs = parseInstant(end);
    if (startMs === null || endMs === null) return { error: 'Timed events need ISO start and end values' };
    if (endMs <= startMs) return { error: 'End must be after start' };
  }
  const tzid = text(body.tzid, 64);
  let reminder: number | null | undefined;
  try {
    reminder = reminderValue(body.reminder);
  } catch {
    return { error: 'Reminder must be minutes before start (0-40320)' };
  }
  return {
    title,
    description,
    location,
    allDay,
    start,
    end,
    tzid,
    repeat: repeatValue(body.repeat),
    reminder,
  };
}

function eventTiming(
  payload: EventPayload,
  calendar: CalendarRow,
): {
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  startLocal: string | null;
  endLocal: string | null;
  startUtc: number;
  endUtc: number;
  tzid: string;
} | { error: string } {
  if (payload.allDay) {
    const startUtc = Date.parse(`${payload.start}T00:00:00Z`);
    const endUtc = Date.parse(`${payload.end}T00:00:00Z`);
    if (!Number.isFinite(startUtc) || !Number.isFinite(endUtc)) return { error: 'Invalid all-day date' };
    return {
      allDay: true,
      startDate: payload.start,
      endDate: payload.end,
      startLocal: null,
      endLocal: null,
      startUtc,
      endUtc,
      tzid: 'UTC',
    };
  }
  const tzid = isValidTimeZone(payload.tzid)
    ? payload.tzid
    : isValidTimeZone(calendar.timezone)
      ? calendar.timezone
      : 'UTC';
  const startUtc = parseInstant(payload.start);
  const endUtc = parseInstant(payload.end);
  if (startUtc === null || endUtc === null) return { error: 'Invalid start or end' };
  const startWall = utcToWall(startUtc, tzid);
  const endWall = utcToWall(endUtc, tzid);
  const wall = (parts: typeof startWall) =>
    `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}T${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}:${String(parts.second).padStart(2, '0')}`;
  return {
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: wall(startWall),
    endLocal: wall(endWall),
    startUtc,
    endUtc,
    tzid,
  };
}

function eventDto(
  event: EventRow,
  calendar: CalendarRow,
  occurrence: { startMs: number; endMs: number; allDay: boolean; startDate: string | null; endDate: string | null; isOverride: boolean },
): Record<string, unknown> {
  return {
    id: event.id,
    calendarId: event.calendar_id,
    uid: event.uid,
    title: event.summary || 'Untitled event',
    description: event.description,
    location: event.location,
    start: occurrence.allDay ? occurrence.startDate : occurrence.startMs,
    end: occurrence.allDay ? occurrence.endDate : occurrence.endMs,
    allDay: occurrence.allDay,
    recurring: Boolean(event.recurring),
    isOverride: occurrence.isOverride,
    repeat: repeatFromRrule(event.rrule),
    reminder: event.reminder_minutes,
    editable:
      calendar.type === 'local' && Number(event.component_count) <= 1 && event.status !== 'CANCELLED',
    masterStart: event.all_day ? event.start_date : event.dtstart_utc,
    masterEnd: event.all_day ? event.end_date : event.dtend_utc,
    masterAllDay: Boolean(event.all_day),
    tzid: event.tzid,
  };
}

export function createApiRouter(db: Database, config: AppConfig): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(json({ limit: '1mb' }));

  router.get('/health', (_req, res) => {
    try {
      db.prepare('SELECT 1').get();
      res.json({ ok: true, app: config.appName });
    } catch {
      res.status(503).json({ ok: false, error: 'Database unavailable' });
    }
  });

  router.get('/config', (_req, res) => {
    res.json({
      appName: config.appName,
      allowSignup: config.allowSignup,
      version: config.appVersion,
      publicUrl: config.publicUrl,
    });
  });

  router.post('/login', async (req, res) => {
    const username = text(req.body?.username, 64);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }
    const ip = req.ip ?? 'unknown';
    if (!authLimiter.checkAttempt('login', ip, username, { ipLimit: 30, subjectLimit: 20 })) {
      res.status(429).json({ error: 'Too many login attempts. Try again later.' });
      return;
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      authLimiter.failAttempt('login', ip, username);
      res.status(400).json({ error: 'Password is too long' });
      return;
    }
    const user = getUserByUsername(db, username);
    const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!user || !valid) {
      authLimiter.failAttempt('login', ip, username);
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }
    authLimiter.resetSubject('login', username);
    const token = issueSession(db, user.id, config.sessionDays);
    res.json({ token, user: toPublicUser(user) });
  });

  router.post('/signup', async (req, res) => {
    if (!config.allowSignup) {
      res.status(403).json({ error: 'Account registration is disabled' });
      return;
    }
    const signupKey = `signup|${req.ip ?? 'unknown'}`;
    if (!authLimiter.check(signupKey, 10)) {
      res.status(429).json({ error: 'Too many accounts created from this address. Try again later.' });
      return;
    }
    authLimiter.fail(signupKey, 60 * 60_000);
    const username = text(req.body?.username, 32);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!USERNAME_RE.test(username)) {
      res.status(400).json({
        error: 'Username must be 3-32 characters: letters, numbers, dot, dash or underscore',
      });
      return;
    }
    if (password.length < 8 || password.length > MAX_PASSWORD_LENGTH) {
      res.status(400).json({ error: 'Password must be 8-200 characters' });
      return;
    }
    if (getUserByUsername(db, username)) {
      res.status(409).json({ error: 'That username is already taken' });
      return;
    }
    const timezone = text(req.body?.timezone, 64);
    const displayName = text(req.body?.displayName, 80) || username;
    const user = createUser(db, {
      username,
      displayName,
      passwordHash: await hashPassword(password),
      timezone: isValidTimeZone(timezone) ? timezone : 'UTC',
    });
    createCalendar(db, user.id, {
      name: 'Personal',
      color: '#2f8f5f',
      timezone: isValidTimeZone(timezone) ? timezone : 'UTC',
    });
    const token = issueSession(db, user.id, config.sessionDays);
    res.status(201).json({ token, user: toPublicUser(user) });
  });

  router.use(requireApiUser(db));

  router.get('/me', (req, res) => {
    res.json({ user: req.user });
  });

  router.patch('/me', (req, res) => {
    const displayName = req.body?.displayName;
    const timezone = req.body?.timezone;
    const avatarColor = req.body?.avatarColor;
    if (displayName !== undefined && !text(displayName, 80)) {
      res.status(400).json({ error: 'Display name cannot be empty' });
      return;
    }
    if (timezone !== undefined && !isValidTimeZone(text(timezone, 64))) {
      res.status(400).json({ error: 'Invalid timezone' });
      return;
    }
    if (
      avatarColor !== undefined &&
      avatarColor !== null &&
      avatarColor !== '' &&
      !/^#[0-9a-fA-F]{6}$/.test(String(avatarColor))
    ) {
      res.status(400).json({ error: 'Invalid avatar color' });
      return;
    }
    const user = updateUserProfile(db, req.user!.id, {
      displayName: displayName !== undefined ? text(displayName, 80) : undefined,
      timezone: timezone !== undefined ? text(timezone, 64) : undefined,
      avatarColor:
        avatarColor !== undefined
          ? avatarColor === null || avatarColor === ''
            ? null
            : String(avatarColor).toLowerCase()
          : undefined,
    });
    res.json({ user: toPublicUser(user) });
  });

  router.post('/password', async (req, res) => {
    const ip = req.ip ?? 'unknown';
    const subject = String(req.user!.id);
    if (!authLimiter.checkAttempt('password', ip, subject, { ipLimit: 20, subjectLimit: 10 })) {
      res.status(429).json({ error: 'Too many password change attempts. Try again later.' });
      return;
    }
    const current = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const next = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    const row = getUserById(db, req.user!.id);
    if (!row || !(await verifyPassword(current, row.password_hash))) {
      authLimiter.failAttempt('password', ip, subject);
      res.status(401).json({ error: 'Current password is incorrect' });
      return;
    }
    if (next.length < 8 || next.length > MAX_PASSWORD_LENGTH) {
      res.status(400).json({ error: 'New password must be 8-200 characters' });
      return;
    }
    updateUserPassword(db, req.user!.id, await hashPassword(next));
    authLimiter.resetSubject('password', subject);
    // Keep this session; sign out everywhere else.
    deleteUserSessions(db, req.user!.id, hashToken(req.sessionToken!));
    deleteUserApiTokens(db, req.user!.id);
    res.json({ ok: true });
  });

  router.post('/logout', (req, res) => {
    if (req.sessionToken) revokeSession(db, req.sessionToken);
    res.json({ ok: true });
  });

  // ---- Scoped API tokens (MCP / agent access) ----

  function apiTokenDto(row: ApiTokenRow) {
    return {
      id: row.id,
      name: row.name,
      prefix: row.token_prefix,
      scope: row.scope,
      calendarIds: parseTokenCalendarIds(row.calendar_ids),
      lastUsedAt: row.last_used_at,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  }

  function validateTokenCalendarIds(
    userId: number,
    raw: unknown,
  ): { ok: true; calendarIds: string[] | null } | { ok: false; error: string } {
    if (raw === undefined || raw === null) {
      return { ok: true, calendarIds: null };
    }
    if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string' || !item.trim())) {
      return { ok: false, error: 'calendarIds must be null or an array of calendar IDs' };
    }
    const unique = [...new Set(raw.map((id) => id.trim()))];
    if (unique.length === 0) {
      return { ok: false, error: 'Select at least one calendar, or allow all calendars' };
    }
    const owned = new Set(listCalendars(db, userId).map((calendar) => calendar.id));
    if (unique.some((id) => !owned.has(id))) {
      return { ok: false, error: 'One or more selected calendars are not available' };
    }
    return { ok: true, calendarIds: unique };
  }

  router.get('/tokens', (req, res) => {
    const tokens = listApiTokens(db, req.user!.id).map(apiTokenDto);
    res.json({ tokens });
  });

  router.post('/tokens', (req, res) => {
    const name = text(req.body?.name, 80);
    if (!name) {
      res.status(400).json({ error: 'Token name is required' });
      return;
    }
    const rawScope = req.body?.scope ?? 'read_write';
    if (rawScope !== 'read' && rawScope !== 'read_write') {
      res.status(400).json({ error: 'Scope must be "read" or "read_write"' });
      return;
    }
    const scope: ApiTokenScope = rawScope;
    const calendarsCheck = validateTokenCalendarIds(req.user!.id, req.body?.calendarIds);
    if (!calendarsCheck.ok) {
      res.status(400).json({ error: calendarsCheck.error });
      return;
    }
    let expiresAt: number | null = null;
    if (req.body?.expiresInDays !== undefined && req.body?.expiresInDays !== null) {
      const days = Number(req.body.expiresInDays);
      if (!Number.isFinite(days) || !Number.isInteger(days) || days < 1 || days > 3650) {
        res.status(400).json({ error: 'expiresInDays must be an integer between 1 and 3650' });
        return;
      }
      expiresAt = Date.now() + days * 86_400_000;
    }
    const { token, record } = issueApiToken(db, req.user!.id, {
      name,
      scope,
      calendarIds: calendarsCheck.calendarIds,
      expiresAt,
    });
    res.status(201).json({ token, apiToken: apiTokenDto(record) });
  });

  router.patch('/tokens/:id', (req, res) => {
    const calendarsCheck = validateTokenCalendarIds(req.user!.id, req.body?.calendarIds);
    if (!calendarsCheck.ok) {
      res.status(400).json({ error: calendarsCheck.error });
      return;
    }
    const updated = updateApiTokenCalendars(
      db,
      String(req.params.id),
      req.user!.id,
      calendarsCheck.calendarIds,
    );
    if (!updated) {
      res.status(404).json({ error: 'Token not found' });
      return;
    }
    res.json({ apiToken: apiTokenDto(updated) });
  });

  router.delete('/tokens/:id', (req, res) => {
    const removed = deleteApiToken(db, String(req.params.id), req.user!.id);
    if (!removed) {
      res.status(404).json({ error: 'Token not found' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/calendars', (req, res) => {
    const user = req.user!;
    const calendars = listCalendars(db, user.id).map((calendar) =>
      calendarDto(calendar, user.username),
    );
    res.json({ calendars });
  });

  // ---- Admin user management ----

  function requireAdmin(req: import('express').Request, res: import('express').Response, next: import('express').NextFunction): void {
    if (!req.user?.isAdmin) {
      res.status(403).json({ error: 'Administrator access required' });
      return;
    }
    next();
  }

  function adminUserDto(row: ReturnType<typeof listUsersForAdmin>[number]) {
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      timezone: row.timezone,
      isAdmin: Boolean(row.is_admin),
      calendarCount: Number(row.calendar_count),
      sessionCount: Number(row.session_count),
      createdAt: row.created_at,
    };
  }

  router.get('/users', requireAdmin, (_req, res) => {
    res.json({ users: listUsersForAdmin(db).map(adminUserDto) });
  });

  router.post('/users', requireAdmin, async (req, res) => {
    const username = text(req.body?.username, 32);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!USERNAME_RE.test(username)) {
      res.status(400).json({ error: 'Username must be 3-32 characters: letters, numbers, dot, dash or underscore' });
      return;
    }
    if (password.length < 8 || password.length > MAX_PASSWORD_LENGTH) {
      res.status(400).json({ error: 'Password must be 8-200 characters' });
      return;
    }
    if (getUserByUsername(db, username)) {
      res.status(409).json({ error: 'That username is already taken' });
      return;
    }
    const timezone = text(req.body?.timezone, 64);
    const user = createUser(db, {
      username,
      displayName: text(req.body?.displayName, 80) || username,
      passwordHash: await hashPassword(password),
      timezone: isValidTimeZone(timezone) ? timezone : 'UTC',
      isAdmin: Boolean(req.body?.isAdmin),
    });
    createCalendar(db, user.id, {
      name: 'Personal',
      color: '#2f8f5f',
      timezone: user.timezone,
    });
    res.status(201).json({
      user: {
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        timezone: user.timezone,
        isAdmin: Boolean(user.is_admin),
        calendarCount: 1,
        sessionCount: 0,
        createdAt: user.created_at,
      },
    });
  });

  router.patch('/users/:id', requireAdmin, (req, res) => {
    const target = getUserById(db, Number(req.params.id));
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const timezone = req.body?.timezone;
    if (timezone !== undefined && !isValidTimeZone(text(timezone, 64))) {
      res.status(400).json({ error: 'Invalid timezone' });
      return;
    }
    if (req.body?.displayName !== undefined && !text(req.body.displayName, 80)) {
      res.status(400).json({ error: 'Display name cannot be empty' });
      return;
    }
    if (req.body?.displayName !== undefined || req.body?.timezone !== undefined) {
      updateUserProfile(db, target.id, {
        displayName: req.body?.displayName !== undefined ? text(req.body.displayName, 80) : undefined,
        timezone: req.body?.timezone !== undefined ? text(req.body.timezone, 64) : undefined,
      });
    }
    if (req.body?.isAdmin !== undefined) {
      const makeAdmin = Boolean(req.body.isAdmin);
      if (!makeAdmin) {
        if (target.id === req.user!.id) {
          res.status(400).json({ error: 'You cannot demote yourself' });
          return;
        }
        if (target.is_admin && countAdmins(db) <= 1) {
          res.status(400).json({ error: 'The last administrator cannot be demoted' });
          return;
        }
      }
      updateUserAdmin(db, target.id, makeAdmin);
    }
    const row = listUsersForAdmin(db).find((u) => u.id === target.id)!;
    res.json({ user: adminUserDto(row) });
  });

  router.post('/users/:id/password', requireAdmin, async (req, res) => {
    const target = getUserById(db, Number(req.params.id));
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 8 || password.length > MAX_PASSWORD_LENGTH) {
      res.status(400).json({ error: 'Password must be 8-200 characters' });
      return;
    }
    updateUserPassword(db, target.id, await hashPassword(password));
    deleteUserSessions(db, target.id);
    deleteUserApiTokens(db, target.id);
    res.json({ ok: true });
  });

  router.delete('/users/:id', requireAdmin, (req, res) => {
    const target = getUserById(db, Number(req.params.id));
    if (!target) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    if (target.id === req.user!.id) {
      res.status(400).json({ error: 'You cannot delete your own account' });
      return;
    }
    if (target.is_admin && countAdmins(db) <= 1) {
      res.status(400).json({ error: 'The last administrator cannot be deleted' });
      return;
    }
    deleteUserById(db, target.id);
    res.json({ ok: true });
  });

  router.post('/calendars', (req, res) => {
    const name = text(req.body?.name, 80);
    if (!name) {
      res.status(400).json({ error: 'Calendar name is required' });
      return;
    }
    const timezone = text(req.body?.timezone, 64);
    const rawColor = text(req.body?.color, 16);
    if (rawColor && !normalizeColor(rawColor)) {
      res.status(400).json({ error: 'Invalid calendar color' });
      return;
    }
    const calendar = createCalendar(db, req.user!.id, {
      name,
      description: text(req.body?.description, 500),
      color: normalizeColor(rawColor) ?? undefined,
      timezone: isValidTimeZone(timezone) ? timezone : req.user!.timezone,
    });
    res.status(201).json({ calendar: calendarDto(calendar, req.user!.username) });
  });

  router.post('/subscriptions', async (req, res) => {
    const name = text(req.body?.name, 80);
    const sourceUrl = text(req.body?.url, 2000);
    if (!name || !sourceUrl) {
      res.status(400).json({ error: 'Name and URL are required' });
      return;
    }
    let validated: ValidatedFeedUrl;
    try {
      validated = await assertFeedUrl(sourceUrl, config);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Invalid feed URL' });
      return;
    }
    const timezone = text(req.body?.timezone, 64);
    const rawColor = text(req.body?.color, 16);
    if (rawColor && !normalizeColor(rawColor)) {
      res.status(400).json({ error: 'Invalid calendar color' });
      return;
    }
    const calendar = createCalendar(db, req.user!.id, {
      name,
      description: text(req.body?.description, 500),
      color: normalizeColor(rawColor) ?? '#c76b4a',
      timezone: isValidTimeZone(timezone) ? timezone : req.user!.timezone,
      type: 'subscription',
      sourceUrl: validated.url.toString(),
      refreshMinutes: config.subscriptionMinutes,
    });
    const refresh = await refreshSubscription(db, config, calendar);
    const updated = getCalendarById(db, calendar.id)!;
    res.status(201).json({
      calendar: calendarDto(updated, req.user!.username),
      refresh,
    });
  });

  router.patch('/calendars/:id', (req, res) => {
    const calendar = getCalendarById(db, req.params.id);
    if (!calendar || calendar.user_id !== req.user!.id) {
      res.status(404).json({ error: 'Calendar not found' });
      return;
    }
    const name = req.body?.name !== undefined ? text(req.body.name, 80) : undefined;
    if (name !== undefined && !name) {
      res.status(400).json({ error: 'Calendar name cannot be empty' });
      return;
    }
    const rawColor = req.body?.color !== undefined ? text(req.body.color, 16) : undefined;
    if (rawColor && !normalizeColor(rawColor)) {
      res.status(400).json({ error: 'Invalid calendar color' });
      return;
    }
    const updated = updateCalendarRecord(db, calendar, {
      name: name || undefined,
      description:
        req.body?.description !== undefined ? text(req.body.description, 500) : undefined,
      color: rawColor !== undefined ? normalizeColor(rawColor) ?? undefined : undefined,
    });
    res.json({ calendar: calendarDto(updated, req.user!.username) });
  });

  router.delete('/calendars/:id', (req, res) => {
    const calendar = getCalendarById(db, req.params.id);
    if (!calendar || calendar.user_id !== req.user!.id) {
      res.status(404).json({ error: 'Calendar not found' });
      return;
    }
    deleteCalendarRecord(db, calendar.id);
    res.json({ ok: true });
  });

  router.post('/calendars/:id/refresh', async (req, res) => {
    const calendar = getCalendarById(db, req.params.id);
    if (!calendar || calendar.user_id !== req.user!.id) {
      res.status(404).json({ error: 'Calendar not found' });
      return;
    }
    if (calendar.type !== 'subscription') {
      res.status(400).json({ error: 'Only subscription calendars can be refreshed' });
      return;
    }
    const refresh = await refreshSubscription(db, config, calendar);
    res.json({
      calendar: calendarDto(getCalendarById(db, calendar.id)!, req.user!.username),
      refresh,
    });
  });

  router.get('/calendars/:id/export.ics', (req, res) => {
    const calendar = getCalendarById(db, String(req.params.id));
    if (!calendar || calendar.user_id !== req.user!.id) {
      res.status(404).json({ error: 'Calendar not found' });
      return;
    }
    const ics = mergeEventsToIcs(listActiveEvents(db, calendar.id));
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${calendar.slug.replace(/[^a-z0-9._-]+/gi, '-')}.ics"`,
    );
    res.send(ics);
  });

  router.post(
    '/calendars/:id/import',
    expressText({ type: ['text/calendar', 'text/plain', 'application/octet-stream'], limit: '12mb' }),
    (req, res) => {
      const calendar = getCalendarById(db, String(req.params.id));
      if (!calendar || calendar.user_id !== req.user!.id) {
        res.status(404).json({ error: 'Calendar not found' });
        return;
      }
      if (calendar.type !== 'local') {
        res.status(403).json({ error: 'Subscription calendars are read-only' });
        return;
      }
      const icsText =
        typeof req.body === 'string' ? req.body : String(req.body?.ics ?? '');
      if (!icsText.trim()) {
        res.status(400).json({ error: 'Import needs .ics content' });
        return;
      }
      const result = importIcsIntoCalendar(db, calendar, icsText);
      if (!result.ok) {
        res.status(422).json({ error: result.error, result });
        return;
      }
      res.json({ result });
    },
  );

  router.get('/events', (req, res) => {
    const startMs = parseInstant(req.query.start);
    const endMs = parseInstant(req.query.end);
    if (startMs === null || endMs === null) {
      res.status(400).json({ error: 'start and end query parameters are required' });
      return;
    }
    if (endMs <= startMs) {
      res.status(400).json({ error: 'end must be after start' });
      return;
    }
    if (endMs - startMs > 400 * 86_400_000) {
      res.status(400).json({ error: 'Requested range is too large' });
      return;
    }
    const calendars = listCalendars(db, req.user!.id);
    const rawIds = typeof req.query.calendarIds === 'string' ? req.query.calendarIds : '';
    const ids = rawIds ? [...new Set(rawIds.split(',').filter(Boolean))] : [];
    const selected = ids.length
      ? calendars.filter((calendar) => ids.includes(calendar.id))
      : calendars;
    if (ids.length && selected.length !== ids.length) {
      res.status(400).json({ error: 'One or more calendars are not available' });
      return;
    }

    const events: Record<string, unknown>[] = [];
    for (const calendar of selected) {
      for (const event of listEventsInRange(db, calendar.id, startMs, endMs)) {
        if (event.status === 'CANCELLED') continue;
        if (!event.recurring) {
          events.push(
            eventDto(event, calendar, {
              startMs: event.dtstart_utc,
              endMs: event.dtend_utc,
              allDay: Boolean(event.all_day),
              startDate: event.start_date,
              endDate: event.end_date,
              isOverride: false,
            }),
          );
          continue;
        }
        for (const occurrence of expandOccurrences(
          event.raw,
          startMs,
          endMs,
          calendar.timezone,
        )) {
          events.push(eventDto(event, calendar, occurrence));
        }
      }
    }
    events.sort((a, b) => {
      const aStart = typeof a.start === 'string' ? Date.parse(`${a.start}T00:00:00Z`) : Number(a.start);
      const bStart = typeof b.start === 'string' ? Date.parse(`${b.start}T00:00:00Z`) : Number(b.start);
      return aStart - bStart;
    });
    res.json({ events });
  });

  router.get('/search', (req, res) => {
    const query = text(req.query.q, 100);
    if (!query) {
      res.json({ results: [] });
      return;
    }
    const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 30));
    const now = Date.now();
    const results = searchEvents(db, req.user!.id, query, limit).map((row) => {
      const { calendar, ...event } = row;
      let startMs = event.dtstart_utc;
      let endMs = event.dtend_utc;
      if (event.recurring) {
        const next = expandOccurrences(
          event.raw,
          now - 7 * 86_400_000,
          now + 2 * 365 * 86_400_000,
          calendar.timezone,
        ).find((occurrence) => occurrence.endMs > now);
        if (next) {
          startMs = next.startMs;
          endMs = next.endMs;
        }
      }
      return {
        ...eventDto(event, calendar, {
          startMs,
          endMs,
          allDay: Boolean(event.all_day),
          startDate: event.start_date,
          endDate: event.end_date,
          isOverride: false,
        }),
      };
    });
    res.json({ results });
  });

  router.post('/events', (req, res) => {
    const calendarId = text(req.body?.calendarId, 64);
    const calendar = getCalendarById(db, calendarId);
    if (!calendar || calendar.user_id !== req.user!.id) {
      res.status(404).json({ error: 'Calendar not found' });
      return;
    }
    if (calendar.type !== 'local') {
      res.status(403).json({ error: 'Subscription calendars are read-only' });
      return;
    }
    const payload = parseEventPayload(req.body ?? {});
    if ('error' in payload) {
      res.status(400).json({ error: payload.error });
      return;
    }
    const timing = eventTiming(payload, calendar);
    if ('error' in timing) {
      res.status(400).json({ error: timing.error });
      return;
    }
    const now = Date.now();
    const uid = `${randomUUID()}@demeter`;
    const resource = `${randomUUID()}.ics`;
    const rrule = rruleForRepeat(payload.repeat);
    const alarm = alarmLines(payload.reminder ?? null, payload.title);
    const raw = buildEventIcs({
      uid,
      title: payload.title,
      description: payload.description,
      location: payload.location,
      allDay: timing.allDay,
      startDate: timing.startDate,
      endDate: timing.endDate,
      startLocal: timing.startLocal,
      endLocal: timing.endLocal,
      tzid: timing.tzid,
      rrule,
      sequence: 0,
      createdAt: now,
      lastModified: now,
      extraLines: alarm ?? undefined,
    });
    const meta = extractMeta(raw, timing.tzid);
    meta.startUtc = timing.startUtc;
    meta.endUtc = timing.endUtc;
    const { event } = saveEvent(db, calendar.id, resource, raw, meta);
    res.status(201).json({ event: { id: event.id, uid: event.uid } });
  });

  router.put('/events/:id', (req, res) => {
    const found = getEventByIdForUser(db, req.params.id, req.user!.id);
    if (!found || found.event.deleted) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }
    const { event, calendar } = found;
    if (calendar.type !== 'local') {
      res.status(403).json({ error: 'Subscription calendars are read-only' });
      return;
    }
    if (event.component_count > 1) {
      res.status(409).json({ error: 'This event has custom recurrence overrides and is read-only here' });
      return;
    }
    const payload = parseEventPayload(req.body ?? {});
    if ('error' in payload) {
      res.status(400).json({ error: payload.error });
      return;
    }
    const timing = eventTiming(payload, calendar);
    if ('error' in timing) {
      res.status(400).json({ error: timing.error });
      return;
    }
    const now = Date.now();
    const requestedRepeat = req.body?.repeat === undefined ? 'keep' : payload.repeat;
    let rrule: string | null;
    if (requestedRepeat === 'keep' || requestedRepeat === 'custom') rrule = event.rrule;
    else if (requestedRepeat === 'none') rrule = null;
    else rrule = rruleForRepeat(requestedRepeat);
    let extraLines = preservedEventParts(event.raw, rrule === event.rrule);
    if (payload.reminder !== undefined) {
      extraLines = extraLines.filter((line) => !line.startsWith('BEGIN:VALARM'));
      const alarm = alarmLines(payload.reminder, payload.title);
      if (alarm) extraLines = [...extraLines, ...alarm];
    }
    const raw = buildEventIcs({
      uid: event.uid,
      title: payload.title,
      description: payload.description,
      location: payload.location,
      allDay: timing.allDay,
      startDate: timing.startDate,
      endDate: timing.endDate,
      startLocal: timing.startLocal,
      endLocal: timing.endLocal,
      tzid: timing.tzid,
      rrule,
      sequence: Number(event.sequence) + 1,
      createdAt: event.created_at,
      lastModified: now,
      extraLines,
    });
    const meta = extractMeta(raw, timing.tzid);
    meta.startUtc = timing.startUtc;
    meta.endUtc = timing.endUtc;

    const targetCalendarId =
      typeof req.body?.calendarId === 'string' && req.body.calendarId !== calendar.id
        ? req.body.calendarId
        : null;
    if (targetCalendarId) {
      const target = getCalendarById(db, targetCalendarId);
      if (!target || target.user_id !== req.user!.id) {
        res.status(404).json({ error: 'Target calendar not found' });
        return;
      }
      if (target.type !== 'local') {
        res.status(403).json({ error: 'Cannot move into a read-only calendar' });
        return;
      }
      const conflict = getEventByResource(db, target.id, event.resource);
      if (conflict && !conflict.deleted) {
        res.status(409).json({ error: 'The target calendar already has this event' });
        return;
      }
      const moved = withTransaction(db, () => {
        updateEventRecord(db, event.id, raw, meta);
        const newest = getEventByIdForUser(db, event.id, req.user!.id)!.event;
        return moveEventToCalendar(db, newest, target);
      });
      res.json({ event: { id: moved.id, calendarId: moved.calendar_id } });
      return;
    }
    updateEventRecord(db, event.id, raw, meta);
    res.json({ event: { id: event.id, calendarId: calendar.id } });
  });

  router.delete('/events/:id', (req, res) => {
    const found = getEventByIdForUser(db, req.params.id, req.user!.id);
    if (!found || found.event.deleted) {
      res.status(404).json({ error: 'Event not found' });
      return;
    }
    if (found.calendar.type !== 'local') {
      res.status(403).json({ error: 'Subscription calendars are read-only' });
      return;
    }
    deleteEventRecord(db, found.event);
    res.json({ ok: true });
  });

  router.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  return router;
}
