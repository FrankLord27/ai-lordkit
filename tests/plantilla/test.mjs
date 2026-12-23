import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceIndex = process.argv.indexOf('--source');
const sourceRoot = sourceIndex === -1
  ? path.join(repositoryRoot, 'templates/app-web')
  : path.resolve(process.cwd(), process.argv[sourceIndex + 1] ?? '');
if (
  (sourceIndex === -1 && process.argv.length !== 2)
  || (sourceIndex !== -1 && (!process.argv[sourceIndex + 1] || process.argv.length !== sourceIndex + 2))
) {
  throw new Error('Uso: node tests/plantilla/test.mjs [--source <directorio>]');
}
if (!(await lstat(sourceRoot)).isDirectory()) {
  throw new Error(`La fuente de la plantilla no es un directorio: ${sourceRoot}`);
}
for (const requiredFile of [
  'pnpm-workspace.yaml',
  'compose.yaml',
  '.githooks/pre-commit',
  'apps/api/prisma/schema.prisma',
  'apps/api/test/auth.integration.test.mjs',
]) {
  if (!(await lstat(path.join(sourceRoot, requiredFile))).isFile()) {
    throw new Error(`La fuente no contiene la plantilla completa: falta ${requiredFile}`);
  }
}
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'ai-lordkit-template-'));
const pnpmStore = process.env.TEMPLATE_TEST_STORE
  ? path.resolve(process.env.TEMPLATE_TEST_STORE)
  : path.join(temporaryRoot, 'pnpm-store');
const projectRoot = path.join(temporaryRoot, 'project');
const home = path.join(temporaryRoot, 'home');
const dockerConfig = path.join(temporaryRoot, 'docker-config');
const projectName = `template-${randomBytes(6).toString('hex')}`;
let composeStarted = false;
let composeEnvironment;

const baseEnvironment = {
  PATH: process.env.PATH ?? '',
  LANG: 'C.UTF-8',
  CI: 'true',
  HOME: home,
  XDG_CONFIG_HOME: path.join(home, '.config'),
  PNPM_HOME: path.join(home, '.local', 'share', 'pnpm'),
  DOCKER_CONFIG: dockerConfig,
  POSTGRES_USER: 'template',
  POSTGRES_PASSWORD: randomBytes(24).toString('base64url'),
  POSTGRES_DB: 'template',
  REDIS_PASSWORD: randomBytes(24).toString('base64url'),
  WEB_ORIGIN: 'http://127.0.0.1:3000',
  TRUSTED_PROXY: 'loopback',
  HOST: '127.0.0.1',
  NODE_ENV: 'test',
};

function run(command, args, cwd = projectRoot, overrides = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...baseEnvironment, ...overrides },
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status ?? 1,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

function runSuccessfully(label, command, args, cwd = projectRoot, overrides = {}) {
  const result = run(command, args, cwd, overrides);
  if (result.status !== 0) {
    throw new Error(`${label} falló con código ${result.status}:\n${result.output}`);
  }
  console.log(`✓ ${label}`);
  return result.output;
}

async function reservePort() {
  const server = await import('node:net').then(({ createServer }) => createServer());
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('No se pudo asignar un puerto local.'));
        return;
      }
      const port = address.port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForService(command, args, overrides, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const result = run(command, args, projectRoot, overrides);
    if (result.status === 0) return;
    await delay(1_000);
  }
  throw new Error(`${label} no quedó listo en 60 segundos.`);
}

