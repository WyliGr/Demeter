import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysToKey,
  dateKey,
  dayDiff,
  eventDaySpan,
  eventEnd,
  eventOccursOn,
  eventSegmentForDay,
  eventStart,
  parseInputDate,
  rangeForView,
} from '../src/dates.ts';
import type { EventDto } from '../src/types.ts';

function makeEvent(overrides: Partial<EventDto> = {}): EventDto {
  return {
    id: 'event-1',
    calendarId: 'cal-1',
    uid: 'uid-1',
    title: 'Event',
    description: '',
    location: '',
    start: new Date(2026, 4, 15, 10, 0).getTime(),
    end: new Date(2026, 4, 15, 12, 0).getTime(),
    allDay: false,
    recurring: false,
    isOverride: false,
    repeat: 'none',
    reminder: null,
    editable: true,
    masterStart: 0,
    masterEnd: 0,
    masterAllDay: false,
    tzid: null,
    ...overrides,
  };
}

test('eventStart and eventEnd accept epoch ms numbers', () => {
  const ms = new Date(2026, 4, 15, 10, 30).getTime();
  assert.ok(eventStart(ms) instanceof Date);
  assert.ok(eventEnd(ms) instanceof Date);
  assert.equal(eventStart(ms).getTime(), ms);
  assert.equal(eventEnd(ms).getTime(), ms);
  assert.equal(eventStart(0).getTime(), 0);
});

test('eventStart and eventEnd parse YYYY-MM-DD strings as local midnight', () => {
  for (const fn of [eventStart, eventEnd]) {
    const date = fn('2026-05-15');
    assert.equal(date.getFullYear(), 2026);
    assert.equal(date.getMonth(), 4);
    assert.equal(date.getDate(), 15);
    assert.equal(date.getHours(), 0);
    assert.equal(date.getMinutes(), 0);
    assert.equal(date.getSeconds(), 0);
  }
});

test('rangeForView day returns single day bounded by midnights', () => {
  const { start, end, days } = rangeForView('day', new Date(2026, 4, 15, 14, 30));
  assert.equal(start.getTime(), new Date(2026, 4, 15, 0, 0).getTime());
  assert.equal(end.getTime(), new Date(2026, 4, 16, 0, 0).getTime());
  assert.equal(days.length, 1);
  assert.equal(days[0].getTime(), start.getTime());
});

test('rangeForView week starts Monday with Sunday cursor', () => {
  // 2026-05-03 is a Sunday; week must start the previous Monday.
  const { start, end, days } = rangeForView('week', new Date(2026, 4, 3, 15, 0));
  assert.equal(dateKey(start), '2026-04-27');
  assert.equal(start.getDay(), 1);
  assert.equal(dateKey(end), '2026-05-04');
  assert.equal(end.getDay(), 1);
  assert.deepEqual(days.map(dateKey), [
    '2026-04-27',
    '2026-04-28',
    '2026-04-29',
    '2026-04-30',
    '2026-05-01',
    '2026-05-02',
    '2026-05-03',
  ]);
});

test('rangeForView week from mid-week cursor', () => {
  const { start, end, days } = rangeForView('week', new Date(2026, 4, 6, 9, 0));
  assert.equal(dateKey(start), '2026-05-04');
  assert.equal(dateKey(end), '2026-05-11');
  assert.equal(days.length, 7);
  assert.equal(dateKey(days[0]), '2026-05-04');
  assert.equal(dateKey(days[6]), '2026-05-10');
});

test('rangeForView week spanning DST transition stays 7 calendar days', () => {
  // 2026-03-29 is a Sunday; EU/Paris springs forward that day, US started 2026-03-08.
  const { start, end, days } = rangeForView('week', new Date(2026, 2, 29, 12, 0));
  assert.equal(dateKey(start), '2026-03-23');
  assert.equal(dateKey(end), '2026-03-30');
  assert.equal(days.length, 7);
  assert.deepEqual(days.map(dateKey), [
    '2026-03-23',
    '2026-03-24',
    '2026-03-25',
    '2026-03-26',
    '2026-03-27',
    '2026-03-28',
    '2026-03-29',
  ]);
});

