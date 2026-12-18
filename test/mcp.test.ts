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
import { createCalendar, createUser, saveEvent } from '../server/store.ts';
import { buildEventIcs, extractMeta } from '../server/ics.ts';
import type { AppConfig } from '../server/config.ts';

const TOOL_NAMES = [
  'create_event',
  'delete_event',
  'get_event',
  'get_free_busy',
  'list_calendars',
  'list_events',
  'search_events',
  'update_event',
];

const INITIALIZE_REQUEST = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'demeter-mcp-test', version: '1.0.0' },
  },
};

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

test('MCP server over Streamable HTTP', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-mcp-'));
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
  const side = createCalendar(db, admin.id, {
    name: 'Side',
    color: '#8a5f3f',
    timezone: 'UTC',
  });
  const feed = createCalendar(db, admin.id, {
    name: 'Holidays feed',
    color: '#c76b4a',
    timezone: 'UTC',
    type: 'subscription',
    sourceUrl: 'https://example.com/holidays.ics',
  });
  const feedRaw = buildEventIcs({
    uid: 'feed-event@demeter',
    title: 'Feed event',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2025-03-06T09:00:00',
    endLocal: '2025-03-06T10:00:00',
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  const feedEvent = saveEvent(db, feed.id, 'feed-event.ics', feedRaw, extractMeta(feedRaw, 'UTC')).event;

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

  async function mcpClient(apiToken: string): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${apiToken}` } },
    });
    const client = new Client({ name: 'demeter-mcp-test', version: '1.0.0' });
    await client.connect(transport);
    return client;
  }

  interface ToolCall {
    isError: boolean;
    text: string;
    json: any;
  }

  async function call(
    client: Client,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<ToolCall> {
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

  async function postMcp(headers: Record<string, string>) {
    const response = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify(INITIALIZE_REQUEST),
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

  let readWriteToken = '';
  let readOnlyToken = '';
  let revokedToken = '';
  let sprintId = '';
  let weeklyUid = '';

  await t.test('scoped API tokens can be created, listed and revoked', async () => {
    const created = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: 'MCP read-write', scope: 'read_write' },
    });
    assert.equal(created.status, 201, created.text);
    assert.match(created.json.token, /^dmt_/);
    assert.equal(created.json.apiToken.scope, 'read_write');
    assert.equal(created.json.apiToken.lastUsedAt, null);
    readWriteToken = created.json.token;

    const readOnly = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: 'MCP read-only', scope: 'read' },
    });
    assert.equal(readOnly.status, 201, readOnly.text);
    assert.equal(readOnly.json.apiToken.scope, 'read');
    readOnlyToken = readOnly.json.token;

    const temporary = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: 'MCP temporary', scope: 'read_write', expiresInDays: 7 },
    });
    assert.equal(temporary.status, 201, temporary.text);
    assert.ok(temporary.json.apiToken.expiresAt > Date.now());
    revokedToken = temporary.json.token;

    const listed = await api('/api/tokens', { token: session });
    assert.equal(listed.status, 200);
    const entry = listed.json.tokens.find(
      (token: any) => token.id === created.json.apiToken.id,
    );
    assert.ok(entry, 'created token must be listed');
    assert.equal(entry.name, 'MCP read-write');
    assert.equal(entry.scope, 'read_write');
    assert.match(entry.prefix, /^dmt_/);
    assert.equal(entry.token, undefined, 'the raw token is never listed again');

    const noName = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: '', scope: 'read' },
    });
    assert.equal(noName.status, 400);

    const badScope = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: 'nope', scope: 'admin' },
    });
    assert.equal(badScope.status, 400);

    const revoked = await api(`/api/tokens/${temporary.json.apiToken.id}`, {
      token: session,
      method: 'DELETE',
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.json.ok, true);

    const afterRevoke = await api('/api/tokens', { token: session });
    assert.ok(!afterRevoke.json.tokens.some((token: any) => token.id === temporary.json.apiToken.id));
    assert.ok(afterRevoke.json.tokens.some((token: any) => token.id === created.json.apiToken.id));

    const revokeTwice = await api(`/api/tokens/${temporary.json.apiToken.id}`, {
      token: session,
      method: 'DELETE',
    });
    assert.equal(revokeTwice.status, 404);
  });

  await t.test('MCP endpoint rejects missing, invalid, revoked and expired tokens', async () => {
    const missing = await postMcp({});
    assert.equal(missing.status, 401);
    assert.equal(missing.json.error, 'Invalid or missing API token');

    const invalid = await postMcp({ Authorization: 'Bearer dmt_definitely-not-valid' });
    assert.equal(invalid.status, 401);
    assert.equal(invalid.json.error, 'Invalid or missing API token');

    const revoked = await postMcp({ Authorization: `Bearer ${revokedToken}` });
    assert.equal(revoked.status, 401);

    const expiring = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: 'MCP expired', scope: 'read' },
    });
    assert.equal(expiring.status, 201, expiring.text);
    db.prepare('UPDATE api_tokens SET expires_at = ? WHERE id = ?').run(
      Date.now() - 60_000,
      expiring.json.apiToken.id,
    );
    const expired = await postMcp({ Authorization: `Bearer ${expiring.json.token}` });
    assert.equal(expired.status, 401);
    assert.equal(expired.json.error, 'Invalid or missing API token');

    const accepted = await postMcp({ Authorization: `Bearer ${readWriteToken}` });
    assert.equal(accepted.status, 200, accepted.text);
    assert.equal(accepted.json.result.serverInfo.name, 'demeter');
    assert.ok(accepted.json.result.capabilities.tools);

    const getAttempt = await fetch(`${base}/mcp`, {
      headers: { Authorization: `Bearer ${readWriteToken}` },
    });
    assert.equal(getAttempt.status, 405);
    const getBody: any = await getAttempt.json();
    assert.equal(getBody.error.code, -32000);

    const deleteAttempt = await fetch(`${base}/mcp`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${readWriteToken}` },
    });
    assert.equal(deleteAttempt.status, 405);
  });

  await t.test('an MCP client sees all eight tools', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const { tools } = await client.listTools();
      assert.deepEqual(
        tools.map((tool) => tool.name).sort(),
        [...TOOL_NAMES].sort(),
      );
      for (const tool of tools) {
        assert.ok(tool.description && tool.description.length > 20, `${tool.name} needs a description`);
      }
      const listEvents = tools.find((tool) => tool.name === 'list_events');
      assert.deepEqual(
        [...((listEvents?.inputSchema.required as string[]) ?? [])].sort(),
        ['end', 'start'],
      );
      const serverInfo = client.getServerVersion();
      assert.equal(serverInfo?.name, 'demeter');
    } finally {
      await client.close();
    }
  });

  await t.test('list_calendars returns every owned calendar with write access', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const result = await call(client, 'list_calendars');
      assert.equal(result.isError, false, result.text);
      const byId = new Map(result.json.calendars.map((entry: any) => [entry.id, entry]));
      const personalEntry: any = byId.get(personal.id);
      assert.ok(personalEntry);
      assert.equal(personalEntry.name, 'Personal');
      assert.equal(personalEntry.slug, personal.slug);
      assert.equal(personalEntry.type, 'local');
      assert.equal(personalEntry.writable, true);
      assert.equal(personalEntry.timezone, 'UTC');
      const feedEntry: any = byId.get(feed.id);
      assert.equal(feedEntry.type, 'subscription');
      assert.equal(feedEntry.writable, false);
    } finally {
      await client.close();
    }
  });

  await t.test('create_event and get_event round-trip', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const created = await call(client, 'create_event', {
        calendarId: personal.id,
        title: 'Sprint planning',
        start: '2025-03-03T09:00:00Z',
        end: '2025-03-03T09:30:00Z',
        description: 'Sprint planning notes',
        location: 'Room A',
        reminder: 15,
      });
      assert.equal(created.isError, false, created.text);
      sprintId = created.json.event.id;
      assert.ok(sprintId);
      assert.equal(created.json.event.calendarId, personal.id);

      const fetched = await call(client, 'get_event', { eventId: sprintId });
      assert.equal(fetched.isError, false, fetched.text);
      const event = fetched.json.event;
      assert.equal(event.title, 'Sprint planning');
      assert.equal(event.description, 'Sprint planning notes');
      assert.equal(event.location, 'Room A');
      assert.equal(event.calendarName, 'Personal');
      assert.equal(event.allDay, false);
      assert.equal(event.recurring, false);
      assert.equal(event.repeat, 'none');
      assert.equal(event.reminder, 15);
      assert.equal(event.tzid, 'UTC');
      assert.equal(event.editable, true);
      assert.equal(Date.parse(event.start), Date.parse('2025-03-03T09:00:00Z'));
      assert.equal(Date.parse(event.end), Date.parse('2025-03-03T09:30:00Z'));
      assert.match(event.rawIcs, /BEGIN:VEVENT/);
      assert.match(event.rawIcs, /TRIGGER:-PT15M/);

      const allDay = await call(client, 'create_event', {
        calendarId: personal.id,
        title: 'Company holiday',
        start: '2025-03-05',
        end: '2025-03-06',
        allDay: true,
      });
      assert.equal(allDay.isError, false, allDay.text);
      assert.equal(allDay.json.event.allDay, true);
      assert.equal(allDay.json.event.start, '2025-03-05');
      assert.equal(allDay.json.event.end, '2025-03-06');

      const weekly = await call(client, 'create_event', {
        calendarId: personal.id,
        title: 'Weekly sync',
        start: '2025-03-03T14:00:00Z',
        end: '2025-03-03T15:00:00Z',
        repeat: 'weekly',
      });
      assert.equal(weekly.isError, false, weekly.text);
      assert.equal(weekly.json.event.recurring, true);
      assert.equal(weekly.json.event.repeat, 'weekly');
      weeklyUid = weekly.json.event.uid;

      const missing = await call(client, 'get_event', { eventId: 'does-not-exist' });
      assert.equal(missing.isError, true);
      assert.match(missing.text, /not found/i);

      const badCalendar = await call(client, 'create_event', {
        calendarId: 'nope',
        title: 'Nope',
        start: '2025-03-03T09:00:00Z',
        end: '2025-03-03T10:00:00Z',
      });
      assert.equal(badCalendar.isError, true);
      assert.match(badCalendar.text, /Calendar not found/);
    } finally {
      await client.close();
    }
  });

  await t.test('list_events expands recurring events and guards the range', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const listed = await call(client, 'list_events', {
        start: '2025-03-01T00:00:00Z',
        end: '2025-04-01T00:00:00Z',
        calendarIds: [personal.id],
      });
      assert.equal(listed.isError, false, listed.text);
      assert.equal(listed.json.count, 7, JSON.stringify(listed.json.events));
      assert.equal(listed.json.events.length, 7);

      const weeklyOccurrences = listed.json.events.filter((event: any) => event.uid === weeklyUid);
      assert.equal(weeklyOccurrences.length, 5);
      assert.ok(weeklyOccurrences.every((event: any) => event.recurring === true));
      assert.deepEqual(
        weeklyOccurrences.map((event: any) => new Date(event.start).toISOString()),
        [
          '2025-03-03T14:00:00.000Z',
          '2025-03-10T14:00:00.000Z',
          '2025-03-17T14:00:00.000Z',
          '2025-03-24T14:00:00.000Z',
          '2025-03-31T14:00:00.000Z',
        ],
      );

      const starts = listed.json.events.map((event: any) =>
        event.allDay ? Date.parse(`${event.start}T00:00:00Z`) : Date.parse(event.start),
      );
      assert.deepEqual(starts, [...starts].sort((a: number, b: number) => a - b));

      const holiday = listed.json.events.find((event: any) => event.allDay);
      assert.equal(holiday.start, '2025-03-05');
      assert.equal(holiday.title, 'Company holiday');

      const single = await call(client, 'list_events', {
        start: '2025-03-10T00:00:00Z',
        end: '2025-03-11T00:00:00Z',
        calendarIds: [personal.id],
      });
      assert.equal(single.isError, false, single.text);
      assert.equal(single.json.count, 1, JSON.stringify(single.json.events));

      const tooWide = await call(client, 'list_events', {
        start: '2024-01-01T00:00:00Z',
        end: '2025-06-01T00:00:00Z',
      });
      assert.equal(tooWide.isError, true);
      assert.match(tooWide.text, /too large/i);

      const reversed = await call(client, 'list_events', {
        start: '2025-03-02T00:00:00Z',
        end: '2025-03-01T00:00:00Z',
      });
      assert.equal(reversed.isError, true);
      assert.match(reversed.text, /after start/i);

      const unknownCalendar = await call(client, 'list_events', {
        start: '2025-03-01T00:00:00Z',
        end: '2025-03-02T00:00:00Z',
        calendarIds: ['missing-calendar'],
      });
      assert.equal(unknownCalendar.isError, true);
      assert.match(unknownCalendar.text, /not available/i);
    } finally {
      await client.close();
    }
  });

  await t.test('search_events finds text and reports the next occurrence', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const created = await call(client, 'create_event', {
        calendarId: side.id,
        title: 'Recurring revenue sync',
        description: 'Quarterly numbers',
        start: '2024-01-01T09:00:00Z',
        end: '2024-01-01T10:00:00Z',
        repeat: 'weekly',
      });
      assert.equal(created.isError, false, created.text);

      const found = await call(client, 'search_events', { query: 'Sprint' });
      assert.equal(found.isError, false, found.text);
      assert.equal(found.json.count, 1);
      assert.equal(found.json.results[0].id, sprintId);

      const limited = await call(client, 'search_events', { query: 'Weekly sync', limit: 1 });
      assert.equal(limited.isError, false, limited.text);
      assert.equal(limited.json.results.length, 1);

      const recurring = await call(client, 'search_events', { query: 'Recurring revenue' });
      assert.equal(recurring.isError, false, recurring.text);
      assert.equal(recurring.json.count, 1);
      const match = recurring.json.results[0];
      assert.equal(match.recurring, true);
      assert.equal(match.repeat, 'weekly');
      assert.equal(match.calendarName, 'Side');
      assert.ok(Date.parse(match.end) > Date.now(), 'recurring matches report a future occurrence');
      assert.ok(Date.parse(match.start) > Date.now() - 8 * 86_400_000);

      const nothing = await call(client, 'search_events', { query: 'zzzz-no-such-event' });
      assert.equal(nothing.isError, false, nothing.text);
      assert.equal(nothing.json.count, 0);
    } finally {
      await client.close();
    }
  });

  await t.test('get_free_busy merges overlapping intervals', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const first = await call(client, 'create_event', {
        calendarId: work.id,
        title: 'Design review',
        start: '2025-03-03T09:00:00Z',
        end: '2025-03-03T10:00:00Z',
      });
      assert.equal(first.isError, false, first.text);
      const second = await call(client, 'create_event', {
        calendarId: work.id,
        title: 'Retro',
        start: '2025-03-03T09:30:00Z',
        end: '2025-03-03T11:00:00Z',
      });
      assert.equal(second.isError, false, second.text);

      const busy = await call(client, 'get_free_busy', {
        start: '2025-03-03T00:00:00Z',
        end: '2025-03-03T12:00:00Z',
        calendarIds: [work.id],
      });
      assert.equal(busy.isError, false, busy.text);
      assert.equal(busy.json.start, '2025-03-03T00:00:00.000Z');
      assert.equal(busy.json.end, '2025-03-03T12:00:00.000Z');
      assert.deepEqual(busy.json.busy, [
        { start: '2025-03-03T09:00:00.000Z', end: '2025-03-03T11:00:00.000Z' },
      ]);
      assert.deepEqual(busy.json.free, [
        { start: '2025-03-03T00:00:00.000Z', end: '2025-03-03T09:00:00.000Z' },
        { start: '2025-03-03T11:00:00.000Z', end: '2025-03-03T12:00:00.000Z' },
      ]);

      const empty = await call(client, 'get_free_busy', {
        start: '2025-03-05T00:00:00Z',
        end: '2025-03-05T12:00:00Z',
        calendarIds: [work.id],
      });
      assert.equal(empty.isError, false, empty.text);
      assert.deepEqual(empty.json.busy, []);
      assert.deepEqual(empty.json.free, [
        { start: '2025-03-05T00:00:00.000Z', end: '2025-03-05T12:00:00.000Z' },
      ]);
    } finally {
      await client.close();
    }
  });

  await t.test('update_event preserves omitted fields and moves calendars', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const renamed = await call(client, 'update_event', {
        eventId: sprintId,
        title: 'Sprint planning (updated)',
      });
      assert.equal(renamed.isError, false, renamed.text);
      assert.equal(renamed.json.event.title, 'Sprint planning (updated)');
      assert.equal(renamed.json.event.description, 'Sprint planning notes');
      assert.equal(renamed.json.event.location, 'Room A');
      assert.equal(renamed.json.event.reminder, 15);
      assert.equal(renamed.json.event.sequence, 1);
      assert.equal(Date.parse(renamed.json.event.start), Date.parse('2025-03-03T09:00:00Z'));

      const retimed = await call(client, 'update_event', {
        eventId: sprintId,
        start: '2025-03-04T10:00:00Z',
        end: '2025-03-04T11:00:00Z',
        reminder: 30,
      });
      assert.equal(retimed.isError, false, retimed.text);
      assert.equal(Date.parse(retimed.json.event.start), Date.parse('2025-03-04T10:00:00Z'));
      assert.equal(Date.parse(retimed.json.event.end), Date.parse('2025-03-04T11:00:00Z'));
      assert.equal(retimed.json.event.reminder, 30);
      assert.match(retimed.json.event.rawIcs, /TRIGGER:-PT30M/);
      assert.equal(retimed.json.event.title, 'Sprint planning (updated)');

      const moved = await call(client, 'update_event', { eventId: sprintId, calendarId: side.id });
      assert.equal(moved.isError, false, moved.text);
      assert.equal(moved.json.event.calendarId, side.id);
      assert.equal(moved.json.event.calendarName, 'Side');

      const inSide = await call(client, 'list_events', {
        start: '2025-03-04T00:00:00Z',
        end: '2025-03-05T00:00:00Z',
        calendarIds: [side.id],
      });
      assert.ok(inSide.json.events.some((event: any) => event.id === sprintId));

      const inPersonal = await call(client, 'list_events', {
        start: '2025-03-04T00:00:00Z',
        end: '2025-03-05T00:00:00Z',
        calendarIds: [personal.id],
      });
      assert.ok(!inPersonal.json.events.some((event: any) => event.id === sprintId));

      const unknown = await call(client, 'update_event', { eventId: 'missing-event', title: 'x' });
      assert.equal(unknown.isError, true);
      assert.match(unknown.text, /not found/i);
    } finally {
      await client.close();
    }
  });

  await t.test('delete_event soft-deletes the event', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const created = await call(client, 'create_event', {
        calendarId: work.id,
        title: 'Throwaway meeting',
        start: '2025-03-10T08:00:00Z',
        end: '2025-03-10T08:30:00Z',
      });
      assert.equal(created.isError, false, created.text);
      const throwawayId = created.json.event.id;

      const deleted = await call(client, 'delete_event', { eventId: throwawayId });
      assert.equal(deleted.isError, false, deleted.text);
      assert.equal(deleted.json.deleted, true);
      assert.equal(deleted.json.eventId, throwawayId);

      const gone = await call(client, 'get_event', { eventId: throwawayId });
      assert.equal(gone.isError, true);
      assert.match(gone.text, /not found/i);

      const listed = await call(client, 'list_events', {
        start: '2025-03-10T00:00:00Z',
        end: '2025-03-11T00:00:00Z',
        calendarIds: [work.id],
      });
      assert.equal(listed.isError, false, listed.text);
      assert.ok(!listed.json.events.some((event: any) => event.id === throwawayId));

      const twice = await call(client, 'delete_event', { eventId: throwawayId });
      assert.equal(twice.isError, true);
      assert.match(twice.text, /not found/i);
    } finally {
      await client.close();
    }
  });

  await t.test('read-only tokens can read but never write', async () => {
    const client = await mcpClient(readOnlyToken);
    try {
      const calendars = await call(client, 'list_calendars');
      assert.equal(calendars.isError, false, calendars.text);

      const listed = await call(client, 'list_events', {
        start: '2025-03-01T00:00:00Z',
        end: '2025-04-01T00:00:00Z',
      });
      assert.equal(listed.isError, false, listed.text);

      const searched = await call(client, 'search_events', { query: 'Sprint' });
      assert.equal(searched.isError, false, searched.text);

      const busy = await call(client, 'get_free_busy', {
        start: '2025-03-03T00:00:00Z',
        end: '2025-03-03T12:00:00Z',
      });
      assert.equal(busy.isError, false, busy.text);

      const fetched = await call(client, 'get_event', { eventId: sprintId });
      assert.equal(fetched.isError, false, fetched.text);
      assert.equal(fetched.json.event.title, 'Sprint planning (updated)');

      const deniedCreate = await call(client, 'create_event', {
        calendarId: personal.id,
        title: 'Should not exist',
        start: '2025-03-12T09:00:00Z',
        end: '2025-03-12T10:00:00Z',
      });
      assert.equal(deniedCreate.isError, true);
      assert.match(deniedCreate.text, /read-only/i);

      const deniedUpdate = await call(client, 'update_event', {
        eventId: sprintId,
        title: 'Should not change',
      });
      assert.equal(deniedUpdate.isError, true);
      assert.match(deniedUpdate.text, /read-only/i);

      const deniedDelete = await call(client, 'delete_event', { eventId: sprintId });
      assert.equal(deniedDelete.isError, true);
      assert.match(deniedDelete.text, /read-only/i);

      const unchanged = await call(client, 'get_event', { eventId: sprintId });
      assert.equal(unchanged.isError, false, unchanged.text);
      assert.equal(unchanged.json.event.title, 'Sprint planning (updated)');
    } finally {
      await client.close();
    }
  });

  await t.test('subscription calendars reject every write', async () => {
    const client = await mcpClient(readWriteToken);
    try {
      const deniedCreate = await call(client, 'create_event', {
        calendarId: feed.id,
        title: 'Should not exist',
        start: '2025-03-07T09:00:00Z',
        end: '2025-03-07T10:00:00Z',
      });
      assert.equal(deniedCreate.isError, true);
      assert.match(deniedCreate.text, /read-only/i);

      const deniedUpdate = await call(client, 'update_event', {
        eventId: feedEvent.id,
        title: 'Should not change',
      });
      assert.equal(deniedUpdate.isError, true);
      assert.match(deniedUpdate.text, /read-only/i);

      const deniedDelete = await call(client, 'delete_event', { eventId: feedEvent.id });
      assert.equal(deniedDelete.isError, true);
      assert.match(deniedDelete.text, /read-only/i);

      const fetched = await call(client, 'get_event', { eventId: feedEvent.id });
      assert.equal(fetched.isError, false, fetched.text);
      assert.equal(fetched.json.event.title, 'Feed event');
      assert.equal(fetched.json.event.editable, false);
      assert.equal(fetched.json.event.calendarId, feed.id);
    } finally {
      await client.close();
    }
  });

  await t.test('per-token calendar allowlist restricts every MCP tool', async () => {
    // Reject invalid or empty calendarIds on token creation.
    const emptyRes = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: 'Empty scope', scope: 'read_write', calendarIds: [] },
    });
    assert.equal(emptyRes.status, 400);

    const unknownRes = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: 'Unknown cal', scope: 'read_write', calendarIds: ['nonexistent-id'] },
    });
    assert.equal(unknownRes.status, 400);

    // Create a token restricted strictly to the Personal calendar.
    const restrictedRes = await api('/api/tokens', {
      token: session,
      method: 'POST',
      body: { name: 'Personal only', scope: 'read_write', calendarIds: [personal.id] },
    });
    assert.equal(restrictedRes.status, 201, restrictedRes.text);
    assert.deepEqual(restrictedRes.json.apiToken.calendarIds, [personal.id]);
    const restrictedToken = restrictedRes.json.token as string;
    const restrictedId = restrictedRes.json.apiToken.id as string;

    // Seed an event in Work (which the restricted token must NOT see) and one in Personal.
    const fullClient = await mcpClient(readWriteToken);
    let workEventId = '';
    let personalEventId = '';
    try {
      const workCreated = await call(fullClient, 'create_event', {
        calendarId: work.id,
        title: 'Secret work board',
        start: '2025-04-10T10:00:00Z',
        end: '2025-04-10T11:00:00Z',
      });
      assert.equal(workCreated.isError, false, workCreated.text);
      workEventId = workCreated.json.event.id;

      const personalCreated = await call(fullClient, 'create_event', {
        calendarId: personal.id,
        title: 'Secret personal dentist',
        start: '2025-04-10T14:00:00Z',
        end: '2025-04-10T15:00:00Z',
      });
      assert.equal(personalCreated.isError, false, personalCreated.text);
      personalEventId = personalCreated.json.event.id;
    } finally {
      await fullClient.close();
    }

    const client = await mcpClient(restrictedToken);
    try {
      // list_calendars exposes only Personal.
      const listedCals = await call(client, 'list_calendars', {});
      assert.equal(listedCals.isError, false, listedCals.text);
      assert.deepEqual(
        listedCals.json.calendars.map((c: { id: string }) => c.id),
        [personal.id],
      );

      // list_events returns only Personal events and rejects explicit Work calendarId.
      const listedEvents = await call(client, 'list_events', {
        start: '2025-04-10T00:00:00Z',
        end: '2025-04-11T00:00:00Z',
      });
      assert.equal(listedEvents.isError, false, listedEvents.text);
      assert.deepEqual(
        listedEvents.json.events.map((e: { id: string }) => e.id),
        [personalEventId],
      );

      const deniedList = await call(client, 'list_events', {
        start: '2025-04-10T00:00:00Z',
        end: '2025-04-11T00:00:00Z',
        calendarIds: [work.id],
      });
      assert.equal(deniedList.isError, true);

      // get_event hides Work events.
      const deniedGet = await call(client, 'get_event', { eventId: workEventId });
      assert.equal(deniedGet.isError, true);
      assert.match(deniedGet.text, /not found/i);

      const allowedGet = await call(client, 'get_event', { eventId: personalEventId });
      assert.equal(allowedGet.isError, false, allowedGet.text);

      // search_events only finds Personal events.
      const searched = await call(client, 'search_events', { query: 'Secret' });
      assert.equal(searched.isError, false, searched.text);
      assert.deepEqual(
        searched.json.results.map((e: { id: string }) => e.id),
        [personalEventId],
      );

      // get_free_busy only includes Personal busy intervals and rejects Work.
      const fb = await call(client, 'get_free_busy', {
        start: '2025-04-10T09:00:00Z',
        end: '2025-04-10T16:00:00Z',
      });
      assert.equal(fb.isError, false, fb.text);
      assert.deepEqual(fb.json.busy, [
        { start: '2025-04-10T14:00:00.000Z', end: '2025-04-10T15:00:00.000Z' },
      ]);

      const deniedFb = await call(client, 'get_free_busy', {
        start: '2025-04-10T09:00:00Z',
        end: '2025-04-10T16:00:00Z',
        calendarIds: [work.id],
      });
      assert.equal(deniedFb.isError, true);

      // create_event, update_event (edit & move), delete_event reject Work.
      const deniedCreate = await call(client, 'create_event', {
        calendarId: work.id,
        title: 'Blocked work event',
        start: '2025-04-11T10:00:00Z',
        end: '2025-04-11T11:00:00Z',
      });
      assert.equal(deniedCreate.isError, true);

      const deniedUpdate = await call(client, 'update_event', {
        eventId: workEventId,
        title: 'Tampered',
      });
      assert.equal(deniedUpdate.isError, true);

      const deniedMove = await call(client, 'update_event', {
        eventId: personalEventId,
        calendarId: work.id,
      });
      assert.equal(deniedMove.isError, true);

      const deniedDelete = await call(client, 'delete_event', { eventId: workEventId });
      assert.equal(deniedDelete.isError, true);

      // PATCH /api/tokens/:id updates the allowlist live without regenerating the key.
      const patchRes = await api(`/api/tokens/${restrictedId}`, {
        token: session,
        method: 'PATCH',
        body: { calendarIds: [personal.id, work.id] },
      });
      assert.equal(patchRes.status, 200, patchRes.text);
      assert.deepEqual(patchRes.json.apiToken.calendarIds, [personal.id, work.id]);

      const expandedCals = await call(client, 'list_calendars', {});
      assert.equal(expandedCals.isError, false, expandedCals.text);
      assert.deepEqual(
        expandedCals.json.calendars.map((c: { id: string }) => c.id).sort(),
        [personal.id, work.id].sort(),
      );

      const nowAllowedGet = await call(client, 'get_event', { eventId: workEventId });
      assert.equal(nowAllowedGet.isError, false, nowAllowedGet.text);

      // Resetting calendarIds to null exposes all calendars again (including subscription feed).
      const resetRes = await api(`/api/tokens/${restrictedId}`, {
        token: session,
        method: 'PATCH',
        body: { calendarIds: null },
      });
      assert.equal(resetRes.status, 200, resetRes.text);
      assert.equal(resetRes.json.apiToken.calendarIds, null);

      const allCals = await call(client, 'list_calendars', {});
      assert.equal(allCals.isError, false, allCals.text);
      const allIds = allCals.json.calendars.map((c: { id: string }) => c.id);
      assert.ok(allIds.includes(personal.id));
      assert.ok(allIds.includes(work.id));
      assert.ok(allIds.includes(feed.id));
    } finally {
      await client.close();
    }
  });
});
