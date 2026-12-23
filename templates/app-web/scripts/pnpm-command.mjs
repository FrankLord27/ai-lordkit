import { spawn, spawnSync } from 'node:child_process';

function commandAndArgs(args) {
  if (process.platform !== 'win32') return ['pnpm', args];
  return [
    process.env.ComSpec ?? 'cmd.exe',
    ['/d', '/s', '/c', 'pnpm.cmd', ...args],
  ];
}

export function spawnPnpmSync(args, options = {}) {
  const [command, commandArgs] = commandAndArgs(args);
  return spawnSync(command, commandArgs, options);
}

export function spawnPnpm(args, options = {}) {
  const [command, commandArgs] = commandAndArgs(args);
  return spawn(command, commandArgs, options);
}
