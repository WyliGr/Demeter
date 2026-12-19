import crypto, { createHash } from 'node:crypto';
import type { Database } from './db.ts';
import { isValidTimeZone } from './time.ts';

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  password_hash: string;
  timezone: string;
  is_admin: number;
  avatar_color: string | null;
  created_at: number;
}

export interface CalendarRow {
  id: string;
  user_id: number;
  slug: string;
  name: string;
  description: string;
  color: string;
  timezone: string;
  type: 'local' | 'subscription';
  source_url: string | null;
  refresh_minutes: number;
  sync_token: number;
  sort_order: number;
  last_refresh_at: number | null;
  last_refresh_error: string | null;
  created_at: number;
  updated_at: number;
}

export interface EventRow {
  id: string;
  calendar_id: string;
  resource: string;
  uid: string;
  etag: string;
  raw: string;
  summary: string;
  description: string;
  location: string;
  dtstart_utc: number;
  dtend_utc: number;
  start_date: string | null;
  end_date: string | null;
  start_local: string | null;
  end_local: string | null;
  all_day: number;
  tzid: string | null;
  recurring: number;
  rrule: string | null;
  status: string;
  sequence: number;
  component_count: number;
  reminder_minutes: number | null;
  last_modified: number;
  change_seq: number;
  deleted: number;
  created_at: number;
  updated_at: number;
}

export interface EventMeta {
  uid: string;
  summary: string;
  description: string;
  location: string;
  startUtc: number;
  endUtc: number;
  startDate: string | null;
  endDate: string | null;
  startLocal: string | null;
  endLocal: string | null;
  allDay: boolean;
  tzid: string | null;
  recurring: boolean;
  rrule: string | null;
  status: string;
  sequence: number;
  componentCount: number;
  reminderMinutes: number | null;
  lastModified: number;
}

export function getUserById(db: Database, id: number): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

export function getUserByUsername(db: Database, username: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username) as
    | UserRow
    | undefined;
}

export function countUsers(db: Database): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  return Number(row.count);
}

