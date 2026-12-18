import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import { hashPassword } from '../server/auth.ts';
import { createCalendar, createUser } from '../server/store.ts';
import type { AppConfig } from '../server/config.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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

test('CalDAV hardening', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-hardening-'));
  const db = openDatabase(dataDir);
  const admin = createUser(db, {
    username: 'admin',
    displayName: 'Admin',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
    isAdmin: true,
  });
  createCalendar(db, admin.id, {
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

  await t.test('case-insensitive auth guard: mixed-case paths never 500', async () => {
    // /Calendars/... should return 401 when unauthenticated, never 500
    const mixedCase = await dav('/Calendars/admin/personal/', { noAuth: true });
    assert.equal(mixedCase.status, 401);

    const mixedPrincipal = await dav('/Principals/admin/', { noAuth: true });
    assert.equal(mixedPrincipal.status, 401);

    // With auth, mixed-case should also work (routes are case-sensitive but auth guard is not)
    const mixedAuth = await dav('/Calendars/admin/personal/', {
      body: '<D:propfind xmlns:D="DAV:"><D:prop><D:displayname/></D:prop></D:propfind>',
    });
    // Route matching is case-sensitive, so this may 404 — but auth should pass (not 401)
    assert.notEqual(mixedAuth.status, 401);
    assert.notEqual(mixedAuth.status, 500);
  });

  await t.test('XML depth limit: deeply nested XML handled safely', async () => {
    // Build XML nested 100 levels deep
    let deepXml = '<D:propfind xmlns:D="DAV:"><D:prop>';
    for (let i = 0; i < 100; i++) {
      deepXml += `<D:nested${i}>`;
    }
    deepXml += '<D:displayname/>';
    for (let i = 99; i >= 0; i--) {
      deepXml += `</D:nested${i}>`;
    }
    deepXml += '</D:prop></D:propfind>';

    const response = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body: deepXml,
    });
    // Should not crash — either 207 (parsed safely) or 400 (rejected), never 500
    assert.notEqual(response.status, 500);

    // Also exercise collect() depth cap via deeply nested comp-filter in calendar-query
    let deepFilter =
      '<?xml version="1.0"?><C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/></D:prop><C:filter>';
    for (let i = 0; i < 60; i++) {
      deepFilter += '<C:comp-filter name="VCALENDAR">';
    }
    deepFilter += '<C:comp-filter name="VEVENT"/>';
    for (let i = 0; i < 60; i++) {
      deepFilter += '</C:comp-filter>';
    }
    deepFilter += '</C:filter></C:calendar-query>';
    const queryResponse = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body: deepFilter,
    });
    assert.notEqual(queryResponse.status, 500);
  });

  await t.test('400-day range cap on free-busy-query', async () => {
    const start = '20260101T000000Z';
    const end = '20280101T000000Z'; // ~2 years, exceeds 400 days
    const body = `<?xml version="1.0"?>
      <C:free-busy-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <D:time-range start="${start}" end="${end}"/>
      </C:free-busy-query>`;
    const response = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body,
    });
    assert.equal(response.status, 400);
  });

  await t.test('400-day range cap on calendar-query with expand', async () => {
    const start = '20260101T000000Z';
    const end = '20280101T000000Z'; // ~2 years, exceeds 400 days
    const body = `<?xml version="1.0"?>
      <C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <D:prop><D:getetag/></D:prop>
        <C:filter>
          <C:comp-filter name="VCALENDAR">
            <C:comp-filter name="VEVENT">
              <C:time-range start="${start}" end="${end}"/>
            </C:comp-filter>
          </C:comp-filter>
        </C:filter>
        <C:expand start="${start}" end="${end}"/>
      </C:calendar-query>`;
    const response = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body,
    });
    assert.equal(response.status, 400);
  });

  await t.test('calendar-multiget with malformed href segments', async () => {
    const body = `<?xml version="1.0"?>
      <C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <D:prop><D:getetag/></D:prop>
        <D:href>/wrong/prefix/admin/personal/event.ics</D:href>
        <D:href>/calendars/admin/personal/</D:href>
        <D:href>/calendars/admin/personal/event.ics/extra</D:href>
      </C:calendar-multiget>`;
    const response = await dav('/calendars/admin/personal/', {
      method: 'REPORT',
      body,
    });
    // Should return 207 with 404 responses for malformed hrefs, never 500
    assert.equal(response.status, 207);
    const text = await response.text();
    assert.match(text, /404 Not Found/);
  });

  await t.test('index.html has no inline script and references /theme-init.js', () => {
    const projectRoot = path.resolve(__dirname, '..');
    const indexFile = path.join(projectRoot, 'index.html');
    const html = readFileSync(indexFile, 'utf8');
    // No inline <script> without src
    const inlineScripts = html.match(/<script(?![^>]*src=)[^>]*>/g);
    assert.equal(inlineScripts, null, 'index.html should not contain inline <script> tags');
    // Should reference /theme-init.js
    assert.match(html, /<script src="\/theme-init\.js"><\/script>/);
  });

  await t.test('public/theme-init.js exists', () => {
    const projectRoot = path.resolve(__dirname, '..');
    const themeInit = path.join(projectRoot, 'public', 'theme-init.js');
    assert.ok(existsSync(themeInit), 'public/theme-init.js should exist');
    const content = readFileSync(themeInit, 'utf8');
    assert.match(content, /demeter\.theme\.v1/);
    assert.match(content, /dataset\.theme/);
  });
});
