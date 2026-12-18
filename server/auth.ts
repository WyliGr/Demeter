import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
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

export const MAX_PASSWORD_LENGTH = 200;

// Precomputed scrypt hash (16-byte salt, 64-byte hash) used to equalize
// timing between known and unknown usernames during login.
export const DUMMY_PASSWORD_HASH =
  'scrypt$7ee4f47d249ec0eebb4c1789631a3831$3bfe8137398ff1a49bd453f1ca5e15d72bcf4252717d954f3d71285fa99b2a1ef4b20470b6836729c485c9bbe5aa30aa25b71934bcebe4e3985044c6887ed87c';

const scryptAsync = promisify(scrypt);

export async function hashPassword(password: string): Promise<string> {
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }
  const salt = randomBytes(16);
  const hash = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (password.length > MAX_PASSWORD_LENGTH) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const salt = Buffer.from(parts[1], 'hex');
    const expected = Buffer.from(parts[2], 'hex');
    const actual = (await scryptAsync(password, salt, expected.length)) as Buffer;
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

export function requireDavUser(
  db: Database,
): (req: Request, res: Response, next: NextFunction) => void {
  return async (req, res, next) => {
    try {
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
      const ip = req.ip ?? 'unknown';
      if (!authLimiter.checkAttempt('dav', ip, username, { ipLimit: 60, subjectLimit: 30 })) {
        res.setHeader('WWW-Authenticate', 'Basic realm="Demeter CalDAV", charset="UTF-8"');
        res.status(429).send('Too many authentication attempts');
        return;
      }
      if (password.length > MAX_PASSWORD_LENGTH) {
        authLimiter.failAttempt('dav', ip, username);
        unauthorized(res);
        return;
      }
      const user = getUserByUsername(db, username);
      const valid = await verifyPassword(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
      if (!user || !valid) {
        authLimiter.failAttempt('dav', ip, username);
        unauthorized(res);
        return;
      }
      authLimiter.resetSubject('dav', username);
      req.user = toPublicUser(user);
      next();
    } catch (error) {
      next(error);
    }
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
  private maxEntries: number;

  constructor(maxEntries = 10_000) {
    this.maxEntries = maxEntries;
  }

  get size(): number {
    return this.attempts.size;
  }

  clear(): void {
    this.attempts.clear();
  }

  check(key: string, limit = 20): boolean {
    const entry = this.attempts.get(key);
    if (!entry) return true;
    if (entry.resetAt <= Date.now()) {
      this.attempts.delete(key);
      return true;
    }
    return entry.count < limit;
  }

  fail(key: string, windowMs = 15 * 60_000): void {
    const now = Date.now();
    const entry = this.attempts.get(key);
    if (entry && entry.resetAt > now) {
      entry.count += 1;
      return;
    }
    if (!this.attempts.has(key)) {
      if (this.attempts.size >= this.maxEntries) this.prune();
      if (this.attempts.size >= this.maxEntries) {
        const oldest = this.attempts.keys().next().value;
        if (oldest !== undefined) this.attempts.delete(oldest);
      }
    }
    this.attempts.set(key, { count: 1, resetAt: now + windowMs });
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

  checkAttempt(
    scope: string,
    ip: string,
    subject: string,
    opts?: { ipLimit?: number; subjectLimit?: number },
  ): boolean {
    const ipLimit = opts?.ipLimit ?? 30;
    const subjectLimit = opts?.subjectLimit ?? 20;
    return (
      this.check(`${scope}:ip:${ip}`, ipLimit) &&
      this.check(`${scope}:user:${subject.toLowerCase()}`, subjectLimit)
    );
  }

  failAttempt(scope: string, ip: string, subject: string, windowMs = 15 * 60_000): void {
    this.fail(`${scope}:ip:${ip}`, windowMs);
    this.fail(`${scope}:user:${subject.toLowerCase()}`, windowMs);
  }

  resetSubject(scope: string, subject: string): void {
    this.attempts.delete(`${scope}:user:${subject.toLowerCase()}`);
  }
}

export const authLimiter = new LoginLimiter();