export function createUser(
  db: Database,
  input: {
    username: string;
    displayName: string;
    passwordHash: string;
    timezone: string;
    isAdmin?: boolean;
  },
): UserRow {
  const now = Date.now();
  const result = db
    .prepare(
      `INSERT INTO users (username, display_name, password_hash, timezone, is_admin, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.username,
      input.displayName,
      input.passwordHash,
      isValidTimeZone(input.timezone) ? input.timezone : 'UTC',
      input.isAdmin ? 1 : 0,
      now,
    );
  return getUserById(db, Number(result.lastInsertRowid))!;
}

export function createSession(
  db: Database,
  userId: number,
  tokenHash: string,
  expiresAt: number,
): void {
  const now = Date.now();
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)',
  ).run(tokenHash, userId, expiresAt, now);
}

export function findSession(
  db: Database,
  tokenHash: string,
): (UserRow & { expires_at: number }) | undefined {
  return db
    .prepare(
      `SELECT u.*, s.expires_at AS expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as (UserRow & { expires_at: number }) | undefined;
}

export function deleteSession(db: Database, tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteExpiredSessions(db: Database): void {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export type ApiTokenScope = 'read' | 'read_write';

export interface ApiTokenRow {
  id: string;
  user_id: number;
  name: string;
  token_hash: string;
  token_prefix: string;
  scope: ApiTokenScope;
  calendar_ids: string | null;
  last_used_at: number | null;
  expires_at: number | null;
  created_at: number;
}

export function parseTokenCalendarIds(raw: string | null | undefined): string[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return null;
  }
}

export function createApiToken(
  db: Database,
  userId: number,
  input: {
    name: string;
    tokenHash: string;
    tokenPrefix: string;
    scope: ApiTokenScope;
    calendarIds?: string[] | null;
    expiresAt?: number | null;
  },
): ApiTokenRow {
  const id = cryptoRandomId();
  const now = Date.now();
  const calendarIdsJson =
    input.calendarIds === undefined || input.calendarIds === null
      ? null
      : JSON.stringify(input.calendarIds);
  db.prepare(
    `INSERT INTO api_tokens (id, user_id, name, token_hash, token_prefix, scope, calendar_ids, last_used_at, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    userId,
    input.name.trim(),
    input.tokenHash,
    input.tokenPrefix,
    input.scope,
    calendarIdsJson,
    input.expiresAt ?? null,
    now,
  );
  return db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id) as unknown as ApiTokenRow;
}

export function updateApiTokenCalendars(
  db: Database,
  id: string,
  userId: number,
  calendarIds: string[] | null,
): ApiTokenRow | undefined {
  const calendarIdsJson = calendarIds === null ? null : JSON.stringify(calendarIds);
  const result = db
    .prepare('UPDATE api_tokens SET calendar_ids = ? WHERE id = ? AND user_id = ?')
    .run(calendarIdsJson, id, userId);
  if (Number(result.changes) === 0) return undefined;
  return db.prepare('SELECT * FROM api_tokens WHERE id = ?').get(id) as unknown as ApiTokenRow;
}

export function listApiTokens(db: Database, userId: number): ApiTokenRow[] {
  return db
    .prepare('SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId) as unknown as ApiTokenRow[];
}

export function findApiTokenByHash(
  db: Database,
  tokenHash: string,
):
  | (UserRow & {
      token_id: string;
      token_scope: ApiTokenScope;
      token_calendar_ids: string | null;
      token_expires_at: number | null;
      token_last_used_at: number | null;
    })
  | undefined {
  return db
    .prepare(
      `SELECT u.*, t.id AS token_id, t.scope AS token_scope, t.calendar_ids AS token_calendar_ids, t.expires_at AS token_expires_at, t.last_used_at AS token_last_used_at
       FROM api_tokens t JOIN users u ON u.id = t.user_id
       WHERE t.token_hash = ?`,
    )
    .get(tokenHash) as
    | (UserRow & {
        token_id: string;
        token_scope: ApiTokenScope;
        token_calendar_ids: string | null;
        token_expires_at: number | null;
        token_last_used_at: number | null;
      })
    | undefined;
}

export function touchApiToken(db: Database, tokenId: string): void {
  const now = Date.now();
  db.prepare(
    'UPDATE api_tokens SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)',
  ).run(now, tokenId, now - 60_000);
}

export function deleteApiToken(db: Database, id: string, userId: number): boolean {
  const result = db
    .prepare('DELETE FROM api_tokens WHERE id = ? AND user_id = ?')
    .run(id, userId);
  return Number(result.changes) > 0;
}


export function getCalendarById(db: Database, id: string): CalendarRow | undefined {
  return db.prepare('SELECT * FROM calendars WHERE id = ?').get(id) as CalendarRow | undefined;
}

export function getCalendar(db: Database, userId: number, slug: string): CalendarRow | undefined {
  return db
    .prepare('SELECT * FROM calendars WHERE user_id = ? AND slug = ?')
    .get(userId, slug) as CalendarRow | undefined;
}

export function listCalendars(db: Database, userId: number): CalendarRow[] {
  return db
    .prepare(
      'SELECT * FROM calendars WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC, name ASC',
    )
    .all(userId) as unknown as CalendarRow[];
}

export function listSubscriptions(db: Database): CalendarRow[] {
  return db
    .prepare("SELECT * FROM calendars WHERE type = 'subscription' ORDER BY created_at ASC")
    .all() as unknown as CalendarRow[];
}

let savepointCounter = 0;

/**
 * Run fn atomically. Uses BEGIN IMMEDIATE when no transaction is active,
 * otherwise a SAVEPOINT so callers can nest inside an outer transaction.
 */
export function withTransaction<T>(db: Database, fn: () => T): T {
  if (!db.isTransaction) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }
  const name = `sp_${++savepointCounter}`;
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (error) {
    db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
    db.exec(`RELEASE SAVEPOINT ${name}`);
    throw error;
  }
}

export function bumpSyncToken(db: Database, calendarId: string): number {
  db.prepare('UPDATE calendars SET sync_token = sync_token + 1 WHERE id = ?').run(calendarId);
  const row = db.prepare('SELECT sync_token FROM calendars WHERE id = ?').get(calendarId) as
    | { sync_token: number }
    | undefined;
  return Number(row?.sync_token ?? 1);
}

export function createCalendar(
  db: Database,
  userId: number,
  input: {
    name: string;
    description?: string;
    color?: string;
    timezone?: string;
    type?: 'local' | 'subscription';
    sourceUrl?: string | null;
    refreshMinutes?: number;
    slug?: string;
  },
): CalendarRow {
  const now = Date.now();
  const requestedSlug = input.slug ?? slugify(input.name);
  const slug = uniqueSlug(db, userId, requestedSlug);
  const color = normalizeColor(input.color) ?? '#2f8f5f';
  const timezone = isValidTimeZone(input.timezone) ? input.timezone! : 'UTC';
  const id = cryptoRandomId();
  const orderRow = db
    .prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS next FROM calendars WHERE user_id = ?')
    .get(userId) as { next: number };
  db.prepare(
    `INSERT INTO calendars
      (id, user_id, slug, name, description, color, timezone, type, source_url,
       refresh_minutes, sync_token, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).run(
    id,
    userId,
    slug,
    input.name.trim(),
    (input.description ?? '').trim(),
    color,
    timezone,
    input.type ?? 'local',
    input.sourceUrl ?? null,
    input.refreshMinutes ?? 15,
    Number(orderRow.next),
    now,
    now,
  );
  return getCalendarById(db, id)!;
}

export function updateCalendarRecord(
  db: Database,
  calendar: CalendarRow,
  patch: Partial<
    Pick<
      CalendarRow,
      'name' | 'description' | 'color' | 'timezone' | 'source_url' | 'refresh_minutes' | 'sort_order'
    >
  >,
): CalendarRow {
  const name = patch.name?.trim() || calendar.name;
  db.prepare(
    `UPDATE calendars
     SET name = ?, description = ?, color = ?, timezone = ?, source_url = ?, refresh_minutes = ?, sort_order = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    name,
    patch.description ?? calendar.description,
    normalizeColor(patch.color) ?? calendar.color,
    isValidTimeZone(patch.timezone) ? patch.timezone! : calendar.timezone,
    patch.source_url !== undefined ? patch.source_url : calendar.source_url,
    patch.refresh_minutes ?? calendar.refresh_minutes,
    Number.isFinite(patch.sort_order) ? patch.sort_order! : (calendar.sort_order ?? 0),
    Date.now(),
    calendar.id,
  );
  bumpSyncToken(db, calendar.id);
  return getCalendarById(db, calendar.id)!;
}

export function deleteCalendarRecord(db: Database, calendarId: string): void {
  db.prepare('DELETE FROM calendars WHERE id = ?').run(calendarId);
}

export function setSubscriptionState(
  db: Database,
  calendarId: string,
  lastRefreshAt: number | null,
  lastRefreshError: string | null,
): void {
  db.prepare('UPDATE calendars SET last_refresh_at = ?, last_refresh_error = ? WHERE id = ?').run(
    lastRefreshAt,
    lastRefreshError,
    calendarId,
  );
}

export function listActiveEvents(db: Database, calendarId: string): EventRow[] {
  return db
    .prepare('SELECT * FROM events WHERE calendar_id = ? AND deleted = 0 ORDER BY dtstart_utc ASC')
    .all(calendarId) as unknown as EventRow[];
}

export function listEventsInRange(
  db: Database,
  calendarId: string,
  startMs: number,
  endMs: number,
): EventRow[] {
  return db
    .prepare(
      `SELECT * FROM events
       WHERE calendar_id = ? AND deleted = 0
         AND (recurring = 1 OR (dtend_utc > ? AND dtstart_utc < ?))
       ORDER BY dtstart_utc ASC`,
    )
    .all(calendarId, startMs, endMs) as unknown as EventRow[];
}

export function listChangedEvents(
  db: Database,
  calendarId: string,
  sinceToken: number,
): EventRow[] {
  return db
    .prepare(
      'SELECT * FROM events WHERE calendar_id = ? AND change_seq > ? ORDER BY change_seq ASC',
    )
    .all(calendarId, sinceToken) as unknown as EventRow[];
}

export function getEventByResource(
  db: Database,
  calendarId: string,
  resource: string,
): EventRow | undefined {
  return db
    .prepare('SELECT * FROM events WHERE calendar_id = ? AND resource = ?')
    .get(calendarId, resource) as EventRow | undefined;
}

export function findEventByUid(
  db: Database,
  calendarId: string,
  uid: string,
): EventRow | undefined {
  return db
    .prepare('SELECT * FROM events WHERE calendar_id = ? AND uid = ? AND deleted = 0')
    .get(calendarId, uid) as EventRow | undefined;
}

const CALENDAR_JOIN_COLUMNS = `
  c.id AS c_id, c.user_id AS c_user_id, c.slug AS c_slug, c.name AS c_name,
  c.description AS c_description, c.color AS c_color, c.timezone AS c_timezone,
  c.type AS c_type, c.source_url AS c_source_url, c.refresh_minutes AS c_refresh_minutes,
  c.sync_token AS c_sync_token, c.sort_order AS c_sort_order,
  c.last_refresh_at AS c_last_refresh_at, c.last_refresh_error AS c_last_refresh_error,
  c.created_at AS c_created_at, c.updated_at AS c_updated_at
`;

function splitEventWithCalendar(
  row: EventRow & Record<string, unknown>,
): { event: EventRow; calendar: CalendarRow } {
  const calendar: CalendarRow = {
    id: row.c_id as string,
    user_id: row.c_user_id as number,
    slug: row.c_slug as string,
    name: row.c_name as string,
    description: row.c_description as string,
    color: row.c_color as string,
    timezone: row.c_timezone as string,
    type: row.c_type as 'local' | 'subscription',
    source_url: row.c_source_url as string | null,
    refresh_minutes: row.c_refresh_minutes as number,
    sync_token: row.c_sync_token as number,
    sort_order: row.c_sort_order as number,
    last_refresh_at: row.c_last_refresh_at as number | null,
    last_refresh_error: row.c_last_refresh_error as string | null,
    created_at: row.c_created_at as number,
    updated_at: row.c_updated_at as number,
  };
  const eventData: Record<string, unknown> = { ...row };
  for (const key of Object.keys(row)) {
    if (key.startsWith('c_')) delete eventData[key];
  }
  return { event: eventData as unknown as EventRow, calendar };
}

export function getEventByIdForUser(
  db: Database,
  eventId: string,
  userId: number,
): { event: EventRow; calendar: CalendarRow } | undefined {
  const row = db
    .prepare(
      `SELECT e.*, ${CALENDAR_JOIN_COLUMNS}
       FROM events e JOIN calendars c ON c.id = e.calendar_id
       WHERE e.id = ? AND c.user_id = ?`,
    )
    .get(eventId, userId) as (EventRow & Record<string, unknown>) | undefined;
  if (!row) return undefined;
  return splitEventWithCalendar(row);
}

export function saveEvent(
  db: Database,
  calendarId: string,
  resource: string,
  raw: string,
  meta: EventMeta,
  fixedToken?: number,
): { event: EventRow; changed: boolean } {
  const etag = createHash('sha1').update(raw).digest('hex');
  return withTransaction(db, () => {
    const existing = getEventByResource(db, calendarId, resource);
    if (existing && existing.deleted === 0 && existing.etag === etag) {
      return { event: existing, changed: false };
    }

    const now = Date.now();
    const token = fixedToken ?? bumpSyncToken(db, calendarId);
    if (existing) {
      db.prepare(
        `UPDATE events SET
          uid = ?, etag = ?, raw = ?, summary = ?, description = ?, location = ?,
          dtstart_utc = ?, dtend_utc = ?, start_date = ?, end_date = ?, start_local = ?,
          end_local = ?, all_day = ?, tzid = ?, recurring = ?, rrule = ?, status = ?,
          sequence = ?, component_count = ?, reminder_minutes = ?, last_modified = ?, change_seq = ?, deleted = 0,
          updated_at = ?
         WHERE id = ?`,
      ).run(
        meta.uid,
        etag,
        raw,
        meta.summary,
        meta.description,
        meta.location,
        meta.startUtc,
        meta.endUtc,
        meta.startDate,
        meta.endDate,
        meta.startLocal,
        meta.endLocal,
        meta.allDay ? 1 : 0,
        meta.tzid,
        meta.recurring ? 1 : 0,
        meta.rrule,
        meta.status,
        meta.sequence,
        meta.componentCount,
        meta.reminderMinutes,
        meta.lastModified,
        token,
        now,
        existing.id,
      );
      return {
        event: db.prepare('SELECT * FROM events WHERE id = ?').get(existing.id) as unknown as EventRow,
        changed: true,
      };
    }

    const id = cryptoRandomId();
    db.prepare(
      `INSERT INTO events
        (id, calendar_id, resource, uid, etag, raw, summary, description, location,
         dtstart_utc, dtend_utc, start_date, end_date, start_local, end_local, all_day,
         tzid, recurring, rrule, status, sequence, component_count, reminder_minutes, last_modified,
         change_seq, deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      id,
      calendarId,
      resource,
      meta.uid,
      etag,
      raw,
      meta.summary,
      meta.description,
      meta.location,
      meta.startUtc,
      meta.endUtc,
      meta.startDate,
      meta.endDate,
      meta.startLocal,
      meta.endLocal,
      meta.allDay ? 1 : 0,
      meta.tzid,
      meta.recurring ? 1 : 0,
      meta.rrule,
      meta.status,
      meta.sequence,
      meta.componentCount,
      meta.reminderMinutes,
      meta.lastModified,
      token,
      now,
      now,
    );
    return {
      event: db.prepare('SELECT * FROM events WHERE id = ?').get(id) as unknown as EventRow,
      changed: true,
    };
  });
}

export function deleteEventRecord(
  db: Database,
  event: EventRow,
  fixedToken?: number,
): boolean {
  if (event.deleted) return false;
  return withTransaction(db, () => {
    const token = fixedToken ?? bumpSyncToken(db, event.calendar_id);
    db.prepare(
      'UPDATE events SET deleted = 1, change_seq = ?, updated_at = ? WHERE id = ?',
    ).run(token, Date.now(), event.id);
    return true;
  });
}

export function updateEventRecord(
  db: Database,
  eventId: string,
  raw: string,
  meta: EventMeta,
  fixedToken?: number,
): EventRow {
  const etag = createHash('sha1').update(raw).digest('hex');
  return withTransaction(db, () => {
    const existing = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) as
      | EventRow
      | undefined;
    if (!existing) throw new Error('Event not found');
    if (existing.etag === etag && existing.deleted === 0) return existing;
    const token = fixedToken ?? bumpSyncToken(db, existing.calendar_id);
    db.prepare(
      `UPDATE events SET
        uid = ?, etag = ?, raw = ?, summary = ?, description = ?, location = ?,
        dtstart_utc = ?, dtend_utc = ?, start_date = ?, end_date = ?, start_local = ?,
        end_local = ?, all_day = ?, tzid = ?, recurring = ?, rrule = ?, status = ?,
        sequence = ?, component_count = ?, reminder_minutes = ?, last_modified = ?, change_seq = ?, deleted = 0,
        updated_at = ?
       WHERE id = ?`,
    ).run(
      meta.uid,
      etag,
      raw,
      meta.summary,
      meta.description,
      meta.location,
      meta.startUtc,
      meta.endUtc,
      meta.startDate,
      meta.endDate,
      meta.startLocal,
      meta.endLocal,
      meta.allDay ? 1 : 0,
      meta.tzid,
      meta.recurring ? 1 : 0,
      meta.rrule,
      meta.status,
      meta.sequence,
      meta.componentCount,
      meta.reminderMinutes,
      meta.lastModified,
      token,
      Date.now(),
      eventId,
    );
    return db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) as unknown as EventRow;
  });
}

