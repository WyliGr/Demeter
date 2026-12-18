import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  buildEventIcs,
  expandOccurrences,
  expandResourceIcs,
  extractMeta,
  foldIcsLines,
  preservedEventParts,
  repeatFromRrule,
  rruleForRepeat,
} from '../server/ics.ts';
import { createApp } from '../server/app.ts';
import { issueSession } from '../server/auth.ts';
import type { AppConfig } from '../server/config.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import { importIcsIntoCalendar } from '../server/imports.ts';
import { createCalendar, createUser, listActiveEvents } from '../server/store.ts';
import { zonedWallToUtc } from '../server/time.ts';

test('zoned wall times follow DST offsets', () => {
  const winter = zonedWallToUtc(
    { year: 2026, month: 1, day: 15, hour: 9, minute: 0, second: 0 },
    'Europe/Paris',
  );
  const summer = zonedWallToUtc(
    { year: 2026, month: 7, day: 15, hour: 9, minute: 0, second: 0 },
    'Europe/Paris',
  );
  assert.equal(winter, Date.UTC(2026, 0, 15, 8, 0));
  assert.equal(summer, Date.UTC(2026, 6, 15, 7, 0));
});

test('builds, parses and expands a recurring event across DST', () => {
  const now = Date.UTC(2026, 2, 1, 12, 0);
  const raw = buildEventIcs({
    uid: 'weekly@demeter',
    title: 'Standup',
    description: 'Daily sync',
    location: 'Room 2',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-03-25T09:00:00',
    endLocal: '2026-03-25T09:30:00',
    tzid: 'Europe/Paris',
    rrule: rruleForRepeat('weekly'),
    sequence: 0,
    createdAt: now,
    lastModified: now,
  });
  assert.match(raw, /RRULE:FREQ=WEEKLY/);
  assert.match(raw, /DTSTART;TZID=Europe\/Paris:20260325T090000/);
  const meta = extractMeta(raw, 'Europe/Paris');
  assert.equal(meta.summary, 'Standup');
  assert.equal(meta.recurring, true);
  const occurrences = expandOccurrences(
    raw,
    Date.UTC(2026, 2, 20),
    Date.UTC(2026, 3, 5),
    'Europe/Paris',
  );
  assert.equal(occurrences.length, 2);
  assert.equal(occurrences[0].startMs, Date.UTC(2026, 2, 25, 8, 0));
  assert.equal(occurrences[1].startMs, Date.UTC(2026, 3, 1, 7, 0));
});

test('handles all-day events', () => {
  const raw = buildEventIcs({
    uid: 'allday@demeter',
    title: 'Holiday',
    description: '',
    location: '',
    allDay: true,
    startDate: '2026-12-24',
    endDate: '2026-12-27',
    startLocal: null,
    endLocal: null,
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  const meta = extractMeta(raw, 'UTC');
  assert.equal(meta.allDay, true);
  assert.equal(meta.startDate, '2026-12-24');
  assert.equal(meta.endDate, '2026-12-27');
  assert.equal(meta.endUtc - meta.startUtc, 3 * 86_400_000);
  const occurrences = expandOccurrences(
    raw,
    Date.UTC(2026, 11, 1),
    Date.UTC(2027, 0, 1),
    'UTC',
  );
  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0].startDate, '2026-12-24');
  assert.equal(occurrences[0].endDate, '2026-12-27');
});

test('maps simple repeat rules and rejects complex ones', () => {
  assert.equal(repeatFromRrule(null), 'none');
  assert.equal(repeatFromRrule('FREQ=DAILY'), 'daily');
  assert.equal(repeatFromRrule('FREQ=WEEKLY;COUNT=4'), 'custom');
  assert.equal(repeatFromRrule('FREQ=WEEKLY;INTERVAL=2'), 'custom');
  assert.equal(rruleForRepeat('monthly'), 'FREQ=MONTHLY');
  assert.equal(rruleForRepeat('custom'), null);
});