async function runNextSmokeTest(environment) {
  const port = await reservePort();
  const server = spawn('pnpm', [
    '--filter',
    '@app/web',
    'exec',
    'next',
    'start',
    '--hostname',
    '127.0.0.1',
    '--port',
    String(port),
  ], {
    cwd: projectRoot,
    env: { ...environment, NODE_ENV: 'production' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const errors = [];
  server.stderr.on('data', (chunk) => errors.push(chunk.toString()));

  try {
    let response;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      if (server.exitCode !== null) break;
      try {
        response = await fetch(`http://127.0.0.1:${port}/`, {
          signal: AbortSignal.timeout(1_000),
        });
        break;
      } catch {
        await delay(1_000);
      }
    }
    assert.ok(response, `Next no respondió: ${errors.join('')}`);
    assert.equal(response.status, 200);
    const policy = response.headers.get('content-security-policy') ?? '';
    assert.match(policy, /script-src .*'nonce-[^']+' 'strict-dynamic'/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
    await response.body?.cancel();
    console.log('✓ Next sirve la página con CSP por nonce y sin unsafe-inline/eval');
  } finally {
    if (server.exitCode === null) {
      server.kill('SIGTERM');
      await Promise.race([
        new Promise((resolve) => server.once('exit', resolve)),
        delay(5_000),
      ]);
      if (server.exitCode === null) server.kill('SIGKILL');
    }
  }
}

try {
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
  await Promise.all([
    import('node:fs/promises').then(({ mkdir }) => mkdir(home, { recursive: true })),
    import('node:fs/promises').then(({ mkdir }) => mkdir(dockerConfig, { recursive: true })),
  ]);

  runSuccessfully('git init aislado', 'git', ['init', '--quiet']);
  runSuccessfully('config Git local de pruebas', 'git', ['config', '--local', 'user.name', 'Template Test']);
  runSuccessfully('correo Git de pruebas', 'git', ['config', '--local', 'user.email', 'template@example.com']);
  runSuccessfully('firma deshabilitada solo en el repo temporal', 'git', ['config', '--local', 'commit.gpgsign', 'false']);

  const postgresPort = await reservePort();
  const redisPort = await reservePort();
  const databaseUrl = new URL('postgresql://127.0.0.1');
  databaseUrl.username = 'template';
  databaseUrl.password = baseEnvironment.POSTGRES_PASSWORD;
  databaseUrl.port = String(postgresPort);
  databaseUrl.pathname = '/template';
  const redisUrl = new URL('redis://127.0.0.1');
  redisUrl.password = baseEnvironment.REDIS_PASSWORD;
  redisUrl.port = String(redisPort);
  const environment = {
    ...baseEnvironment,
    POSTGRES_PORT: String(postgresPort),
    REDIS_PORT: String(redisPort),
    DATABASE_URL: databaseUrl.toString(),
    REDIS_URL: redisUrl.toString(),
  };
  composeEnvironment = environment;

  runSuccessfully('instalación limpia y lockfile congelado', 'pnpm', [
    'install',
    '--frozen-lockfile',
    '--store-dir',
    pnpmStore,
  ], projectRoot, environment);
  assert.equal(
    runSuccessfully('hook pre-commit instalado', 'git', ['config', '--get', 'core.hooksPath']).trim(),
    '.githooks',
  );

  composeStarted = true;
  runSuccessfully('PostgreSQL y Redis aislados iniciados', 'docker', [
    'compose',
    '--project-name',
    projectName,
    '-f',
    path.join(projectRoot, 'compose.yaml'),
    'up',
    '-d',
  ], projectRoot, environment);
  await waitForService('docker', [
    'compose',
    '--project-name',
    projectName,
    '-f',
    path.join(projectRoot, 'compose.yaml'),
    'exec',
    '-T',
    'postgres',
    'pg_isready',
    '-U',
    'template',
    '-d',
    'template',
  ], environment, 'PostgreSQL');
  await waitForService('docker', [
    'compose',
    '--project-name',
    projectName,
    '-f',
    path.join(projectRoot, 'compose.yaml'),
    'exec',
    '-T',
    'redis',
    'sh',
    '-c',
    'redis-cli -a "$REDIS_PASSWORD" ping | grep -q PONG',
  ], environment, 'Redis');
  console.log('✓ PostgreSQL y Redis listos');

  runSuccessfully('migración contra PostgreSQL real', 'pnpm', ['db:migrate'], projectRoot, environment);
  runSuccessfully('lint', 'pnpm', ['lint'], projectRoot, environment);
  runSuccessfully('typecheck', 'pnpm', ['typecheck'], projectRoot, environment);
  runSuccessfully('integración contra PostgreSQL y Redis reales', 'pnpm', ['test'], projectRoot, environment);
  runSuccessfully('build de producción', 'pnpm', ['build'], projectRoot, environment);
  runSuccessfully('auditoría de dependencias', 'pnpm', ['audit', '--audit-level=high'], projectRoot, environment);
  runSuccessfully('escaneo de secretos', 'pnpm', ['scan:secrets'], projectRoot, environment);

  const dryRun = runSuccessfully(
    'protección de main en seco',
    'node',
    ['scripts/protect-main.mjs', '--dry-run', 'example/template-app'],
  );
  const protectionPreview = JSON.parse(dryRun);
  assert.equal(protectionPreview.applied, false);
  assert.equal(protectionPreview.endpoint, '/repos/example/template-app/branches/main/protection');
  console.log('✓ la protección en seco no aplicó cambios');

  runSuccessfully('primer commit con todas las barreras en verde', 'git', ['add', '-A']);
  runSuccessfully('pre-commit acepta la plantilla intacta', 'git', ['commit', '-m', 'test: plantilla limpia']);

  const syntaxFailure = path.join(projectRoot, 'apps/web/app/broken.tsx');
  await writeFile(syntaxFailure, 'export default function Broken( {');
  runSuccessfully('stage del fallo de sintaxis temporal', 'git', ['add', 'apps/web/app/broken.tsx']);
  const lintBlock = run('git', ['commit', '-m', 'test: sintaxis inválida']);
  assert.notEqual(lintBlock.status, 0, 'El hook permitió un commit con sintaxis inválida.');
  assert.match(lintBlock.output, /Parsing error|Unexpected token|Failed to parse/i);
  console.log('✓ el hook bloquea el commit con sintaxis inválida');
  runSuccessfully('retirada del fixture temporal de sintaxis', 'git', ['restore', '--staged', '--', 'apps/web/app/broken.tsx']);
  await rm(syntaxFailure);

  const secretFixture = path.join(projectRoot, 'secret-fixture.txt');
  await writeFile(secretFixture, `fixture=${`ghp_${'A'.repeat(36)}`}\n`);
  runSuccessfully('stage del secreto falso temporal', 'git', ['add', 'secret-fixture.txt']);
  await writeFile(secretFixture, 'fixture sin secreto en el working tree\n');
  const secretScan = run('pnpm', ['scan:secrets', '--', '--staged']);
  assert.notEqual(secretScan.status, 0, 'El escáner no detectó el secreto en el índice Git.');
  assert.match(secretScan.output, /secret-fixture\.txt/);
  assert.doesNotMatch(secretScan.output, /ghp_A/);
  const secretBlock = run('git', ['commit', '-m', 'test: secreto en el índice']);
  assert.notEqual(secretBlock.status, 0, 'El hook permitió un commit con un secreto.');
  assert.match(secretBlock.output, /secret-fixture\.txt/);
  assert.doesNotMatch(secretBlock.output, /ghp_A/);
  console.log('✓ el escáner lee el índice Git y el hook bloquea secretos sin imprimirlos');

  await runNextSmokeTest(environment);
} finally {
  if (composeStarted) {
    const cleanup = run('docker', [
      'compose',
      '--project-name',
      projectName,
      '-f',
      path.join(projectRoot, 'compose.yaml'),
      'down',
      '--volumes',
      '--remove-orphans',
    ], projectRoot, composeEnvironment);
    if (cleanup.status !== 0) {
      console.error(`No se pudieron retirar los servicios temporales:\n${cleanup.output}`);
    }
  }
  await rm(temporaryRoot, { recursive: true, force: true });
}