test('rangeForView month covers full Monday-to-Sunday grid: 5-week month', () => {
  // May 2026: 1st is Friday, 31st is Sunday -> grid Apr 27 to May 31, exactly 5 weeks.
  const { start, end, days } = rangeForView('month', new Date(2026, 4, 15));
  assert.equal(dateKey(start), '2026-04-27');
  assert.equal(start.getDay(), 1);
  assert.equal(dateKey(end), '2026-06-01');
  assert.equal(end.getDay(), 1);
  assert.equal(days.length, 35);
  assert.equal(dateKey(days[0]), '2026-04-27');
  assert.equal(dateKey(days[34]), '2026-05-31');
  assert.equal(days[34].getDay(), 0);
});

test('rangeForView month covers full grid: 4-week month', () => {
  // Feb 2027: 1st is Monday and month has 28 days -> exactly 4 weeks.
  const { start, end, days } = rangeForView('month', new Date(2027, 1, 10));
  assert.equal(dateKey(start), '2027-02-01');
  assert.equal(dateKey(end), '2027-03-01');
  assert.equal(days.length, 28);
  assert.equal(dateKey(days[0]), '2027-02-01');
  assert.equal(dateKey(days[27]), '2027-02-28');
});

test('rangeForView month covers full grid: 6-week month across spring-forward', () => {
  // Mar 2026: 1st is Sunday -> grid starts Mon Feb 23; US springs forward 03-08, EU 03-29.
  const { start, end, days } = rangeForView('month', new Date(2026, 2, 15));
  assert.equal(dateKey(start), '2026-02-23');
  assert.equal(start.getDay(), 1);
  assert.equal(dateKey(end), '2026-04-06');
  assert.equal(days.length, 42);
  assert.equal(dateKey(days[0]), '2026-02-23');
  assert.equal(dateKey(days[41]), '2026-04-05');
  assert.equal(days[41].getDay(), 0);
  const keys = new Set(days.map(dateKey));
  for (let day = 1; day <= 31; day++) {
    assert.ok(keys.has(dateKey(new Date(2026, 2, day))), `missing March ${day}`);
  }
});

test('rangeForView month grid invariants hold for every month of 2026', () => {
  for (let month = 0; month < 12; month++) {
    const { start, end, days } = rangeForView('month', new Date(2026, month, 15));
    assert.equal(days.length % 7, 0, `month ${month}: length not multiple of 7`);
    assert.equal(days[0].getDay(), 1, `month ${month}: first day not Monday`);
    assert.equal(days[days.length - 1].getDay(), 0, `month ${month}: last day not Sunday`);
    assert.ok(
      start.getTime() <= new Date(2026, month, 1).getTime(),
      `month ${month}: grid starts after month start`,
    );
    const monthEnd = new Date(2026, month + 1, 0);
    assert.ok(end.getTime() > monthEnd.getTime(), `month ${month}: grid ends before month end`);
    for (let i = 1; i < days.length; i++) {
      assert.equal(
        dateKey(days[i]),
        addDaysToKey(dateKey(days[i - 1]), 1),
        `month ${month}: gap at grid index ${i}`,
      );
    }
    const keys = new Set(days.map(dateKey));
    const daysInMonth = new Date(2026, month + 1, 0).getDate();
    for (let day = 1; day <= daysInMonth; day++) {
      assert.ok(keys.has(dateKey(new Date(2026, month, day))), `month ${month}: missing day ${day}`);
    }
  }
});

test('rangeForView year returns 12 month starts from Jan 1 to next Jan 1', () => {
  const { start, end, days } = rangeForView('year', new Date(2026, 6, 15));
  assert.equal(dateKey(start), '2026-01-01');
  assert.equal(dateKey(end), '2027-01-01');
  assert.equal(days.length, 12);
  assert.deepEqual(days.map(dateKey), [
    '2026-01-01',
    '2026-02-01',
    '2026-03-01',
    '2026-04-01',
    '2026-05-01',
    '2026-06-01',
    '2026-07-01',
    '2026-08-01',
    '2026-09-01',
    '2026-10-01',
    '2026-11-01',
    '2026-12-01',
  ]);
});

test('rangeForView year handles leap year cursor', () => {
  const { start, end, days } = rangeForView('year', new Date(2024, 1, 29));
  assert.equal(dateKey(start), '2024-01-01');
  assert.equal(dateKey(end), '2025-01-01');
  assert.equal(days.length, 12);
});

