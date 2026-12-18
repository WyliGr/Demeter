import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { closeDatabase, openDatabase } from '../server/db.ts';
import {
  bumpSyncToken,
  createCalendar,
  createUser,
  deleteEventRecord,
  getCalendarById,
  getEventByResource,
  listActiveEvents,
  saveEvent,
  updateEventRecord,
  type CalendarRow,
  type EventMeta,
} from '../server/store.ts';

function makeMeta(overrides: Partial<EventMeta> = {}): EventMeta {
  return {
    uid: 'uid-1',
    summary: 'Meeting',
    description: '',
    location: '',
    startUtc: 1700000000000,
    endUtc: 1700003600000,
    startDate: null,
    endDate: null,
    startLocal: null,
    endLocal: null,
    allDay: false,
    tzid: null,
    recurring: false,
    rrule: null,
    status: 'CONFIRMED',
    sequence: 0,
    componentCount: 1,
    reminderMinutes: null,
    lastModified: Date.now(),
    ...overrides,
  };
}

function setup(t: test.TestContext): { db: ReturnType<typeof openDatabase>; calendar: CalendarRow } {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'demeter-atomic-'));
  const db = openDatabase(dataDir);
  const user = createUser(db, {
    username: 'admin',
    displayName: 'Admin',
    passwordHash: 'hash',
    timezone: 'UTC',
  });
  const calendar = createCalendar(db, user.id, { name: 'Personal' });
  t.after(() => {
    closeDatabase(db);
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { db, calendar };
}

function syncToken(db: ReturnType<typeof openDatabase>, calendarId: string): number {
  return getCalendarById(db, calendarId)!.sync_token;
}

test('saveEvent insert failure rolls back sync_token bump', (t) => {
  const { db, calendar } = setup(t);
  const before = syncToken(db, calendar.id);
  db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(() => saveEvent(db, calendar.id, 'res-1', 'raw-1', makeMeta()), /boom/);
  assert.equal(syncToken(db, calendar.id), before);
  assert.equal(getEventByResource(db, calendar.id, 'res-1'), undefined);
});

test('saveEvent update failure rolls back sync_token bump', (t) => {
  const { db, calendar } = setup(t);
  const saved = saveEvent(db, calendar.id, 'res-1', 'raw-1', makeMeta());
  const before = syncToken(db, calendar.id);
  db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(
    () => saveEvent(db, calendar.id, 'res-1', 'raw-2', makeMeta({ summary: 'Changed' })),
    /boom/,
  );
  assert.equal(syncToken(db, calendar.id), before);
  const row = db.prepare('SELECT summary FROM events WHERE id = ?').get(saved.event.id) as {
    summary: string;
  };
  assert.equal(row.summary, 'Meeting');
});

test('updateEventRecord failure rolls back sync_token bump', (t) => {
  const { db, calendar } = setup(t);
  const saved = saveEvent(db, calendar.id, 'res-1', 'raw-1', makeMeta());
  const before = syncToken(db, calendar.id);
  db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(
    () => updateEventRecord(db, saved.event.id, 'raw-2', makeMeta({ summary: 'Changed' })),
    /boom/,
  );
  assert.equal(syncToken(db, calendar.id), before);
  const row = db.prepare('SELECT summary FROM events WHERE id = ?').get(saved.event.id) as {
    summary: string;
  };
  assert.equal(row.summary, 'Meeting');
});

test('deleteEventRecord failure rolls back sync_token bump', (t) => {
  const { db, calendar } = setup(t);
  const saved = saveEvent(db, calendar.id, 'res-1', 'raw-1', makeMeta());
  const before = syncToken(db, calendar.id);
  db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(() => deleteEventRecord(db, saved.event), /boom/);
  assert.equal(syncToken(db, calendar.id), before);
  const row = db.prepare('SELECT deleted FROM events WHERE id = ?').get(saved.event.id) as {
    deleted: number;
  };
  assert.equal(row.deleted, 0);
});

test('saveEvent, updateEventRecord, deleteEventRecord nest in outer transaction', (t) => {
  const { db, calendar } = setup(t);
  const before = syncToken(db, calendar.id);
  db.exec('BEGIN IMMEDIATE');
  const saved = saveEvent(db, calendar.id, 'res-1', 'raw-1', makeMeta());
  const updated = updateEventRecord(db, saved.event.id, 'raw-2', makeMeta({ summary: 'Updated' }));
  assert.equal(updated.summary, 'Updated');
  assert.equal(deleteEventRecord(db, updated), true);
  db.exec('COMMIT');
  assert.equal(syncToken(db, calendar.id), before + 3);
  assert.equal(listActiveEvents(db, calendar.id).length, 0);
});

test('fixedToken calls nest in outer transaction without extra bump', (t) => {
  const { db, calendar } = setup(t);
  const before = syncToken(db, calendar.id);
  db.exec('BEGIN IMMEDIATE');
  const token = bumpSyncToken(db, calendar.id);
  saveEvent(db, calendar.id, 'res-1', 'raw-1', makeMeta(), token);
  saveEvent(db, calendar.id, 'res-2', 'raw-2', makeMeta({ uid: 'uid-2' }), token);
  db.exec('COMMIT');
  assert.equal(syncToken(db, calendar.id), before + 1);
  assert.equal(listActiveEvents(db, calendar.id).length, 2);
});

test('inner failure rolls back to savepoint, outer transaction survives', (t) => {
  const { db, calendar } = setup(t);
  const before = syncToken(db, calendar.id);
  db.exec('BEGIN IMMEDIATE');
  saveEvent(db, calendar.id, 'res-1', 'raw-1', makeMeta());
  db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'boom'); END");
  assert.throws(
    () => saveEvent(db, calendar.id, 'res-2', 'raw-2', makeMeta({ uid: 'uid-2' })),
    /boom/,
  );
  assert.equal(db.isTransaction, true);
  db.exec('COMMIT');
  assert.equal(syncToken(db, calendar.id), before + 1);
  assert.equal(listActiveEvents(db, calendar.id).length, 1);
  assert.equal(getEventByResource(db, calendar.id, 'res-2'), undefined);
});

test('outer error rolls back all nested savepoint work', (t) => {
  const { db, calendar } = setup(t);
  const before = syncToken(db, calendar.id);
  db.exec('BEGIN IMMEDIATE');
  try {
    const saved = saveEvent(db, calendar.id, 'res-1', 'raw-1', makeMeta());
    const updated = updateEventRecord(db, saved.event.id, 'raw-2', makeMeta({ summary: 'Updated' }));
    deleteEventRecord(db, updated);
    throw new Error('outer fail');
  } catch {
    db.exec('ROLLBACK');
  }
  assert.equal(syncToken(db, calendar.id), before);
  assert.equal(listActiveEvents(db, calendar.id).length, 0);
  assert.equal(getEventByResource(db, calendar.id, 'res-1'), undefined);
});