test('folds long content lines at 75 octets', () => {
  const long = 'DESCRIPTION:' + 'é'.repeat(80);
  const folded = foldIcsLines(long);
  const lines = folded.trimEnd().split('\r\n');
  assert.ok(lines.length > 1);
  for (const line of lines) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75);
  }
  assert.equal(
    lines.map((line) => line.replace(/^\s/, '')).join(''),
    long,
  );
});

test('preserves client-only event properties when regenerating', () => {
  const raw = buildEventIcs({
    uid: 'alarm@demeter',
    title: 'With alarm',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-11-20T10:00:00',
    endLocal: '2026-11-20T11:00:00',
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
    extraLines: [
      'URL:https://example.com/meeting',
      'CATEGORIES:Work,Planning',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Reminder',
      'TRIGGER:-PT15M',
      'END:VALARM',
    ],
  });
  const parts = preservedEventParts(raw, true);
  const joined = parts.join('\r\n');
  assert.match(joined, /URL:https:\/\/example\.com\/meeting/);
  assert.match(joined, /CATEGORIES:Work,Planning/);
  assert.match(joined, /BEGIN:VALARM/);
  assert.match(joined, /TRIGGER:-PT15M/);
  assert.doesNotMatch(joined, /SUMMARY:/);
  assert.doesNotMatch(joined, /DTSTART/);
});

test('uses embedded VTIMEZONE definitions for non-IANA zones', () => {
  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Demeter Test//EN',
    'BEGIN:VTIMEZONE',
    'TZID:Custom/Zone',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0300',
    'TZOFFSETTO:+0300',
    'TZNAME:CST',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:custom-zone@demeter',
    'DTSTAMP:20260101T000000Z',
    'DTSTART;TZID=Custom/Zone:20260101T100000',
    'DTEND;TZID=Custom/Zone:20260101T110000',
    'SUMMARY:Custom zone',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const meta = extractMeta(raw, 'UTC');
  assert.equal(meta.startUtc, Date.UTC(2026, 0, 1, 7, 0));
  const occurrences = expandOccurrences(
    raw,
    Date.UTC(2025, 11, 1),
    Date.UTC(2026, 1, 1),
    'UTC',
  );
  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0].startMs, Date.UTC(2026, 0, 1, 7, 0));
});

test('writes UTC event times with a Z suffix', () => {
  const raw = buildEventIcs({
    uid: 'utc@demeter',
    title: 'UTC event',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-11-20T10:00:00',
    endLocal: '2026-11-20T11:00:00',
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  assert.match(raw, /DTSTART:20261120T100000Z/);
  assert.match(raw, /DTEND:20261120T110000Z/);
});

function tempImportDb(t: TestContext) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-ics-'));
  const db = openDatabase(dataDir);
  t.after(() => {
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });
  const user = createUser(db, {
    username: 'importer',
    displayName: 'Importer',
    passwordHash: 'x',
    timezone: 'UTC',
  });
  const calendar = createCalendar(db, user.id, { name: 'Personal', timezone: 'UTC' });
  return { db, calendar };
}

test('importIcsIntoCalendar accepts a BOM-prefixed .ics string', (t) => {
  const { db, calendar } = tempImportDb(t);
  const ics = '\uFEFF' + [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Demeter Test//EN',
    'BEGIN:VEVENT',
    'UID:bom@demeter',
    'DTSTAMP:20261126T120000Z',
    'DTSTART:20261201T100000Z',
    'DTEND:20261201T103000Z',
    'SUMMARY:BOM event',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
  const result = importIcsIntoCalendar(db, calendar, ics);
  assert.equal(result.ok, true);
  assert.equal(result.added, 1);
  const events = listActiveEvents(db, calendar.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].summary, 'BOM event');
});

test('importIcsIntoCalendar rejects .ics over MAX_IMPORT_BYTES in UTF-8 bytes', (t) => {
  const { db, calendar } = tempImportDb(t);
  const big = '€'.repeat(4 * 1024 * 1024);
  assert.ok(big.length <= 10 * 1024 * 1024);
  assert.ok(Buffer.byteLength(big, 'utf8') > 10 * 1024 * 1024);
  const result = importIcsIntoCalendar(db, calendar, big);
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /too large/);
});

