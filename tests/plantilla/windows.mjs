import { cp, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceRoot = path.join(repositoryRoot, 'templates/app-web');
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'app-web-template-windows-'));
const projectRoot = path.join(temporaryRoot, 'project');

try {
  await cp(sourceRoot, projectRoot, {
    recursive: true,
    filter: (source) => !['.git', 'node_modules', '.next', 'dist'].includes(path.basename(source)),
  });
  const result = spawnSync(process.execPath, ['scripts/ci.mjs', '--windows'], {
    cwd: projectRoot,
    env: process.env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.status !== 0) {
    throw new Error(`La prueba Windows terminó con código ${result.status}.`);
  }
} finally {
  await rm(temporaryRoot, { recursive: true, force: true });
}
