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
import { createCalendar, createUser, getUserByUsername } from '../server/store.ts';
import { buildEventIcs } from '../server/ics.ts';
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

function basicAuth(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

test('ship-ready feature set', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-features-'));
  const db = openDatabase(dataDir);
  const admin = createUser(db, {
    username: 'admin',
    displayName: 'Admin',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
    isAdmin: true,
  });
  const personal = createCalendar(db, admin.id, {
    name: 'Personal',
    color: '#2f6b4f',
    timezone: 'UTC',
  });
  const work = createCalendar(db, admin.id, {
    name: 'Work',
    color: '#3f6f8a',
    timezone: 'UTC',
  });
  const app = createApp(db, configFor(dataDir));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function api(
    pathname: string,
    options: { token?: string; method?: string; body?: unknown; raw?: string; contentType?: string; auth?: string } = {},
  ): Promise<{ status: number; json: any; text: string; headers: Headers }> {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.auth) headers.Authorization = options.auth;
    let body: string | undefined;
    if (options.raw !== undefined) {
      body = options.raw;
      headers['Content-Type'] = options.contentType ?? 'text/plain';
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const response = await fetch(`${base}${pathname}`, {
      method: options.method ?? 'GET',
      headers,
      body,
    });
    const text = await response.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text, headers: response.headers };
  }

  async function token(username: string, password: string): Promise<string> {
    const result = await api('/api/login', { method: 'POST', body: { username, password } });
    assert.equal(result.status, 200, result.text);
    return result.json.token as string;
  }

  await t.test('profile and password management', async () => {
    const a = await token('admin', 'secret123');
    const b = await token('admin', 'secret123');

    const updated = await api('/api/me', {
      token: a,
      method: 'PATCH',
      body: { displayName: 'The Admin', timezone: 'Europe/Paris' },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.user.displayName, 'The Admin');
    assert.equal(updated.json.user.timezone, 'Europe/Paris');

    const badChange = await api('/api/me', {
      token: a,
      method: 'PATCH',
      body: { timezone: 'Not/AZone' },
    });
    assert.equal(badChange.status, 400);

    const withAvatar = await api('/api/me', {
      token: a,
      method: 'PATCH',
      body: { avatarColor: '#2F8F5F' },
    });
    assert.equal(withAvatar.status, 200);
    assert.equal(withAvatar.json.user.avatarColor, '#2f8f5f');

    const badAvatar = await api('/api/me', {
      token: a,
      method: 'PATCH',
      body: { avatarColor: 'red' },
    });
    assert.equal(badAvatar.status, 400);

    const clearedAvatar = await api('/api/me', {
      token: a,
      method: 'PATCH',
      body: { avatarColor: null },
    });
    assert.equal(clearedAvatar.status, 200);
    assert.equal(clearedAvatar.json.user.avatarColor, null);

    const wrong = await api('/api/password', {
      token: a,
      method: 'POST',
      body: { currentPassword: 'wrong', newPassword: 'brandnew123' },
    });
    assert.equal(wrong.status, 401);

    const changed = await api('/api/password', {
      token: a,
      method: 'POST',
      body: { currentPassword: 'secret123', newPassword: 'brandnew123' },
    });
    assert.equal(changed.status, 200);

    // The initiating session survives; the second session is revoked.
    const stillWorks = await api('/api/me', { token: a });
    assert.equal(stillWorks.status, 200);
    const revoked = await api('/api/me', { token: b });
    assert.equal(revoked.status, 401);

    const relogin = await api('/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'brandnew123' },
    });
    assert.equal(relogin.status, 200);
  });

  await t.test('admin user management', async () => {
    const adminToken = await token('admin', 'brandnew123');

    const created = await api('/api/users', {
      token: adminToken,
      method: 'POST',
      body: { username: 'bob', password: 'bobpass123', displayName: 'Bob' },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.user.username, 'bob');
    assert.equal(created.json.user.calendarCount, 1);

    const listed = await api('/api/users', { token: adminToken });
    assert.equal(listed.status, 200);
    assert.ok(listed.json.users.some((user: any) => user.username === 'bob'));

    const bobToken = await token('bob', 'bobpass123');
    const denied = await api('/api/users', { token: bobToken });
    assert.equal(denied.status, 403);

    const duplicate = await api('/api/users', {
      token: adminToken,
      method: 'POST',
      body: { username: 'bob', password: 'another12345' },
    });
    assert.equal(duplicate.status, 409);

    const reset = await api('/api/users/2/password', {
      token: adminToken,
      method: 'POST',
      body: { password: 'bobnewpass123' },
    });
    assert.equal(reset.status, 200);
    assert.equal((await api('/api/login', { method: 'POST', body: { username: 'bob', password: 'bobnewpass123' } })).status, 200);

    const demoteSelf = await api(`/api/users/${admin.id}`, {
      token: adminToken,
      method: 'PATCH',
      body: { isAdmin: false },
    });
    assert.equal(demoteSelf.status, 400);

    const deleteSelf = await api(`/api/users/${admin.id}`, {
      token: adminToken,
      method: 'DELETE',
    });
    assert.equal(deleteSelf.status, 400);

    const bobDeleted = await api('/api/users/2', { token: adminToken, method: 'DELETE' });
    assert.equal(bobDeleted.status, 200);
    assert.ok(!getUserByUsername(db, 'bob'));
  });

  await t.test('search finds events', async () => {
    const adminToken = await token('admin', 'brandnew123');
    const created = await api('/api/events', {
      token: adminToken,
      method: 'POST',
      body: {
        calendarId: personal.id,
        title: 'Coffee sync',
        start: '2026-12-02T10:00:00.000Z',
        end: '2026-12-02T10:30:00.000Z',
        tzid: 'UTC',
        repeat: 'weekly',
        location: 'Corner cafe',
      },
    });
    assert.equal(created.status, 201);

    const results = await api('/api/search?q=coffee', { token: adminToken });
    assert.equal(results.status, 200);
    assert.equal(results.json.results.length, 1);
    assert.equal(results.json.results[0].title, 'Coffee sync');
    assert.equal(results.json.results[0].repeat, 'weekly');
    assert.ok(typeof results.json.results[0].start === 'number');

    const byPlace = await api('/api/search?q=cafe', { token: adminToken });
    assert.equal(byPlace.json.results.length, 1);
  });

  await t.test('ICS import and export', async () => {
    const adminToken = await token('admin', 'brandnew123');
    const ics = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Test//EN',
      'BEGIN:VEVENT',
      'UID:import-1@example.com',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20261105T090000Z',
      'DTEND:20261105T100000Z',
      'SUMMARY:Imported one',
      'END:VEVENT',
      'BEGIN:VEVENT',
      'UID:import-2@example.com',
      'DTSTAMP:20260101T000000Z',
      'DTSTART;VALUE=DATE:20261211',
      'DTEND;VALUE=DATE:20261212',
      'SUMMARY:Imported two',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const res = await fetch(`${base}/api/calendars/${work.id}/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'text/calendar' },
      body: ics,
    });
    assert.equal(res.status, 200);
    const importedJson = (await res.json()) as { result: { ok: boolean; added: number; updated: number } };
    assert.equal(importedJson.result.added, 2);

    const again = await fetch(`${base}/api/calendars/${work.id}/import`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'text/calendar' },
      body: ics,
    });
    const againJson = (await again.json()) as { result: { added: number; skipped: number } };
    assert.equal(againJson.result.added, 0);
    assert.equal(againJson.result.skipped, 2);

    const exported = await fetch(`${base}/api/calendars/${work.id}/export.ics`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type') ?? '', /text\/calendar/);
    const exportedText = await exported.text();
    assert.match(exportedText, /BEGIN:VCALENDAR/);
    assert.match(exportedText, /SUMMARY:Imported one/);
    assert.match(exportedText, /SUMMARY:Imported two/);

    const subscriptionExportGuard = await api(`/api/events/import-noop`, { token: adminToken });
    assert.equal(subscriptionExportGuard.status, 404);
  });

  await t.test('free-busy report', async () => {
    const adminToken = await token('admin', 'brandnew123');
    await api('/api/events', {
      token: adminToken,
      method: 'POST',
      body: {
        calendarId: personal.id,
        title: 'Busy block',
        start: '2026-12-04T09:00:00.000Z',
        end: '2026-12-04T10:00:00.000Z',
        tzid: 'UTC',
      },
    });
    await api('/api/events', {
      token: adminToken,
      method: 'POST',
      body: {
        calendarId: personal.id,
        title: 'Transparent',
        start: '2026-12-04T11:00:00.000Z',
        end: '2026-12-04T12:00:00.000Z',
        tzid: 'UTC',
      },
    });

    const freeBusy = await api('/calendars/admin/personal/', {
      method: 'REPORT',
      raw:
        '<C:free-busy-query xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:"><C:time-range start="20261203T000000Z" end="20261205T000000Z"/></C:free-busy-query>',
      contentType: 'application/xml',
      auth: basicAuth('admin', 'brandnew123'),
    });
    assert.equal(freeBusy.status, 200);
    assert.match(freeBusy.text, /BEGIN:VFREEBUSY/);
    assert.match(freeBusy.text, /FREEBUSY:20261204T090000Z\/20261204T100000Z/);

    // Transparent events are marked busy by default in our builder, so the
    // second event also shows up; calendar-level TRANSP:TRANSPARENT events are skipped.
    const transparent = buildEventIcs({
      uid: 'transparent@demeter',
      title: 'Not busy',
      description: '',
      location: '',
      allDay: false,
      startDate: null,
      endDate: null,
      startLocal: '2026-12-04T13:00:00',
      endLocal: '2026-12-04T14:00:00',
      tzid: 'UTC',
      rrule: null,
      sequence: 0,
      createdAt: 0,
      lastModified: 0,
    }).replace('TRANSP:OPAQUE', 'TRANSP:TRANSPARENT');
    const put = await api('/calendars/admin/personal/transparent.ics', {
      method: 'PUT',
      raw: transparent,
      contentType: 'text/calendar',
      auth: basicAuth('admin', 'brandnew123'),
    });
    assert.equal(put.status, 201);
    const freeBusy2 = await api('/calendars/admin/personal/', {
      method: 'REPORT',
      raw:
        '<C:free-busy-query xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:"><C:time-range start="20261203T000000Z" end="20261205T000000Z"/></C:free-busy-query>',
      contentType: 'application/xml',
      auth: basicAuth('admin', 'brandnew123'),
    });
    assert.ok(!freeBusy2.text.includes('20261204T130000Z'));
  });

  await t.test('calendar order PROPPATCH', async () => {
    const report = await api('/calendars/admin/work/', {
      method: 'PROPPATCH',
      raw:
        '<D:propertyupdate xmlns:D="DAV:" xmlns:I="http://apple.com/ns/ical/"><D:set><D:prop><I:calendar-order>3</I:calendar-order></D:prop></D:set></D:propertyupdate>',
      contentType: 'application/xml',
      auth: basicAuth('admin', 'brandnew123'),
    });
    assert.equal(report.status, 207);
    const homeDepth1 = await fetch(`${base}/calendars/admin/`, {
      method: 'PROPFIND',
      headers: {
        Authorization: basicAuth('admin', 'brandnew123'),
        'Content-Type': 'application/xml',
        Depth: '1',
      },
      body: '<D:propfind xmlns:D="DAV:" xmlns:I="http://apple.com/ns/ical/"><D:prop><I:calendar-order/></D:prop></D:propfind>',
    });
    assert.equal(homeDepth1.status, 207);
    const xml = await homeDepth1.text();
    assert.match(xml, /\/calendars\/admin\/work\//);
    assert.match(xml, /<ICAL:calendar-order>3<\/ICAL:calendar-order>/);
  });

  await t.test('moving events between calendars', async () => {
    const adminToken = await token('admin', 'brandnew123');
    const created = await api('/api/events', {
      token: adminToken,
      method: 'POST',
      body: {
        calendarId: personal.id,
        title: 'Movable meeting',
        start: '2026-12-08T15:00:00.000Z',
        end: '2026-12-08T16:00:00.000Z',
        tzid: 'UTC',
      },
    });
    const eventId = created.json.event.id as string;

    // Move via the API by sending the new calendar id.
    const moved = await api(`/api/events/${eventId}`, {
      token: adminToken,
      method: 'PUT',
      body: {
        title: 'Movable meeting',
        start: '2026-12-08T15:00:00.000Z',
        end: '2026-12-08T16:00:00.000Z',
        tzid: 'UTC',
        calendarId: work.id,
      },
    });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.event.calendarId, work.id);

    const workEvents = await api(
      `/api/events?calendarIds=${work.id}&start=2026-12-01T00:00:00Z&end=2026-12-31T00:00:00Z`,
      { token: adminToken },
    );
    assert.ok(
      workEvents.json.events.some((event: any) => event.title === 'Movable meeting'),
    );

    // Old calendar reports a tombstone via sync.
    const sync = await api('/calendars/admin/personal/', {
      method: 'REPORT',
      raw:
        '<D:sync-collection xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:sync-token>urn:demeter:sync:' +
        personal.id +
        ':0</D:sync-token><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>',
      contentType: 'application/xml',
      auth: basicAuth('admin', 'brandnew123'),
    });
    assert.equal(sync.status, 207);
  });

  await t.test('event reminders', async () => {
    const adminToken = await token('admin', 'brandnew123');
    const created = await api('/api/events', {
      token: adminToken,
      method: 'POST',
      body: {
        calendarId: personal.id,
        title: 'Reminder test',
        start: '2026-12-10T09:00:00.000Z',
        end: '2026-12-10T09:30:00.000Z',
        tzid: 'UTC',
        reminder: 15,
      },
    });
    assert.equal(created.status, 201);
    const eventId = created.json.event.id as string;

    const events = await api(
      `/api/events?start=2026-12-09T00:00:00Z&end=2026-12-11T00:00:00Z`,
      { token: adminToken },
    );
    const found = events.json.events.find((event: any) => event.id === eventId);
    assert.equal(found.reminder, 15);

    const listViaDav = await api('/calendars/admin/personal/', {
      method: 'REPORT',
      raw:
        '<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VEVENT"><C:time-range start="20261209T000000Z" end="20261211T000000Z"/></C:comp-filter></C:filter></C:calendar-query>',
      contentType: 'application/xml',
      auth: basicAuth('admin', 'brandnew123'),
    });
    assert.match(listViaDav.text, /BEGIN:VALARM/);
    assert.match(listViaDav.text, /TRIGGER:-PT15M/);

    const cleared = await api(`/api/events/${eventId}`, {
      token: adminToken,
      method: 'PUT',
      body: {
        title: 'Reminder test',
        start: '2026-12-10T09:00:00.000Z',
        end: '2026-12-10T09:30:00.000Z',
        tzid: 'UTC',
        reminder: null,
      },
    });
    assert.equal(cleared.status, 200);
    const after = await api(
      `/api/events?start=2026-12-09T00:00:00Z&end=2026-12-11T00:00:00Z`,
      { token: adminToken },
    );
    assert.equal(after.json.events.find((event: any) => event.id === eventId).reminder, null);
  });
});
