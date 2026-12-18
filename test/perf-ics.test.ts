import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import { hashPassword, issueApiToken, authenticateApiToken } from '../server/auth.ts';
import {
  createCalendar,
  createUser,
  saveEvent,
  listEventsInRange,
} from '../server/store.ts';
import { buildEventIcs, extractMeta, expandOccurrences, vtimezoneComponent } from '../server/ics.ts';
import type { AppConfig } from '../server/config.ts';

function configFor(dataDir: string): AppConfig {
  return {
    dataDir,
    port: 0,
    host: '127.0.0.1',
    appName: 'Demeter Test',
    appVersion: 'test',
    publicUrl: '',
    adminUsername: 'admin',
    adminPassword: 'secret123',
    adminPasswordFromEnv: true,
    allowSignup: true,
    allowPrivateFeeds: true,
    trustProxy: false,
    sessionDays: 30,
    subscriptionMinutes: 15,
    distDir: path.join(dataDir, 'no-dist'),
  };
}

test('listEventsInRange returns overlapping non-recurring and recurring, excludes out-of-range', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-perf-'));
  const db = openDatabase(dataDir);
  t.after(() => {
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  const user = createUser(db, {
    username: 'alice',
    displayName: 'Alice',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
  });
  const cal = createCalendar(db, user.id, { name: 'Personal', timezone: 'UTC' });

  const rangeStart = Date.UTC(2026, 0, 10);
  const rangeEnd = Date.UTC(2026, 0, 20);

  // Overlapping non-recurring event
  const raw1 = buildEventIcs({
    uid: 'overlap@demeter',
    title: 'Overlapping',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-01-15T10:00:00',
    endLocal: '2026-01-15T11:00:00',
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  saveEvent(db, cal.id, 'overlap.ics', raw1, extractMeta(raw1, 'UTC'));

  // Out-of-range non-recurring event
  const raw2 = buildEventIcs({
    uid: 'outside@demeter',
    title: 'Outside',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-02-01T10:00:00',
    endLocal: '2026-02-01T11:00:00',
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  saveEvent(db, cal.id, 'outside.ics', raw2, extractMeta(raw2, 'UTC'));

  // Recurring event (always included regardless of range)
  const raw3 = buildEventIcs({
    uid: 'recurring@demeter',
    title: 'Recurring',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-01-01T09:00:00',
    endLocal: '2026-01-01T09:30:00',
    tzid: 'UTC',
    rrule: 'FREQ=DAILY',
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  saveEvent(db, cal.id, 'recurring.ics', raw3, extractMeta(raw3, 'UTC'));

  const results = listEventsInRange(db, cal.id, rangeStart, rangeEnd);
  const uids = results.map((e) => e.uid).sort();
  assert.deepEqual(uids, ['overlap@demeter', 'recurring@demeter']);
});

test('non-numeric SEQUENCE parses to 0 and saves without DB error', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-perf-'));
  const db = openDatabase(dataDir);
  t.after(() => {
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  const user = createUser(db, {
    username: 'bob',
    displayName: 'Bob',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
  });
  const cal = createCalendar(db, user.id, { name: 'Personal', timezone: 'UTC' });

  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    'BEGIN:VEVENT',
    'UID:badseq@demeter',
    'DTSTAMP:20260101T000000Z',
    'DTSTART:20260115T100000Z',
    'DTEND:20260115T110000Z',
    'SUMMARY:Bad Sequence',
    'SEQUENCE:abc',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const meta = extractMeta(raw, 'UTC');
  assert.equal(meta.sequence, 0);

  const { event, changed } = saveEvent(db, cal.id, 'badseq.ics', raw, meta);
  assert.equal(changed, true);
  assert.equal(event.sequence, 0);

  // Also test empty SEQUENCE
  const rawEmpty = raw.replace('SEQUENCE:abc', 'SEQUENCE:');
  const metaEmpty = extractMeta(rawEmpty, 'UTC');
  assert.equal(metaEmpty.sequence, 0);
  const { event: eventEmpty } = saveEvent(db, cal.id, 'badseq2.ics', rawEmpty, metaEmpty);
  assert.equal(eventEmpty.sequence, 0);
});

test('recurrence override with floating RECURRENCE-ID resolves in master TZID', (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-perf-'));
  const db = openDatabase(dataDir);
  t.after(() => {
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  // Master event in America/New_York (with VTIMEZONE), calendar fallbackTz is UTC.
  // Override has floating RECURRENCE-ID (no TZID) — must resolve in master's TZID.
  const tzBlock = vtimezoneComponent('America/New_York');
  assert.ok(tzBlock, 'Expected VTIMEZONE for America/New_York');

  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    tzBlock,
    'BEGIN:VEVENT',
    'UID:tzoverride@demeter',
    'DTSTAMP:20260101T000000Z',
    'DTSTART;TZID=America/New_York:20260115T090000',
    'DTEND;TZID=America/New_York:20260115T100000',
    'RRULE:FREQ=DAILY',
    'SUMMARY:Master',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'UID:tzoverride@demeter',
    'DTSTAMP:20260101T000000Z',
    'RECURRENCE-ID:20260116T090000',
    'DTSTART;TZID=America/New_York:20260116T140000',
    'DTEND;TZID=America/New_York:20260116T150000',
    'SUMMARY:Override',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  // Expand with fallbackTz=UTC (different from master TZID America/New_York)
  const rangeStart = Date.UTC(2026, 0, 15);
  const rangeEnd = Date.UTC(2026, 0, 18);
  const occurrences = expandOccurrences(raw, rangeStart, rangeEnd, 'UTC');

  // Should have 3 occurrences: Jan 15 (master), Jan 16 (override), Jan 17 (master)
  // The floating RECURRENCE-ID 20260116T090000 resolves in America/New_York = 14:00 UTC,
  // matching the master's Jan 16 occurrence at 09:00 EST = 14:00 UTC.
  // The override replaces that master occurrence with DTSTART 14:00 EST = 19:00 UTC.
  assert.equal(occurrences.length, 3);
  const overrideOcc = occurrences.find((o) => o.isOverride);
  assert.ok(overrideOcc, 'Expected an override occurrence');
  // Override DTSTART is 2026-01-16 14:00 America/New_York (EST) = 19:00 UTC
  assert.equal(overrideOcc.startMs, Date.UTC(2026, 0, 16, 19, 0));

  // Verify no duplicate master occurrence at 14:00 UTC on Jan 16
  const jan16Occurrences = occurrences.filter(
    (o) => o.startMs >= Date.UTC(2026, 0, 16) && o.startMs < Date.UTC(2026, 0, 17),
  );
  assert.equal(jan16Occurrences.length, 1, 'Expected exactly one occurrence on Jan 16');
});

test('touchApiToken throttles writes within 60s', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-perf-'));
  const db = openDatabase(dataDir);
  t.after(() => {
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  const user = createUser(db, {
    username: 'carol',
    displayName: 'Carol',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
  });

  const { token } = issueApiToken(db, user.id, { name: 'test', scope: 'read' });

  // First auth: last_used_at is null, should write
  const auth1 = authenticateApiToken(db, token);
  assert.ok(auth1);

  const row1 = db.prepare('SELECT last_used_at FROM api_tokens WHERE id = ?').get(auth1.tokenId) as {
    last_used_at: number;
  };
  assert.ok(row1.last_used_at !== null);
  const firstTouch = row1.last_used_at;

  // Second auth within 60s: should NOT rewrite last_used_at
  const auth2 = authenticateApiToken(db, token);
  assert.ok(auth2);

  const row2 = db.prepare('SELECT last_used_at FROM api_tokens WHERE id = ?').get(auth2.tokenId) as {
    last_used_at: number;
  };
  assert.equal(row2.last_used_at, firstTouch);

  // Backdate last_used_at by >60s: next auth must update it
  const stale = firstTouch - 120_000;
  db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?').run(stale, auth1.tokenId);
  const auth3 = authenticateApiToken(db, token);
  assert.ok(auth3);
  const row3 = db.prepare('SELECT last_used_at FROM api_tokens WHERE id = ?').get(auth3.tokenId) as {
    last_used_at: number;
  };
  assert.ok(row3.last_used_at > stale);
});

test('GET /api/events deduplicates calendarIds', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-perf-'));
  const db = openDatabase(dataDir);
  const user = createUser(db, {
    username: 'dave',
    displayName: 'Dave',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
  });
  const cal1 = createCalendar(db, user.id, { name: 'Cal1', timezone: 'UTC' });
  const cal2 = createCalendar(db, user.id, { name: 'Cal2', timezone: 'UTC' });
  const raw = buildEventIcs({
    uid: 'dedup@demeter',
    title: 'Dedup Check',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-06-15T10:00:00',
    endLocal: '2026-06-15T11:00:00',
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  saveEvent(db, cal1.id, 'dedup.ics', raw, extractMeta(raw, 'UTC'));

  const app = createApp(db, configFor(dataDir));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  // Login to get session token
  const loginRes = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'dave', password: 'secret123' }),
  });
  const loginJson = (await loginRes.json()) as { token: string };

  // Request with duplicate calendarIds
  const res = await fetch(
    `${base}/api/events?start=2026-01-01T00:00:00Z&end=2026-12-31T23:59:59Z&calendarIds=${cal1.id},${cal1.id},${cal2.id},${cal2.id}`,
    { headers: { Authorization: `Bearer ${loginJson.token}` } },
  );
  assert.equal(res.status, 200);
  const json = (await res.json()) as { events: { title: string }[] };
  assert.equal(json.events.length, 1);
  assert.equal(json.events[0].title, 'Dedup Check');
});
