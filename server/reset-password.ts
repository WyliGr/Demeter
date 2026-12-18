/**
 * Password reset helper. Usage:
 *   node server/reset-password.ts <username> <new-password>
 * Inside Docker:
 *   docker compose exec demeter node server/reset-password.ts admin 'a-new-password'
 */
import { loadConfig } from './config.ts';
import { closeDatabase, openDatabase } from './db.ts';
import { hashPassword, MAX_PASSWORD_LENGTH } from './auth.ts';
import { deleteUserApiTokens, deleteUserSessions, getUserByUsername, updateUserPassword } from './store.ts';

const username = process.argv[2];
const password = process.argv[3];

if (!username || !password) {
  console.error('Usage: node server/reset-password.ts <username> <new-password>');
  process.exit(1);
}

if (password.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

if (password.length > MAX_PASSWORD_LENGTH) {
  console.error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
  process.exit(1);
}

const config = loadConfig();
const db = openDatabase(config.dataDir);
const user = getUserByUsername(db, username);
if (!user) {
  console.error(`No user named "${username}".`);
  closeDatabase(db);
  process.exit(1);
}

updateUserPassword(db, user.id, await hashPassword(password));
deleteUserSessions(db, user.id);
deleteUserApiTokens(db, user.id);
closeDatabase(db);
console.log(`Password updated for "${user.username}". All sessions and API tokens were revoked.`);
