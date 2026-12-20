import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Calendar as CalendarIcon,
  Check,
  Copy,
  KeyRound,
  Pencil,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api, ApiError } from '../api.ts';
import type { Account, ApiToken, ApiTokenScope, Calendar, ServerConfig } from '../types.ts';
import { Modal } from './Modal.tsx';

type NotifyType = 'info' | 'success' | 'error' | 'warning';

interface ConnectionModalProps {
  account: Account;
  config: ServerConfig;
  onClose: () => void;
  onNotify: (message: string, type: NotifyType) => void;
}

type Tab = 'caldav' | 'mcp';
type Expiry = 'never' | '30' | '90' | '365';
type CalendarAccessMode = 'all' | 'selected';

function CalendarPicker({
  calendars,
  mode,
  selectedIds,
  onModeChange,
  onToggle,
}: {
  calendars: Calendar[];
  mode: CalendarAccessMode;
  selectedIds: string[];
  onModeChange: (mode: CalendarAccessMode) => void;
  onToggle: (id: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="field-label !mb-0">Calendars</span>
        <div className="join">
          <button
            type="button"
            className={`btn btn-xs join-item ${mode === 'all' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => onModeChange('all')}
          >
            All calendars
          </button>
          <button
            type="button"
            className={`btn btn-xs join-item ${mode === 'selected' ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => onModeChange('selected')}
          >
            Selected
          </button>
        </div>
      </div>
      {mode === 'selected' ? (
        calendars.length === 0 ? (
          <p className="text-[11px] text-base-content/50">No calendars available.</p>
        ) : (
          <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-base-300 bg-base-100/70 p-2">
            {calendars.map((calendar) => {
              const checked = selectedIds.includes(calendar.id);
              return (
                <label
                  key={calendar.id}
                  className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-base-200/70"
                >
                  <input
                    type="checkbox"
                    className="checkbox checkbox-xs checkbox-primary"
                    checked={checked}
                    onChange={() => onToggle(calendar.id)}
                  />
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: calendar.color }}
                  />
                  <span className="min-w-0 flex-1 truncate">{calendar.name}</span>
                  {calendar.type === 'subscription' ? (
                    <span className="badge badge-xs badge-ghost shrink-0">Read-only</span>
                  ) : null}
                </label>
              );
            })}
          </div>
        )
      ) : null}
    </div>
  );
}

function formatTokenDate(value: number): string {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(value));
}

