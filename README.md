# Demeter

A self-hosted CalDAV server with a calendar web app.

Demeter gives you a real CalDAV endpoint for Apple Calendar, Thunderbird, DAVx5, and every
other standard client, plus a fast web calendar that shows all your accounts and calendars
together. It also mirrors ICS feeds into the server, so a subscription URL becomes a normal
read-only calendar in every CalDAV client.

<div align="center">
  <img src="docs/screenshot-month.png" alt="Demeter month view" width="720" />
</div>

## Features

- **CalDAV server** — discovery, principals, calendar homes, ETags, sync tokens, conditional
  writes, `calendar-query`, `calendar-multiget`, `free-busy-query`, `sync-collection`,
  `MKCALENDAR`, and `PROPPATCH` (display name, color, calendar order)
- **Web calendar** — month, week, and day views; click or drag to create; drag to move;
  search box; keyboard shortcuts; reminders saved as VALARM for your CalDAV clients
- **Multi-account UI** — sign in to several accounts at once; each keeps its own sessions,
  calendars, colors, and visibility toggles
- **Multi-calendar** — unlimited local calendars per account, ICS subscriptions alongside
- **ICS subscriptions** — mirrored server-side, refreshed on a schedule, exposed read-only
  over CalDAV and in the web UI
- **Admin area** — manage users, reset passwords, delete accounts; users change their own
  password and timezone in account settings
- **MCP server** — a Streamable HTTP endpoint with scoped API tokens, so AI agents can read
  and write calendars without your password
- **Import / export** — one-click `.ics` export per calendar, `.ics` file import with
  idempotent merging
- **One Docker container** — SQLite storage, no external services, no telemetry

## Screenshots

| Login | Week | Month |
| --- | --- | --- |
| ![](docs/screenshot-login.png) | ![](docs/screenshot-week.png) | ![](docs/screenshot-month.png) |

## Quick start

```bash
cp .env.example .env
# Edit .env and set DEMETER_ADMIN_PASSWORD (or leave it empty for a generated one)

docker compose up -d --build
docker compose logs -f demeter
```

If no password was set, the logs print the generated one once. Open
<http://localhost:5232> and sign in.

The initial account is created once, when the database has no users. Changing
`DEMETER_ADMIN_USERNAME` or `DEMETER_ADMIN_PASSWORD` later does not reset an existing
account. To change the password later, use **Account settings** in the web app. Admin users
can create, reset, or delete accounts under **Manage users** in the sidebar.

The named Docker volume `demeter-data` holds the SQLite database at `/data/demeter.db`.
Back it up before upgrades.

## CalDAV clients

In the app, open **CalDAV connection** in the sidebar for the exact URLs for the signed-in
account.

| Client | What to enter |
| --- | --- |
| Apple Calendar | Add a CalDAV account. Server: `https://cal.example.com/`, then your username and password. |
| Thunderbird | New calendar → On the Network → CalDAV. Location: `https://cal.example.com/calendars/you/` or the server root. |
| DAVx5 (Android) | Add account → URL and basic credentials. |
| Other clients | Use the discovery URL `https://cal.example.com/.well-known/caldav` or the calendar home. |

Every local calendar is read/write. ICS subscriptions appear as read-only calendars in the
same calendar home. Demeter advertises `VEVENT` only; VTODO and VJOURNAL are not used.

Reminders set in the web UI are written as `VALARM` components, so native calendar apps
sound their own notifications. The server itself does not send push notifications.

## MCP server (AI agents)

