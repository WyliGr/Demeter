import type {
  ApiToken,
  ApiTokenScope,
  Calendar,
  EventDto,
  LoginResponse,
  ManagedUser,
  RefreshInfo,
  SearchResult,
  ServerConfig,
  StoredAccount,
  User,
} from './types.ts';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

interface RequestOptions {
  token?: string;
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `Request failed (${response.status})`;
    throw new ApiError(message, response.status);
  }
  return data as T;
}

export const api = {
  getConfig(): Promise<ServerConfig> {
    return request<ServerConfig>('/config');
  },

  login(username: string, password: string): Promise<LoginResponse> {
    return request<LoginResponse>('/login', {
      method: 'POST',
      body: { username, password },
    });
  },

  signup(input: {
    username: string;
    password: string;
    displayName: string;
    timezone: string;
  }): Promise<LoginResponse> {
    return request<LoginResponse>('/signup', { method: 'POST', body: input });
  },

  me(token: string): Promise<{ user: User }> {
    return request<{ user: User }>('/me', { token });
  },

  logout(token: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/logout', { token, method: 'POST' });
  },

  calendars(token: string): Promise<{ calendars: Calendar[] }> {
    return request<{ calendars: Calendar[] }>('/calendars', { token });
  },

  createCalendar(
    token: string,
    input: { name: string; color: string; description?: string; timezone?: string },
  ): Promise<{ calendar: Calendar }> {
    return request<{ calendar: Calendar }>('/calendars', {
      token,
      method: 'POST',
      body: input,
    });
  },

  createSubscription(
    token: string,
    input: { name: string; url: string; color: string; timezone?: string },
  ): Promise<{ calendar: Calendar; refresh: RefreshInfo }> {
    return request<{ calendar: Calendar; refresh: RefreshInfo }>('/subscriptions', {
      token,
      method: 'POST',
      body: input,
    });
  },

  updateCalendar(
    token: string,
    id: string,
    input: { name?: string; color?: string; description?: string },
  ): Promise<{ calendar: Calendar }> {
    return request<{ calendar: Calendar }>(`/calendars/${id}`, {
      token,
      method: 'PATCH',
      body: input,
    });
  },

  deleteCalendar(token: string, id: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/calendars/${id}`, { token, method: 'DELETE' });
  },

  refreshCalendar(
    token: string,
    id: string,
  ): Promise<{ calendar: Calendar; refresh: RefreshInfo }> {
    return request<{ calendar: Calendar; refresh: RefreshInfo }>(`/calendars/${id}/refresh`, {
      token,
      method: 'POST',
    });
  },

  events(
    token: string,
    start: string,
    end: string,
    calendarIds: string[],
  ): Promise<{ events: EventDto[] }> {
    const params = new URLSearchParams({ start, end });
    if (calendarIds.length) params.set('calendarIds', calendarIds.join(','));
    return request<{ events: EventDto[] }>(`/events?${params.toString()}`, { token });
  },

  createEvent(
    token: string,
    input: {
      calendarId: string;
      title: string;
      description: string;
      location: string;
      allDay: boolean;
      start: string;
      end: string;
      tzid: string;
      repeat: string;
      reminder?: number | null;
    },
  ): Promise<{ event: { id: string } }> {
    return request<{ event: { id: string } }>('/events', {
      token,
      method: 'POST',
      body: input,
    });
  },

  updateEvent(
    token: string,
    id: string,
    input: {
      title: string;
      description: string;
      location: string;
      allDay: boolean;
      start: string;
      end: string;
      tzid: string;
      repeat: string;
      reminder?: number | null;
      calendarId?: string;
    },
  ): Promise<{ event: { id: string; calendarId: string } }> {
    return request<{ event: { id: string; calendarId: string } }>(`/events/${id}`, {
      token,
      method: 'PUT',
      body: input,
    });
  },

  deleteEvent(token: string, id: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/events/${id}`, { token, method: 'DELETE' });
  },

  updateMe(
    token: string,
    input: { displayName?: string; timezone?: string; avatarColor?: string | null },
  ): Promise<{ user: User }> {
    return request<{ user: User }>('/me', { token, method: 'PATCH', body: input });
  },

  changePassword(
    token: string,
    input: { currentPassword: string; newPassword: string },
  ): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>('/password', { token, method: 'POST', body: input });
  },

  search(token: string, query: string, signal?: AbortSignal): Promise<{ results: SearchResult[] }> {
    const params = new URLSearchParams({ q: query, limit: '40' });
    return request<{ results: SearchResult[] }>(`/search?${params.toString()}`, { token, signal });
  },

  users(token: string): Promise<{ users: ManagedUser[] }> {
    return request<{ users: ManagedUser[] }>('/users', { token });
  },

  createUser(
    token: string,
    input: { username: string; password: string; displayName: string; timezone: string; isAdmin?: boolean },
  ): Promise<{ user: ManagedUser }> {
    return request<{ user: ManagedUser }>('/users', { token, method: 'POST', body: input });
  },

  updateUser(
    token: string,
    id: number,
    input: { displayName?: string; timezone?: string; isAdmin?: boolean },
  ): Promise<{ user: ManagedUser }> {
    return request<{ user: ManagedUser }>(`/users/${id}`, { token, method: 'PATCH', body: input });
  },

  deleteUser(token: string, id: number): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/users/${id}`, { token, method: 'DELETE' });
  },

  resetUserPassword(token: string, id: number, password: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/users/${id}/password`, {
      token,
      method: 'POST',
      body: { password },
    });
  },

  tokens(token: string): Promise<{ tokens: ApiToken[] }> {
    return request<{ tokens: ApiToken[] }>('/tokens', { token });
  },

  createToken(
    token: string,
    input: {
      name: string;
      scope: ApiTokenScope;
      calendarIds?: string[] | null;
      expiresInDays?: number | null;
    },
  ): Promise<{ token: string; apiToken: ApiToken }> {
    return request<{ token: string; apiToken: ApiToken }>('/tokens', {
      token,
      method: 'POST',
      body: input,
    });
  },

  updateToken(
    token: string,
    id: string,
    input: { calendarIds: string[] | null },
  ): Promise<{ apiToken: ApiToken }> {
    return request<{ apiToken: ApiToken }>(`/tokens/${id}`, {
      token,
      method: 'PATCH',
      body: input,
    });
  },

  deleteToken(token: string, id: string): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>(`/tokens/${id}`, { token, method: 'DELETE' });
  },

  async exportCalendar(token: string, id: string): Promise<string> {
    const response = await fetch(`/api/calendars/${id}/export.ics`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      const text = await response.text();
      let message = `Export failed (${response.status})`;
      try {
        message = (JSON.parse(text) as { error?: string }).error ?? message;
      } catch {}
      throw new ApiError(message, response.status);
    }
    return response.text();
  },

  async importIcs(
    token: string,
    id: string,
    icsText: string,
  ): Promise<{ result: { added: number; updated: number; skipped: number } }> {
    const response = await fetch(`/api/calendars/${id}/import`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'text/calendar',
      },
      body: icsText,
    });
    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {}
    if (!response.ok) {
      throw new ApiError(data?.error ?? `Import failed (${response.status})`, response.status);
    }
    return data;
  },
};

const STORAGE_KEY = 'demeter.accounts.v1';

export function loadStoredAccounts(): StoredAccount[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredAccount[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (account) =>
        account &&
        typeof account.token === 'string' &&
        account.user &&
        typeof account.user.username === 'string',
    );
  } catch {
    return [];
  }
}

export function saveStoredAccounts(accounts: StoredAccount[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(accounts));
}
