import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import path from 'node:path';

const dbPath = process.env.MYTASKS_DB_PATH ?? path.join(process.cwd(), 'data', 'mytasks.db');
const db = new DatabaseSync(dbPath);
const owner = db.prepare('SELECT id, email FROM users WHERE id = 1').get();

if (!owner) {
  console.log('No account initialized yet. Open MyTasks in your browser to create your credentials.');
  process.exit(0);
}

const rl = readline.createInterface({ input, output });
const newPassword = await rl.question(`Enter new password for ${owner.email} (min 8 chars): `);
rl.close();

if (newPassword.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}

const salt = crypto.randomBytes(16);
const derived = crypto.scryptSync(newPassword, salt, 64, { N: 16384, r: 8, p: 1 });
const hash = `scrypt:${salt.toString('hex')}:${derived.toString('hex')}`;

db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = 1').run(
  hash,
  new Date().toISOString(),
);
db.prepare('DELETE FROM sessions WHERE user_id = 1').run();
console.log('Password updated and all active sessions revoked.');
