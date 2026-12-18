import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from './config.ts';
import { closeDatabase, openDatabase } from './db.ts';
import { authLimiter, cleanupSessions, hashPassword } from './auth.ts';
import { countUsers, createCalendar, createUser } from './store.ts';
import { createApp } from './app.ts';
import { startSubscriptionScheduler, waitForInFlightRefreshes } from './subscriptions.ts';

const config = loadConfig();
const db = openDatabase(config.dataDir);

if (countUsers(db) === 0) {
  const user = createUser(db, {
    username: config.adminUsername,
    displayName: config.adminUsername,
    passwordHash: await hashPassword(config.adminPassword),
    timezone: 'UTC',
    isAdmin: true,
  });
  createCalendar(db, user.id, {
    name: 'Personal',
    color: '#2f8f5f',
    timezone: 'UTC',
  });
  console.log(`Created initial account "${config.adminUsername}".`);
  if (config.adminPasswordFromEnv) {
    console.log('Admin password taken from DEMETER_ADMIN_PASSWORD.');
  } else {
    const passwordFile = path.join(config.dataDir, 'initial-admin-password.txt');
    fs.writeFileSync(passwordFile, config.adminPassword + '\n', { mode: 0o600 });
    fs.chmodSync(passwordFile, 0o600);
    console.log(`Generated admin password written to ${passwordFile} (mode 0600).`);
    console.log('Read it, then delete this file. Change DEMETER_ADMIN_PASSWORD or create another account and delete this one.');
  }
}

const app = createApp(db, config);
const server = app.listen(config.port, config.host, () => {
  const shownHost = config.host === '0.0.0.0' ? 'localhost' : config.host;
  console.log(`${config.appName} listening on http://${shownHost}:${config.port}`);
  console.log(`CalDAV discovery: http://${shownHost}:${config.port}/.well-known/caldav`);
  console.log(`Calendar home:    http://${shownHost}:${config.port}/calendars/`);
});

const stopScheduler = startSubscriptionScheduler(db, config);
const sessionTimer = setInterval(() => {
  cleanupSessions(db);
  authLimiter.prune();
}, 6 * 60 * 60_000);
sessionTimer.unref();

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal}: shutting down`);
  stopScheduler();
  clearInterval(sessionTimer);
  const forceExit = setTimeout(() => {
    closeDatabase(db);
    process.exit(1);
  }, 10_000);
  forceExit.unref();
  server.close(() => {
    void waitForInFlightRefreshes().then(() => {
      clearTimeout(forceExit);
      closeDatabase(db);
      process.exit(0);
    });
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