function lastUsedLabel(value: number | null): string {
  if (!value) return 'Never used';
  const diff = Date.now() - value;
  if (diff < 60_000) return 'Used just now';
  if (diff < 3_600_000) return `Used ${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `Used ${Math.round(diff / 3_600_000)} h ago`;
  return `Used ${formatTokenDate(value)}`;
}

function expiryLabel(value: number | null): string {
  if (!value) return 'No expiry';
  return value <= Date.now() ? `Expired ${formatTokenDate(value)}` : `Expires ${formatTokenDate(value)}`;
}

function isExpired(value: number | null): boolean {
  return value !== null && value <= Date.now();
}

function CopyField({
  value,
  onNotify,
}: {
  value: string;
  onNotify: (message: string, type: NotifyType) => void;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field">
      <code title={value}>{value}</code>
      <button
        type="button"
        className="btn btn-ghost btn-xs btn-square shrink-0"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
            onNotify('Copied to clipboard', 'success');
          } catch {
            onNotify('Copy failed. Select the address manually.', 'error');
          }
        }}
        aria-label="Copy"
      >
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
    </div>
  );
}

export function ConnectionModal({ account, config, onClose, onNotify }: ConnectionModalProps) {
  const base = (config.publicUrl || window.location.origin).replace(/\/+$/, '');
  const serverUrl = `${base}/`;
  const homeUrl = `${base}/calendars/${encodeURIComponent(account.user.username)}/`;
  const principalUrl = `${base}/principals/${encodeURIComponent(account.user.username)}/`;
  const mcpUrl = `${base}/mcp`;

  const [tab, setTab] = useState<Tab>('caldav');
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [listError, setListError] = useState('');
  const [formError, setFormError] = useState('');
  const [listRequested, setListRequested] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<ApiTokenScope>('read_write');
  const [expiry, setExpiry] = useState<Expiry>('never');
  const [calendarMode, setCalendarMode] = useState<CalendarAccessMode>('all');
  const [selectedCalendarIds, setSelectedCalendarIds] = useState<string[]>(() =>
    account.calendars.map((calendar) => calendar.id),
  );
  const [editTarget, setEditTarget] = useState<string | null>(null);
  const [editMode, setEditMode] = useState<CalendarAccessMode>('all');
  const [editCalendarIds, setEditCalendarIds] = useState<string[]>([]);
  const [revokeTarget, setRevokeTarget] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ token: string; apiToken: ApiToken } | null>(null);

  const loadTokens = useCallback(async () => {
    setListLoading(true);
    try {
      const result = await api.tokens(account.token);
      setTokens(result.tokens);
      setListError('');
    } catch (caught) {
      setListError(caught instanceof ApiError ? caught.message : 'Could not load API tokens');
    } finally {
      setListLoading(false);
    }
  }, [account.token]);

  useEffect(() => {
    if (tab !== 'mcp' || listRequested) return;
    setListRequested(true);
    void loadTokens();
  }, [tab, listRequested, loadTokens]);

  async function copyValue(value: string, message: string) {
    try {
      await navigator.clipboard.writeText(value);
      onNotify(message, 'success');
    } catch {
      onNotify('Copy failed. Select the text manually.', 'error');
    }
  }

  function toggleCalendarId(current: string[], id: string): string[] {
    return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
  }

  function startEditCalendars(entry: ApiToken) {
    setRevokeTarget(null);
    setListError('');
    setEditTarget(entry.id);
    if (entry.calendarIds === null) {
      setEditMode('all');
      setEditCalendarIds(account.calendars.map((calendar) => calendar.id));
    } else {
      setEditMode('selected');
      setEditCalendarIds(entry.calendarIds);
    }
  }

  async function saveTokenCalendars(id: string) {
    if (editMode === 'selected' && editCalendarIds.length === 0) {
      setListError('Select at least one calendar, or switch to All calendars.');
      return;
    }
    setListError('');
    setBusy(true);
    try {
      const result = await api.updateToken(account.token, id, {
        calendarIds: editMode === 'all' ? null : editCalendarIds,
      });
      setTokens((current) =>
        (current ?? []).map((entry) => (entry.id === id ? result.apiToken : entry)),
      );
      setEditTarget(null);
      onNotify('Token calendars updated', 'success');
    } catch (caught) {
      setListError(caught instanceof ApiError ? caught.message : 'Could not update token calendars');
    } finally {
      setBusy(false);
    }
  }

  async function generateToken() {
    const trimmed = name.trim();
    if (!trimmed) {
      setFormError('Give the token a name so you can recognise it later.');
      return;
    }
    if (calendarMode === 'selected' && selectedCalendarIds.length === 0) {
      setFormError('Select at least one calendar, or switch to All calendars.');
      return;
    }
    setFormError('');
    setBusy(true);
    try {
      const result = await api.createToken(account.token, {
        name: trimmed,
        scope,
        calendarIds: calendarMode === 'all' ? null : selectedCalendarIds,
        expiresInDays: expiry === 'never' ? null : Number(expiry),
      });
      setIssued(result);
      setTokens((current) => [result.apiToken, ...(current ?? [])]);
      setName('');
      onNotify('API token created', 'success');
    } catch (caught) {
      setFormError(caught instanceof ApiError ? caught.message : 'Could not create the token');
    } finally {
      setBusy(false);
    }
  }

  async function revokeToken(id: string) {
    setListError('');
    setBusy(true);
    try {
      await api.deleteToken(account.token, id);
      setTokens((current) => (current ?? []).filter((entry) => entry.id !== id));
      setIssued((current) => (current?.apiToken.id === id ? null : current));
      setRevokeTarget(null);
      onNotify('API token revoked', 'success');
    } catch (caught) {
      setListError(caught instanceof ApiError ? caught.message : 'Could not revoke the token');
    } finally {
      setBusy(false);
    }
  }

  const mcpConfig = `{
  "mcpServers": {
    "demeter": {
      "url": "${mcpUrl}",
      "headers": {
        "Authorization": "Bearer ${issued?.token ?? 'YOUR_API_TOKEN'}"
      }
    }
  }
}`;

  return (
    <Modal onClose={onClose} className="max-w-xl" labelledBy="connection-dialog-title">
      <div className="mb-4 flex items-start gap-3">
        <span className="field-icon !h-9 !w-9 !rounded-lg">
          <Server size={17} />
        </span>
        <div>
          <h2
            id="connection-dialog-title"
            className="text-lg font-semibold tracking-[-0.02em]"
          >
            Connect to Demeter
          </h2>
          <p className="mt-0.5 text-xs text-base-content/50">
            Use these details in a CalDAV client, or hand a scoped token to an AI agent.
          </p>
        </div>
      </div>

      <div role="tablist" className="tabs tabs-box mb-4 w-full">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'caldav'}
          className={`tab flex-1 gap-1.5 ${tab === 'caldav' ? 'tab-active' : ''}`}
          onClick={() => setTab('caldav')}
        >
          <Server size={13} /> CalDAV
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'mcp'}
          className={`tab flex-1 gap-1.5 ${tab === 'mcp' ? 'tab-active' : ''}`}
          onClick={() => setTab('mcp')}
        >
          <Bot size={13} /> MCP (AI agents)
        </button>
      </div>

      {tab === 'caldav' ? (
        <div className="space-y-3">
          <div>
            <span className="field-label">Server URL</span>
            <CopyField value={serverUrl} onNotify={onNotify} />
          </div>
          <div>
            <span className="field-label">Calendar home</span>
            <CopyField value={homeUrl} onNotify={onNotify} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-base-300 bg-base-200/50 px-3 py-2">
              <div className="field-label !mb-1">Username</div>
              <div className="truncate text-xs font-medium">{account.user.username}</div>
            </div>
            <div className="rounded-lg border border-base-300 bg-base-200/50 px-3 py-2">
              <div className="field-label !mb-1">Password</div>
              <div className="text-xs text-base-content/55">Your Demeter password</div>
            </div>
          </div>

          <div className="rounded-xl border border-base-300 bg-base-200/40 p-3">
            <div className="step-list">
              <div className="step-item">
                <span>Add a CalDAV account using the server URL or the calendar home above.</span>
              </div>
              <div className="step-item">
                <span>
                  Sign in as <strong>{account.user.username}</strong>. The client discovers the rest
                  from <code className="break-all text-[10px]">{principalUrl}</code>.
                </span>
              </div>
              <div className="step-item">
                <span>
                  Local calendars are read/write. ICS subscriptions appear automatically as read-only
                  calendars.
                </span>
              </div>
            </div>
          </div>

          {serverUrl.startsWith('http://') ? (
            <div className="subscription-note">
              <ShieldAlert size={14} className="mt-0.5 shrink-0" />
              <span>
                This server is using plain HTTP. Put it behind HTTPS before exposing it to the
                internet: CalDAV clients send your password with every request.
              </span>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-base-content/50">
            Point an MCP-capable client at this endpoint. It speaks Streamable HTTP and
            authenticates with a bearer token instead of your password.
          </p>

          <div>
            <span className="field-label">MCP server URL</span>
            <CopyField value={mcpUrl} onNotify={onNotify} />
          </div>

          <div className="rounded-xl border border-base-300 bg-base-200/40 p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-medium text-base-content/50">
              <KeyRound size={12} /> New API token
            </div>
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                void generateToken();
              }}
            >
              <input
                className="input input-sm w-full"
                placeholder="Claude / Cursor agent"
                value={name}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
              />
              <div className="grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="field-label">Scope</span>
                  <select
                    className="select select-sm w-full"
                    value={scope}
                    onChange={(event) => setScope(event.target.value as ApiTokenScope)}
                  >
                    <option value="read_write">Read &amp; write</option>
                    <option value="read">Read only</option>
                  </select>
                </label>
                <label className="block">
                  <span className="field-label">Expires</span>
                  <select
                    className="select select-sm w-full"
                    value={expiry}
                    onChange={(event) => setExpiry(event.target.value as Expiry)}
                  >
                    <option value="never">Never</option>
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="365">1 year</option>
                  </select>
                </label>
              </div>
              <CalendarPicker
                calendars={account.calendars}
                mode={calendarMode}
                selectedIds={selectedCalendarIds}
                onModeChange={(nextMode) => {
                  setCalendarMode(nextMode);
                  if (nextMode === 'selected' && selectedCalendarIds.length === 0) {
                    setSelectedCalendarIds(account.calendars.map((calendar) => calendar.id));
                  }
                }}
                onToggle={(id) => setSelectedCalendarIds((current) => toggleCalendarId(current, id))}
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={
                    busy ||
                    (calendarMode === 'selected' && selectedCalendarIds.length === 0)
                  }
                >
                  {busy ? (
                    <span className="loading loading-spinner loading-xs" />
                  ) : (
                    <KeyRound size={13} />
                  )}
                  Generate
                </button>
              </div>
            </form>
          </div>

          {formError ? (
            <div className="alert alert-error alert-soft py-2 text-xs">{formError}</div>
          ) : null}

          {issued ? (
            <div className="rounded-xl border border-primary/40 bg-primary/10 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-primary">
                  <ShieldCheck size={13} /> Copy this token now
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-xs"
                  onClick={() => void copyValue(issued.token, 'Token copied to clipboard')}
                >
                  <Copy size={12} /> Copy
                </button>
              </div>
              <code className="mt-2 block break-all rounded-lg border border-base-300 bg-base-100 px-2.5 py-2 font-mono text-[11px] leading-[1.45]">
                {issued.token}
              </code>
              <p className="mt-2 text-[10px] leading-[1.4] text-base-content/55">
                Demeter stores only a hash of this token, so it will not be shown again. Lost it?
                Revoke the token and generate a new one.
              </p>
            </div>
          ) : null}

          <div className="overflow-hidden rounded-xl border border-base-300 bg-base-200/40">
            <div className="flex items-center justify-between gap-2 border-b border-base-300/70 px-3 py-1.5">
              <span className="text-[11px] font-medium text-base-content/50">
                MCP client config
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-xs gap-1"
                onClick={() => void copyValue(mcpConfig, 'Config copied to clipboard')}
              >
                <Copy size={11} /> Copy
              </button>
            </div>
            <pre className="overflow-x-auto px-3 py-2 text-[10.5px] leading-[1.5] text-base-content/70">
              <code>{mcpConfig}</code>
            </pre>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-base-content/50">Active tokens</span>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => void loadTokens()}
              disabled={listLoading}
            >
              Refresh
            </button>
          </div>

          {listError ? (
            <div className="alert alert-error alert-soft py-2 text-xs">{listError}</div>
          ) : null}

          {tokens === null ? (
            listError && !listLoading ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-base-300 p-6 text-center">
                <p className="text-xs text-base-content/55">{listError}</p>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => void loadTokens()}
                >
                  Retry
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-center rounded-xl border border-base-300 p-6">
                <span className="loading loading-spinner loading-sm text-base-content/40" />
              </div>
            )
          ) : tokens.length === 0 ? (
            <div className="rounded-xl border border-dashed border-base-300 px-3 py-6 text-center text-[11px] text-base-content/45">
              No API tokens yet. Generate one above to connect an agent.
            </div>
          ) : (
            <div className="space-y-2">
              {tokens.map((entry) => {
                const exposedCalendars =
                  entry.calendarIds === null
                    ? null
                    : account.calendars.filter((calendar) => entry.calendarIds!.includes(calendar.id));
                const isEditing = editTarget === entry.id;
                return (
                <div
                  key={entry.id}
                  className="rounded-xl border border-base-300 bg-base-200/40 px-3 py-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{entry.name}</span>
                        <span
                          className={`badge badge-xs shrink-0 badge-soft ${
                            entry.scope === 'read_write' ? 'badge-primary' : ''
                          }`}
                        >
                          {entry.scope === 'read_write' ? 'Read & write' : 'Read only'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[10px] text-base-content/45">
                        <code className="font-mono">{entry.prefix}…</code>
                        <span aria-hidden>·</span>
                        <span>{lastUsedLabel(entry.lastUsedAt)}</span>
                        <span aria-hidden>·</span>
                        <span className={isExpired(entry.expiresAt) ? 'text-error/80' : ''}>
                          {expiryLabel(entry.expiresAt)}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[10px] text-base-content/60">
                        <CalendarIcon size={10} className="shrink-0 text-base-content/45" />
                        {exposedCalendars === null ? (
                          <span>All calendars</span>
                        ) : exposedCalendars.length === 0 ? (
                          <span className="text-warning">No active calendars</span>
                        ) : (
                          exposedCalendars.map((calendar) => (
                            <span
                              key={calendar.id}
                              className="inline-flex items-center gap-1 rounded-md border border-base-300 bg-base-100/70 px-1.5 py-0.5"
                            >
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ backgroundColor: calendar.color }}
                              />
                              <span className="max-w-28 truncate">{calendar.name}</span>
                            </span>
                          ))
                        )}
                      </div>
                    </div>
                    {revokeTarget === entry.id ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          className="btn btn-error btn-xs"
                          onClick={() => void revokeToken(entry.id)}
                          disabled={busy}
                        >
                          Revoke
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => setRevokeTarget(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs gap-1"
                          onClick={() =>
                            isEditing ? setEditTarget(null) : startEditCalendars(entry)
                          }
                          disabled={busy}
                        >
                          <Pencil size={11} /> Calendars
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs gap-1 text-error/80"
                          onClick={() => {
                            setEditTarget(null);
                            setRevokeTarget(entry.id);
                          }}
                        >
                          <Trash2 size={12} /> Revoke
                        </button>
                      </div>
                    )}
                  </div>
                  {isEditing ? (
                    <div className="mt-2.5 space-y-2 border-t border-base-300/70 pt-2">
                      <CalendarPicker
                        calendars={account.calendars}
                        mode={editMode}
                        selectedIds={editCalendarIds}
                        onModeChange={(nextMode) => {
                          setEditMode(nextMode);
                          if (nextMode === 'selected' && editCalendarIds.length === 0) {
                            setEditCalendarIds(account.calendars.map((calendar) => calendar.id));
                          }
                        }}
                        onToggle={(id) =>
                          setEditCalendarIds((current) => toggleCalendarId(current, id))
                        }
                      />
                      <div className="flex justify-end gap-1">
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => setEditTarget(null)}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-xs"
                          onClick={() => void saveTokenCalendars(entry.id)}
                          disabled={
                            busy || (editMode === 'selected' && editCalendarIds.length === 0)
                          }
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
                );
              })}
            </div>
          )}

          {base.startsWith('http://') ? (
            <div className="subscription-note">
              <ShieldAlert size={14} className="mt-0.5 shrink-0" />
              <span>
                This server is using plain HTTP. Tokens travel in an <code>Authorization</code>{' '}
                header on every request, so terminate TLS before exposing Demeter to the internet.
              </span>
            </div>
          ) : null}
        </div>
      )}

      <div className="modal-action mt-5">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
