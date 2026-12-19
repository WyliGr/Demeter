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
import { createUser, listCalendars } from '../server/store.ts';
import { assertFeedUrl } from '../server/subscriptions.ts';
import type { AppConfig } from '../server/config.ts';

function makeConfig(allowPrivateFeeds: boolean, dataDir = '/tmp/demeter-ssrf-test'): AppConfig {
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
    allowPrivateFeeds,
    trustProxy: false,
    sessionDays: 30,
    subscriptionMinutes: 15,
    distDir: path.join(dataDir, 'no-dist'),
  };
}

test('assertFeedUrl blocks IPv6 transition and private bypasses', async () => {
  const config = makeConfig(false);
  const bypasses = [
    'http://[::1]/feed.ics',
    'http://[::ffff:7f00:1]/feed.ics',
    'http://[::ffff:127.0.0.1]/feed.ics',
    'http://[::ffff:a9fe:a9fe]/feed.ics',
    'http://[::ffff:0:127.0.0.1]/feed.ics',
    'http://[64:ff9b::7f00:1]/feed.ics',
    'http://[64:ff9b::a9fe:a9fe]/feed.ics',
    'http://[2002:7f00:1::]/feed.ics',
    'http://[2002:a9fe:a9fe::]/feed.ics',
    'http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/feed.ics',
    'http://[fd00:ec2::254]/feed.ics',
    'http://[fe80::1]/feed.ics',
    'http://[fc00::1]/feed.ics',
  ];
  for (const url of bypasses) {
    await assert.rejects(() => assertFeedUrl(url, config), url);
  }
  const ok = await assertFeedUrl('http://93.184.216.34/feed.ics', config);
  assert.deepEqual(ok.addresses, [{ address: '93.184.216.34', family: 4 }]);
});

test('assertFeedUrl always blocks cloud metadata addresses', async () => {
  const config = makeConfig(true);
  const blocked = [
    'http://169.254.169.254/latest/meta-data',
    'http://169.254.170.2/latest/meta-data',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:0:a9fe:a9fe]/',
    'http://[64:ff9b::a9fe:a9fe]/',
    'http://[64:ff9b:1::a9fe:a9fe]/',
    'http://[2002:a9fe:a9fe::]/',
    'http://[2001:0:4136:e378:8000:63bf:5601:5601]/',
    'http://[2001:0:a9fe:a9fe:8000:63bf:3fff:fdd2]/',
    'http://[fd00:ec2::254]/',
    'http://metadata.google.internal/',
    'http://metadata.google.internal./',
    'http://METADATA.GOOGLE.INTERNAL/',
  ];
  for (const url of blocked) {
    await assert.rejects(() => assertFeedUrl(url, config), url);
  }
  const local6 = await assertFeedUrl('http://[::1]/feed.ics', config);
  assert.deepEqual(local6.addresses, [{ address: '::1', family: 6 }]);
  const local4 = await assertFeedUrl('http://127.0.0.1:8080/feed.ics', config);
  assert.deepEqual(local4.addresses, [{ address: '127.0.0.1', family: 4 }]);
});

test('assertFeedUrl restricts ports when private feeds are disallowed', async () => {
  const config = makeConfig(false);
  const disallowed = [
    'http://93.184.216.34:8080/feed.ics',
    'http://93.184.216.34:6379/feed.ics',
    'http://93.184.216.34:22/feed.ics',
    'https://93.184.216.34:8443/feed.ics',
  ];
  for (const url of disallowed) {
    await assert.rejects(() => assertFeedUrl(url, config), url);
  }
  await assertFeedUrl('http://93.184.216.34/feed.ics', config);
  await assertFeedUrl('http://93.184.216.34:80/feed.ics', config);
  await assertFeedUrl('https://93.184.216.34:443/feed.ics', config);
  const permissive = makeConfig(true);
  await assertFeedUrl('http://127.0.0.1:8080/feed.ics', permissive);
  await assertFeedUrl('http://[::1]:8080/feed.ics', permissive);
});

test('POST /api/subscriptions rejects unsafe feed URLs without creating calendars', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-ssrf-api-'));
  const db = openDatabase(dataDir);
  const admin = createUser(db, {
    username: 'admin',
    displayName: 'Admin',
    passwordHash: await hashPassword('secret123'),
    timezone: 'UTC',
    isAdmin: true,
  });
  const app = createApp(db, makeConfig(false, dataDir));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });

  const login = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'secret123' }),
  });
  assert.equal(login.status, 200);
  const { token } = (await login.json()) as { token: string };

  const unsafe = [
    'http://127.0.0.1:8080/feed.ics',
    'http://[::1]/feed.ics',
    'http://[::ffff:127.0.0.1]/feed.ics',
    'http://169.254.169.254/latest/meta-data',
    'http://[fd00:ec2::254]/',
    'http://93.184.216.34:6379/feed.ics',
    'not a url',
    'ftp://93.184.216.34/feed.ics',
  ];
  for (const url of unsafe) {
    const response = await fetch(`${base}/api/subscriptions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ name: 'Feed', url }),
    });
    assert.equal(response.status, 400, url);
    const body = (await response.json()) as { error?: string };
    assert.ok(body.error, url);
  }
  const subscriptions = listCalendars(db, admin.id).filter((c) => c.type === 'subscription');
  assert.equal(subscriptions.length, 0);
});
