import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnPnpm } from '../../../scripts/pnpm-command.mjs';

const apiRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputEntry = path.join(apiRoot, 'dist', 'main.js');
const compiler = spawnPnpm([
  'exec',
  'tsc',
  '-p',
  'tsconfig.build.json',
  '--watch',
  '--preserveWatchOutput',
], {
  cwd: apiRoot,
  stdio: 'inherit',
});

let server;
let stopping = false;
let compilerError;

compiler.on('error', (error) => {
  compilerError = error;
});

function stop(signal = 'SIGTERM') {
  if (stopping) return;
  stopping = true;
  server?.kill(signal);
  compiler.kill(signal);
}

process.once('SIGINT', () => stop('SIGINT'));
process.once('SIGTERM', () => stop('SIGTERM'));

try {
  for (let attempt = 0; attempt < 60 && !existsSync(outputEntry); attempt += 1) {
    if (compilerError) throw compilerError;
    if (compiler.exitCode !== null) {
      throw new Error(`El compilador TypeScript terminó con código ${compiler.exitCode}.`);
    }
    await delay(500);
  }

  if (!existsSync(outputEntry)) {
    throw new Error('TypeScript no generó dist/main.js en 30 segundos.');
  }

  server = spawn(process.execPath, ['--watch', 'dist/main.js'], {
    cwd: apiRoot,
    stdio: 'inherit',
  });
  const exitCode = await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.once('exit', (code) => resolve(code ?? 1));
    if (compilerError) reject(compilerError);
    compiler.once('exit', (code) => {
      if (!stopping) reject(new Error(`El compilador TypeScript terminó con código ${code}.`));
    });
  });
  process.exitCode = exitCode;
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Falló el supervisor de desarrollo.');
  process.exitCode = 1;
} finally {
  stop();
}