test('eventSegmentForDay: timed single-day event', () => {
  const day = new Date(2026, 4, 15);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 10, 0).getTime(),
    end: new Date(2026, 4, 15, 12, 0).getTime(),
  });
  const segment = eventSegmentForDay(event, day);
  assert.ok(segment);
  assert.equal(segment.top, 600);
  assert.equal(segment.height, 120);
  assert.equal(segment.continuesBefore, false);
  assert.equal(segment.continuesAfter, false);
  assert.equal(segment.start.getTime(), new Date(2026, 4, 15, 10, 0).getTime());
  assert.equal(segment.end.getTime(), new Date(2026, 4, 15, 12, 0).getTime());
});

test('eventSegmentForDay: event continuing from previous day', () => {
  const day = new Date(2026, 4, 15);
  const event = makeEvent({
    start: new Date(2026, 4, 14, 22, 0).getTime(),
    end: new Date(2026, 4, 15, 2, 0).getTime(),
  });
  const segment = eventSegmentForDay(event, day);
  assert.ok(segment);
  assert.equal(segment.top, 0);
  assert.equal(segment.height, 120);
  assert.equal(segment.continuesBefore, true);
  assert.equal(segment.continuesAfter, false);
});

test('eventSegmentForDay: event continuing into next day', () => {
  const day = new Date(2026, 4, 15);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 22, 0).getTime(),
    end: new Date(2026, 4, 16, 2, 0).getTime(),
  });
  const segment = eventSegmentForDay(event, day);
  assert.ok(segment);
  assert.equal(segment.top, 1320);
  assert.equal(segment.height, 120);
  assert.equal(segment.continuesBefore, false);
  assert.equal(segment.continuesAfter, true);
});

test('eventSegmentForDay: event spanning the entire day', () => {
  const day = new Date(2026, 4, 15);
  const event = makeEvent({
    start: new Date(2026, 4, 14, 22, 0).getTime(),
    end: new Date(2026, 4, 16, 2, 0).getTime(),
  });
  const segment = eventSegmentForDay(event, day);
  assert.ok(segment);
  assert.equal(segment.top, 0);
  assert.equal(segment.height, 1440);
  assert.equal(segment.continuesBefore, true);
  assert.equal(segment.continuesAfter, true);
});

test('eventSegmentForDay: event outside day returns null', () => {
  const day = new Date(2026, 4, 15);
  const before = makeEvent({
    start: new Date(2026, 4, 14, 10, 0).getTime(),
    end: new Date(2026, 4, 14, 11, 0).getTime(),
  });
  const after = makeEvent({
    start: new Date(2026, 4, 16, 10, 0).getTime(),
    end: new Date(2026, 4, 16, 11, 0).getTime(),
  });
  assert.equal(eventSegmentForDay(before, day), null);
  assert.equal(eventSegmentForDay(after, day), null);
});

test('eventSegmentForDay: all-day event returns null', () => {
  const day = new Date(2026, 4, 15);
  const event = makeEvent({ start: '2026-05-15', end: '2026-05-16', allDay: true });
  assert.equal(eventSegmentForDay(event, day), null);
});

test('eventSegmentForDay: very short event clamped to minimum height 10', () => {
  const day = new Date(2026, 4, 15);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 10, 0).getTime(),
    end: new Date(2026, 4, 15, 10, 5).getTime(),
  });
  const segment = eventSegmentForDay(event, day);
  assert.ok(segment);
  assert.equal(segment.top, 600);
  assert.equal(segment.height, 10);
});

test('eventSegmentForDay: event ending exactly at day start returns null', () => {
  const day = new Date(2026, 4, 15);
  const event = makeEvent({
    start: new Date(2026, 4, 14, 23, 0).getTime(),
    end: new Date(2026, 4, 15, 0, 0).getTime(),
  });
  assert.equal(eventSegmentForDay(event, day), null);
});

test('eventSegmentForDay: event starting exactly at day end returns null', () => {
  const day = new Date(2026, 4, 15);
  const event = makeEvent({
    start: new Date(2026, 4, 16, 0, 0).getTime(),
    end: new Date(2026, 4, 16, 1, 0).getTime(),
  });
  assert.equal(eventSegmentForDay(event, day), null);
});

test('dayDiff: same day is 0 regardless of time', () => {
  assert.equal(dayDiff(new Date(2026, 4, 15, 0, 0), new Date(2026, 4, 15, 23, 59)), 0);
  assert.equal(dayDiff(new Date(2026, 4, 15, 10, 0), new Date(2026, 4, 15, 10, 0)), 0);
});