Demeter also exposes a [Model Context Protocol](https://modelcontextprotocol.io) endpoint at
`https://cal.example.com/mcp`. It speaks Streamable HTTP and authenticates with a scoped API
token, so an agent can work with your calendars without ever seeing your password.

Generate tokens in the web app under **CalDAV connection → MCP (AI agents)**: name the token,
pick a scope, choose whether it can access **All calendars** or only **Selected** calendars, and
set an optional expiry. The full token is shown once — Demeter only stores a hash — and you can
adjust its exposed calendars or revoke it from the same list at any time.

| Scope | What the token may do |
| --- | --- |
| `read` | List calendars and events, read one event, search, free/busy |
| `read_write` | Everything `read` allows, plus create, update, and delete events |

Available tools:

| Tool | Purpose |
| --- | --- |
| `list_calendars` | Calendars the token can reach |
| `list_events` | Events in a date range |
| `get_event` | One event with its full details |
| `search_events` | Find events by text |
| `get_free_busy` | Busy blocks for a date range |
| `create_event` | Create an event (`read_write` only) |
| `update_event` | Update an event (`read_write` only) |
| `delete_event` | Delete an event (`read_write` only) |

A typical client entry sends the token as a bearer header:

```json
{
  "mcpServers": {
    "demeter": {
      "url": "https://cal.example.com/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_API_TOKEN>"
      }
    }
  }
}
```

Tokens are credentials: keep them out of config files you commit, and send them over HTTPS only.
Each token belongs to the account that created it, and only that account can list or revoke it.

## ICS subscriptions

Use **Add calendar → ICS subscription**, paste an ICS URL, and save. Demeter fetches the feed
immediately, stores each event as a calendar resource, and refreshes the mirror every 15
minutes (configurable). The subscription then behaves like any calendar in CalDAV clients,
but writes are rejected with `403`. Refresh it manually from the calendar's row menu, or
import a static snapshot with **Import .ics** instead.

By default feeds may not resolve to private or loopback addresses. Set
`DEMETER_ALLOW_PRIVATE_FEEDS=true` if you intentionally subscribe to a feed on your LAN.

## Multiple accounts

Sign in, then use **Add account** in the sidebar or the avatar stack. The web app can keep
several accounts open at once and shows their calendars together. Each account is a separate
server user with its own password, CalDAV credentials, calendars, and sessions.

New accounts can be created from the login screen while `DEMETER_ALLOW_SIGNUP=true`. Set it
to `false` after creating the accounts you need; admins can always add more under **Manage
users**.

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `T` | Jump to today |
| `1` / `2` / `3` | Day / week / month view |
| `←` / `→` | Previous / next period |
| `N` or `C` | New event |

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `DEMETER_ADMIN_USERNAME` | `admin` | First account, created only on an empty database |
| `DEMETER_ADMIN_PASSWORD` | generated | First account password; printed once when generated |
| `DEMETER_ALLOW_SIGNUP` | `true` | Show account registration on the login screen |
| `DEMETER_ALLOW_PRIVATE_FEEDS` | `false` | Allow ICS feeds on private/LAN addresses |
| `DEMETER_SUBSCRIPTION_MINUTES` | `15` | Subscription refresh interval |
| `DEMETER_SESSION_DAYS` | `30` | Web session lifetime |
| `DEMETER_PUBLIC_URL` | empty | Public URL shown in the CalDAV dialog |
| `DEMETER_TRUST_PROXY` | `false` | Trust `X-Forwarded-*` from a reverse proxy |
| `DEMETER_PORT` / `PORT` | `5232` | Listen port |
| `DEMETER_HOST` | `0.0.0.0` | Listen address |
| `DEMETER_DATA_DIR` | `/data` in Docker, `./data` locally | Database directory |

## HTTPS

CalDAV Basic authentication sends the password with requests. Terminate TLS before exposing
Demeter to the internet. Example with Caddy:

```caddyfile
cal.example.com {
    reverse_proxy 127.0.0.1:5232
}
```

Set `DEMETER_PUBLIC_URL=https://cal.example.com` and `DEMETER_TRUST_PROXY=true` in that setup.
Demeter expects to be served at the domain root, not under a path prefix. Publish the port as
`127.0.0.1:5232:5232` when only the proxy should reach it.

If you bind-mount a host directory instead of using the named volume, make it writable by the
container user (`chown -R 100:101 /path/to/data`).

## Backups

Stop the container, copy `/data/demeter.db` (and `-wal`/`-shm` if present), or use SQLite's
online backup:

```bash
docker compose exec demeter node -e "
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('/data/demeter.db');
  db.exec(\"VACUUM INTO '/data/demeter-backup.db'\");
"
docker cp demeter:/data/demeter-backup.db ./demeter-backup.db
```

Calendar-level export is available in the web UI (calendar menu → **Export .ics**).

## Reset a lost password

Use an admin account's **Manage users** page to reset it from the web UI, or run the helper
script inside the container (writes a new hash and signs out the user's sessions):

```bash
docker compose exec demeter node server/reset-password.ts admin 'a-new-password'
```

## Development

Requires Node.js 24+.

```bash
npm install
npm run dev:server   # API and CalDAV on http://localhost:5232
npm run dev:ui       # Vite dev server on http://localhost:5173
```

Set `DEMETER_DATA_DIR=./data` and `DEMETER_ADMIN_PASSWORD=...` for local runs, or let Demeter
generate one. The Vite dev server proxies `/api`, `/calendars`, `/principals`, and
`/.well-known` to the backend.

Checks:

```bash
npm run check    # typecheck, tests, production build
npm start        # serve the built app from dist/
```

The tests start the real app on an ephemeral port and exercise discovery, event CRUD, ETags,
reports, sync tombstones, calendar creation, ICS subscriptions, the web API, admin actions,
search, import/export, free-busy, reminders, and calendar moves.

## Scope

Implemented are the CalDAV features clients need for calendar access: discovery, calendar
collections, event resources, conditional writes, ETags, sync tokens, calendar-query,
calendar-multiget, free-busy-query, sync-collection, MKCALENDAR, and PROPPATCH. Deliberately
out of scope: CalDAV scheduling (RFC 6638), calendar sharing, VTODO/VJOURNAL, and push
notifications.

## License

ISC
