import crypto from 'node:crypto';
import path from 'node:path';
import { MAX_PASSWORD_LENGTH } from './auth.ts';

export const APP_VERSION = '1.1.0';

export const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;

export interface AppConfig {
  dataDir: string;
  appVersion: string;
  port: number;
  host: string;
  appName: string;
  publicUrl: string;
  adminUsername: string;
  adminPassword: string;
  adminPasswordFromEnv: boolean;
  allowSignup: boolean;
  allowPrivateFeeds: boolean;
  trustProxy: boolean;
  sessionDays: number;
  subscriptionMinutes: number;
  distDir: string;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

function envInt(name: string, fallback: number): number {
  const raw = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(raw) ? raw : fallback;
}

export function loadConfig(): AppConfig {
  const dataDir = path.resolve(process.env.DEMETER_DATA_DIR || './data');
  const adminUsername = (process.env.DEMETER_ADMIN_USERNAME || 'admin').trim();
  if (!USERNAME_RE.test(adminUsername)) {
    throw new Error(
      'DEMETER_ADMIN_USERNAME must be 3-32 characters: letters, numbers, dot, dash or underscore',
    );
  }
  const envPassword = process.env.DEMETER_ADMIN_PASSWORD || '';
  if (envPassword && envPassword.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`DEMETER_ADMIN_PASSWORD must be at most ${MAX_PASSWORD_LENGTH} characters`);
  }
  const adminPassword = envPassword || crypto.randomBytes(16).toString('base64url');
  const port = envInt('DEMETER_PORT', envInt('PORT', 5232));

  return {
    dataDir,
    appVersion: APP_VERSION,
    port,
    host: process.env.DEMETER_HOST || '0.0.0.0',
    appName: process.env.DEMETER_APP_NAME || 'Demeter',
    publicUrl: (process.env.DEMETER_PUBLIC_URL || '').replace(/\/+$/, ''),
    adminUsername,
    adminPassword,
    adminPasswordFromEnv: Boolean(envPassword),
    allowSignup: envBool('DEMETER_ALLOW_SIGNUP', false),
    allowPrivateFeeds: envBool('DEMETER_ALLOW_PRIVATE_FEEDS', false),
    trustProxy: envBool('DEMETER_TRUST_PROXY', false),
    sessionDays: envInt('DEMETER_SESSION_DAYS', 30),
    subscriptionMinutes: envInt('DEMETER_SUBSCRIPTION_MINUTES', 15),
    distDir: path.resolve(import.meta.dirname, '..', 'dist'),
  };
}