const overrideBeforeMaster = [
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Demeter Test//EN',
  'BEGIN:VEVENT',
  'UID:series@demeter',
  'DTSTAMP:20261126T120000Z',
  'RECURRENCE-ID;TZID=Europe/Paris:20261202T100000',
  'DTSTART;TZID=Europe/Paris:20261202T120000',
  'DTEND;TZID=Europe/Paris:20261202T123000',
  'SUMMARY:Moved instance',
  'LOCATION:Elsewhere',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'UID:series@demeter',
  'DTSTAMP:20261126T120000Z',
  'DTSTART;TZID=Europe/Paris:20261201T100000',
  'DTEND;TZID=Europe/Paris:20261201T103000',
  'RRULE:FREQ=DAILY;COUNT=5',
  'SUMMARY:Daily standup',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
].join('\r\n');

test('expandResourceIcs selects the master VEVENT when an override comes first', () => {
  const expanded = expandResourceIcs(
    overrideBeforeMaster,
    Date.UTC(2026, 10, 30),
    Date.UTC(2026, 11, 10),
    'Europe/Paris',
  );
  assert.ok(expanded);
  assert.equal((expanded.match(/BEGIN:VEVENT/g) ?? []).length, 5);
  assert.match(expanded, /SUMMARY:Daily standup/);
  assert.doesNotMatch(expanded, /Moved instance/);
  assert.doesNotMatch(expanded, /LOCATION:Elsewhere/);
  assert.doesNotMatch(expanded, /RECURRENCE-ID/);
  assert.doesNotMatch(expanded, /RRULE/);
  assert.match(expanded, /DTSTART:20261202T110000Z/);
});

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

test('CALDAV:expand uses the master VEVENT and getcontentlength matches calendar-data', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-ics-dav-'));
  const db = openDatabase(dataDir);
  const user = createUser(db, {
    username: 'admin',
    displayName: 'Admin',
    passwordHash: 'x',
    timezone: 'Europe/Paris',
    isAdmin: true,
  });
  createCalendar(db, user.id, {
    name: 'Personal',
    color: '#2f6b4f',
    timezone: 'Europe/Paris',
  });
  const app = createApp(db, configFor(dataDir));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = `Bearer ${issueSession(db, user.id, 1)}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  const put = await fetch(`${base}/calendars/admin/personal/series.ics`, {
    method: 'PUT',
    headers: {
      Authorization: auth,
      'Content-Type': 'text/calendar',
      'If-None-Match': '*',
    },
    body: overrideBeforeMaster,
  });
  assert.equal(put.status, 201);
  await put.text();

  const report = await fetch(`${base}/calendars/admin/personal/`, {
    method: 'REPORT',
    headers: {
      Authorization: auth,
      'Content-Type': 'application/xml',
      Depth: '1',
    },
    body:
      '<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">' +
      '<D:prop><D:getcontentlength/><C:calendar-data>' +
      '<C:expand start="20261130T000000Z" end="20261210T000000Z"/>' +
      '</C:calendar-data></D:prop>' +
      '<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">' +
      '<C:time-range start="20261130T000000Z" end="20261210T000000Z"/>' +
      '</C:comp-filter></C:comp-filter></C:filter></C:calendar-query>',
  });
  assert.equal(report.status, 207);
  const xml = await report.text();

  const dataMatch = /<C:calendar-data>([\s\S]*?)<\/C:calendar-data>/.exec(xml);
  assert.ok(dataMatch, 'calendar-data missing from the REPORT response');
  const lengthMatch = /<D:getcontentlength>(\d+)<\/D:getcontentlength>/.exec(xml);
  assert.ok(lengthMatch, 'getcontentlength missing from the REPORT response');
  const decoded = dataMatch[1]
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
  assert.equal(Number(lengthMatch[1]), Buffer.byteLength(decoded, 'utf8'));
  assert.match(decoded, /SUMMARY:Daily standup/);
  assert.doesNotMatch(decoded, /Moved instance/);
  assert.doesNotMatch(decoded, /RECURRENCE-ID/);
  assert.doesNotMatch(decoded, /RRULE/);
});
