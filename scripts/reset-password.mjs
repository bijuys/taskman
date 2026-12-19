import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import path from 'node:path';

const dbPath = process.env.MYTASKS_DB_PATH ?? path.join(process.cwd(), 'data', 'mytasks.db');
const db = new Database(dbPath);
const users = db.prepare('SELECT id, email, role FROM users ORDER BY id ASC').all();

if (users.length === 0) {
  console.log('No account initialized yet. Open Taskman in your browser to create the Super Admin account.');
  process.exit(0);
}

const rl = readline.createInterface({ input, output });
let targetEmail = users[0].email;
if (users.length > 1) {
  console.log('Existing users:');
  for (const u of users) {
    console.log(`  - ${u.email} (${u.role})`);
  }
  const entered = (await rl.question(`Enter email to reset password [${targetEmail}]: `)).trim();
  if (entered) targetEmail = entered.toLowerCase();
}

const target = db.prepare('SELECT id, email FROM users WHERE lower(email) = lower(?)').get(targetEmail);
if (!target) {
  rl.close();
  console.error(`User not found: ${targetEmail}`);
  process.exit(1);
}

const newPassword = await rl.question(`Enter new password for ${target.email} (min 8 chars): `);
rl.close();

if (newPassword.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

const salt = crypto.randomBytes(16);
const derived = crypto.scryptSync(newPassword, salt, 64, { N: 16384, r: 8, p: 1 });
const hash = `scrypt:${salt.toString('hex')}:${derived.toString('hex')}`;

db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
  hash,
  new Date().toISOString(),
  target.id,
);
db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
console.log(`Password updated for ${target.email} and all active sessions revoked.`);