test('dayDiff: positive and negative diffs', () => {
  assert.equal(dayDiff(new Date(2026, 4, 15), new Date(2026, 4, 16)), 1);
  assert.equal(dayDiff(new Date(2026, 4, 15), new Date(2026, 4, 20)), 5);
  assert.equal(dayDiff(new Date(2026, 4, 16), new Date(2026, 4, 15)), -1);
  assert.equal(dayDiff(new Date(2026, 4, 20), new Date(2026, 4, 15)), -5);
});

test('dayDiff: across month and year boundaries', () => {
  assert.equal(dayDiff(new Date(2026, 0, 31), new Date(2026, 1, 1)), 1);
  assert.equal(dayDiff(new Date(2026, 1, 1), new Date(2026, 0, 31)), -1);
  assert.equal(dayDiff(new Date(2026, 2, 31), new Date(2026, 3, 1)), 1);
  assert.equal(dayDiff(new Date(2026, 11, 31), new Date(2027, 0, 1)), 1);
  assert.equal(dayDiff(new Date(2027, 0, 1), new Date(2026, 11, 31)), -1);
  assert.equal(dayDiff(new Date(2024, 11, 31), new Date(2025, 0, 1)), 1);
});

test('dayDiff: spring-forward transitions round cleanly in any timezone', () => {
  // US springs forward 2026-03-08, EU/Paris 2026-03-29. Each pair below spans one
  // of them; the wide range spans both. Calendar-day count must hold everywhere.
  assert.equal(dayDiff(new Date(2026, 2, 7), new Date(2026, 2, 9)), 2);
  assert.equal(dayDiff(new Date(2026, 2, 28), new Date(2026, 2, 30)), 2);
  assert.equal(dayDiff(new Date(2026, 2, 28), new Date(2026, 2, 29)), 1);
  assert.equal(dayDiff(new Date(2026, 2, 29), new Date(2026, 2, 30)), 1);
  assert.equal(dayDiff(new Date(2026, 2, 7), new Date(2026, 2, 30)), 23);
});

test('dayDiff: fall-back transitions round cleanly in any timezone', () => {
  // EU/Paris falls back 2026-10-25, US 2026-11-01.
  assert.equal(dayDiff(new Date(2026, 9, 24), new Date(2026, 9, 25)), 1);
  assert.equal(dayDiff(new Date(2026, 9, 25), new Date(2026, 9, 26)), 1);
  assert.equal(dayDiff(new Date(2026, 9, 24), new Date(2026, 9, 27)), 3);
  assert.equal(dayDiff(new Date(2026, 9, 31), new Date(2026, 10, 2)), 2);
  assert.equal(dayDiff(new Date(2026, 9, 24), new Date(2026, 10, 3)), 10);
});

test('parseInputDate: valid DD/MM/YYYY and D/M/YYYY', () => {
  assert.equal(parseInputDate('15/06/2026'), '2026-06-15');
  assert.equal(parseInputDate('05/06/2026'), '2026-06-05');
  assert.equal(parseInputDate('5/6/2026'), '2026-06-05');
  assert.equal(parseInputDate('7/4/2026'), '2026-04-07');
});

test('parseInputDate: valid DD-MM-YYYY and DD.MM.YYYY', () => {
  assert.equal(parseInputDate('15-06-2026'), '2026-06-15');
  assert.equal(parseInputDate('15.06.2026'), '2026-06-15');
  assert.equal(parseInputDate('5-6-2026'), '2026-06-05');
});

test('parseInputDate: leading and trailing whitespace', () => {
  assert.equal(parseInputDate('  15/06/2026  '), '2026-06-15');
  assert.equal(parseInputDate('\t15-06-2026\n'), '2026-06-15');
});

test('parseInputDate: leap day valid in leap year, invalid otherwise', () => {
  assert.equal(parseInputDate('29/02/2024'), '2024-02-29');
  assert.equal(parseInputDate('29/02/2025'), null);
  assert.equal(parseInputDate('29/02/2026'), null);
});

test('parseInputDate: invalid month, day and garbage return null', () => {
  assert.equal(parseInputDate('15/13/2026'), null);
  assert.equal(parseInputDate('15/00/2026'), null);
  assert.equal(parseInputDate('31/04/2026'), null);
  assert.equal(parseInputDate('32/01/2026'), null);
  assert.equal(parseInputDate('00/01/2026'), null);
  assert.equal(parseInputDate('garbage'), null);
  assert.equal(parseInputDate(''), null);
  assert.equal(parseInputDate('15/06/26'), null);
  assert.equal(parseInputDate('2026-06-15'), null);
  assert.equal(parseInputDate('15/06/2026extra'), null);
});