export function normalizeColor(color: string | undefined | null): string | null {
  if (!color) return null;
  const match = /^#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$/.exec(color.trim());
  return match ? `#${match[1].toLowerCase()}` : null;
}

export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return base || 'calendar';
}

function uniqueSlug(db: Database, userId: number, base: string): string {
  let slug = base;
  let suffix = 2;
  while (
    db.prepare('SELECT 1 AS x FROM calendars WHERE user_id = ? AND slug = ?').get(userId, slug)
  ) {
    slug = `${base}-${suffix++}`;
  }
  return slug;
}

export function cryptoRandomId(): string {
  return crypto.randomUUID();
}

export interface AdminUserRow extends UserRow {
  calendar_count: number;
  session_count: number;
}

export function listUsersForAdmin(db: Database): AdminUserRow[] {
  return db
    .prepare(
      `SELECT u.*,
        (SELECT COUNT(*) FROM calendars c WHERE c.user_id = u.id) AS calendar_count,
        (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id) AS session_count
       FROM users u ORDER BY u.id ASC`,
    )
    .all() as unknown as AdminUserRow[];
}

export function updateUserProfile(
  db: Database,
  userId: number,
  patch: { displayName?: string; timezone?: string; avatarColor?: string | null },
): UserRow {
  const user = getUserById(db, userId);
  if (!user) throw new Error('User not found');
  db.prepare('UPDATE users SET display_name = ?, timezone = ?, avatar_color = ? WHERE id = ?').run(
    patch.displayName?.trim().slice(0, 80) || user.display_name,
    patch.timezone !== undefined && isValidTimeZone(patch.timezone)
      ? patch.timezone
      : user.timezone,
    patch.avatarColor !== undefined ? patch.avatarColor : user.avatar_color,
    userId,
  );
  return getUserById(db, userId)!;
}

