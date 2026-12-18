export interface User {
  id: number;
  username: string;
  displayName: string;
  timezone: string;
  isAdmin: boolean;
  avatarColor: string | null;
}

export interface Calendar {
  id: string;
  slug: string;
  name: string;
  description: string;
  color: string;
  timezone: string;
  type: 'local' | 'subscription';
  sourceUrl: string | null;
  refreshMinutes: number;
  syncToken: number;
  sortOrder: number;
  lastRefreshAt: number | null;
  lastRefreshError: string | null;
  href: string;
}

export interface Account {
  token: string;
  user: User;
  calendars: Calendar[];
}

export interface StoredAccount {
  token: string;
  user: User;
}

export interface ServerConfig {
  appName: string;
  allowSignup: boolean;
  version: string;
  publicUrl: string;
}

export interface LoginResponse {
  token: string;
  user: User;
}

export interface EventDto {
  id: string;
  calendarId: string;
  uid: string;
  title: string;
  description: string;
  location: string;
  start: number | string;
  end: number | string;
  allDay: boolean;
  recurring: boolean;
  isOverride: boolean;
  repeat: 'none' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';
  reminder: number | null;
  editable: boolean;
  masterStart: number | string;
  masterEnd: number | string;
  masterAllDay: boolean;
  tzid: string | null;
}

export interface UiEvent extends EventDto {
  key: string;
  accountId: number;
  token: string;
  calendar: Calendar;
}

export type View = 'month' | 'week' | 'day' | 'year';

export interface EventDraft {
  mode: 'create' | 'edit';
  accountId: number;
  calendarId: string;
  eventId?: string;
  title: string;
  description: string;
  location: string;
  allDay: boolean;
  startInput: string;
  endInput: string;
  repeat: string;
  reminder: number | null;
  readOnly?: boolean;
  source?: 'subscription' | 'complex';
  originalTzid?: string | null;
}

export interface ManagedUser {
  id: number;
  username: string;
  displayName: string;
  timezone: string;
  isAdmin: boolean;
  calendarCount: number;
  sessionCount: number;
  createdAt: number;
}

export type SearchResult = EventDto;

export type ApiTokenScope = 'read' | 'read_write';

export interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  scope: ApiTokenScope;
  calendarIds: string[] | null;
  lastUsedAt: number | null;
  expiresAt: number | null;
  createdAt: number;
}

export interface RefreshInfo {
  ok: boolean;
  error?: string;
  added?: number;
  removed?: number;
}
