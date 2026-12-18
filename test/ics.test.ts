import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEventIcs,
  expandOccurrences,
  extractMeta,
  foldIcsLines,
  preservedEventParts,
  repeatFromRrule,
  rruleForRepeat,
} from '../server/ics.ts';
import { zonedWallToUtc } from '../server/time.ts';

test('zoned wall times follow DST offsets', () => {
  const winter = zonedWallToUtc(
    { year: 2026, month: 1, day: 15, hour: 9, minute: 0, second: 0 },
    'Europe/Paris',
  );
  const summer = zonedWallToUtc(
    { year: 2026, month: 7, day: 15, hour: 9, minute: 0, second: 0 },
    'Europe/Paris',
  );
  assert.equal(winter, Date.UTC(2026, 0, 15, 8, 0));
  assert.equal(summer, Date.UTC(2026, 6, 15, 7, 0));
});

test('builds, parses and expands a recurring event across DST', () => {
  const now = Date.UTC(2026, 2, 1, 12, 0);
  const raw = buildEventIcs({
    uid: 'weekly@demeter',
    title: 'Standup',
    description: 'Daily sync',
    location: 'Room 2',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-03-25T09:00:00',
    endLocal: '2026-03-25T09:30:00',
    tzid: 'Europe/Paris',
    rrule: rruleForRepeat('weekly'),
    sequence: 0,
    createdAt: now,
    lastModified: now,
  });
  assert.match(raw, /RRULE:FREQ=WEEKLY/);
  assert.match(raw, /DTSTART;TZID=Europe\/Paris:20260325T090000/);
  const meta = extractMeta(raw, 'Europe/Paris');
  assert.equal(meta.summary, 'Standup');
  assert.equal(meta.recurring, true);
  const occurrences = expandOccurrences(
    raw,
    Date.UTC(2026, 2, 20),
    Date.UTC(2026, 3, 5),
    'Europe/Paris',
  );
  assert.equal(occurrences.length, 2);
  assert.equal(occurrences[0].startMs, Date.UTC(2026, 2, 25, 8, 0));
  assert.equal(occurrences[1].startMs, Date.UTC(2026, 3, 1, 7, 0));
});

test('handles all-day events', () => {
  const raw = buildEventIcs({
    uid: 'allday@demeter',
    title: 'Holiday',
    description: '',
    location: '',
    allDay: true,
    startDate: '2026-12-24',
    endDate: '2026-12-27',
    startLocal: null,
    endLocal: null,
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  const meta = extractMeta(raw, 'UTC');
  assert.equal(meta.allDay, true);
  assert.equal(meta.startDate, '2026-12-24');
  assert.equal(meta.endDate, '2026-12-27');
  assert.equal(meta.endUtc - meta.startUtc, 3 * 86_400_000);
  const occurrences = expandOccurrences(
    raw,
    Date.UTC(2026, 11, 1),
    Date.UTC(2027, 0, 1),
    'UTC',
  );
  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0].startDate, '2026-12-24');
  assert.equal(occurrences[0].endDate, '2026-12-27');
});

test('maps simple repeat rules and rejects complex ones', () => {
  assert.equal(repeatFromRrule(null), 'none');
  assert.equal(repeatFromRrule('FREQ=DAILY'), 'daily');
  assert.equal(repeatFromRrule('FREQ=WEEKLY;COUNT=4'), 'custom');
  assert.equal(repeatFromRrule('FREQ=WEEKLY;INTERVAL=2'), 'custom');
  assert.equal(rruleForRepeat('monthly'), 'FREQ=MONTHLY');
  assert.equal(rruleForRepeat('custom'), null);
});

test('folds long content lines at 75 octets', () => {
  const long = 'DESCRIPTION:' + 'é'.repeat(80);
  const folded = foldIcsLines(long);
  const lines = folded.trimEnd().split('\r\n');
  assert.ok(lines.length > 1);
  for (const line of lines) {
    assert.ok(Buffer.byteLength(line, 'utf8') <= 75);
  }
  assert.equal(
    lines.map((line) => line.replace(/^\s/, '')).join(''),
    long,
  );
});

test('preserves client-only event properties when regenerating', () => {
  const raw = buildEventIcs({
    uid: 'alarm@demeter',
    title: 'With alarm',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-11-20T10:00:00',
    endLocal: '2026-11-20T11:00:00',
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
    extraLines: [
      'URL:https://example.com/meeting',
      'CATEGORIES:Work,Planning',
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      'DESCRIPTION:Reminder',
      'TRIGGER:-PT15M',
      'END:VALARM',
    ],
  });
  const parts = preservedEventParts(raw, true);
  const joined = parts.join('\r\n');
  assert.match(joined, /URL:https:\/\/example\.com\/meeting/);
  assert.match(joined, /CATEGORIES:Work,Planning/);
  assert.match(joined, /BEGIN:VALARM/);
  assert.match(joined, /TRIGGER:-PT15M/);
  assert.doesNotMatch(joined, /SUMMARY:/);
  assert.doesNotMatch(joined, /DTSTART/);
});

test('uses embedded VTIMEZONE definitions for non-IANA zones', () => {
  const raw = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Demeter Test//EN',
    'BEGIN:VTIMEZONE',
    'TZID:Custom/Zone',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0300',
    'TZOFFSETTO:+0300',
    'TZNAME:CST',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    'UID:custom-zone@demeter',
    'DTSTAMP:20260101T000000Z',
    'DTSTART;TZID=Custom/Zone:20260101T100000',
    'DTEND;TZID=Custom/Zone:20260101T110000',
    'SUMMARY:Custom zone',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const meta = extractMeta(raw, 'UTC');
  assert.equal(meta.startUtc, Date.UTC(2026, 0, 1, 7, 0));
  const occurrences = expandOccurrences(
    raw,
    Date.UTC(2025, 11, 1),
    Date.UTC(2026, 1, 1),
    'UTC',
  );
  assert.equal(occurrences.length, 1);
  assert.equal(occurrences[0].startMs, Date.UTC(2026, 0, 1, 7, 0));
});

test('writes UTC event times with a Z suffix', () => {
  const raw = buildEventIcs({
    uid: 'utc@demeter',
    title: 'UTC event',
    description: '',
    location: '',
    allDay: false,
    startDate: null,
    endDate: null,
    startLocal: '2026-11-20T10:00:00',
    endLocal: '2026-11-20T11:00:00',
    tzid: 'UTC',
    rrule: null,
    sequence: 0,
    createdAt: 0,
    lastModified: 0,
  });
  assert.match(raw, /DTSTART:20261120T100000Z/);
  assert.match(raw, /DTEND:20261120T110000Z/);
});
