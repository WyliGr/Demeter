import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import {
  DUMMY_PASSWORD_HASH,
  MAX_PASSWORD_LENGTH,
  hashPassword,
  verifyPassword,
} from '../server/auth.ts';
import {
  createApiToken,
  createCalendar,
  createUser,
  deleteUserApiTokens,
  hashToken,
  listApiTokens,
} from '../server/store.ts';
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

test('auth hardening', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-auth-'));
  const db = openDatabase(dataDir);
  const admin = createUser(db, {
    username: 'admin',
    displayName: 'Admin',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
    isAdmin: true,
  });
  createCalendar(db, admin.id, { name: 'Personal', color: '#2f6b4f', timezone: 'UTC' });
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
    options: { token?: string; method?: string; body?: unknown; auth?: string } = {},
  ): Promise<{ status: number; json: any; text: string }> {
    const headers: Record<string, string> = {};
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    if (options.auth) headers.Authorization = options.auth;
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

  async function login(username: string, password: string): Promise<string> {
    const result = await api('/api/login', { method: 'POST', body: { username, password } });
    assert.equal(result.status, 200, result.text);
    return result.json.token as string;
  }

  await t.test('hashPassword / verifyPassword round-trip', async () => {
    const hash = await hashPassword('secret123');
    assert.match(hash, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.equal(await verifyPassword('secret123', hash), true);
    assert.equal(await verifyPassword('wrong', hash), false);
  });

  await t.test('DUMMY_PASSWORD_HASH is a valid scrypt hash', async () => {
    assert.match(DUMMY_PASSWORD_HASH, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    assert.equal(await verifyPassword('anything', DUMMY_PASSWORD_HASH), false);
  });

  await t.test('verifyPassword rejects oversized passwords before hashing', async () => {
    const hash = await hashPassword('secret123');
    const oversized = 'x'.repeat(MAX_PASSWORD_LENGTH + 1);
    assert.equal(await verifyPassword(oversized, hash), false);
  });

  await t.test('hashPassword rejects passwords over MAX_PASSWORD_LENGTH', async () => {
    const oversized = 'x'.repeat(MAX_PASSWORD_LENGTH + 1);
    await assert.rejects(
      () => hashPassword(oversized),
      new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters`),
    );
    const atLimit = 'x'.repeat(MAX_PASSWORD_LENGTH);
    const hash = await hashPassword(atLimit);
    assert.equal(await verifyPassword(atLimit, hash), true);
  });

  await t.test('POST /api/login rejects oversized password with 400', async () => {
    const oversized = 'x'.repeat(MAX_PASSWORD_LENGTH + 1);
    const result = await api('/api/login', {
      method: 'POST',
      body: { username: 'admin', password: oversized },
    });
    assert.equal(result.status, 400);
    assert.equal(result.json.error, 'Password is too long');
  });

  await t.test('CalDAV requireDavUser rejects oversized password', async () => {
    const oversized = 'x'.repeat(MAX_PASSWORD_LENGTH + 1);
    const result = await api('/calendars/admin/', {
      method: 'PROPFIND',
      auth: basicAuth('admin', oversized),
      body: '<D:propfind xmlns:D="DAV:"><D:prop><D:displayname/></D:prop></D:propfind>',
    });
    assert.equal(result.status, 401);
  });

  await t.test('unknown username login returns 401 via dummy hash path', async () => {
    const result = await api('/api/login', {
      method: 'POST',
      body: { username: 'nonexistent', password: 'secret123' },
    });
    assert.equal(result.status, 401);
    assert.equal(result.json.error, 'Invalid username or password');
  });

  await t.test('API tokens revoked on POST /api/password', async () => {
    const token = await login('admin', 'secret123');
    const created = await api('/api/tokens', {
      token,
      method: 'POST',
      body: { name: 'test-token', scope: 'read_write' },
    });
    assert.equal(created.status, 201);
    const apiToken = created.json.token as string;

    const changed = await api('/api/password', {
      token,
      method: 'POST',
      body: { currentPassword: 'secret123', newPassword: 'brandnew123' },
    });
    assert.equal(changed.status, 200);

    // API token should be revoked.
    const tokens = await api('/api/tokens', { token });
    assert.equal(tokens.status, 200);
    assert.equal(tokens.json.tokens.length, 0);

    // The raw API token should no longer authenticate.
    const mcpAttempt = await api('/mcp', { auth: `Bearer ${apiToken}` });
    assert.equal(mcpAttempt.status, 401);

    // Restore password for subsequent tests.
    await api('/api/password', {
      token,
      method: 'POST',
      body: { currentPassword: 'brandnew123', newPassword: 'secret123' },
    });
  });

  await t.test('API tokens revoked on POST /api/users/:id/password', async () => {
    // Create a second user.
    const adminToken = await login('admin', 'secret123');
    const created = await api('/api/users', {
      token: adminToken,
      method: 'POST',
      body: { username: 'bob', password: 'bobpass123', displayName: 'Bob' },
    });
    assert.equal(created.status, 201);
    const bobId = created.json.user.id as number;

    // Bob logs in and creates an API token.
    const bobToken = await login('bob', 'bobpass123');
    const tokenCreated = await api('/api/tokens', {
      token: bobToken,
      method: 'POST',
      body: { name: 'bob-token', scope: 'read_write' },
    });
    assert.equal(tokenCreated.status, 201);
    const bobApiToken = tokenCreated.json.token as string;

    // Admin resets Bob's password.
    const reset = await api(`/api/users/${bobId}/password`, {
      token: adminToken,
      method: 'POST',
      body: { password: 'bobnewpass123' },
    });
    assert.equal(reset.status, 200);

    // Bob's session and API token should both be revoked.
    const bobTokens = await api('/api/tokens', { token: bobToken });
    assert.equal(bobTokens.status, 401);
    const mcpAttempt = await api('/mcp', { auth: `Bearer ${bobApiToken}` });
    assert.equal(mcpAttempt.status, 401);
  });

  await t.test('deleteUserApiTokens revokes only target user tokens', async () => {
    // Create two users with tokens.
    const userA = createUser(db, {
      username: 'usera',
      displayName: 'User A',
      passwordHash: await hashPassword('passA12345'),
      timezone: 'UTC',
    });
    const userB = createUser(db, {
      username: 'userb',
      displayName: 'User B',
      passwordHash: await hashPassword('passB12345'),
      timezone: 'UTC',
    });

    createApiToken(db, userA.id, {
      name: 'token-a1',
      tokenHash: hashToken('token-a1'),
      tokenPrefix: 'token-a1',
      scope: 'read_write',
    });
    createApiToken(db, userA.id, {
      name: 'token-a2',
      tokenHash: hashToken('token-a2'),
      tokenPrefix: 'token-a2',
      scope: 'read',
    });
    createApiToken(db, userB.id, {
      name: 'token-b1',
      tokenHash: hashToken('token-b1'),
      tokenPrefix: 'token-b1',
      scope: 'read_write',
    });

    assert.equal(listApiTokens(db, userA.id).length, 2);
    assert.equal(listApiTokens(db, userB.id).length, 1);

    deleteUserApiTokens(db, userA.id);

    assert.equal(listApiTokens(db, userA.id).length, 0);
    assert.equal(listApiTokens(db, userB.id).length, 1);
  });
});
