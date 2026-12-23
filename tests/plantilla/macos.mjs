import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceRoot = path.join(repositoryRoot, 'templates/app-web');
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'app-web-template-macos-'));
const projectRoot = path.join(temporaryRoot, 'project');
const home = path.join(temporaryRoot, 'home');
const projectEnvPath = path.join(projectRoot, '.env');
const projectEnvSentinel = Buffer.from(
  '# Decoy developer config (macOS)\nTEMPLATE_ENV_SENTINEL=must-survive-macos-suite\n',
);

const environment = {
  ...process.env,
  CI: 'true',
  HOME: home,
  XDG_CONFIG_HOME: path.join(home, '.config'),
  PNPM_HOME: path.join(home, '.local', 'share', 'pnpm'),
  NODE_ENV: 'test',
  WEB_ORIGIN: process.env.WEB_ORIGIN ?? 'http://127.0.0.1:3000',
  TRUSTED_PROXY: process.env.TRUSTED_PROXY ?? 'false',
  HOST: process.env.HOST ?? '127.0.0.1',
};

for (const key of Object.keys(environment)) {
  if (/^(CLAUDE|CODEX|COPILOT|GEMINI|ANTIGRAVITY)_/i.test(key)) {
    delete environment[key];
  }
}

function runSuccessfully(label, command, args, cwd = projectRoot, env = environment) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} falló con código ${result.status}:\n${result.stdout ?? ''}${result.stderr ?? ''}`);
  }
  console.log(`✓ ${label}`);
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

async function assertSentinelEnv(stage) {
  assert.deepEqual(
    await readFile(projectEnvPath),
    projectEnvSentinel,
    `El .env de señuelo cambió o se eliminó ${stage}.`,
  );
}

try {
  assert.ok(environment.DATABASE_URL, 'Falta DATABASE_URL para la prueba en macOS.');
  assert.ok(environment.REDIS_URL, 'Falta REDIS_URL para la prueba en macOS.');

  await cp(sourceRoot, projectRoot, {
    recursive: true,
    filter: async (source) => {
      const relative = path.relative(sourceRoot, source);
      const segments = relative.split(path.sep);
      const name = path.basename(source);
      if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) return false;
      if (segments.some((segment) => [
        '.claude',
        '.codex',
        '.copilot',
        '.gemini',
        '.git',
        '.config',
        '.idea',
        '.vscode',
        'node_modules',
        '.next',
        '.turbo',
        'dist',
        'coverage',
      ].includes(segment))) return false;
      return !(await lstat(source)).isSymbolicLink();
    },
  });
  await mkdir(home, { recursive: true });
  await writeFile(projectEnvPath, projectEnvSentinel);

  const installArgs = ['install', '--frozen-lockfile'];
  if (process.env.TEMPLATE_TEST_STORE) {
    installArgs.push('--store-dir', path.resolve(process.env.TEMPLATE_TEST_STORE));
  }
  runSuccessfully('instalación limpia en macOS', 'pnpm', installArgs);
  runSuccessfully('git init aislado en macOS', 'git', ['init', '--quiet']);
  runSuccessfully('config Git local en macOS', 'git', ['config', '--local', 'user.name', 'Template Test']);
  runSuccessfully('correo Git local en macOS', 'git', ['config', '--local', 'user.email', 'template@example.com']);
  runSuccessfully('firma deshabilitada en repo temporal', 'git', ['config', '--local', 'commit.gpgsign', 'false']);
  runSuccessfully('prepare y hooks en macOS', 'pnpm', ['prepare']);
  runSuccessfully('migraciones contra PostgreSQL real en macOS', 'pnpm', ['db:migrate']);
  runSuccessfully('lint en macOS', 'pnpm', ['lint']);
  runSuccessfully('typecheck en macOS', 'pnpm', ['typecheck']);
  runSuccessfully('primera suite completa contra PostgreSQL y Redis en macOS', 'pnpm', ['test']);
  runSuccessfully(
    'segunda suite consecutiva sobre el mismo Redis y PostgreSQL en macOS',
    'pnpm',
    ['--filter', '@app/api', 'test'],
  );
  await assertSentinelEnv('tras dos pasadas completas en macOS');
  console.log('✓ el .env de señuelo sobrevive idéntico en macOS');
  runSuccessfully('build en macOS', 'pnpm', ['build']);
  runSuccessfully('escaneo de secretos en macOS', 'pnpm', ['scan:secrets']);
} finally {
  let sentinelPreserved = false;
  try {
    await assertSentinelEnv('al finalizar la ejecución en macOS');
    sentinelPreserved = true;
  } catch (error) {
    console.error(`La suite en macOS alteró o eliminó el .env de señuelo: ${error.message}`);
  }
  await rm(temporaryRoot, { recursive: true, force: true });
  assert.ok(sentinelPreserved, 'El .env de señuelo del proyecto temporal en macOS debe permanecer intacto.');
}
