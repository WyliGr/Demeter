import express, { Router, type Request, type Response } from 'express';
import { XMLParser } from 'fast-xml-parser';
import type { AppConfig } from './config.ts';
import type { Database } from './db.ts';
import { requireDavUser } from './auth.ts';
import {
  createCalendar,
  deleteEventRecord,
  findEventByUid,
  getCalendar,
  getCalendarById,
  getEventByResource,
  listActiveEvents,
  listEventsInRange,
  listCalendars,
  listChangedEvents,
  normalizeColor,
  saveEvent,
  updateCalendarRecord,
  type CalendarRow,
  type EventRow,
} from './store.ts';
import {
  buildFreeBusy,
  eventOverlaps,
  expandResourceIcs,
  extractMeta,
  parseIcs,
  vtimezoneComponent,
} from './ics.ts';
import { isValidTimeZone } from './time.ts';

const XML_NS = {
  dav: 'DAV:',
  caldav: 'urn:ietf:params:xml:ns:caldav',
  cs: 'http://calendarserver.org/ns/',
  ical: 'http://apple.com/ns/ical/',
};

const READ_ONLY_PRE = ['read'];

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  trimValues: false,
  isArray: (name) => ['href', 'comp-filter', 'prop-filter'].includes(name),
});

function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

function calendarHref(username: string, calendar: CalendarRow): string {
  return `/calendars/${encodeSegment(username)}/${encodeSegment(calendar.slug)}/`;
}

function eventHref(username: string, calendar: CalendarRow, resource: string): string {
  return `${calendarHref(username, calendar)}${encodeSegment(resource)}`;
}

function principalHref(username: string): string {
  return `/principals/${encodeSegment(username)}/`;
}

function homeHref(username: string): string {
  return `/calendars/${encodeSegment(username)}/`;
}

function syncToken(calendar: CalendarRow): string {
  return `urn:demeter:sync:${calendar.id}:${calendar.sync_token}`;
}

function parseSyncToken(token: string): { calendarId: string; value: number } | null {
  const match = /^urn:demeter:sync:([^:]+):(\d+)$/.exec(token.trim());
  if (!match) return null;
  return { calendarId: match[1], value: Number(match[2]) };
}

function parseDavTime(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/.exec(value.trim());
  if (!match) return null;
  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    Number(match[6]),
  );
}