test('addDaysToKey: positive and negative days', () => {
  assert.equal(addDaysToKey('2026-05-15', 1), '2026-05-16');
  assert.equal(addDaysToKey('2026-05-15', -1), '2026-05-14');
  assert.equal(addDaysToKey('2026-05-15', 0), '2026-05-15');
  assert.equal(addDaysToKey('2026-05-15', 30), '2026-06-14');
  assert.equal(addDaysToKey('2026-05-15', -20), '2026-04-25');
  assert.equal(addDaysToKey('2026-05-15', 365), '2027-05-15');
});

test('addDaysToKey: month, year and leap-year rollover', () => {
  assert.equal(addDaysToKey('2024-02-28', 1), '2024-02-29');
  assert.equal(addDaysToKey('2024-02-29', 1), '2024-03-01');
  assert.equal(addDaysToKey('2025-02-28', 1), '2025-03-01');
  assert.equal(addDaysToKey('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysToKey('2026-01-01', -1), '2025-12-31');
  assert.equal(addDaysToKey('2026-03-01', -1), '2026-02-28');
  assert.equal(addDaysToKey('2024-03-01', -1), '2024-02-29');
});

test('addDaysToKey: DST dates use calendar arithmetic', () => {
  assert.equal(addDaysToKey('2026-03-28', 1), '2026-03-29');
  assert.equal(addDaysToKey('2026-03-29', 1), '2026-03-30');
  assert.equal(addDaysToKey('2026-03-29', -1), '2026-03-28');
  assert.equal(addDaysToKey('2026-10-25', 1), '2026-10-26');
  assert.equal(addDaysToKey('2026-11-01', 1), '2026-11-02');
  assert.equal(addDaysToKey('2026-11-01', -1), '2026-10-31');
});

test('eventOccursOn: all-day single-day event has exclusive end', () => {
  const event = makeEvent({ start: '2026-05-01', end: '2026-05-02', allDay: true });
  assert.equal(eventOccursOn(event, new Date(2026, 4, 1)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 2)), false);
  assert.equal(eventOccursOn(event, new Date(2026, 3, 30)), false);
});

test('eventOccursOn: all-day multi-day event excludes end day', () => {
  const event = makeEvent({ start: '2026-05-01', end: '2026-05-04', allDay: true });
  assert.equal(eventOccursOn(event, new Date(2026, 4, 1)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 2)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 3)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 4)), false);
  assert.equal(eventOccursOn(event, new Date(2026, 3, 30)), false);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 5)), false);
});

test('eventOccursOn: timed event ending at midnight does not occur next day', () => {
  const event = makeEvent({
    start: new Date(2026, 4, 1, 22, 0).getTime(),
    end: new Date(2026, 4, 2, 0, 0).getTime(),
  });
  assert.equal(eventOccursOn(event, new Date(2026, 4, 1)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 2)), false);
});

test('eventOccursOn: timed event starting at midnight', () => {
  const event = makeEvent({
    start: new Date(2026, 4, 2, 0, 0).getTime(),
    end: new Date(2026, 4, 2, 1, 0).getTime(),
  });
  assert.equal(eventOccursOn(event, new Date(2026, 4, 1)), false);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 2)), true);
});

test('eventOccursOn: timed single-day event', () => {
  const event = makeEvent({
    start: new Date(2026, 4, 15, 10, 0).getTime(),
    end: new Date(2026, 4, 15, 12, 0).getTime(),
  });
  assert.equal(eventOccursOn(event, new Date(2026, 4, 14)), false);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 15)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 16)), false);
});

test('eventOccursOn: timed event spanning midnight on both sides', () => {
  const event = makeEvent({
    start: new Date(2026, 4, 14, 22, 0).getTime(),
    end: new Date(2026, 4, 16, 2, 0).getTime(),
  });
  assert.equal(eventOccursOn(event, new Date(2026, 4, 13)), false);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 14)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 15)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 16)), true);
  assert.equal(eventOccursOn(event, new Date(2026, 4, 17)), false);
});

