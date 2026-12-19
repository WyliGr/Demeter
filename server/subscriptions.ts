import dns from 'node:dns/promises';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import ICAL from 'ical.js';
import type { AppConfig } from './config.ts';
import type { Database } from './db.ts';
import type { CalendarRow } from './store.ts';
import {
  bumpSyncToken,
  deleteEventRecord,
  listActiveEvents,
  listSubscriptions,
  saveEvent,
  setSubscriptionState,
} from './store.ts';
import { buildImportedResource, extractMeta, resourceNameForUid } from './ics.ts';

const MAX_FEED_BYTES = 10 * 1024 * 1024;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const inFlight = new Map<string, Promise<RefreshResult>>();

export interface RefreshResult {
  ok: boolean;
  error?: string;
  added?: number;
  removed?: number;
}

export interface FeedAddress {
  address: string;
  family: 4 | 6;
}

export interface ValidatedFeedUrl {
  url: URL;
  addresses: FeedAddress[];
}

function privateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4) return true;
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isMetadataIpv4(address: string): boolean {
  return address === '169.254.169.254' || address === '169.254.170.2';
}

function ipv6ToBytes(address: string): Uint8Array | null {
  let input = address.toLowerCase();
  if (input.includes('%')) return null;
  const lastColon = input.lastIndexOf(':');
  const tail = input.slice(lastColon + 1);
  if (tail.includes('.')) {
    const parts = tail.split('.');
    if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
    const nums = parts.map(Number);
    if (nums.some((n) => n < 0 || n > 255)) return null;
    const high = ((nums[0] << 8) | nums[1]).toString(16);
    const low = ((nums[2] << 8) | nums[3]).toString(16);
    input = `${input.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const dc = input.indexOf('::');
  let groups: number[];
  if (dc === -1) {
    const parts = input === '' ? [] : input.split(':');
    if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
    groups = parts.map((p) => Number.parseInt(p, 16));
  } else {
    if (input.indexOf('::', dc + 2) !== -1) return null;
    const left = input.slice(0, dc);
    const right = input.slice(dc + 2);
    const lp = left === '' ? [] : left.split(':');
    const rp = right === '' ? [] : right.split(':');
    if ([...lp, ...rp].some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
    const missing = 8 - lp.length - rp.length;
    if (missing < 1) return null;
    groups = [
      ...lp.map((p) => Number.parseInt(p, 16)),
      ...new Array<number>(missing).fill(0),
      ...rp.map((p) => Number.parseInt(p, 16)),
    ];
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    bytes[2 * i] = (groups[i] >> 8) & 0xff;
    bytes[2 * i + 1] = groups[i] & 0xff;
  }
  return bytes;
}

function allZero(bytes: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i++) if (bytes[i] !== 0) return false;
  return true;
}

function bytesToIpv4(bytes: Uint8Array, offset: number): string {
  return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
}

function isMappedPrefix(b: Uint8Array): boolean {
  return allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff;
}

function isCompatiblePrefix(b: Uint8Array): boolean {
  return allZero(b, 0, 12);
}

function isSiitPrefix(b: Uint8Array): boolean {
  return allZero(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0;
}

function isNat64Prefix(b: Uint8Array): boolean {
  return b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && allZero(b, 4, 12);
}

function isNat64LocalPrefix(b: Uint8Array): boolean {
  return (
    b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b[4] === 0x00 && b[5] === 0x01
  );
}

function is6to4Prefix(b: Uint8Array): boolean {
  return b[0] === 0x20 && b[1] === 0x02;
}

function isTeredoPrefix(b: Uint8Array): boolean {
  return b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x00;
}

function embeddedIpv4Candidates(b: Uint8Array): string[] {
  const out: string[] = [];
  if (
    isMappedPrefix(b) ||
    isCompatiblePrefix(b) ||
    isSiitPrefix(b) ||
    isNat64Prefix(b) ||
    isNat64LocalPrefix(b)
  ) {
    out.push(bytesToIpv4(b, 12));
  }
  if (is6to4Prefix(b)) out.push(bytesToIpv4(b, 2));
  if (isTeredoPrefix(b)) {
    out.push(bytesToIpv4(b, 4));
    out.push(
      bytesToIpv4(b, 12)
        .split('.')
        .map((part) => String(255 - Number(part)))
        .join('.'),
    );
  }
  return out;
}

function isMetadataIpv6(b: Uint8Array): boolean {
  // fd00:ec2::254
  return (
    b[0] === 0xfd &&
    b[1] === 0x00 &&
    b[2] === 0x0e &&
    b[3] === 0xc2 &&
    allZero(b, 4, 14) &&
    b[14] === 0x02 &&
    b[15] === 0x54
  );
}

function isNonPublicIpv6(b: Uint8Array): boolean {
  if (allZero(b, 0, 16)) return true;
  if (allZero(b, 0, 15) && b[15] === 1) return true;
  if ((b[0] & 0xfe) === 0xfc) return true;
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true;
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) return true;
  if (b[0] === 0xff) return true;
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true;
  if (b[0] === 0x01 && b[1] === 0x00 && allZero(b, 2, 8)) return true;
  if (isCompatiblePrefix(b)) return true;
  if (isSiitPrefix(b)) return true;
  if (isNat64Prefix(b) || isNat64LocalPrefix(b)) return true;
  if (is6to4Prefix(b)) return true;
  if (isTeredoPrefix(b)) return true;
  if (isMappedPrefix(b) && privateIpv4(bytesToIpv4(b, 12))) return true;
  return false;
}

function privateFeedError(): Error {
  return new Error(
    'Feed host resolves to a private address. Set DEMETER_ALLOW_PRIVATE_FEEDS=true to allow local feeds.',
  );
}

function assertAddressAllowed(address: string, config: AppConfig): void {
  if (net.isIPv4(address)) {
    if (isMetadataIpv4(address)) throw new Error('Feed host is not allowed');
    if (!config.allowPrivateFeeds && privateIpv4(address)) throw privateFeedError();
    return;
  }
  const bytes = ipv6ToBytes(address);
  if (!bytes) throw new Error('Feed host is not allowed');
  if (isMetadataIpv6(bytes)) throw new Error('Feed host is not allowed');
  const embedded = embeddedIpv4Candidates(bytes);
  if (embedded.some(isMetadataIpv4)) throw new Error('Feed host is not allowed');
  if (config.allowPrivateFeeds) return;
  if (isNonPublicIpv6(bytes)) throw privateFeedError();
  if (embedded.some(privateIpv4)) throw privateFeedError();
}

export async function assertFeedUrl(raw: string, config: AppConfig): Promise<ValidatedFeedUrl> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Feed URL must use http or https');
  }
  if (url.username || url.password) throw new Error('Feed URL must not contain credentials');

  let hostname = url.hostname;
  if (hostname.startsWith('[') && hostname.endsWith(']')) hostname = hostname.slice(1, -1);
  if (hostname === '' || hostname.includes('%')) throw new Error('Feed host is not allowed');
  const hostLower = hostname.toLowerCase().replace(/\.+$/, '');
  if (hostLower === 'metadata.google.internal' || hostLower === 'metadata.goog') {
    throw new Error('Feed host is not allowed');
  }

  if (!config.allowPrivateFeeds) {
    const port = url.port || (url.protocol === 'https:' ? '443' : '80');
    if (port !== '80' && port !== '443') {
      throw new Error(
        'Feed URL port is not allowed. Set DEMETER_ALLOW_PRIVATE_FEEDS=true to allow local feeds.',
      );
    }
  }

  let addresses: FeedAddress[];
  if (net.isIP(hostname) !== 0) {
    addresses = [{ address: hostname, family: net.isIPv6(hostname) ? 6 : 4 }];
  } else {
    const resolved = await dns.lookup(hostname, { all: true, verbatim: true });
    addresses = resolved.map((entry) => ({
      address: entry.address,
      family: entry.family === 6 ? 6 : 4,
    }));
    if (addresses.length === 0) throw new Error('Feed host did not resolve to an address');
  }
  for (const { address } of addresses) assertAddressAllowed(address, config);
  return { url, addresses };
}

interface FeedResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

function requestFeed(url: URL, pinned: FeedAddress[]): Promise<FeedResponse> {
  return new Promise((resolve, reject) => {
    const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
    const isLiteral = net.isIP(hostname) !== 0;
    const lookup = ((
      _hostname: string,
      options: { all?: boolean },
      callback: (error: Error | null, address: string | FeedAddress[], family?: number) => void,
    ) => {
      if (options?.all) callback(null, pinned.map((entry) => ({ ...entry })));
      else callback(null, pinned[0].address, pinned[0].family);
    }) as unknown as https.RequestOptions['lookup'];
    const options: https.RequestOptions = {
      protocol: url.protocol,
      hostname,
      port: url.port || (url.protocol === 'https:' ? '443' : '80'),
      method: 'GET',
      path: `${url.pathname}${url.search}`,
      agent: false,
      timeout: 20_000,
      headers: {
        accept: 'text/calendar, text/plain;q=0.8, */*;q=0.1',
        'user-agent': 'Demeter-CalDAV/1.0',
        host: url.host,
      },
      lookup,
    };
    if (url.protocol === 'https:' && !isLiteral) options.servername = hostname;
    const onResponse = (res: http.IncomingMessage): void => {
      const status = res.statusCode ?? 0;
      if (REDIRECT_STATUSES.has(status)) {
        res.destroy();
        done(() => resolve({ status, headers: res.headers, body: Buffer.alloc(0) }));
        return;
      }
      const declared = Number(res.headers['content-length'] ?? 0);
      if (declared > MAX_FEED_BYTES) {
        req.destroy();
        done(() => reject(new Error('Feed is larger than 10 MB')));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_FEED_BYTES) {
          req.destroy(new Error('Feed is larger than 10 MB'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        done(() =>
          resolve({
            status,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
      });
      res.on('error', (error) => done(() => reject(error)));
    };
    let settled = false;
    const done = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      finish();
    };
    const req =
      url.protocol === 'https:'
        ? https.request(options, onResponse)
        : http.request(options, onResponse);
    const deadline = setTimeout(() => {
      req.destroy(new Error('Feed request timed out'));
    }, 20_000);
    req.on('timeout', () => req.destroy(new Error('Feed request timed out')));
    req.on('error', (error) => done(() => reject(error)));
    req.end();
  });
}

async function fetchFeed(rawUrl: string, config: AppConfig): Promise<string> {
  let current = rawUrl;
  for (let redirects = 0; redirects <= 5; redirects++) {
    const { url, addresses } = await assertFeedUrl(current, config);
    const response = await requestFeed(url, addresses);
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.location;
      if (!location) throw new Error(`Feed redirect ${response.status} without Location`);
      current = new URL(location, url).toString();
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Feed returned HTTP ${response.status}`);
    }
    return response.body.toString('utf8');
  }
  throw new Error('Too many redirects');
}

