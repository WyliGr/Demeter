import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import { LoginLimiter, authLimiter, hashPassword } from '../server/auth.ts';
import { createUser } from '../server/store.ts';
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
    trustProxy: true,
    sessionDays: 30,
    subscriptionMinutes: 15,
    distDir: path.join(dataDir, 'no-dist'),
  };
}

async function startServer(t: TestContext, withAdmin = false) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-ratelimit-'));
  const db = openDatabase(dataDir);
  if (withAdmin) {
    createUser(db, {
      username: 'admin',
      displayName: 'Admin',
      passwordHash: await hashPassword('secret123'),
      timezone: 'UTC',
      isAdmin: true,
    });
  }
  const app = createApp(db, configFor(dataDir));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  t.after(async () => {
    authLimiter.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function api(
    pathname: string,
    options: { token?: string; method?: string; body?: unknown; ip?: string } = {},
  ): Promise<{ status: number; json: any }> {
    const headers: Record<string, string> = {};
    if (options.ip) headers['X-Forwarded-For'] = options.ip;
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
    return { status: response.status, json };
  }

  return { api };
}

test('password spraying: one IP blocked after 30 failed logins across usernames', async (t) => {
  const { api } = await startServer(t);
  for (let i = 0; i < 30; i++) {
    const result = await api('/api/login', {
      method: 'POST',
      ip: '10.10.0.1',
      body: { username: `spray${i}`, password: 'wrongpass123' },
    });
    assert.equal(result.status, 401, `attempt ${i + 1} should be 401`);
  }
  const blocked = await api('/api/login', {
    method: 'POST',
    ip: '10.10.0.1',
    body: { username: 'spray30', password: 'wrongpass123' },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json.error, 'Too many login attempts. Try again later.');
});

test('per-username lockout under IP rotation', async (t) => {
  const { api } = await startServer(t, true);
  for (let i = 1; i <= 20; i++) {
    const result = await api('/api/login', {
      method: 'POST',
      ip: `10.20.0.${i}`,
      body: { username: 'admin', password: 'wrongpass123' },
    });
    assert.equal(result.status, 401, `attempt ${i} should be 401`);
  }
  const blocked = await api('/api/login', {
    method: 'POST',
    ip: '10.20.0.21',
    body: { username: 'admin', password: 'wrongpass123' },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json.error, 'Too many login attempts. Try again later.');
});

test('POST /api/password rate limits after 10 wrong current passwords', async (t) => {
  const { api } = await startServer(t, true);
  const login = await api('/api/login', {
    method: 'POST',
    ip: '10.30.0.1',
    body: { username: 'admin', password: 'secret123' },
  });
  assert.equal(login.status, 200);
  const token = login.json.token as string;

  for (let i = 0; i < 10; i++) {
    const result = await api('/api/password', {
      method: 'POST',
      token,
      ip: '10.30.0.2',
      body: { currentPassword: 'wrongpass123', newPassword: 'newpass12345' },
    });
    assert.equal(result.status, 401, `attempt ${i + 1} should be 401`);
  }
  const blocked = await api('/api/password', {
    method: 'POST',
    token,
    ip: '10.30.0.2',
    body: { currentPassword: 'wrongpass123', newPassword: 'newpass12345' },
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.json.error, 'Too many password change attempts. Try again later.');
});

test('LoginLimiter caps map size at maxEntries', () => {
  const limiter = new LoginLimiter(5);
  for (let i = 0; i < 20; i++) limiter.fail(`key-${i}`);
  assert.ok(limiter.size <= 5, `size ${limiter.size} exceeds cap`);
  assert.equal(limiter.size, 5);
});

test('LoginLimiter.prune removes expired entries only', async () => {
  const limiter = new LoginLimiter();
  limiter.fail('short', 5);
  limiter.fail('long', 60_000);
  assert.equal(limiter.size, 2);
  await new Promise((resolve) => setTimeout(resolve, 25));
  limiter.prune();
  assert.equal(limiter.size, 1);
  assert.equal(limiter.check('long', 1), false, 'unexpired entry retained');
  assert.equal(limiter.check('short'), true, 'expired entry removed');
});
