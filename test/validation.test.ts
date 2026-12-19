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

test('validation consistency', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-validation-'));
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
    body: { name: 'validation', scope: 'read_write' },
  });
  assert.equal(tokenCreated.status, 201, tokenCreated.text);
  const apiToken = tokenCreated.json.token as string;

  async function mcpClient(): Promise<Client> {
    const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${apiToken}` } },
    });
    const client = new Client({ name: 'demeter-validation-test', version: '1.0.0' });
    await client.connect(transport);
    return client;
  }

  async function toolRejected(
    client: Client,
    name: string,
    args: Record<string, unknown>,
  ): Promise<boolean> {
    try {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
      };
      return Boolean(result.isError);
    } catch {
      return true;
    }
  }

  await t.test('calendar color validation', async () => {
    const badCreate = await api('/api/calendars', {
      token: session,
      method: 'POST',
      body: { name: 'Bad', color: 'not-a-color' },
    });
    assert.equal(badCreate.status, 400);
    assert.match(badCreate.json.error, /color/i);

    const badHex = await api('/api/calendars', {
      token: session,
      method: 'POST',
      body: { name: 'Bad', color: '#xyz' },
    });
    assert.equal(badHex.status, 400);

    const goodCreate = await api('/api/calendars', {
      token: session,
      method: 'POST',
      body: { name: 'Good', color: '#A1B2C3' },
    });
    assert.equal(goodCreate.status, 201, goodCreate.text);
    assert.equal(goodCreate.json.calendar.color, '#a1b2c3');

    const noColor = await api('/api/calendars', {
      token: session,
      method: 'POST',
      body: { name: 'No color' },
    });
    assert.equal(noColor.status, 201, noColor.text);

    const badUpdate = await api(`/api/calendars/${personal.id}`, {
      token: session,
      method: 'PATCH',
      body: { color: 'not-a-color' },
    });
    assert.equal(badUpdate.status, 400);
    assert.match(badUpdate.json.error, /color/i);

    const badHexUpdate = await api(`/api/calendars/${personal.id}`, {
      token: session,
      method: 'PATCH',
      body: { color: '#xyz' },
    });
    assert.equal(badHexUpdate.status, 400);

    const goodUpdate = await api(`/api/calendars/${personal.id}`, {
      token: session,
      method: 'PATCH',
      body: { color: '#0F1E2D' },
    });
    assert.equal(goodUpdate.status, 200, goodUpdate.text);
    assert.equal(goodUpdate.json.calendar.color, '#0f1e2d');
  });

  await t.test('avatarColor validation on PATCH /me', async () => {
    const bad = await api('/api/me', {
      token: session,
      method: 'PATCH',
      body: { avatarColor: 'not-a-color' },
    });
    assert.equal(bad.status, 400);

    const badHex = await api('/api/me', {
      token: session,
      method: 'PATCH',
      body: { avatarColor: '#xyz' },
    });
    assert.equal(badHex.status, 400);

    const set = await api('/api/me', {
      token: session,
      method: 'PATCH',
      body: { avatarColor: '#2F8F5F' },
    });
    assert.equal(set.status, 200, set.text);
    assert.equal(set.json.user.avatarColor, '#2f8f5f');

    const clearedNull = await api('/api/me', {
      token: session,
      method: 'PATCH',
      body: { avatarColor: null },
    });
    assert.equal(clearedNull.status, 200, clearedNull.text);
    assert.equal(clearedNull.json.user.avatarColor, null);

    const setAgain = await api('/api/me', {
      token: session,
      method: 'PATCH',
      body: { avatarColor: '#2f8f5f' },
    });
    assert.equal(setAgain.status, 200);

    const clearedEmpty = await api('/api/me', {
      token: session,
      method: 'PATCH',
      body: { avatarColor: '' },
    });
    assert.equal(clearedEmpty.status, 200, clearedEmpty.text);
    assert.equal(clearedEmpty.json.user.avatarColor, null);
  });

  await t.test('displayName validation', async () => {
    const emptyMe = await api('/api/me', {
      token: session,
      method: 'PATCH',
      body: { displayName: '   ' },
    });
    assert.equal(emptyMe.status, 400);

    const target = await api(`/api/users/${admin.id}`, {
      token: session,
      method: 'PATCH',
      body: { displayName: '' },
    });
    assert.equal(target.status, 400);
    assert.match(target.json.error, /display name/i);

    const whitespace = await api(`/api/users/${admin.id}`, {
      token: session,
      method: 'PATCH',
      body: { displayName: '   ' },
    });
    assert.equal(whitespace.status, 400);

    const good = await api(`/api/users/${admin.id}`, {
      token: session,
      method: 'PATCH',
      body: { displayName: 'The Admin' },
    });
    assert.equal(good.status, 200, good.text);
    assert.equal(good.json.user.displayName, 'The Admin');
  });

  await t.test('MCP create_event and update_event length bounds', async () => {
    const client = await mcpClient();
    t.after(() => client.close());

    const created = await api('/api/events', {
      token: session,
      method: 'POST',
      body: {
        calendarId: personal.id,
        title: 'Existing',
        start: '2025-03-01T10:00:00Z',
        end: '2025-03-01T11:00:00Z',
      },
    });
    assert.equal(created.status, 201, created.text);
    const eventId = created.json.event.id as string;

    const baseCreate = {
      calendarId: personal.id,
      title: 'Valid title',
      start: '2025-03-01T10:00:00Z',
      end: '2025-03-01T11:00:00Z',
    };

    assert.equal(
      await toolRejected(client, 'create_event', { ...baseCreate, title: 'x'.repeat(501) }),
      true,
      'create_event title > 500 must be rejected',
    );
    assert.equal(
      await toolRejected(client, 'create_event', {
        ...baseCreate,
        description: 'x'.repeat(20_001),
      }),
      true,
      'create_event description > 20000 must be rejected',
    );
    assert.equal(
      await toolRejected(client, 'create_event', { ...baseCreate, location: 'x'.repeat(501) }),
      true,
      'create_event location > 500 must be rejected',
    );
    assert.equal(
      await toolRejected(client, 'create_event', { ...baseCreate, tzid: 'x'.repeat(65) }),
      true,
      'create_event tzid > 64 must be rejected',
    );

    assert.equal(
      await toolRejected(client, 'update_event', { eventId, title: 'x'.repeat(501) }),
      true,
      'update_event title > 500 must be rejected',
    );
    assert.equal(
      await toolRejected(client, 'update_event', { eventId, description: 'x'.repeat(20_001) }),
      true,
      'update_event description > 20000 must be rejected',
    );
    assert.equal(
      await toolRejected(client, 'update_event', { eventId, location: 'x'.repeat(501) }),
      true,
      'update_event location > 500 must be rejected',
    );
    assert.equal(
      await toolRejected(client, 'update_event', { eventId, tzid: 'x'.repeat(65) }),
      true,
      'update_event tzid > 64 must be rejected',
    );

    const okCreate = await client.callTool({
      name: 'create_event',
      arguments: { ...baseCreate, title: 'x'.repeat(500) },
    });
    assert.equal((okCreate as { isError?: boolean }).isError ?? false, false);

    const okUpdate = await client.callTool({
      name: 'update_event',
      arguments: { eventId, title: 'x'.repeat(500) },
    });
    assert.equal((okUpdate as { isError?: boolean }).isError ?? false, false);
  });
});
