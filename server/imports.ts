import ICAL from 'ical.js';
import type { Database } from './db.ts';
import type { CalendarRow } from './store.ts';
import {
  bumpSyncToken,
  getEventByResource,
  saveEvent,
} from './store.ts';
import { buildImportedResource, extractMeta, resourceNameForUid } from './ics.ts';

const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

export interface ImportResult {
  ok: boolean;
  error?: string;
  added: number;
  updated: number;
  skipped: number;
}

/**
 * Import a full .ics file into a calendar. Existing resources with the same UID
 * are replaced; no events are removed. Safe to re-run.
 */
export function importIcsIntoCalendar(
  db: Database,
  calendar: CalendarRow,
  icsText: string,
): ImportResult {
  if (icsText.length > MAX_IMPORT_BYTES) {
    return { ok: false, error: 'The file is too large (10 MB max).', added: 0, updated: 0, skipped: 0 };
  }
  let sourceCalendar: ICAL.Component;
  try {
    sourceCalendar = new ICAL.Component(ICAL.parse(icsText.replace(/^\\uFEFF/, '')));
    if (sourceCalendar.name !== 'vcalendar') throw new Error('Not an iCalendar object');
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Could not parse the .ics file',
      added: 0,
      updated: 0,
      skipped: 0,
    };
  }

  const groups = new Map<string, ICAL.Component[]>();
  for (const event of sourceCalendar.getAllSubcomponents('vevent')) {
    const uidValue = event.getFirstPropertyValue('uid');
    if (!uidValue) continue;
    const uid = String(uidValue);
    const group = groups.get(uid);
    if (group) group.push(event);
    else groups.set(uid, [event]);
  }

  let added = 0;
  let updated = 0;
  let skipped = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const token = bumpSyncToken(db, calendar.id);
    for (const [uid, components] of groups) {
      const raw = buildImportedResource(components, sourceCalendar);
      const meta = extractMeta(raw, calendar.timezone);
      meta.uid = uid;
      const resource = resourceNameForUid(uid);
      const existing = getEventByResource(db, calendar.id, resource);
      const { changed } = saveEvent(db, calendar.id, resource, raw, meta, token);
      if (!changed) skipped += 1;
      else if (existing && !existing.deleted) updated += 1;
      else added += 1;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Import failed',
      added: 0,
      updated: 0,
      skipped: 0,
    };
  }
  return { ok: true, added, updated, skipped };
}
