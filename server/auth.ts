import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Database } from './db.ts';
import {
  createApiToken,
  createSession,
  deleteExpiredSessions,
  deleteSession,
  findApiTokenByHash,
  findSession,
  getUserById,
  getUserByUsername,
  hashToken,
  parseTokenCalendarIds,
  touchApiToken,
  type ApiTokenRow,
  type ApiTokenScope,
  type UserRow,
} from './store.ts';

export interface PublicUser {
  id: number;
  username: string;
  displayName: string;
  timezone: string;
  isAdmin: boolean;
  avatarColor: string | null;
}

export function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    timezone: user.timezone,
    isAdmin: Boolean(user.is_admin),
    avatarColor: user.avatar_color,
  };
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const actual = scryptSync(password, salt, expected.length);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function issueSession(
  db: Database,
  userId: number,
  sessionDays: number,
): string {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + sessionDays * 86_400_000;
  createSession(db, userId, hashToken(token), expiresAt);
  return token;
}

export function sessionUser(db: Database, token: string): UserRow | undefined {
  if (!token) return undefined;
  const found = findSession(db, hashToken(token));
  if (!found) return undefined;
  if (found.expires_at <= Date.now()) {
    deleteSession(db, hashToken(token));
    return undefined;
  }
  return found;
}

export function revokeSession(db: Database, token: string): void {
  deleteSession(db, hashToken(token));
}

export interface AuthenticatedApiToken {
  user: PublicUser;
  scope: ApiTokenScope;
  calendarIds: string[] | null;
  tokenId: string;
}

export function issueApiToken(
  db: Database,
  userId: number,
  input: {
    name: string;
    scope: ApiTokenScope;
    calendarIds?: string[] | null;
    expiresAt?: number | null;
  },
): { token: string; record: ApiTokenRow } {
  const token = `dmt_${randomBytes(32).toString('base64url')}`;
  const record = createApiToken(db, userId, {
    name: input.name,
    tokenHash: hashToken(token),
    tokenPrefix: token.slice(0, 12),
    scope: input.scope,
    calendarIds: input.calendarIds ?? null,
    expiresAt: input.expiresAt ?? null,
  });
  return { token, record };
}

export function authenticateApiToken(
  db: Database,
  token: string,
): AuthenticatedApiToken | undefined {
  if (!token) return undefined;
  const found = findApiTokenByHash(db, hashToken(token));
  if (!found) return undefined;
  const now = Date.now();
  if (found.token_expires_at !== null && found.token_expires_at <= now) {
    return undefined;
  }
  if (found.token_last_used_at === null || now - found.token_last_used_at >= 60_000) {
    touchApiToken(db, found.token_id);
  }
  return {
    user: toPublicUser(found),
    scope: found.token_scope,
    calendarIds: parseTokenCalendarIds(found.token_calendar_ids),
    tokenId: found.token_id,
  };
}

export function bearerToken(req: Request): string | null {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}

export function requireApiUser(
  db: Database,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const token = bearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    const user = sessionUser(db, token);
    if (!user) {
      res.status(401).json({ error: 'Session expired' });
      return;
    }
    req.user = toPublicUser(user);
    req.sessionToken = token;
    next();
  };
}

function unauthorized(res: Response): void {
  res.setHeader('WWW-Authenticate', 'Basic realm="Demeter CalDAV", charset="UTF-8"');
  res.status(401).send('Authentication required');
}

let davLimiter: LoginLimiter | null = null;

function getDavLimiter(): LoginLimiter {
  if (!davLimiter) davLimiter = new LoginLimiter();
  return davLimiter;
}

export function requireDavUser(
  db: Database,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    const header = req.headers.authorization || '';
    const basic = /^Basic\s+(.+)$/i.exec(header);
    if (!basic) {
      const token = bearerToken(req);
      if (token) {
        const user = sessionUser(db, token);
        if (user) {
          req.user = toPublicUser(user);
          next();
          return;
        }
      }
      unauthorized(res);
      return;
    }
    let decoded = '';
    try {
      decoded = Buffer.from(basic[1], 'base64').toString('utf8');
    } catch {
      unauthorized(res);
      return;
    }
    const separator = decoded.indexOf(':');
    if (separator < 0) {
      unauthorized(res);
      return;
    }
    const username = decoded.slice(0, separator);
    const password = decoded.slice(separator + 1);
    const key = `dav|${req.ip ?? 'unknown'}|${username.toLowerCase()}`;
    const limiter = getDavLimiter();
    if (!limiter.check(key, 30)) {
      res.setHeader('WWW-Authenticate', 'Basic realm="Demeter CalDAV", charset="UTF-8"');
      res.status(429).send('Too many authentication attempts');
      return;
    }
    const user = getUserByUsername(db, username);
    if (!user || !verifyPassword(password, user.password_hash)) {
      limiter.fail(key);
      unauthorized(res);
      return;
    }
    limiter.reset(key);
    req.user = toPublicUser(user);
    next();
  };
}

export function cleanupSessions(db: Database): void {
  deleteExpiredSessions(db);
}

export function userById(db: Database, id: number): PublicUser | undefined {
  const user = getUserById(db, id);
  return user ? toPublicUser(user) : undefined;
}

export class LoginLimiter {
  private attempts = new Map<string, { count: number; resetAt: number }>();

  check(key: string, limit = 20, windowMs = 15 * 60_000): boolean {
    const now = Date.now();
    const entry = this.attempts.get(key);
    if (!entry || entry.resetAt <= now) {
      this.attempts.set(key, { count: 0, resetAt: now + windowMs });
      return true;
    }
    return entry.count < limit;
  }

  fail(key: string): void {
    const entry = this.attempts.get(key);
    const now = Date.now();
    if (!entry || entry.resetAt <= now) {
      this.attempts.set(key, { count: 1, resetAt: now + 15 * 60_000 });
    } else {
      entry.count += 1;
    }
  }

  reset(key: string): void {
    this.attempts.delete(key);
  }

  prune(): void {
    const now = Date.now();
    for (const [key, value] of this.attempts) {
      if (value.resetAt <= now) this.attempts.delete(key);
    }
  }
}
