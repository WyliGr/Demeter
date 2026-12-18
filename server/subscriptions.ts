import dns from 'node:dns/promises';
import net from 'node:net';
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
const inFlight = new Map<string, Promise<RefreshResult>>();

export interface RefreshResult {
  ok: boolean;
  error?: string;
  added?: number;
  removed?: number;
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

function privateIpv6(address: string): boolean {
  const normalized = address.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (mapped) return privateIpv4(mapped[1]);
  return false;
}

function metadataAddress(address: string): boolean {
  return address === '169.254.169.254' || address === 'fd00:ec2::254';
}

async function assertFeedUrl(raw: string, config: AppConfig): Promise<URL> {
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
  if (url.hostname === 'metadata.google.internal') throw new Error('Feed host is not allowed');

  let addresses: { address: string; family: number }[];
  if (net.isIP(url.hostname)) {
    addresses = [{ address: url.hostname, family: net.isIPv6(url.hostname) ? 6 : 4 }];
  } else {
    addresses = await dns.lookup(url.hostname, { all: true, verbatim: true });
  }
  for (const { address } of addresses) {
    if (metadataAddress(address)) throw new Error('Feed host is not allowed');
    if (config.allowPrivateFeeds) continue;
    const isPrivate = net.isIPv6(address) ? privateIpv6(address) : privateIpv4(address);
    if (isPrivate) {
      throw new Error(
        'Feed host resolves to a private address. Set DEMETER_ALLOW_PRIVATE_FEEDS=true to allow local feeds.',
      );
    }
  }
  return url;
}

async function fetchFeed(rawUrl: string, config: AppConfig): Promise<string> {
  let current = rawUrl;
  for (let redirects = 0; redirects <= 5; redirects++) {
    const url = await assertFeedUrl(current, config);
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(20_000),
      headers: {
        accept: 'text/calendar, text/plain;q=0.8, */*;q=0.1',
        'user-agent': 'Demeter-CalDAV/1.0',
      },
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error(`Feed redirect ${response.status} without Location`);
      await response.body?.cancel();
      current = new URL(location, url).toString();
      continue;
    }
    if (!response.ok) throw new Error(`Feed returned HTTP ${response.status}`);
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MAX_FEED_BYTES) throw new Error('Feed is larger than 10 MB');
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > MAX_FEED_BYTES) throw new Error('Feed is larger than 10 MB');
    return buffer.toString('utf8');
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