test('eventDaySpan: zero-duration event at 10:00 lands on start day only', () => {
  const gridStart = new Date(2026, 3, 27);
  const gridEnd = new Date(2026, 5, 1);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 10, 0).getTime(),
    end: new Date(2026, 4, 15, 10, 0).getTime(),
  });
  const span = eventDaySpan(event, gridStart, gridEnd);
  assert.ok(span);
  assert.equal(span.firstIdx, span.lastIdx);
  assert.equal(span.firstIdx, dayDiff(gridStart, new Date(2026, 4, 15)));
});

test('eventDaySpan: zero-duration event at midnight lands on start day only', () => {
  const gridStart = new Date(2026, 3, 27);
  const gridEnd = new Date(2026, 5, 1);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 0, 0).getTime(),
    end: new Date(2026, 4, 15, 0, 0).getTime(),
  });
  const span = eventDaySpan(event, gridStart, gridEnd);
  assert.ok(span);
  assert.equal(span.firstIdx, span.lastIdx);
  assert.equal(span.firstIdx, dayDiff(gridStart, new Date(2026, 4, 15)));
});

test('eventDaySpan: zero-duration all-day event (DTSTART only) lands on start day', () => {
  const gridStart = new Date(2026, 3, 27);
  const gridEnd = new Date(2026, 5, 1);
  const event = makeEvent({ start: '2026-05-15', end: '2026-05-15', allDay: true });
  const span = eventDaySpan(event, gridStart, gridEnd);
  assert.ok(span);
  assert.equal(span.firstIdx, span.lastIdx);
  assert.equal(span.firstIdx, dayDiff(gridStart, new Date(2026, 4, 15)));
});

test('eventDaySpan: multi-day timed event spans correct inclusive range', () => {
  const gridStart = new Date(2026, 3, 27);
  const gridEnd = new Date(2026, 5, 1);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 22, 0).getTime(),
    end: new Date(2026, 4, 17, 2, 0).getTime(),
  });
  const span = eventDaySpan(event, gridStart, gridEnd);
  assert.ok(span);
  assert.equal(span.firstIdx, dayDiff(gridStart, new Date(2026, 4, 15)));
  assert.equal(span.lastIdx, dayDiff(gridStart, new Date(2026, 4, 17)));
});

test('eventDaySpan: event ending at midnight excludes the end day', () => {
  const gridStart = new Date(2026, 3, 27);
  const gridEnd = new Date(2026, 5, 1);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 22, 0).getTime(),
    end: new Date(2026, 4, 16, 0, 0).getTime(),
  });
  const span = eventDaySpan(event, gridStart, gridEnd);
  assert.ok(span);
  assert.equal(span.firstIdx, dayDiff(gridStart, new Date(2026, 4, 15)));
  assert.equal(span.lastIdx, dayDiff(gridStart, new Date(2026, 4, 15)));
});

test('eventDaySpan: event outside grid returns null', () => {
  const gridStart = new Date(2026, 3, 27);
  const gridEnd = new Date(2026, 5, 1);
  const before = makeEvent({
    start: new Date(2026, 3, 20, 10, 0).getTime(),
    end: new Date(2026, 3, 20, 12, 0).getTime(),
  });
  const after = makeEvent({
    start: new Date(2026, 5, 15, 10, 0).getTime(),
    end: new Date(2026, 5, 15, 12, 0).getTime(),
  });
  assert.equal(eventDaySpan(before, gridStart, gridEnd), null);
  assert.equal(eventDaySpan(after, gridStart, gridEnd), null);
});

test('eventDaySpan: negative-duration event returns null', () => {
  const gridStart = new Date(2026, 3, 27);
  const gridEnd = new Date(2026, 5, 1);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 12, 0).getTime(),
    end: new Date(2026, 4, 15, 10, 0).getTime(),
  });
  assert.equal(eventDaySpan(event, gridStart, gridEnd), null);
});

test('eventDaySpan: single-day timed event covers exactly one day', () => {
  const gridStart = new Date(2026, 3, 27);
  const gridEnd = new Date(2026, 5, 1);
  const event = makeEvent({
    start: new Date(2026, 4, 15, 10, 0).getTime(),
    end: new Date(2026, 4, 15, 12, 0).getTime(),
  });
  const span = eventDaySpan(event, gridStart, gridEnd);
  assert.ok(span);
  assert.equal(span.firstIdx, span.lastIdx);
  assert.equal(span.firstIdx, dayDiff(gridStart, new Date(2026, 4, 15)));
});