export function updateUserPassword(db: Database, userId: number, passwordHash: string): void {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
}

export function updateUserAdmin(db: Database, userId: number, isAdmin: boolean): void {
  db.prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(isAdmin ? 1 : 0, userId);
}

export function deleteUserById(db: Database, userId: number): void {
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
}

export function deleteUserSessions(db: Database, userId: number, keepTokenHash?: string): void {
  if (keepTokenHash) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(
      userId,
      keepTokenHash,
    );
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  }
}

export function deleteUserApiTokens(db: Database, userId: number): void {
  db.prepare('DELETE FROM api_tokens WHERE user_id = ?').run(userId);
}

export function countAdmins(db: Database): number {
  const row = db
    .prepare('SELECT COUNT(*) AS count FROM users WHERE is_admin = 1')
    .get() as { count: number };
  return Number(row.count);
}

/**
 * Move an event between calendars: the row keeps its id/resource on the target
 * calendar, and the old calendar gets a tombstone so sync clients remove it.
 */
export function moveEventToCalendar(
  db: Database,
  event: EventRow,
  targetCalendar: CalendarRow,
): EventRow {
  if (event.calendar_id === targetCalendar.id) return event;
  const now = Date.now();
  return withTransaction(db, () => {
    const oldToken = bumpSyncToken(db, event.calendar_id);
    const newToken = bumpSyncToken(db, targetCalendar.id);
    db.prepare('DELETE FROM events WHERE calendar_id = ? AND resource = ? AND deleted = 1').run(
      targetCalendar.id,
      event.resource,
    );
    db.prepare(
      'UPDATE events SET calendar_id = ?, change_seq = ?, updated_at = ? WHERE id = ?',
    ).run(targetCalendar.id, newToken, now, event.id);
    db.prepare(
      `INSERT INTO events
        (id, calendar_id, resource, uid, etag, raw, summary, description, location,
         dtstart_utc, dtend_utc, start_date, end_date, start_local, end_local, all_day,
         tzid, recurring, rrule, status, sequence, component_count, reminder_minutes, last_modified,
         change_seq, deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    ).run(
      cryptoRandomId(),
      event.calendar_id,
      event.resource,
      event.uid,
      event.etag,
      '',
      event.summary,
      event.description,
      event.location,
      event.dtstart_utc,
      event.dtend_utc,
      event.start_date,
      event.end_date,
      event.start_local,
      event.end_local,
      event.all_day,
      event.tzid,
      event.recurring,
      event.rrule,
      event.status,
      event.sequence,
      event.component_count,
      event.reminder_minutes,
      event.last_modified,
      oldToken,
      event.created_at,
      now,
    );
    return db.prepare('SELECT * FROM events WHERE id = ?').get(event.id) as unknown as EventRow;
  });
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export function searchEvents(
  db: Database,
  userId: number,
  query: string,
  limit: number,
  calendarIds?: string[] | null,
): (EventRow & { calendar: CalendarRow })[] {
  if (calendarIds !== undefined && calendarIds !== null && calendarIds.length === 0) {
    return [];
  }
  const escaped = escapeLike(query);
  const pattern = `%${escaped}%`;
  const hasFilter = Array.isArray(calendarIds);
  const calendarClause = hasFilter
    ? ` AND e.calendar_id IN (${calendarIds.map(() => '?').join(', ')})`
    : '';
  const params = hasFilter
    ? [userId, pattern, pattern, pattern, ...calendarIds, limit]
    : [userId, pattern, pattern, pattern, limit];
  const rows = db
    .prepare(
      `SELECT e.*, ${CALENDAR_JOIN_COLUMNS}
       FROM events e
       JOIN calendars c ON c.id = e.calendar_id
       WHERE c.user_id = ?
         AND e.deleted = 0
         AND e.status != 'CANCELLED'
         AND (e.summary LIKE ? ESCAPE '\\' OR e.description LIKE ? ESCAPE '\\' OR e.location LIKE ? ESCAPE '\\')${calendarClause}
       ORDER BY e.dtstart_utc ASC
       LIMIT ?`,
    )
    .all(...params) as unknown as (EventRow & Record<string, unknown>)[];
  return rows.map((row) => {
    const { event, calendar } = splitEventWithCalendar(row);
    return { ...event, calendar };
  });
}
