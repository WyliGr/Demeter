import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import { hashPassword } from '../server/auth.ts';
import {
  createCalendar,
  createUser,
  saveEvent,
  type CalendarRow,
} from '../server/store.ts';
import { buildEventIcs, extractMeta } from '../server/ics.ts';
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

test('atomic event move and tombstone UNIQUE fix', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-event-move-'));
  const db = openDatabase(dataDir);
  const admin = createUser(db, {
    username: 'admin',
    displayName: 'Admin',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
    isAdmin: true,
  });
  const calA = createCalendar(db, admin.id, { name: 'Alpha', timezone: 'UTC' });
  const calB = createCalendar(db, admin.id, { name: 'Beta', timezone: 'UTC' });
  const feed = createCalendar(db, admin.id, {
    name: 'Feed',
    timezone: 'UTC',
    type: 'subscription',
    sourceUrl: 'https://example.com/feed.ics',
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
    options: { token?: string; method?: string; body?: unknown } = {},
  ): Promise<{ status: number; json: any; text: string }> {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    let body: string | undefined;
    if (options.body !== undefined) {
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
    return { status: response.status, json, text };
  }

  const login = await api('/api/login', {
    method: 'POST',
    body: { username: 'admin', password: 'secret123' },
  });
  assert.equal(login.status, 200, login.text);
  const session = login.json.token as string;

  const tokenCreated = await api('/api/tokens', {
    token: session,
    method: 'POST',
    body: { name: 'event-move', scope: 'read_write' },
  });
  assert.equal(tokenCreated.status, 201, tokenCreated.text);
  const apiToken = tokenCreated.json.token as string;

  async function mcpClient(): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${apiToken}` } },
    });
    const client = new Client({ name: 'demeter-mcp-test', version: '1.0.0' });
    await client.connect(transport);
    return client;
  }

  async function call(
    client: Client,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<{ isError: boolean; text: string; json: any }> {
    const result = (await client.callTool({ name, arguments: args })) as {
      content?: Array<{ type: string; text?: string }>;
      isError?: boolean;
    };
    const part = (result.content ?? []).find((entry) => entry.type === 'text');
    const text = part?.text ?? '';
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { isError: Boolean(result.isError), text, json };
  }

  function eventRow(eventId: string) {
    return db.prepare('SELECT * FROM events WHERE id = ?').get(eventId) as any;
  }

  function createConflictingEvent(calendar: CalendarRow, resource: string): void {
    const raw = buildEventIcs({
      uid: `conflict-${resource}@demeter`,
      title: 'Conflicting event',
      description: '',
      location: '',
      allDay: false,
      startDate: null,
      endDate: null,
      startLocal: '2026-12-08T15:00:00',
      endLocal: '2026-12-08T16:00:00',
      tzid: 'UTC',
      rrule: null,
      sequence: 0,
      createdAt: 0,
      lastModified: 0,
    });
    saveEvent(db, calendar.id, resource, raw, extractMeta(raw, 'UTC'));
  }

  const eventBody = {
    title: 'Movable meeting',
    start: '2026-12-08T15:00:00.000Z',
    end: '2026-12-08T16:00:00.000Z',
    tzid: 'UTC',
  };

  async function createApiEvent(calendarId: string): Promise<string> {
    const created = await api('/api/events', {
      token: session,
      method: 'POST',
      body: { calendarId, ...eventBody },
    });
    assert.equal(created.status, 201, created.text);
    return created.json.event.id as string;
  }

  async function apiEventTitle(eventId: string): Promise<string> {
    const row = eventRow(eventId);
    assert.ok(row, 'event row must exist');
    return row.summary as string;
  }

  await t.test('API: moving an event A -> B -> A succeeds without UNIQUE crash', async () => {
    const eventId = await createApiEvent(calA.id);

    const toB = await api(`/api/events/${eventId}`, {
      token: session,
      method: 'PUT',
      body: { ...eventBody, calendarId: calB.id },
    });
    assert.equal(toB.status, 200, toB.text);
    assert.equal(toB.json.event.calendarId, calB.id);

    const backToA = await api(`/api/events/${eventId}`, {
      token: session,
      method: 'PUT',
      body: { ...eventBody, calendarId: calA.id },
    });
    assert.equal(backToA.status, 200, backToA.text);
    assert.equal(backToA.json.event.calendarId, calA.id);

    const row = eventRow(eventId);
    assert.equal(row.calendar_id, calA.id);
    assert.equal(row.deleted, 0);

    // And once more A -> B to prove the cycle is repeatable.
    const again = await api(`/api/events/${eventId}`, {
      token: session,
      method: 'PUT',
      body: { ...eventBody, calendarId: calB.id },
    });
    assert.equal(again.status, 200, again.text);
    assert.equal(again.json.event.calendarId, calB.id);
  });

  await t.test('API: failed update+move leaves no partial edit', async (t2) => {
    await t2.test('read-only target calendar', async () => {
      const eventId = await createApiEvent(calA.id);
      const res = await api(`/api/events/${eventId}`, {
        token: session,
        method: 'PUT',
        body: { ...eventBody, title: 'Partial edit', calendarId: feed.id },
      });
      assert.equal(res.status, 403, res.text);
      assert.equal(await apiEventTitle(eventId), 'Movable meeting');
      assert.equal(eventRow(eventId).calendar_id, calA.id);
    });

    await t2.test('non-existent target calendar', async () => {
      const eventId = await createApiEvent(calA.id);
      const res = await api(`/api/events/${eventId}`, {
        token: session,
        method: 'PUT',
        body: { ...eventBody, title: 'Partial edit', calendarId: 'no-such-calendar' },
      });
      assert.equal(res.status, 404, res.text);
      assert.equal(await apiEventTitle(eventId), 'Movable meeting');
      assert.equal(eventRow(eventId).calendar_id, calA.id);
    });

    await t2.test('conflicting target calendar', async () => {
      const eventId = await createApiEvent(calA.id);
      createConflictingEvent(calB, eventRow(eventId).resource);
      const res = await api(`/api/events/${eventId}`, {
        token: session,
        method: 'PUT',
        body: { ...eventBody, title: 'Partial edit', calendarId: calB.id },
      });
      assert.equal(res.status, 409, res.text);
      assert.equal(await apiEventTitle(eventId), 'Movable meeting');
      assert.equal(eventRow(eventId).calendar_id, calA.id);
    });
  });

  await t.test('MCP: moving an event A -> B -> A succeeds without UNIQUE crash', async () => {
    const client = await mcpClient();
    try {
      const created = await call(client, 'create_event', {
        calendarId: calA.id,
        title: 'Movable meeting',
        start: '2026-12-08T15:00:00Z',
        end: '2026-12-08T16:00:00Z',
      });
      assert.equal(created.isError, false, created.text);
      const eventId = created.json.event.id as string;

      const toB = await call(client, 'update_event', { eventId, calendarId: calB.id });
      assert.equal(toB.isError, false, toB.text);
      assert.equal(toB.json.event.calendarId, calB.id);

      const backToA = await call(client, 'update_event', { eventId, calendarId: calA.id });
      assert.equal(backToA.isError, false, backToA.text);
      assert.equal(backToA.json.event.calendarId, calA.id);

      const row = eventRow(eventId);
      assert.equal(row.calendar_id, calA.id);
      assert.equal(row.deleted, 0);
    } finally {
      await client.close();
    }
  });

  await t.test('MCP: failed update+move leaves no partial edit', async (t2) => {
    const client = await mcpClient();
    try {
      await t2.test('read-only target calendar', async () => {
        const created = await call(client, 'create_event', {
          calendarId: calA.id,
          title: 'Movable meeting',
          start: '2026-12-08T15:00:00Z',
          end: '2026-12-08T16:00:00Z',
        });
        assert.equal(created.isError, false, created.text);
        const eventId = created.json.event.id as string;

        const res = await call(client, 'update_event', {
          eventId,
          title: 'Partial edit',
          calendarId: feed.id,
        });
        assert.equal(res.isError, true);
        assert.match(res.text, /read-only calendar/);

        const fetched = await call(client, 'get_event', { eventId });
        assert.equal(fetched.isError, false, fetched.text);
        assert.equal(fetched.json.event.title, 'Movable meeting');
        assert.equal(fetched.json.event.calendarId, calA.id);
      });

      await t2.test('non-existent target calendar', async () => {
        const created = await call(client, 'create_event', {
          calendarId: calA.id,
          title: 'Movable meeting',
          start: '2026-12-08T15:00:00Z',
          end: '2026-12-08T16:00:00Z',
        });
        assert.equal(created.isError, false, created.text);
        const eventId = created.json.event.id as string;

        const res = await call(client, 'update_event', {
          eventId,
          title: 'Partial edit',
          calendarId: 'no-such-calendar',
        });
        assert.equal(res.isError, true);
        assert.match(res.text, /Target calendar not found/);

        const fetched = await call(client, 'get_event', { eventId });
        assert.equal(fetched.isError, false, fetched.text);
        assert.equal(fetched.json.event.title, 'Movable meeting');
        assert.equal(fetched.json.event.calendarId, calA.id);
      });

      await t2.test('conflicting target calendar', async () => {
        const created = await call(client, 'create_event', {
          calendarId: calA.id,
          title: 'Movable meeting',
          start: '2026-12-08T15:00:00Z',
          end: '2026-12-08T16:00:00Z',
        });
        assert.equal(created.isError, false, created.text);
        const eventId = created.json.event.id as string;
        createConflictingEvent(calB, eventRow(eventId).resource);

        const res = await call(client, 'update_event', {
          eventId,
          title: 'Partial edit',
          calendarId: calB.id,
        });
        assert.equal(res.isError, true);
        assert.match(res.text, /already has this event/);

        const fetched = await call(client, 'get_event', { eventId });
        assert.equal(fetched.isError, false, fetched.text);
        assert.equal(fetched.json.event.title, 'Movable meeting');
        assert.equal(fetched.json.event.calendarId, calA.id);
      });
    } finally {
      await client.close();
    }
  });
});
