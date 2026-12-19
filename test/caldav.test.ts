import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import { hashPassword } from '../server/auth.ts';
import { createCalendar, createUser } from '../server/store.ts';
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

async function listen(server: http.Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return (server.address() as AddressInfo).port;
}

test('CalDAV server end to end', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-caldav-'));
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
  const app = createApp(db, configFor(dataDir));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = basicAuth('admin', 'secret123');

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function api(
    pathname: string,
    options: { token?: string; method?: string; body?: unknown } = {},
  ): Promise<{ status: number; json: any; text: string }> {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${base}${pathname}`, {
      method: options.method ?? 'GET',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await response.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: response.status, json, text };
  }

  async function dav(
    pathname: string,
    options: {
      method?: string;
      depth?: string;
      body?: string;
      headers?: Record<string, string>;
      noAuth?: boolean;
    } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      ...(options.noAuth ? {} : { Authorization: auth }),
      ...(options.body ? { 'Content-Type': 'application/xml' } : {}),
      ...(options.depth ? { Depth: options.depth } : {}),
      ...options.headers,
    };
    return fetch(`${base}${pathname}`, {
      method: options.method ?? 'PROPFIND',
      headers,
      body: options.body,
    });
  }

  await t.test('discovery and authentication', async () => {
    const unauthenticated = await dav('/', {
      depth: '0',
      noAuth: true,
      body: '<D:propfind xmlns:D="DAV:"><D:prop><D:current-user-principal/></D:prop></D:propfind>',
    });
    assert.equal(unauthenticated.status, 401);
    assert.match(unauthenticated.headers.get('www-authenticate') ?? '', /Basic/);

    const wellKnown = await fetch(`${base}/.well-known/caldav`, { redirect: 'manual' });
    assert.ok([301, 302].includes(wellKnown.status));
    assert.equal(wellKnown.headers.get('location'), '/');

    const options = await fetch(`${base}/`, { method: 'OPTIONS' });
    assert.equal(options.status, 200);
    assert.match(options.headers.get('dav') ?? '', /calendar-access/);

    const root = await dav('/', {
      depth: '0',
      body: '<D:propfind xmlns:D="DAV:"><D:prop><D:current-user-principal/><D:resourcetype/></D:prop></D:propfind>',
    });
    assert.equal(root.status, 207);
    const rootXml = await root.text();
    assert.match(rootXml, /\/principals\/admin\//);

    const principal = await dav('/principals/admin/', {
      body: '<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:resourcetype/><C:calendar-home-set/></D:prop></D:propfind>',
    });
    assert.equal(principal.status, 207);
    assert.match(await principal.text(), /\/calendars\/admin\//);

    const home = await dav('/calendars/admin/', {
      depth: '1',
      body: '<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:resourcetype/><D:displayname/><C:supported-calendar-component-set/><D:sync-token/></D:prop></D:propfind>',
    });
    assert.equal(home.status, 207);
    const homeXml = await home.text();
    assert.match(homeXml, /\/calendars\/admin\/personal\//);
    assert.match(homeXml, /supported-calendar-component-set/);
  });

  await t.test('event CRUD, reports and if-match', async () => {
    const eventRaw = buildEventIcs({
      uid: 'meeting@demeter',
      title: 'Planning meeting',
      description: 'Walk through the roadmap',
      location: 'Room 1',
      allDay: false,
      startDate: null,
      endDate: null,
      startLocal: '2026-11-20T10:00:00',
      endLocal: '2026-11-20T11:00:00',
      tzid: 'UTC',
      rrule: null,
      sequence: 0,
      createdAt: Date.UTC(2026, 10, 1),
      lastModified: Date.UTC(2026, 10, 1),
    });

    const created = await dav('/calendars/admin/personal/meeting.ics', {
      method: 'PUT',
      body: eventRaw,
      headers: { 'Content-Type': 'text/calendar', 'If-None-Match': '*' },
    });
    assert.equal(created.status, 201);
    const etag = created.headers.get('etag');
    assert.ok(etag);

    const get = await fetch(`${base}/calendars/admin/personal/meeting.ics`, {
      headers: { Authorization: auth },
    });
    assert.equal(get.status, 200);
    assert.match(await get.text(), /SUMMARY:Planning meeting/);

    const propfind = await dav('/calendars/admin/personal/meeting.ics', {
      body: '<D:propfind xmlns:D="DAV:"><D:prop><D:getetag/><D:getcontenttype/></D:prop></D:propfind>',
    });
    assert.equal(propfind.status, 207);
    assert.match(await propfind.text(), /Planning meeting|getetag/);

    const query = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      depth: '1',
      body:
        '<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="20261101T000000Z" end="20261201T000000Z"/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>',
    });
    assert.equal(query.status, 207);
    const queryXml = await query.text();
    assert.match(queryXml, /meeting\.ics/);
    assert.match(queryXml, /Planning meeting/);

    const multiget = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body:
        '<C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><D:href>/calendars/admin/personal/meeting.ics</D:href><D:href>/calendars/admin/personal/missing.ics</D:href></C:calendar-multiget>',
    });
    assert.equal(multiget.status, 207);
    const multigetXml = await multiget.text();
    assert.match(multigetXml, /Planning meeting/);
    assert.match(multigetXml, /404 Not Found/);

    const updatedRaw = buildEventIcs({
      uid: 'meeting@demeter',
      title: 'Planning meeting updated',
      description: '',
      location: '',
      allDay: false,
      startDate: null,
      endDate: null,
      startLocal: '2026-11-20T10:30:00',
      endLocal: '2026-11-20T11:30:00',
      tzid: 'UTC',
      rrule: null,
      sequence: 1,
      createdAt: Date.UTC(2026, 10, 1),
      lastModified: Date.UTC(2026, 10, 2),
    });
    const updated = await dav('/calendars/admin/personal/meeting.ics', {
      method: 'PUT',
      body: updatedRaw,
      headers: { 'Content-Type': 'text/calendar', 'If-Match': etag! },
    });
    assert.equal(updated.status, 204);
    const nextEtag = updated.headers.get('etag');
    assert.ok(nextEtag && nextEtag !== etag);

    const stale = await dav('/calendars/admin/personal/meeting.ics', {
      method: 'PUT',
      body: updatedRaw,
      headers: { 'Content-Type': 'text/calendar', 'If-Match': etag! },
    });
    assert.equal(stale.status, 412);

    const calendarPropfind = await dav('/calendars/admin/personal/', {
      body: '<D:propfind xmlns:D="DAV:"><D:prop><D:sync-token/></D:prop></D:propfind>',
    });
    const calendarXml = await calendarPropfind.text();
    const token = /<D:sync-token>([^<]+)<\/D:sync-token>/.exec(calendarXml)?.[1];
    assert.ok(token);

    const removed = await dav('/calendars/admin/personal/meeting.ics', {
      method: 'DELETE',
      headers: { 'If-Match': nextEtag! },
    });
    assert.equal(removed.status, 204);

    const sync = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body: `<D:sync-collection xmlns:D="DAV:"><D:sync-token>${token}</D:sync-token><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>`,
    });
    assert.equal(sync.status, 207);
    assert.match(await sync.text(), /404 Not Found/);

    const invalidToken = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body: `<D:sync-collection xmlns:D="DAV:"><D:sync-token>urn:demeter:sync:${personal.id}:9999</D:sync-token><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>`,
    });
    assert.equal(invalidToken.status, 403);

    const missing = await fetch(`${base}/calendars/admin/personal/meeting.ics`, {
      headers: { Authorization: auth },
    });
    assert.equal(missing.status, 404);
  });

  await t.test('MKCALENDAR and PROPPATCH', async () => {
    const made = await dav('/calendars/admin/work/', {
      method: 'MKCALENDAR',
      body:
        '<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:ICAL="http://apple.com/ns/ical/"><D:set><D:prop><D:displayname>Work</D:displayname><ICAL:calendar-color>#3f6f8a</ICAL:calendar-color></D:prop></D:set></C:mkcalendar>',
    });
    assert.equal(made.status, 201);
    const home = await dav('/calendars/admin/', {
      depth: '1',
      body: '<D:propfind xmlns:D="DAV:"><D:prop><D:displayname/></D:prop></D:propfind>',
    });
    assert.match(await home.text(), /Work/);

    const patched = await dav('/calendars/admin/work/', {
      method: 'PROPPATCH',
      body:
        '<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop><D:displayname>Deep work</D:displayname></D:prop></D:set></D:propertyupdate>',
    });
    assert.equal(patched.status, 207);
    const homeAgain = await dav('/calendars/admin/', {
      depth: '1',
      body: '<D:propfind xmlns:D="DAV:"><D:prop><D:displayname/></D:prop></D:propfind>',
    });
    assert.match(await homeAgain.text(), /Deep work/);
  });

  await t.test('ICS subscriptions expose read-only calendars', async () => {
    const feedIcs = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Demeter Test//EN',
      'BEGIN:VEVENT',
      'UID:feed-event@example.com',
      'DTSTAMP:20260101T000000Z',
      'DTSTART:20261224T100000Z',
      'DTEND:20261224T110000Z',
      'SUMMARY:Feed event',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const feed = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/calendar' });
      res.end(feedIcs);
    });
    const feedPort = await listen(feed);
    t.after(() => new Promise<void>((resolve) => feed.close(() => resolve())));

    const login = await api('/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'secret123' },
    });
    assert.equal(login.status, 200);
    const token = login.json.token as string;

    const created = await api('/api/subscriptions', {
      token,
      method: 'POST',
      body: {
        name: 'Feed',
        url: `http://127.0.0.1:${feedPort}/feed.ics`,
        color: '#b5523a',
      },
    });
    assert.equal(created.status, 201);
    assert.equal(created.json.refresh.ok, true);
    assert.equal(created.json.calendar.type, 'subscription');

    const query = await dav('/calendars/admin/feed/', {
      method: 'REPORT',
      body:
        '<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VEVENT"><C:time-range start="20261201T000000Z" end="20270101T000000Z"/></C:comp-filter></C:filter></C:calendar-query>',
    });
    assert.equal(query.status, 207);
    assert.match(await query.text(), /Feed event/);

    const writeAttempt = await dav('/calendars/admin/feed/blocked.ics', {
      method: 'PUT',
      body: buildEventIcs({
        uid: 'blocked@demeter',
        title: 'Blocked',
        description: '',
        location: '',
        allDay: false,
        startDate: null,
        endDate: null,
        startLocal: '2026-12-01T10:00:00',
        endLocal: '2026-12-01T11:00:00',
        tzid: 'UTC',
        rrule: null,
        sequence: 0,
        createdAt: 0,
        lastModified: 0,
      }),
      headers: { 'Content-Type': 'text/calendar' },
    });
    assert.equal(writeAttempt.status, 403);

    const calendars = await api('/api/calendars', { token });
    assert.ok(calendars.json.calendars.some((calendar: any) => calendar.type === 'subscription'));
  });

  await t.test('web API validates all-day dates and signs up accounts', async () => {
    const login = await api('/api/login', {
      method: 'POST',
      body: { username: 'admin', password: 'secret123' },
    });
    const token = login.json.token as string;

    const invalid = await api('/api/events', {
      token,
      method: 'POST',
      body: {
        calendarId: personal.id,
        title: 'Impossible date',
        allDay: true,
        start: '2026-02-30',
        end: '2026-03-02',
      },
    });
    assert.equal(invalid.status, 400);

    const allDay = await api('/api/events', {
      token,
      method: 'POST',
      body: {
        calendarId: personal.id,
        title: 'All day test',
        allDay: true,
        start: '2026-12-24',
        end: '2026-12-27',
      },
    });
    assert.equal(allDay.status, 201);
    const events = await api(
      `/api/events?start=${encodeURIComponent('2026-12-01T00:00:00Z')}&end=${encodeURIComponent('2027-01-01T00:00:00Z')}`,
      { token },
    );
    const found = events.json.events.find((event: any) => event.title === 'All day test');
    assert.ok(found);
    assert.equal(found.allDay, true);
    assert.equal(found.start, '2026-12-24');
    assert.equal(found.end, '2026-12-27');

    const signup = await api('/api/signup', {
      method: 'POST',
      body: {
        username: 'second',
        password: 'secondpass123',
        displayName: 'Second User',
        timezone: 'Europe/Paris',
      },
    });
    assert.equal(signup.status, 201);
    const secondCalendars = await api('/api/calendars', { token: signup.json.token });
    assert.equal(secondCalendars.json.calendars.length, 1);
    assert.equal(secondCalendars.json.calendars[0].name, 'Personal');
  });
});
