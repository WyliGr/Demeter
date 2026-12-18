# Changelog

## 1.1.0 — 2026-11-19

Everything needed to ship Demeter publicly.

### CalDAV server

- `calendar-order` in `PROPPATCH` and calendar props so clients can reorder calendars.
- `free-busy-query` report returning `VFREEBUSY`, respecting `TRANSP:TRANSPARENT`.
- Proper `If-Match` / `If-None-Match` on PUT and DELETE, sync tombstones, `MKCALENDAR`,
  `PROPPATCH` (name, color, description, order), and `.well-known/caldav` discovery.
- Migrations framework (`PRAGMA user_version`); existing data upgrades in place.

### Web app

- Search box over title, description and location; click a result to open it.
- Drag events between days in month view; drag events up/down in week/day to change time.
- Reminders (written as VALARM so CalDAV clients ring).
- Move events between calendars from the edit dialog (tombstone left for sync clients).
- Keyboard shortcuts: `T` today, `1/2/3` day/week/month, `←`/`→` navigate, `N` new event.
- Account settings (display name, timezone, change password; other sessions sign out).
- Admin user management: create accounts, reset passwords, delete users.
- Per-calendar `.ics` export and idempotent `.ics` import.
- Empty state, PWA manifest, smaller mobile fixes.

### Security

- Rate limits for login, signup and DAV Basic auth.
- SSRF guard for ICS feeds (redirects checked per hop, private ranges off by default).
- `VALARM` handling preserves client-only VEVENT properties when the web UI edits an event.
