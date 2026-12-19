import { spawn } from 'node:child_process';
import path from 'node:path';

const viteCli = path.resolve('node_modules', 'vite', 'bin', 'vite.js');

const devEnv = { ...process.env, MYTASKS_DEV: '1' };
const server = spawn(process.execPath, ['--watch', '--import', 'tsx', 'server/index.ts'], { stdio: 'inherit', env: devEnv });
const client = spawn(process.execPath, [viteCli, '--host'], { stdio: 'inherit', env: devEnv });

function shutdown(signal) {
  if (!server.killed) server.kill(signal);
  if (!client.killed) client.kill(signal);
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
server.on('exit', (code) => {
  if (code !== null && code !== 0) {
    client.kill();
    process.exit(code);
  }
});
client.on('exit', (code) => {
  if (code !== null && code !== 0) {
    server.kill();
    process.exit(code);
  }
});