function parseBody(req: Request): Record<string, unknown> {
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body ?? '');
  if (!raw.trim()) return {};
  try {
    return xmlParser.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const MAX_XML_DEPTH = 32;

function findFirst(value: unknown, key: string, depth = 0): unknown {
  if (depth > MAX_XML_DEPTH) return undefined;
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, key)) return record[key];
  for (const child of Object.values(record)) {
    const found = findFirst(child, key, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

function requestedProps(body: Record<string, unknown>, rootName: string): string[] | null {
  const root = body[rootName] as Record<string, unknown> | undefined;
  if (!root) return null;
  if (root.allprop !== undefined) return null;
  const propValue = root.prop;
  if (!propValue) return null;
  const prop = Array.isArray(propValue) ? propValue[0] : propValue;
  if (!prop || typeof prop !== 'object') return null;
  return Object.keys(prop as Record<string, unknown>).filter((key) => !key.startsWith('@_'));
}

function propTag(name: string): string {
  const caldav = new Set([
    'calendar-data',
    'calendar-description',
    'calendar-timezone',
    'calendar-home-set',
    'calendar-user-address-set',
    'calendar-availability',
    'supported-calendar-component-set',
    'supported-calendar-data',
    'allowed-calendar-component-set',
    'max-resource-size',
    'max-instances',
    'max-attendees-per-instance',
    'min-date-time',
    'max-date-time',
    'schedule-inbox-URL',
    'schedule-outbox-URL',
  ]);
  const cs = new Set(['getctag']);
  const ical = new Set(['calendar-color', 'calendar-order']);
  if (caldav.has(name)) return `<C:${name}/>`;
  if (cs.has(name)) return `<CS:${name}/>`;
  if (ical.has(name)) return `<ICAL:${name}/>`;
  if (/^[A-Za-z][A-Za-z0-9-]*$/.test(name)) return `<D:${name}/>`;
  return '';
}

function propstatXml(found: string[], missing: string[]): string {
  const parts: string[] = [];
  if (found.length > 0) {
    parts.push(
      `<D:propstat><D:prop>${found.join('')}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>`,
    );
  }
  if (missing.length > 0) {
    parts.push(
      `<D:propstat><D:prop>${missing.join('')}</D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>`,
    );
  }
  return parts.join('');
}

function responseXml(
  href: string,
  requested: string[] | null,
  values: Record<string, string | null | undefined>,
  defaults: string[],
): string {
  const names = requested ?? defaults;
  const found: string[] = [];
  const missing: string[] = [];
  for (const name of names) {
    const value = values[name];
    if (value === undefined || value === null) missing.push(propTag(name));
    else found.push(value);
  }
  return `<D:response><D:href>${escapeXml(href)}</D:href>${propstatXml(found, missing)}</D:response>`;
}

function missingResponse(href: string): string {
  return `<D:response><D:href>${escapeXml(href)}</D:href><D:status>HTTP/1.1 404 Not Found</D:status></D:response>`;
}

function multistatus(responses: string[], token?: string): string {
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<D:multistatus xmlns:D="${XML_NS.dav}" xmlns:C="${XML_NS.caldav}" xmlns:CS="${XML_NS.cs}" xmlns:ICAL="${XML_NS.ical}">` +
    responses.join('') +
    (token ? `<D:sync-token>${escapeXml(token)}</D:sync-token>` : '') +
    `</D:multistatus>`
  );
}

function currentUserPrincipal(username: string): string {
  return `<D:current-user-principal><D:href>${escapeXml(principalHref(username))}</D:href></D:current-user-principal>`;
}

function ownerProp(username: string): string {
  return `<D:owner><D:href>${escapeXml(principalHref(username))}</D:href></D:owner>`;
}

function rootProps(username: string, config: AppConfig): Record<string, string> {
  return {
    resourcetype: '<D:resourcetype><D:collection/></D:resourcetype>',
    displayname: `<D:displayname>${escapeXml(config.appName)}</D:displayname>`,
    'current-user-principal': currentUserPrincipal(username),
    'principal-collection-set':
      '<D:principal-collection-set><D:href>/principals/</D:href></D:principal-collection-set>',
  };
}

const ROOT_DEFAULTS = ['resourcetype', 'displayname', 'current-user-principal'];

function principalProps(username: string): Record<string, string> {
  return {
    resourcetype: '<D:resourcetype><D:principal/></D:resourcetype>',
    displayname: `<D:displayname>${escapeXml(username)}</D:displayname>`,
    'current-user-principal': currentUserPrincipal(username),
    'principal-URL': `<D:principal-URL><D:href>${escapeXml(principalHref(username))}</D:href></D:principal-URL>`,
    'calendar-home-set': `<C:calendar-home-set><D:href>${escapeXml(homeHref(username))}</D:href></C:calendar-home-set>`,
    'calendar-user-address-set': `<C:calendar-user-address-set><D:href>mailto:${escapeXml(username)}@demeter.local</D:href></C:calendar-user-address-set>`,
    'current-user-privilege-set': privilegeSet(false),
    owner: ownerProp(username),
  };
}

const PRINCIPAL_DEFAULTS = [
  'resourcetype',
  'displayname',
  'current-user-principal',
  'principal-URL',
  'calendar-home-set',
  'calendar-user-address-set',
];

function homeProps(username: string): Record<string, string> {
  return {
    resourcetype: '<D:resourcetype><D:collection/></D:resourcetype>',
    displayname: '<D:displayname>Calendars</D:displayname>',
    'current-user-principal': currentUserPrincipal(username),
    owner: ownerProp(username),
  };
}

const HOME_DEFAULTS = ['resourcetype', 'displayname', 'current-user-principal'];

function privilegeSet(writable: boolean): string {
  const privileges = [...READ_ONLY_PRE.map((name) => `<D:privilege><D:${name}/></D:privilege>`)];
  if (writable) {
    privileges.push(
      '<D:privilege><D:write/></D:privilege>',
      '<D:privilege><D:write-content/></D:privilege>',
    );
  }
  return `<D:current-user-privilege-set>${privileges.join('')}</D:current-user-privilege-set>`;
}

function calendarTimezone(calendar: CalendarRow): string | null {
  if (!isValidTimeZone(calendar.timezone) || calendar.timezone === 'UTC') return null;
  const block = vtimezoneComponent(calendar.timezone);
  if (!block) return null;
  return `<C:calendar-timezone>${escapeXml(`BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Demeter//CalDAV Server//EN\r\n${block.replace(/\r\n|\r|\n/g, '\r\n')}\r\nEND:VCALENDAR\r\n`)}</C:calendar-timezone>`;
}

function calendarProps(username: string, calendar: CalendarRow): Record<string, string | null> {
  return {
    resourcetype: '<D:resourcetype><D:collection/><C:calendar/></D:resourcetype>',
    displayname: `<D:displayname>${escapeXml(calendar.name)}</D:displayname>`,
    'calendar-description': `<C:calendar-description>${escapeXml(calendar.description)}</C:calendar-description>`,
    'calendar-color': `<ICAL:calendar-color>${escapeXml(calendar.color)}</ICAL:calendar-color>`,
    'calendar-order': `<ICAL:calendar-order>${calendar.sort_order ?? 0}</ICAL:calendar-order>`,
    'supported-calendar-component-set':
      '<C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>',
    'supported-calendar-data':
      '<C:supported-calendar-data><C:calendar-data content-type="text/calendar" version="2.0"/></C:supported-calendar-data>',
    'max-resource-size': '<C:max-resource-size>10485760</C:max-resource-size>',
    'calendar-timezone': calendarTimezone(calendar),
    'sync-token': `<D:sync-token>${escapeXml(syncToken(calendar))}</D:sync-token>`,
    getctag: `<CS:getctag>${escapeXml(`${calendar.id}-${calendar.sync_token}`)}</CS:getctag>`,
    'current-user-privilege-set': privilegeSet(calendar.type === 'local'),
    owner: ownerProp(username),
    'supported-report-set':
      '<D:supported-report-set><D:report><C:calendar-query/></D:report><D:report><C:calendar-multiget/></D:report><D:report><C:free-busy-query/></D:report><D:report><D:sync-collection/></D:report></D:supported-report-set>',
  };
}

const CALENDAR_DEFAULTS = [
  'resourcetype',
  'displayname',
  'calendar-description',
  'calendar-color',
  'supported-calendar-component-set',
  'sync-token',
  'getctag',
  'current-user-privilege-set',
  'supported-report-set',
];

function eventProps(
  username: string,
  calendar: CalendarRow,
  event: EventRow,
  includeData: boolean,
  expandedData?: string | null,
): Record<string, string> {
  const data = expandedData ?? event.raw;
  const props: Record<string, string> = {
    resourcetype: '<D:resourcetype/>',
    getetag: `<D:getetag>&quot;${escapeXml(event.etag)}&quot;</D:getetag>`,
    getcontenttype: '<D:getcontenttype>text/calendar; charset=utf-8; component=vevent</D:getcontenttype>',
    getcontentlength: `<D:getcontentlength>${Buffer.byteLength(data, 'utf8')}</D:getcontentlength>`,
    getlastmodified: `<D:getlastmodified>${new Date(event.updated_at).toUTCString()}</D:getlastmodified>`,
    creationdate: `<D:creationdate>${new Date(event.created_at).toISOString()}</D:creationdate>`,
  };
  if (includeData) {
    props['calendar-data'] = `<C:calendar-data>${escapeXml(data)}</C:calendar-data>`;
  }
  void username;
  void calendar;
  return props;
}

const EVENT_DEFAULTS = ['getetag', 'getcontenttype', 'getcontentlength', 'getlastmodified'];

function respondXml(res: Response, body: string, status = 207): void {
  res.status(status);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.send(body);
}

function davError(res: Response, status: number, condition?: string): void {
  res.status(status);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  const conditionXml = condition ? `<C:${condition}/>` : '';
  res.send(
    `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="${XML_NS.dav}" xmlns:C="${XML_NS.caldav}">${conditionXml}</D:error>`,
  );
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  const values = header.split(',').map((value) =>
    value
      .trim()
      .replace(/^W\//, '')
      .replace(/^"(.*)"$/, '$1'),
  );
  return values.includes('*') || values.includes(etag);
}

function ifMatchFailed(req: Request, event: EventRow | undefined): boolean {
  const ifMatch = req.get('if-match');
  const ifNoneMatch = req.get('if-none-match');
  if (ifMatch) {
    if (!event || event.deleted) return true;
    if (!etagMatches(ifMatch, event.etag)) return true;
  }
  if (ifNoneMatch) {
    if (ifNoneMatch.trim() === '*') {
      if (event && !event.deleted) return true;
    } else if (event && !event.deleted && etagMatches(ifNoneMatch, event.etag)) {
      return true;
    }
  }
  return false;
}

function safeResourceName(value: string): boolean {
  return Boolean(value) && !value.includes('/') && value !== '.' && value !== '..';
}

function pathOfHref(href: string): string[] {
  try {
    const pathname = new URL(href, 'http://demeter.local').pathname;
    return pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return [];
  }
}

function colorFromBody(body: Record<string, unknown>): string | null {
  const value = findFirst(body, 'calendar-color');
  return normalizeColor(typeof value === 'string' ? value : undefined);
}

function displayNameFromBody(body: Record<string, unknown>): string {
  const value = findFirst(body, 'displayname');
  return typeof value === 'string' ? value.trim().slice(0, 80) : '';
}

export function createDavRouter(db: Database, config: AppConfig): Router {
  const router = Router() as Router & {
    mkcalendar(path: string, handler: (req: Request, res: Response) => void): void;
  };

  router.use((req, res, next) => {
    res.setHeader('DAV', '1, 3, calendar-access');
    res.setHeader('MS-Author-Via', 'DAV');
    if (req.method === 'OPTIONS') {
      res.setHeader(
        'Allow',
        'OPTIONS, GET, HEAD, PROPFIND, PROPPATCH, REPORT, PUT, DELETE, MKCALENDAR',
      );
      res.status(200).end();
      return;
    }
    next();
  });

  router.all('/.well-known/caldav', (_req, res) => {
    res.redirect(301, '/');
  });

  const auth = requireDavUser(db);

  router.use((req, res, next) => {
    const p = req.path.toLowerCase();
    if (
      p.startsWith('/principals') ||
      p.startsWith('/calendars') ||
      req.method === 'PROPFIND'
    ) {
      auth(req, res, next);
      return;
    }
    next();
  });

  const rawPut = express.raw({ type: () => true, limit: '10mb' });
  const rawXml = express.raw({ type: () => true, limit: '1mb' });

  router.use((req, res, next) => {
    if (req.method === 'PUT') {
      rawPut(req, res, next);
      return;
    }
    if (['PROPFIND', 'REPORT', 'PROPPATCH', 'MKCALENDAR'].includes(req.method)) {
      rawXml(req, res, next);
      return;
    }
    next();
  });

  router.propfind('/', (req, res) => {
    const username = req.user!.username;
    const body = parseBody(req);
    const requested = requestedProps(body, 'propfind');
    const response = responseXml('/', requested, rootProps(username, config), ROOT_DEFAULTS);
    respondXml(res, multistatus([response]));
  });

  router.propfind('/principals/:user', (req, res) => {
    const user = req.user!;
    if (String(req.params.user).toLowerCase() !== user.username.toLowerCase()) {
      res.status(403).send('Forbidden');
      return;
    }
    const body = parseBody(req);
    const requested = requestedProps(body, 'propfind');
    const response = responseXml(
      principalHref(user.username),
      requested,
      principalProps(user.username),
      PRINCIPAL_DEFAULTS,
    );
    respondXml(res, multistatus([response]));
  });

  router.propfind('/calendars/:user', (req, res) => {
    const user = req.user!;
    if (String(req.params.user).toLowerCase() !== user.username.toLowerCase()) {
      res.status(403).send('Forbidden');
      return;
    }
    const body = parseBody(req);
    const requested = requestedProps(body, 'propfind');
    const depth = ['1', 'infinity'].includes(req.get('depth') ?? '') ? 1 : 0;
    const responses = [
      responseXml(homeHref(user.username), requested, homeProps(user.username), HOME_DEFAULTS),
    ];
    if (depth === 1) {
      for (const calendar of listCalendars(db, user.id)) {
        responses.push(
          responseXml(
            calendarHref(user.username, calendar),
            requested,
            calendarProps(user.username, calendar),
            CALENDAR_DEFAULTS,
          ),
        );
      }
    }
    respondXml(res, multistatus(responses));
  });

  function resolveCalendar(req: Request, res: Response): CalendarRow | null {
    const user = req.user!;
    if (String(req.params.user).toLowerCase() !== user.username.toLowerCase()) {
      res.status(403).send('Forbidden');
      return null;
    }
    const calendar = getCalendar(db, user.id, String(req.params.cal));
    if (!calendar) {
      res.status(404).send('Calendar not found');
      return null;
    }
    return calendar;
  }

  router.propfind('/calendars/:user/:cal', (req, res) => {
    const calendar = resolveCalendar(req, res);
    if (!calendar) return;
    const user = req.user!;
    const body = parseBody(req);
    const requested = requestedProps(body, 'propfind');
    const depth = ['1', 'infinity'].includes(req.get('depth') ?? '') ? 1 : 0;
    const responses = [
      responseXml(
        calendarHref(user.username, calendar),
        requested,
        calendarProps(user.username, calendar),
        CALENDAR_DEFAULTS,
      ),
    ];
    if (depth === 1) {
      const includeData = requested?.includes('calendar-data') ?? false;
      for (const event of listActiveEvents(db, calendar.id)) {
        responses.push(
          responseXml(
            eventHref(user.username, calendar, event.resource),
            requested,
            eventProps(user.username, calendar, event, includeData),
            EVENT_DEFAULTS,
          ),
        );
      }
    }
    respondXml(res, multistatus(responses));
  });

  router.propfind('/calendars/:user/:cal/:resource', (req, res) => {
    const calendar = resolveCalendar(req, res);
    if (!calendar) return;
    const user = req.user!;
    const resource = String(req.params.resource);
    if (!safeResourceName(resource)) {
      res.status(400).send('Bad resource name');
      return;
    }
    const event = getEventByResource(db, calendar.id, resource);
    if (!event || event.deleted) {
      res.status(404).send('Not found');
      return;
    }
    const body = parseBody(req);
    const requested = requestedProps(body, 'propfind');
    const includeData = requested?.includes('calendar-data') ?? false;
    respondXml(
      res,
      multistatus([
        responseXml(
          eventHref(user.username, calendar, resource),
          requested,
          eventProps(user.username, calendar, event, includeData),
          EVENT_DEFAULTS,
        ),
      ]),
    );
  });

  router.report('/calendars/:user/:cal', (req, res) => {
    const calendar = resolveCalendar(req, res);
    if (!calendar) return;
    const user = req.user!;
    const body = parseBody(req);
    const calendarQuery = body['calendar-query'] as Record<string, unknown> | undefined;
    const multiget = body['calendar-multiget'] as Record<string, unknown> | undefined;
    const sync = body['sync-collection'] as Record<string, unknown> | undefined;
    const freeBusyQuery = body['free-busy-query'] as Record<string, unknown> | undefined;

    if (freeBusyQuery) {
      const timeRange = findFirst(freeBusyQuery, 'time-range') as Record<string, unknown> | undefined;
      let start = Date.now();
      let end = start + 31 * 86_400_000;
      if (timeRange) {
        const parsedStart = parseDavTime(timeRange['@_start']);
        const parsedEnd = parseDavTime(timeRange['@_end']);
        if (parsedStart !== null) start = parsedStart;
        if (parsedEnd !== null && parsedEnd > start) end = parsedEnd;
      }
      if (end - start > 400 * 86_400_000) {
        davError(res, 400, 'valid-filter');
        return;
      }
      const ics = buildFreeBusy(
        listEventsInRange(db, calendar.id, start, end),
        calendar.timezone,
        start,
        end,
        calendar.id,
      );
      res.status(200);
      res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
      res.send(ics);
      return;
    }

    if (calendarQuery) {
      const requested = requestedProps(body, 'calendar-query');
      const includeData = requested?.includes('calendar-data') ?? false;
      const timeRange = findFirst(calendarQuery, 'time-range') as
        | Record<string, unknown>
        | undefined;
      const expandNode = findFirst(calendarQuery, 'expand') as
        | Record<string, unknown>
        | undefined;
      let expand: { start: number; end: number } | null = null;
      if (expandNode && typeof expandNode === 'object') {
        const expandStart = parseDavTime(expandNode['@_start']);
        const expandEnd = parseDavTime(expandNode['@_end']);
        if (expandStart === null || expandEnd === null || expandEnd <= expandStart) {
          davError(res, 403, 'valid-filter');
          return;
        }
        expand = { start: expandStart, end: expandEnd };
      }
      let rangeStart = 0;
      let rangeEnd = Date.UTC(2100, 0, 1);
      if (timeRange) {
        const start = parseDavTime(timeRange['@_start']);
        const end = parseDavTime(timeRange['@_end']);
        if (start !== null) rangeStart = start;
        if (end !== null) rangeEnd = end;
      }
      if (expand) {
        if (expand.end - expand.start > 400 * 86_400_000) {
          davError(res, 400, 'valid-filter');
          return;
        }
        rangeStart = expand.start;
        rangeEnd = expand.end;
      }
      const components = findFirst(calendarQuery, 'comp-filter');
      const componentNames: string[] = [];
      const collect = (value: unknown, depth = 0): void => {
        if (depth > MAX_XML_DEPTH) return;
        if (!value || typeof value !== 'object') return;
        const record = value as Record<string, unknown>;
        if (typeof record['@_name'] === 'string') componentNames.push(record['@_name'].toUpperCase());
        for (const child of Object.values(record)) collect(child, depth + 1);
      };
      collect(components);
      const wantsTodo = componentNames.includes('VTODO') && !componentNames.includes('VEVENT');
      const responses: string[] = [];
      if (!wantsTodo) {
        const hasRange = timeRange !== undefined || expand !== null;
        const events = hasRange
          ? listEventsInRange(db, calendar.id, rangeStart, rangeEnd)
          : listActiveEvents(db, calendar.id);
        for (const event of events) {
          const overlaps = event.recurring
            ? eventOverlaps(event.raw, rangeStart, rangeEnd, calendar.timezone)
            : event.dtend_utc > rangeStart && event.dtstart_utc < rangeEnd;
          if (!overlaps) continue;
          let expandedData: string | null = null;
          if (expand) {
            expandedData = expandResourceIcs(
              event.raw,
              expand.start,
              expand.end,
              calendar.timezone,
            );
            if (!expandedData) continue;
          }
          responses.push(
            responseXml(
              eventHref(user.username, calendar, event.resource),
              requested,
              eventProps(user.username, calendar, event, includeData, expandedData),
              EVENT_DEFAULTS,
            ),
          );
        }
      }
      respondXml(res, multistatus(responses));
      return;
    }

    if (multiget) {
      const requested = requestedProps(body, 'calendar-multiget');
      const includeData = requested?.includes('calendar-data') ?? false;
      const hrefs = Array.isArray(multiget.href) ? (multiget.href as unknown[]) : [];
      const responses: string[] = [];
      for (const hrefValue of hrefs) {
        if (typeof hrefValue !== 'string') continue;
        const segments = pathOfHref(hrefValue);
        if (
          segments.length !== 4 ||
          segments[0].toLowerCase() !== 'calendars' ||
          segments[1].toLowerCase() !== user.username.toLowerCase() ||
          segments[2] !== calendar.slug
        ) {
          responses.push(missingResponse(hrefValue));
          continue;
        }
        const resource = segments[3];
        const event = getEventByResource(db, calendar.id, resource);
        if (!event || event.deleted) {
          responses.push(missingResponse(eventHref(user.username, calendar, resource)));
          continue;
        }
        responses.push(
          responseXml(
            eventHref(user.username, calendar, event.resource),
            requested,
            eventProps(user.username, calendar, event, includeData),
            EVENT_DEFAULTS,
          ),
        );
      }
      respondXml(res, multistatus(responses));
      return;
    }

    if (sync) {
      const requested = requestedProps(body, 'sync-collection');
      const includeData = requested?.includes('calendar-data') ?? false;
      const rawToken = sync['sync-token'];
      const tokenValue = typeof rawToken === 'string' ? rawToken.trim() : '';
      const responses: string[] = [];
      let includeAll = false;
      let since = 0;
      if (!tokenValue) {
        includeAll = true;
      } else {
        const parsed = parseSyncToken(tokenValue);
        if (!parsed || parsed.calendarId !== calendar.id || parsed.value > calendar.sync_token) {
          davError(res, 403, 'valid-sync-token');
          return;
        }
        since = parsed.value;
      }
      const events = includeAll
        ? listActiveEvents(db, calendar.id)
        : listChangedEvents(db, calendar.id, since);
      for (const event of events) {
        if (event.deleted) {
          responses.push(missingResponse(eventHref(user.username, calendar, event.resource)));
        } else {
          responses.push(
            responseXml(
              eventHref(user.username, calendar, event.resource),
              requested,
              eventProps(user.username, calendar, event, includeData),
              EVENT_DEFAULTS,
            ),
          );
        }
      }
      const current = getCalendarById(db, calendar.id)!;
      respondXml(res, multistatus(responses, syncToken(current)));
      return;
    }

    res.status(400).send('Unsupported REPORT');
  });

  router.get('/calendars/:user/:cal/:resource', (req, res) => {
    const calendar = resolveCalendar(req, res);
    if (!calendar) return;
    const event = getEventByResource(db, calendar.id, String(req.params.resource));
    if (!event || event.deleted) {
      res.status(404).send('Not found');
      return;
    }
    res.setHeader('ETag', `"${event.etag}"`);
    res.setHeader('Last-Modified', new Date(event.updated_at).toUTCString());
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    res.send(event.raw);
  });

  router.put('/calendars/:user/:cal/:resource', (req, res) => {
    const calendar = resolveCalendar(req, res);
    if (!calendar) return;
    const user = req.user!;
    if (calendar.type !== 'local') {
      res.status(403).send('Calendar is read-only');
      return;
    }
    const resource = String(req.params.resource);
    if (!safeResourceName(resource)) {
      res.status(400).send('Bad resource name');
      return;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    if (!raw.trim()) {
      res.status(400).send('Empty request body');
      return;
    }
    let calendarObject;
    try {
      calendarObject = parseIcs(raw);
    } catch {
      davError(res, 403, 'valid-calendar-data');
      return;
    }
    const events = calendarObject.getAllSubcomponents('vevent');
    if (events.length === 0) {
      davError(res, 403, 'supported-calendar-component');
      return;
    }
    const uids = new Set(events.map((event) => String(event.getFirstPropertyValue('uid') ?? '')));
    if (uids.size !== 1 || [...uids][0] === '') {
      davError(res, 403, 'valid-calendar-data');
      return;
    }
    const uid = [...uids][0];
    const conflicting = findEventByUid(db, calendar.id, uid);
    if (conflicting && conflicting.resource !== resource) {
      res.status(403);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.send(
        `<?xml version="1.0" encoding="utf-8"?><D:error xmlns:D="${XML_NS.dav}" xmlns:C="${XML_NS.caldav}">` +
          `<C:no-uid-conflict><D:href>${escapeXml(
            eventHref(user.username, calendar, conflicting.resource),
          )}</D:href></C:no-uid-conflict></D:error>`,
      );
      return;
    }
    const existing = getEventByResource(db, calendar.id, resource);
    if (existing && !existing.deleted && existing.uid !== uid) {
      davError(res, 403, 'valid-calendar-data');
      return;
    }
    if (ifMatchFailed(req, existing)) {
      res.status(412).send('Precondition failed');
      return;
    }
    let meta;
    try {
      meta = extractMeta(raw, calendar.timezone);
    } catch {
      davError(res, 403, 'valid-calendar-data');
      return;
    }
    const status = existing && !existing.deleted ? 204 : 201;
    const { event } = saveEvent(db, calendar.id, resource, raw, meta);
    res.setHeader('ETag', `"${event.etag}"`);
    res.status(status).end();
  });

  router.delete('/calendars/:user/:cal/:resource', (req, res) => {
    const calendar = resolveCalendar(req, res);
    if (!calendar) return;
    if (calendar.type !== 'local') {
      res.status(403).send('Read-only calendar');
      return;
    }
    const event = getEventByResource(db, calendar.id, String(req.params.resource));
    if (!event || event.deleted) {
      res.status(404).send('Not found');
      return;
    }
    if (ifMatchFailed(req, event)) {
      res.status(412).send('Precondition failed');
      return;
    }
    deleteEventRecord(db, event);
    res.status(204).end();
  });

  router.proppatch('/calendars/:user/:cal', (req, res) => {
    const calendar = resolveCalendar(req, res);
    if (!calendar) return;
    const user = req.user!;
    const body = parseBody(req);
    const propValue = findFirst(body, 'prop');
    const prop = Array.isArray(propValue) ? propValue[0] : propValue;
    const names =
      prop && typeof prop === 'object'
        ? Object.keys(prop as Record<string, unknown>).filter((name) => !name.startsWith('@_'))
        : [];
    const name = displayNameFromBody(body);
    const color = colorFromBody(body);
    const description = findFirst(body, 'calendar-description');
    const patch: { name?: string; color?: string; description?: string; sort_order?: number } = {};
    const accepted: string[] = [];
    const denied: string[] = [];
    for (const property of names) {
      if (property === 'displayname') {
        if (name) {
          patch.name = name;
          accepted.push(propTag(property));
        } else denied.push(propTag(property));
      } else if (property === 'calendar-color') {
        if (color) {
          patch.color = color;
          accepted.push(propTag(property));
        } else denied.push(propTag(property));
      } else if (property === 'calendar-description') {
        if (typeof description === 'string') {
          patch.description = description.slice(0, 500);
          accepted.push(propTag(property));
        } else denied.push(propTag(property));
      } else if (property === 'calendar-order') {
        const orderValue = findFirst(body, 'calendar-order');
        const order = Number(typeof orderValue === 'string' ? Number.parseInt(orderValue, 10) : NaN);
        if (Number.isFinite(order) && order >= 0) {
          patch.sort_order = order;
          accepted.push(propTag(property));
        } else denied.push(propTag(property));
      } else {
        denied.push(propTag(property));
      }
    }
    if (Object.keys(patch).length > 0) updateCalendarRecord(db, calendar, patch);
    const propstats: string[] = [];
    if (accepted.length > 0) {
      propstats.push(
        `<D:propstat><D:prop>${accepted.join('')}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>`,
      );
    }
    if (denied.length > 0) {
      propstats.push(
        `<D:propstat><D:prop>${denied.join('')}</D:prop><D:status>HTTP/1.1 403 Forbidden</D:status></D:propstat>`,
      );
    }
    const href = calendarHref(user.username, calendar);
    respondXml(
      res,
      multistatus([`<D:response><D:href>${escapeXml(href)}</D:href>${propstats.join('')}</D:response>`]),
    );
  });

  router.mkcalendar('/calendars/:user/:cal', (req, res) => {
    const user = req.user!;
    if (String(req.params.user).toLowerCase() !== user.username.toLowerCase()) {
      res.status(403).send('Forbidden');
      return;
    }
    const slug = String(req.params.cal);
    if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,79}$/.test(slug)) {
      res.status(400).send('Invalid calendar path');
      return;
    }
    if (getCalendar(db, user.id, slug)) {
      res.status(405).send('Calendar already exists');
      return;
    }
    const body = parseBody(req);
    const name = displayNameFromBody(body) || slug;
    const color = colorFromBody(body) ?? '#2f8f5f';
    createCalendar(db, user.id, {
      name,
      color,
      timezone: user.timezone,
      slug,
    });
    res.status(201).end();
  });

  router.delete('/calendars/:user/:cal', (req, res) => {
    const calendar = resolveCalendar(req, res);
    if (!calendar) return;
    res.status(403).send('Calendar deletion is not supported over CalDAV');
  });

  router.use((req, res, next) => {
    const p = req.path.toLowerCase();
    if (p.startsWith('/calendars') || p.startsWith('/principals')) {
      res.status(404).send('Not found');
      return;
    }
    next();
  });

  return router;
}
