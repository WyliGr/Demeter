import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import { hashPassword } from '../server/auth.ts';
import { createCalendar, createUser } from '../server/store.ts';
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

function dailySeries(uid: string, extra: string[] = []): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Demeter Test//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    'DTSTAMP:20261126T120000Z',
    'DTSTART;TZID=Europe/Paris:20261201T100000',
    'DTEND;TZID=Europe/Paris:20261201T103000',
    'RRULE:FREQ=DAILY;COUNT=5',
    ...extra,
    'SUMMARY:Daily standup',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');
}

const QUERY = (expand: boolean): string =>
  `<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">` +
  `<D:prop><D:getetag/><C:calendar-data>${
    expand ? '<C:expand start="20261130T000000Z" end="20261210T000000Z"/>' : ''
  }</C:calendar-data></D:prop>` +
  `<C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">` +
  `<C:time-range start="20261130T000000Z" end="20261210T000000Z"/>` +
  `</C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`;

test('CalDAV client compatibility', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-compat-'));
  const db = openDatabase(dataDir);
  const user = createUser(db, {
    username: 'admin',
    displayName: 'Admin',
    passwordHash: await hashPassword('secret123'),
    timezone: 'Europe/Paris',
    isAdmin: true,
  });
  createCalendar(db, user.id, { name: 'Personal', color: '#2f6b4f', timezone: 'Europe/Paris' });
  const app = createApp(db, configFor(dataDir));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = `Basic ${Buffer.from('admin:secret123', 'utf8').toString('base64')}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function dav(
    pathname: string,
    options: { method?: string; body?: string; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: auth,
      ...(options.body ? { 'Content-Type': 'application/xml' } : {}),
      ...options.headers,
    };
    return fetch(`${base}${pathname}`, {
      method: options.method ?? 'PROPFIND',
      headers,
      body: options.body,
    });
  }

  await t.test('expand returns one VEVENT per occurrence without RRULE', async () => {
    const put = await dav('/calendars/admin/personal/daily.ics', {
      method: 'PUT',
      body: dailySeries('daily@demeter'),
      headers: { 'Content-Type': 'text/calendar', 'If-None-Match': '*' },
    });
    assert.equal(put.status, 201);

    const report = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body: QUERY(true),
      headers: { Depth: '1' },
    });
    assert.equal(report.status, 207);
    const xml = (await report.text()).replace(/&quot;/g, '"');
    assert.equal((xml.match(/BEGIN:VEVENT/g) ?? []).length, 5);
    assert.doesNotMatch(xml, /RRULE/);
    assert.match(xml, /DTSTART:20261201T090000Z/);
    assert.match(xml, /DTSTART:20261205T090000Z/);
    assert.doesNotMatch(xml, /DTSTART:20261206T090000Z/);
  });

  await t.test('expand emits compact all-day dates', async () => {
    const allDay = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Demeter Test//EN',
      'BEGIN:VEVENT',
      'UID:birthday@demeter',
      'DTSTAMP:20261126T120000Z',
      'DTSTART;VALUE=DATE:20261205',
      'DTEND;VALUE=DATE:20261206',
      'RRULE:FREQ=YEARLY',
      'SUMMARY:Anniversaire',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ].join('\r\n');
    const put = await dav('/calendars/admin/personal/birthday.ics', {
      method: 'PUT',
      body: allDay,
      headers: { 'Content-Type': 'text/calendar', 'If-None-Match': '*' },
    });
    assert.equal(put.status, 201);

    const report = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body: QUERY(true),
      headers: { Depth: '1' },
    });
    const xml = await report.text();
    assert.match(xml, /DTSTART;VALUE=DATE:20261205/);
    assert.match(xml, /DTEND;VALUE=DATE:20261206/);
    assert.doesNotMatch(xml, /VALUE=DATE:\d{4}-\d{2}-\d{2}/);
  });

  await t.test('expand honours EXDATE', async () => {
    const put = await dav('/calendars/admin/personal/exdate.ics', {
      method: 'PUT',
      body: dailySeries('exdate@demeter', ['EXDATE;TZID=Europe/Paris:20261203T100000']),
      headers: { 'Content-Type': 'text/calendar', 'If-None-Match': '*' },
    });
    assert.equal(put.status, 201);

    const report = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body: QUERY(true),
      headers: { Depth: '1' },
    });
    const xml = await report.text();
    const start = xml.indexOf('/exdate.ics');
    assert.ok(start > 0, 'the exdate resource is missing from the report');
    const exdateXml = xml.slice(start);
    assert.doesNotMatch(exdateXml, /DTSTART:20261203T090000Z/);
    assert.match(exdateXml, /DTSTART:20261204T090000Z/);
  });

  await t.test('without expand the series is returned as the master object', async () => {
    const report = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body: QUERY(false),
      headers: { Depth: '1' },
    });
    const xml = await report.text();
    assert.equal((xml.match(/BEGIN:VEVENT/g) ?? []).length, 3);
    assert.match(xml, /RRULE:FREQ=DAILY/);
    assert.match(xml, /RRULE:FREQ=YEARLY/);
  });

  await t.test('a second resource with the same UID is rejected', async () => {
    const duplicate = await dav('/calendars/admin/personal/daily-copy.ics', {
      method: 'PUT',
      body: dailySeries('daily@demeter'),
      headers: { 'Content-Type': 'text/calendar', 'If-None-Match': '*' },
    });
    assert.equal(duplicate.status, 403);
    const body = await duplicate.text();
    assert.match(body, /no-uid-conflict/);
    assert.match(body, /\/calendars\/admin\/personal\/daily\.ics/);

    const original = await fetch(`${base}/calendars/admin/personal/daily.ics`, {
      headers: { Authorization: auth },
    });
    assert.equal(original.status, 200);
    await original.text();

    const copy = await fetch(`${base}/calendars/admin/personal/daily-copy.ics`, {
      headers: { Authorization: auth },
    });
    assert.equal(copy.status, 404);
    await copy.text();
  });

  await t.test('rewriting the same resource keeps its own UID', async () => {
    const rewrite = await dav('/calendars/admin/personal/daily.ics', {
      method: 'PUT',
      body: dailySeries('daily@demeter').replace('Daily standup', 'Daily standup v2'),
      headers: { 'Content-Type': 'text/calendar' },
    });
    assert.equal(rewrite.status, 204);
  });

  await t.test('PUT with a changed UID on an existing resource is rejected', async () => {
    const put = await dav('/calendars/admin/personal/mutation.ics', {
      method: 'PUT',
      body: dailySeries('mutation@demeter'),
      headers: { 'Content-Type': 'text/calendar', 'If-None-Match': '*' },
    });
    assert.equal(put.status, 201);

    const changed = await dav('/calendars/admin/personal/mutation.ics', {
      method: 'PUT',
      body: dailySeries('mutated@demeter').replace('Daily standup', 'Changed summary'),
      headers: { 'Content-Type': 'text/calendar' },
    });
    assert.equal(changed.status, 403);
    const body = await changed.text();
    assert.match(body, /valid-calendar-data/);

    const original = await fetch(`${base}/calendars/admin/personal/mutation.ics`, {
      headers: { Authorization: auth },
    });
    assert.equal(original.status, 200);
    const xml = await original.text();
    assert.match(xml, /UID:mutation@demeter/);
    assert.match(xml, /SUMMARY:Daily standup/);
    assert.doesNotMatch(xml, /mutated@demeter/);
    assert.doesNotMatch(xml, /Changed summary/);
  });

  await t.test('unsupported properties do not become D:unknown', async () => {
    const report = await dav('/principals/admin/', {
      body:
        '<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop>' +
        '<D:displayname/><C:schedule-inbox-URL/><D:quota-used-bytes/></D:prop></D:propfind>',
    });
    assert.equal(report.status, 207);
    const xml = await report.text();
    assert.doesNotMatch(xml, /unknown/);
    assert.match(xml, /schedule-inbox-URL/);
    assert.match(xml, /quota-used-bytes/);
  });

  await t.test('calendar slugs cannot escape the calendar home', async () => {
    const hidden = await dav('/calendars/admin/.hidden', { method: 'MKCALENDAR' });
    assert.equal(hidden.status, 400);
    await hidden.text();

    const traversal = await dav('/calendars/admin/%2E%2E', { method: 'MKCALENDAR' });
    assert.ok([400, 404].includes(traversal.status));
    await traversal.text();
    const ok = await dav('/calendars/admin/new-cal', { method: 'MKCALENDAR' });
    assert.equal(ok.status, 201);
    await ok.text();
  });
});
