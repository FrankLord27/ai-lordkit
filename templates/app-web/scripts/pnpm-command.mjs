import { spawn, spawnSync } from 'node:child_process';

const command = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const shell = process.platform === 'win32';

export function spawnPnpmSync(args, options = {}) {
  return spawnSync(command, args, { ...options, shell });
}

export function spawnPnpm(args, options = {}) {
  return spawn(command, args, { ...options, shell });
}
