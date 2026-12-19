import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server/app.ts';
import { closeDatabase, openDatabase } from '../server/db.ts';
import { loadConfig, USERNAME_RE } from '../server/config.ts';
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

test('GET /api/health returns 200 with open DB and 503 when DB closed', async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'demeter-ops-health-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const db = openDatabase(dataDir);
  const app = createApp(db, configFor(dataDir));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const port = (server.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}/api/health`;

  const okResponse = await fetch(url);
  assert.equal(okResponse.status, 200);
  assert.deepEqual(await okResponse.json(), { ok: true, app: 'Demeter Test' });

  closeDatabase(db);
  const failResponse = await fetch(url);
  assert.equal(failResponse.status, 503);
  assert.deepEqual(await failResponse.json(), { ok: false, error: 'Database unavailable' });
});

test('loadConfig validates DEMETER_ADMIN_USERNAME against USERNAME_RE', (t) => {
  const keys = ['DEMETER_ADMIN_USERNAME', 'DEMETER_ADMIN_PASSWORD'] as const;
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const key of keys) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  delete process.env.DEMETER_ADMIN_PASSWORD;

  for (const invalid of ['ab', 'has space', 'bad!char', 'a'.repeat(33)]) {
    process.env.DEMETER_ADMIN_USERNAME = invalid;
    assert.throws(() => loadConfig(), /DEMETER_ADMIN_USERNAME/, `expected throw for "${invalid}"`);
  }
  for (const valid of ['admin', 'a.b-c_d', 'Ab3']) {
    process.env.DEMETER_ADMIN_USERNAME = valid;
    assert.equal(loadConfig().adminUsername, valid);
  }
  assert.ok(USERNAME_RE.test('admin'));
  assert.ok(!USERNAME_RE.test('no'));
});

test('loadConfig generates high-entropy admin password when env not set', (t) => {
  const savedUser = process.env.DEMETER_ADMIN_USERNAME;
  const savedPass = process.env.DEMETER_ADMIN_PASSWORD;
  t.after(() => {
    if (savedUser === undefined) delete process.env.DEMETER_ADMIN_USERNAME;
    else process.env.DEMETER_ADMIN_USERNAME = savedUser;
    if (savedPass === undefined) delete process.env.DEMETER_ADMIN_PASSWORD;
    else process.env.DEMETER_ADMIN_PASSWORD = savedPass;
  });
  delete process.env.DEMETER_ADMIN_PASSWORD;
  process.env.DEMETER_ADMIN_USERNAME = 'admin';

  const config = loadConfig();
  assert.equal(config.adminPasswordFromEnv, false);
  // 16 random bytes -> base64url, 22 chars
  assert.ok(config.adminPassword.length >= 20, `password too short: ${config.adminPassword.length}`);
  assert.match(config.adminPassword, /^[A-Za-z0-9_-]+$/);
  assert.notEqual(loadConfig().adminPassword, config.adminPassword);
});

test('openDatabase creates dataDir with 0700 and closeDatabase checkpoints WAL', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'demeter-ops-db-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'nested', 'data');
  const db = openDatabase(dataDir);

  if (process.platform !== 'win32') {
    const mode = fs.statSync(dataDir).mode & 0o777;
    assert.equal(mode, 0o700, `dataDir mode is ${mode.toString(8)}`);
  }

  db.exec("CREATE TABLE IF NOT EXISTS ops_probe (id INTEGER)");
  db.exec('INSERT INTO ops_probe (id) VALUES (1)');
  assert.ok(fs.existsSync(path.join(dataDir, 'demeter.db-wal')), 'expected WAL file while open');

  closeDatabase(db);
  assert.ok(
    !fs.existsSync(path.join(dataDir, 'demeter.db-wal')) ||
      fs.statSync(path.join(dataDir, 'demeter.db-wal')).size === 0,
    'WAL not truncated on close',
  );

  // Reopen: data survived checkpoint, close on already-closed DB does not throw.
  const reopened = openDatabase(dataDir);
  const row = reopened.prepare('SELECT id FROM ops_probe').get() as { id: number };
  assert.equal(row.id, 1);
  closeDatabase(reopened);
  closeDatabase(reopened);
});

test('openDatabase tightens pre-existing dataDir permissions to 0700', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'demeter-ops-perms-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  if (process.platform !== 'win32') {
    fs.chmodSync(dataDir, 0o755);
    assert.equal(fs.statSync(dataDir).mode & 0o777, 0o755, 'precondition: dataDir starts at 0755');
  }

  const db = openDatabase(dataDir);
  t.after(() => closeDatabase(db));

  if (process.platform !== 'win32') {
    const mode = fs.statSync(dataDir).mode & 0o777;
    assert.equal(mode, 0o700, `dataDir mode is ${mode.toString(8)}`);
  }
});