function groupEvents(calendar: ICAL.Component): Map<string, ICAL.Component[]> {
  const groups = new Map<string, ICAL.Component[]>();
  for (const event of calendar.getAllSubcomponents('vevent')) {
    const uidValue = event.getFirstPropertyValue('uid');
    if (!uidValue) continue;
    const uid = String(uidValue);
    const group = groups.get(uid);
    if (group) group.push(event);
    else groups.set(uid, [event]);
  }
  return groups;
}

export async function refreshSubscription(
  db: Database,
  config: AppConfig,
  calendar: CalendarRow,
): Promise<RefreshResult> {
  if (calendar.type !== 'subscription' || !calendar.source_url) {
    return { ok: false, error: 'Not a subscription calendar' };
  }
  const existing = inFlight.get(calendar.id);
  if (existing) return existing;

  const task = (async (): Promise<RefreshResult> => {
    try {
      const feed = await fetchFeed(calendar.source_url!, config);
      const sourceCalendar = new ICAL.Component(ICAL.parse(feed));
      if (sourceCalendar.name !== 'vcalendar') throw new Error('Feed is not an iCalendar object');
      const groups = groupEvents(sourceCalendar);
      const now = Date.now();
      const resources = new Map<string, { raw: string; meta: ReturnType<typeof extractMeta>; }>();

      for (const [uid, components] of groups) {
        const raw = buildImportedResource(components, sourceCalendar);
        const meta = extractMeta(raw, calendar.timezone);
        meta.uid = uid;
        resources.set(resourceNameForUid(uid), { raw, meta });
      }

      const current = listActiveEvents(db, calendar.id);
      const currentByResource = new Map(current.map((event) => [event.resource, event]));
      const changes: { resource: string; raw: string; meta: ReturnType<typeof extractMeta> }[] = [];
      for (const [resource, item] of resources) {
        const old = currentByResource.get(resource);
        const etag = createHash('sha1').update(item.raw).digest('hex');
        if (!old || old.etag !== etag) changes.push({ resource, ...item });
      }
      const removals = current.filter((event) => !resources.has(event.resource));
      const changed = changes.length > 0 || removals.length > 0;

      db.exec('BEGIN IMMEDIATE');
      try {
        if (changed) {
          const token = bumpSyncToken(db, calendar.id);
          for (const change of changes) {
            saveEvent(db, calendar.id, change.resource, change.raw, change.meta, token);
          }
          for (const event of removals) {
            deleteEventRecord(db, event, token);
          }
        }
        setSubscriptionState(db, calendar.id, now, null);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return { ok: true, added: changes.length, removed: removals.length };
    } catch (error) {
      let message = error instanceof Error ? error.message : 'Subscription refresh failed';
      const cause = error instanceof Error ? (error as Error & { cause?: { code?: string } }).cause : undefined;
      if (cause?.code) message = `${message} (${cause.code})`;
      setSubscriptionState(db, calendar.id, Date.now(), message.slice(0, 500));
      return { ok: false, error: message };
    } finally {
      inFlight.delete(calendar.id);
    }
  })();

  inFlight.set(calendar.id, task);
  return task;
}

export function waitForInFlightRefreshes(): Promise<void> {
  return Promise.allSettled([...inFlight.values()]).then(() => undefined);
}

export function startSubscriptionScheduler(
  db: Database,
  config: AppConfig,
): () => void {
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      for (const calendar of listSubscriptions(db)) {
        const due =
          !calendar.last_refresh_at ||
          now - calendar.last_refresh_at >= Math.max(1, calendar.refresh_minutes) * 60_000;
        if (due) await refreshSubscription(db, config, calendar);
      }
    } catch (error) {
      console.error('Subscription scheduler error:', error);
    } finally {
      running = false;
    }
  };
  const initial = setTimeout(tick, 2_000);
  initial.unref();
  const timer = setInterval(tick, 60_000);
  timer.unref();
  return () => {
    clearTimeout(initial);
    clearInterval(timer);
  };
}
