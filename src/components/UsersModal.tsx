import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Trash2, UserPlus, Users } from 'lucide-react';
import { api, ApiError } from '../api.ts';
import type { Account, ManagedUser } from '../types.ts';
import { Modal } from './Modal.tsx';

interface UsersModalProps {
  account: Account;
  onClose: () => void;
}

export function UsersModal({ account, onClose }: UsersModalProps) {
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [listLoading, setListLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);
  const [newUser, setNewUser] = useState({
    username: '',
    displayName: '',
    password: '',
    isAdmin: false,
  });
  const [resetTarget, setResetTarget] = useState<number | null>(null);
  const [resetPassword, setResetPassword] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<number | null>(null);

  const load = useCallback(async () => {
    setListLoading(true);
    try {
      const result = await api.users(account.token);
      setUsers(result.users);
      setError('');
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not load users');
    } finally {
      setListLoading(false);
    }
  }, [account.token]);

  useEffect(() => {
    void load();
  }, [load]);

  async function createUser() {
    setError('');
    setNotice('');
    if (!newUser.username.trim() || !newUser.password) {
      setError('Username and password are required.');
      return;
    }
    setBusy(true);
    try {
      await api.createUser(account.token, {
        username: newUser.username.trim(),
        password: newUser.password,
        displayName: newUser.displayName.trim() || newUser.username.trim(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        isAdmin: newUser.isAdmin,
      });
      setNewUser({ username: '', displayName: '', password: '', isAdmin: false });
      setShowCreate(false);
      setNotice('Account created.');
      await load();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not create the account.');
    } finally {
      setBusy(false);
    }
  }

  async function resetPasswordForUser() {
    if (resetTarget === null) return;
    if (resetPassword.length < 8) {
      setError('Password needs at least 8 characters.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api.resetUserPassword(account.token, resetTarget, resetPassword);
      setNotice('Password reset.');
      setResetTarget(null);
      setResetPassword('');
      await load();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not reset the password.');
    } finally {
      setBusy(false);
    }
  }

  async function deleteUser(id: number) {
    setError('');
    setBusy(true);
    try {
      await api.deleteUser(account.token, id);
      setNotice('Account deleted.');
      setDeleteTarget(null);
      await load();
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not delete the account.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose} className="max-w-xl" labelledBy="users-dialog-title">
      <div className="mb-4 flex items-start justify-between gap-3 pr-6">
        <div>
          <h2 id="users-dialog-title" className="text-lg font-semibold tracking-[-0.02em]">
            Users
          </h2>
          <p className="mt-1 text-xs text-base-content/50">
            Accounts on this Demeter server. Deleted users lose all calendars and events.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setShowCreate((value) => !value)}
        >
          <UserPlus size={14} /> Add user
        </button>
      </div>

      {showCreate ? (
        <div className="mb-4 rounded-xl border border-base-300 bg-base-200/50 p-3">
          <div className="mb-2 flex items-center gap-2">
            <span className="field-label !mb-0">New account</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              className="input input-sm"
              placeholder="Username"
              value={newUser.username}
              onChange={(event) => setNewUser({ ...newUser, username: event.target.value })}
              autoCapitalize="none"
            />
            <input
              className="input input-sm"
              placeholder="Display name"
              value={newUser.displayName}
              onChange={(event) => setNewUser({ ...newUser, displayName: event.target.value })}
            />
            <input
              className="input input-sm"
              type="password"
              placeholder="Password (8+ characters)"
              value={newUser.password}
              onChange={(event) => setNewUser({ ...newUser, password: event.target.value })}
            />
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                className="checkbox checkbox-xs"
                checked={newUser.isAdmin}
                onChange={(event) => setNewUser({ ...newUser, isAdmin: event.target.checked })}
              />
              Administrator
            </label>
          </div>
          <div className="mt-2.5 flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-xs" onClick={() => setShowCreate(false)}>
              Cancel
            </button>
            <button type="button" className="btn btn-primary btn-xs" onClick={createUser} disabled={busy}>
              Create
            </button>
          </div>
        </div>
      ) : null}

      {error ? <div className="alert alert-error alert-soft mb-3 py-2 text-xs">{error}</div> : null}
      {notice ? <div className="alert alert-success alert-soft mb-3 py-2 text-xs">{notice}</div> : null}

      <div className="overflow-x-auto rounded-xl border border-base-300">
        {!users ? (
          error && !listLoading ? (
            <div className="flex flex-col items-center gap-2 p-8 text-center">
              <p className="text-xs text-base-content/55">{error}</p>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => void load()}
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-center p-8">
              <span className="loading loading-spinner loading-sm text-base-content/40" />
            </div>
          )
        ) : users.length === 0 ? (
          <div className="p-6 text-center text-xs text-base-content/45">No users yet.</div>
        ) : (
          <table className="table table-sm">
            <thead>
              <tr>
                <th>Account</th>
                <th>Calendars</th>
                <th>Sessions</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>
                    <div className="font-medium">{user.displayName}</div>
                    <div className="text-[10px] text-base-content/45">
                      @{user.username}
                      {user.isAdmin ? ' · admin' : ''}
                    </div>
                  </td>
                  <td>{user.calendarCount}</td>
                  <td>{user.sessionCount}</td>
                  <td>
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs btn-square"
                        title="Reset password"
                        onClick={() => {
                          setResetTarget(resetTarget === user.id ? null : user.id);
                          setResetPassword('');
                        }}
                      >
                        <KeyRound size={13} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-xs btn-square text-error/80"
                        title="Delete account"
                        onClick={() => setDeleteTarget(deleteTarget === user.id ? null : user.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                    {resetTarget === user.id ? (
                      <div className="mt-2 flex items-center gap-1.5">
                        <input
                          className="input input-xs w-36"
                          type="password"
                          placeholder="New password"
                          value={resetPassword}
                          onChange={(event) => setResetPassword(event.target.value)}
                          autoFocus
                        />
                        <button
                          type="button"
                          className="btn btn-primary btn-xs"
                          onClick={resetPasswordForUser}
                          disabled={busy}
                        >
                          Save
                        </button>
                      </div>
                    ) : null}
                    {deleteTarget === user.id ? (
                      <div className="mt-2 flex items-center justify-end gap-1.5 text-[10px]">
                        <span className="text-base-content/55">Delete forever?</span>
                        <button
                          type="button"
                          className="btn btn-error btn-xs"
                          onClick={() => deleteUser(user.id)}
                          disabled={busy}
                        >
                          Yes, delete
                        </button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="mt-4 flex items-start gap-2 text-[10px] text-base-content/40">
        <Users size={12} className="mt-0.5 shrink-0" />
        <p>
          Public registration is controlled by DEMETER_ALLOW_SIGNUP on the server. Admins can
          always add accounts here.
        </p>
      </div>

      <div className="modal-action mt-4">
        <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
