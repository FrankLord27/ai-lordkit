import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import os from 'node:os';
import path from 'node:path';
import { createConnection, createServer } from 'node:net';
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
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.github/copilot-instructions.md',
  '.github/workflows/ci.yml',
  'scripts/ci.mjs',
  'scripts/pnpm-command.mjs',
  'scripts/setup-local.mjs',
  'scripts/test.mjs',
  'apps/api/prisma/schema.prisma',
  'apps/api/test/auth.integration.test.mjs',
]) {
  if (!(await lstat(path.join(sourceRoot, requiredFile))).isFile()) {
    throw new Error(`La fuente no contiene la plantilla completa: falta ${requiredFile}`);
  }
}
const projectWorkflow = await readFile(path.join(sourceRoot, '.github/workflows/ci.yml'), 'utf8');
const projectCiScript = await readFile(path.join(sourceRoot, 'scripts/ci.mjs'), 'utf8');
const templateWorkflow = await readFile(
  path.join(repositoryRoot, '.github/workflows/plantilla.yml'),
  'utf8',
);
assert.match(projectWorkflow, /node scripts\/ci\.mjs --verify/);
assert.doesNotMatch(projectWorkflow, /templates\/app-web/);
assert.match(projectCiScript, /'git', '--no-banner', '--redact'/);
assert.match(projectWorkflow, /fetch-depth: 0/);
assert.ok(
  projectWorkflow.indexOf('pnpm/action-setup') < projectWorkflow.indexOf('actions/setup-node'),
  'pnpm debe configurarse antes de setup-node con caché pnpm.',
);
assert.match(projectCiScript, /--verify/);
assert.match(projectCiScript, /--windows/);
assert.match(templateWorkflow, /tests\/plantilla\/test\.mjs/);
assert.match(templateWorkflow, /tests\/plantilla\/windows\.mjs/);
assert.match(templateWorkflow, /actionlint_1\.7\.12_linux_amd64\.tar\.gz/);
assert.match(templateWorkflow, /8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8/);
const authForm = await readFile(path.join(sourceRoot, 'apps/web/app/auth-forms.tsx'), 'utf8');
assert.equal((authForm.match(/data-primary-action/g) ?? []).length, 1);
const agentRules = await readFile(path.join(sourceRoot, 'AGENTS.md'), 'utf8');
const documentedCommands = [...new Set(
  [...agentRules.matchAll(/`([^`]+)`/g)]
    .map((match) => match[1].replace(/\s+/g, ' '))
    .filter((command) => /(?:^|\s)(?:pnpm|docker|node|set|createdb) /.test(command)),
)];
for (const command of ['pnpm setup:local', 'pnpm test', 'pnpm dev', 'pnpm admin:create', 'pnpm ci:verify']) {
  assert.ok(documentedCommands.includes(command), `AGENTS.md no documenta: ${command}`);
}
for (const command of documentedCommands) {
  const guard = spawnSync('bash', [path.join(repositoryRoot, 'hooks/guard.sh')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: sourceRoot }),
    encoding: 'utf8',
  });
  assert.equal(guard.status, 0, `El guard bloquea una orden de AGENTS.md: ${command}\n${guard.stderr}`);
}
console.log(`✓ el guard deja pasar las ${documentedCommands.length} órdenes de AGENTS.md`);
console.log('✓ CI generado es autónomo, valida historial y comparte scripts multiplataforma');
const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'ai-lordkit-template-'));
const pnpmStore = process.env.TEMPLATE_TEST_STORE
  ? path.resolve(process.env.TEMPLATE_TEST_STORE)
  : path.join(temporaryRoot, 'pnpm-store');
const projectRoot = path.join(temporaryRoot, 'project');
const home = path.join(temporaryRoot, 'home');
const dockerConfig = path.join(temporaryRoot, 'docker-config');
const projectName = `template-${randomBytes(6).toString('hex')}`;
const projectEnvPath = path.join(projectRoot, '.env');
const projectEnvSentinel = Buffer.from(
  '# Decoy developer config\nTEMPLATE_ENV_SENTINEL=must-survive-suite\nCUSTOM_FLAG=keep-exact-bytes\n',
);
const setupProjectName = `template-setup-${randomBytes(6).toString('hex')}`;
let setupStarted = false;
let composeStarted = false;
let composeEnvironment;

async function assertSentinelEnv(stage) {
  assert.deepEqual(
    await readFile(projectEnvPath),
    projectEnvSentinel,
    `El .env de señuelo cambió o se eliminó ${stage}.`,
  );
}

const baseEnvironment = {
  PATH: process.env.PATH ?? '',
  LANG: 'C.UTF-8',
  CI: 'true',
  HOME: home,
  XDG_CONFIG_HOME: path.join(home, '.config'),
  ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : { TMPDIR: temporaryRoot }),
  PNPM_HOME: path.join(home, '.local', 'share', 'pnpm'),
  DOCKER_CONFIG: dockerConfig,
  POSTGRES_USER: 'template',
  POSTGRES_PASSWORD: randomBytes(24).toString('base64url'),
  POSTGRES_DB: 'template_test',
  REDIS_PASSWORD: randomBytes(24).toString('base64url'),
  // Puerto distinto del habitual: la suite no debe depender del 3000.
  WEB_ORIGIN: 'http://127.0.0.1:3999/',
  TRUSTED_PROXY: 'false',
  HOST: '127.0.0.1',
  NODE_ENV: 'test',
  ...(process.env.GITLEAKS_BIN ? { GITLEAKS_BIN: process.env.GITLEAKS_BIN } : {}),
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
    assert.equal(response.headers.get('x-powered-by'), null);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(response.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
    assert.doesNotMatch(policy, /upgrade-insecure-requests/);
    const forms = (await response.text()).match(/<form\b[^>]*>/g) ?? [];
    assert.equal(forms.length, 2);
    for (const form of forms) {
      assert.match(form, /method="post"/i, 'Sin JavaScript, el formulario pondría la contraseña en la URL.');
    }
    console.log('✓ Next sirve la página con CSP por nonce y sin unsafe-inline/eval');
    console.log('✓ sin JavaScript los formularios envían por POST y no ponen la contraseña en la URL');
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

// Recorrido de una persona: sin variables en el proceso, solo pnpm setup:local y pnpm test.
async function runSetupTest() {
  const setupRoot = path.join(temporaryRoot, setupProjectName);
  await cp(projectRoot, setupRoot, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => !['.env', '.git', '.next', '.turbo'].includes(path.basename(source)),
  });
  const personEnvironment = Object.fromEntries(
    ['PATH', 'LANG', 'HOME', 'XDG_CONFIG_HOME', 'TMPDIR', 'PNPM_HOME', 'DOCKER_CONFIG']
      .map((key) => [key, baseEnvironment[key]]),
  );
  const execute = (label, args) => {
    const result = spawnSync('pnpm', args, {
      cwd: setupRoot,
      env: personEnvironment,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    const output = `${result.stdout}${result.stderr}`;
    assert.equal(result.status, 0, `${label} falló:\n${output}`);
    return output;
  };

  setupStarted = true;
  const firstOutput = execute('pnpm setup:local', ['setup:local']);
  const generated = await readFile(path.join(setupRoot, '.env'), 'utf8');
  for (const key of ['POSTGRES_PASSWORD', 'REDIS_PASSWORD', 'MFA_ENCRYPTION_KEYS']) {
    const secret = new RegExp(`^${key}=(.+)$`, 'm').exec(generated)?.[1];
    assert.ok(secret, `setup:local no generó ${key}.`);
    assert.ok(!firstOutput.includes(secret), `setup:local imprimió ${key}.`);
  }
  assert.match(execute('segundo pnpm setup:local', ['setup:local']), /ya existía: no se ha modificado/);
  assert.equal(await readFile(path.join(setupRoot, '.env'), 'utf8'), generated);
  console.log('✓ setup:local crea .env, servicios y tablas, no imprime claves y no pisa .env al repetirse');

  execute('pnpm test sin variables en el shell', ['test']);
  assert.equal(await readFile(path.join(setupRoot, '.env'), 'utf8'), generated);
  console.log('✓ pnpm test funciona en un proyecto recién preparado sin leer .env desde el shell');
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
  await writeFile(projectEnvPath, projectEnvSentinel);
  await Promise.all([
    mkdir(home, { recursive: true }),
    mkdir(dockerConfig, { recursive: true }),
  ]);
  const formSource = await readFile(
    path.join(projectRoot, 'apps/web/app/auth-forms.tsx'),
    'utf8',
  );
  for (const requiredFormPattern of [
    'aria-invalid=',
    'aria-describedby=',
    'formState.isSubmitting',
    'data-primary-action',
    'role="alert"',
  ]) {
    assert.ok(formSource.includes(requiredFormPattern), `Falta accesibilidad de formulario: ${requiredFormPattern}`);
  }
  console.log('✓ formularios muestran errores asociados y estado accesible de envío');

  const copiedRules = await readFile(path.join(projectRoot, 'AGENTS.md'), 'utf8');
  const copilotRules = await readFile(
    path.join(projectRoot, '.github/copilot-instructions.md'),
    'utf8',
  );
  assert.equal(copilotRules, copiedRules, 'AGENTS.md y Copilot deben coincidir antes de instalar.');
  console.log('✓ AGENTS.md y Copilot coinciden antes de pnpm install');

  const postgresPort = await reservePort();
  const redisPort = await reservePort();
  const databaseUrl = new URL('postgresql://127.0.0.1');
  databaseUrl.username = 'template';
  databaseUrl.password = baseEnvironment.POSTGRES_PASSWORD;
  databaseUrl.port = String(postgresPort);
  databaseUrl.pathname = '/template_test';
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

  const installOutput = runSuccessfully('instalación limpia y lockfile congelado antes de git init', 'pnpm', [
    'install',
    '--frozen-lockfile',
    '--store-dir',
    pnpmStore,
  ], projectRoot, environment);
  assert.match(installOutput, /Git no está inicializado aquí/);
  assert.equal(
    (await readFile(path.join(projectRoot, 'CLAUDE.md'), 'utf8')).trim(),
    '@AGENTS.md',
  );
  assert.equal(
    (await readFile(path.join(projectRoot, 'GEMINI.md'), 'utf8')).trim(),
    '@./AGENTS.md',
  );
  console.log('✓ AGENTS.md es fuente única; imports y copia de Copilot están sincronizados');

  runSuccessfully('git init aislado después de instalar', 'git', ['init', '--quiet']);
  runSuccessfully('config Git local de pruebas', 'git', ['config', '--local', 'user.name', 'Template Test']);
  runSuccessfully('correo Git de pruebas', 'git', ['config', '--local', 'user.email', 'template@example.com']);
  runSuccessfully('firma deshabilitada solo en el repo temporal', 'git', ['config', '--local', 'commit.gpgsign', 'false']);
  runSuccessfully('prepara hook después de git init', 'pnpm', ['prepare']);
  assert.equal(
    runSuccessfully('hook pre-commit instalado', 'git', ['config', '--get', 'core.hooksPath']).trim(),
    '.githooks',
  );
  runSuccessfully('pre-commit acepta la plantilla intacta', 'git', ['add', '-A']);
  runSuccessfully('commit inicial para escanear el historial del proyecto generado', 'git', [
    'commit',
    '-m',
    'test: plantilla limpia',
  ]);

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
    'template_test',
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

  runSuccessfully('migraciones iniciales para sembrar datos ajenos de control', 'pnpm', [
    'db:migrate',
  ], projectRoot, environment);
  runSuccessfully('dato ajeno de control en PostgreSQL', 'docker', [
    'compose',
    '--project-name',
    projectName,
    '-f',
    path.join(projectRoot, 'compose.yaml'),
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    'template',
    '-d',
    'template_test',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    'INSERT INTO "User" (id, email, "displayName", "passwordHash", role, status, "isActive", "createdAt", "updatedAt") VALUES (\'foreign-keep-id\', \'foreign-keep@example.com\', \'Foreign User\', \'placeholder\', \'USER\', \'ACTIVE\', true, NOW(), NOW());',
  ], projectRoot, environment);
  runSuccessfully('clave ajena de control en Redis', 'docker', [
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
    'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning SET template:foreign:sentinel keep-me | grep -q OK',
  ], projectRoot, environment);

  runSuccessfully('CI de proyecto: migración, lint, tipos, integración, build, audit, secretos e historial', 'node', [
    'scripts/ci.mjs',
    '--verify',
    '--skip-install',
  ], projectRoot, environment);
  runSuccessfully(
    'segunda suite consecutiva sobre el mismo Redis y PostgreSQL de pruebas',
    'pnpm',
    ['--filter', '@app/api', 'test'],
    projectRoot,
    environment,
  );
  await assertSentinelEnv('tras pasar la suite completa dos veces');
  console.log('✓ el .env de señuelo sobrevive idéntico tras dos pasadas completas');

  const foreignRedisValue = runSuccessfully('clave ajena en Redis intacta (sin FLUSHDB/FLUSHALL)', 'docker', [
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
    'redis-cli -a "$REDIS_PASSWORD" --no-auth-warning GET template:foreign:sentinel',
  ], projectRoot, environment).trim();
  assert.equal(foreignRedisValue, 'keep-me');

  const foreignUserCount = runSuccessfully('fila ajena en PostgreSQL intacta', 'docker', [
    'compose',
    '--project-name',
    projectName,
    '-f',
    path.join(projectRoot, 'compose.yaml'),
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    'template',
    '-d',
    'template_test',
    '-tAc',
    'SELECT count(*) FROM "User" WHERE email = \'foreign-keep@example.com\';',
  ], projectRoot, environment).trim();
  assert.equal(foreignUserCount, '1');

  const leftoverTestUsers = runSuccessfully('sin usuarios temporales de prueba residuales en PostgreSQL', 'docker', [
    'compose',
    '--project-name',
    projectName,
    '-f',
    path.join(projectRoot, 'compose.yaml'),
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    'template',
    '-d',
    'template_test',
    '-tAc',
    'SELECT count(*) FROM "User" WHERE email <> \'foreign-keep@example.com\';',
  ], projectRoot, environment).trim();
  assert.equal(leftoverTestUsers, '0');

  let probeConnections = 0;
  const dbProbeServer = createServer((socket) => {
    probeConnections += 1;
    socket.destroy();
  });
  await new Promise((resolve, reject) => {
    dbProbeServer.once('error', reject);
    dbProbeServer.listen(0, '127.0.0.1', resolve);
  });
  try {
    const probeAddress = dbProbeServer.address();
    assert.ok(probeAddress && typeof probeAddress !== 'string');
    const nonTestDbUrl = new URL(databaseUrl.toString());
    nonTestDbUrl.port = String(probeAddress.port);
    nonTestDbUrl.pathname = '/template';
    const rejectedNonTestDb = await new Promise((resolve, reject) => {
      const child = spawn('pnpm', ['--filter', '@app/api', 'test'], {
        cwd: projectRoot,
        env: { ...baseEnvironment, ...environment, DATABASE_URL: nonTestDbUrl.toString() },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      child.stdout.on('data', (chunk) => { output += chunk.toString(); });
      child.stderr.on('data', (chunk) => { output += chunk.toString(); });
      child.once('error', reject);
      child.once('exit', (code) => resolve({ status: code ?? 1, output }));
    });
    assert.notEqual(rejectedNonTestDb.status, 0, 'La suite aceptó una base PostgreSQL sin nombre de pruebas.');
    assert.match(rejectedNonTestDb.output, /nombre incluya test/i);
    assert.equal(
      probeConnections,
      0,
      `La guarda de base de pruebas se conectó ${probeConnections} veces antes de rechazar la base.`,
    );
  } finally {
    await new Promise((resolve) => dbProbeServer.close(resolve));
  }
  await assertSentinelEnv('tras rechazar una base PostgreSQL sin nombre de pruebas');

  const rejectedNonTestEnv = run('pnpm', ['--filter', '@app/api', 'test'], projectRoot, {
    ...environment,
    NODE_ENV: 'development',
  });
  assert.notEqual(rejectedNonTestEnv.status, 0, 'La suite aceptó NODE_ENV=development.');
  assert.match(rejectedNonTestEnv.output, /NODE_ENV=test/i);
  await assertSentinelEnv('tras rechazar NODE_ENV=development');
  console.log('✓ la suite rechaza bases sin nombre de pruebas sin conectarse y rechaza NODE_ENV distinto de test');

  const failingSuite = run('pnpm', ['--filter', '@app/api', 'test'], projectRoot, {
    ...environment,
    WEB_ORIGIN: 'origen-invalido',
  });
  assert.notEqual(failingSuite.status, 0, 'La suite debía fallar con un WEB_ORIGIN inválido.');
  await assertSentinelEnv('tras fallar la suite de integración');
  console.log('✓ el .env de señuelo sobrevive idéntico cuando la suite falla');

  const isPortOpen = (port) => new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const done = (result) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(result);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(200, () => done(false));
  });

  const interruptedTmpDir = path.join(temporaryRoot, 'interrupted-tmp');
  await mkdir(interruptedTmpDir, { recursive: true });
  const interrupted = spawn(
    process.execPath,
    [
      '--test',
      '--test-concurrency=1',
      '--test-name-pattern=production config|development Swagger',
      'test/auth.integration.test.mjs',
    ],
    {
      cwd: path.join(projectRoot, 'apps/api'),
      env: { ...environment, TMPDIR: interruptedTmpDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let interruptedStdout = '';
  interrupted.stdout.on('data', (chunk) => {
    interruptedStdout += chunk.toString();
  });
  let interruptedTriggered = false;
  let observedChildPort = null;
  const interruptedExit = new Promise((resolve) => interrupted.once('exit', (code, signal) => resolve({ code, signal })));
  const deadline = Date.now() + 15_000;
  let tapSeenAt = null;
  while (Date.now() < deadline && interrupted.exitCode === null && interrupted.signalCode === null) {
    const entries = await readdir(interruptedTmpDir);
    const runtimeEntry = entries.find((entry) => entry.startsWith('app-api-config-test-'));
    if (runtimeEntry) {
      try {
        const runtimeEnv = await readFile(path.join(interruptedTmpDir, runtimeEntry, '.env'), 'utf8');
        const match = /^PORT=(\d+)$/m.exec(runtimeEnv);
        if (match) {
          const port = Number(match[1]);
          if (await isPortOpen(port)) {
            observedChildPort = port;
            interrupted.kill('SIGTERM');
            interruptedTriggered = true;
            break;
          }
        }
      } catch {
        // El archivo .env temporal aún se está escribiendo o ya se borró.
      }
    }
    if (tapSeenAt === null && interruptedStdout.includes('TAP version')) {
      tapSeenAt = Date.now();
    }
    if (tapSeenAt !== null && Date.now() - tapSeenAt >= 4_000) {
      interrupted.kill('SIGTERM');
      interruptedTriggered = true;
      break;
    }
    await delay(15);
  }
  if (!interruptedTriggered && interrupted.exitCode === null && interrupted.signalCode === null) {
    interrupted.kill('SIGTERM');
  }
  const interruptedResult = await Promise.race([
    interruptedExit,
    delay(5_000).then(async () => {
      if (interrupted.exitCode === null && interrupted.signalCode === null) {
        interrupted.kill('SIGKILL');
      }
      return interruptedExit;
    }),
  ]);
  assert.ok(
    interruptedResult.signal !== null || interruptedResult.code !== 0,
    `La prueba interrumpida no se detuvo como se esperaba (código ${interruptedResult.code}, señal ${interruptedResult.signal}).`,
  );
  assert.ok(
    observedChildPort !== null,
    'No se observó el puerto de la API hija escuchando antes de enviar SIGTERM.',
  );
  let childStillListening = true;
  for (let check = 0; check < 20; check += 1) {
    if (!(await isPortOpen(observedChildPort))) {
      childStillListening = false;
      break;
    }
    await delay(100);
  }
  assert.equal(
    childStillListening,
    false,
    `La API hija quedó huérfana escuchando en 127.0.0.1:${observedChildPort} tras SIGTERM al padre.`,
  );
  // La limpieza mata la API antes de borrar su carpeta: con el puerto ya cerrado puede faltar un instante.
  let remainingTempDirs = [];
  for (let check = 0; check < 20; check += 1) {
    remainingTempDirs = (await readdir(interruptedTmpDir))
      .filter((entry) => entry.startsWith('app-api-config-test-'));
    if (remainingTempDirs.length === 0) break;
    await delay(100);
  }
  assert.deepEqual(
    remainingTempDirs,
    [],
    `Quedaron directorios temporales huérfanos tras SIGTERM al padre: ${remainingTempDirs.join(', ')}`,
  );
  await assertSentinelEnv('tras interrumpir la suite durante la prueba de configuración');
  await rm(interruptedTmpDir, { recursive: true, force: true });
  console.log('✓ tras SIGTERM solo al padre no queda API huérfana, ni carpeta temporal, y el .env sobrevive idéntico');

  const dryRun = runSuccessfully(
    'protección de main en seco',
    'node',
    ['scripts/protect-main.mjs', '--dry-run', 'example/template-app'],
  );
  const protectionPreview = JSON.parse(dryRun);
  assert.equal(protectionPreview.applied, false);
  assert.equal(protectionPreview.endpoint, '/repos/example/template-app/branches/main/protection');
  assert.deepEqual(protectionPreview.body.required_status_checks.contexts, [
    'template',
    'windows',
    'codeql',
  ]);
  assert.equal(protectionPreview.body.required_pull_request_reviews.required_approving_review_count, 0);
  const templateWorkflow = await readFile(
    path.join(projectRoot, '.github/workflows/ci.yml'),
    'utf8',
  );
  for (const requiredCheck of protectionPreview.body.required_status_checks.contexts) {
    assert.match(templateWorkflow, new RegExp(`name: ${requiredCheck}\\b`));
  }
  assert.match(templateWorkflow, /timeout-minutes: 25/);
  assert.match(templateWorkflow, /gitleaks_8\.30\.1_linux_x64\.tar\.gz/);
  assert.match(templateWorkflow, /551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb/);
  assert.match(templateWorkflow, /runs-on: windows-latest/);
  assert.equal(
    JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8')).engines.node,
    '>=24 <25',
  );
  const invalidProtection = run('node', [
    'scripts/protect-main.mjs',
    '--dry-run',
    '../..',
  ]);
  assert.notEqual(invalidProtection.status, 0, 'protect-main aceptó un path traversal.');
  console.log('✓ la protección en seco no aplicó cambios');

  const syntaxFailure = path.join(projectRoot, 'apps/web/app/broken.tsx');
  await writeFile(syntaxFailure, 'export default function Broken( {');
  runSuccessfully('stage del fallo de sintaxis temporal', 'git', ['add', 'apps/web/app/broken.tsx']);
  const lintBlock = run('git', ['commit', '-m', 'test: sintaxis inválida']);
  assert.notEqual(lintBlock.status, 0, 'El hook permitió un commit con sintaxis inválida.');
  assert.match(lintBlock.output, /Parsing error|Unexpected token|Failed to parse/i);
  console.log('✓ el hook bloquea el commit con sintaxis inválida');
  runSuccessfully('retirada del fixture temporal de sintaxis', 'git', ['restore', '--staged', '--', 'apps/web/app/broken.tsx']);
  await rm(syntaxFailure);

  const securityProbe = path.join(projectRoot, 'apps/api/src/security-probe.ts');
  const safeProbe = path.join(projectRoot, 'apps/api/src/security-safe-probe.ts');
  const dtoProbe = path.join(projectRoot, 'apps/api/src/security.dto.ts');
  await writeFile(dtoProbe, [
    "import { createZodDto } from 'nestjs-zod';",
    "import { z } from 'zod';",
    'const registerSchema = z.object({ email: z.email() }).strict();',
    'export class RegisterDto extends createZodDto(registerSchema) {}',
  ].join('\n'));
  await writeFile(safeProbe, [
    "import { Body, Controller, Post } from '@nestjs/common';",
    "import { createZodDto } from 'nestjs-zod';",
    "import { z } from 'zod';",
    "import { RegisterDto as SignUpDto } from './security.dto.js';",
    'declare const prisma: { user: { create(args: { data: Record<string, unknown> }): unknown; update(args: { data: Record<string, unknown> }): unknown } };',
    'declare const input: { email: string; displayName?: string };',
    'const localSchema = z.object({ email: z.email() }).strict();',
    'export class LocalDto extends createZodDto(localSchema) {}',
    '@Controller() export class SafeProbeController {',
    '  @Post() imported(@Body() input: SignUpDto) { return input; }',
    '  @Post() local(@Body() input: LocalDto) { return input; }',
    '  @Post() explicit() {',
    '    const data = { email: input.email, displayName: input.displayName };',
    '    prisma.user.create({ data });',
    '    prisma.user.update({ data: { ...(input.displayName !== undefined ? { displayName: input.displayName } : {}) } });',
    '  }',
    '}',
  ].join('\n'));
  const safeLint = run('pnpm', ['exec', 'eslint', 'apps/api/src/security-safe-probe.ts']);
  assert.equal(safeLint.status, 0, `El lint rechazó patrones seguros:\n${safeLint.output}`);
  console.log('✓ el lint acepta DTOs locales/importados y campos Prisma explícitos');
  await writeFile(securityProbe, [
    "import { Body, Controller, Post, Req } from '@nestjs/common';",
    "import * as common from '@nestjs/common';",
    "import type { Request } from 'express';",
    "type UserDelegate = { create(args: { data: Record<string, unknown> }): unknown; update(args: { data: Record<string, unknown> }): unknown; updateMany(args: { data: Record<string, unknown> }): unknown; upsert(args: { create: Record<string, unknown>; update: Record<string, unknown> }): unknown; createMany(args: { data: Record<string, unknown>[] }): unknown };",
    'type Db = { user: UserDelegate; $transaction(callback: (tx: Db) => unknown): unknown };',
    'declare const prisma: Db;',
    'declare const rest: Record<string, unknown>;',
    'declare const body: Record<string, unknown>;',
    'const users = prisma.user;',
    'const db = prisma;',
    '@Controller() class ProbeController {',
    "  @Post() unsafe(@Body() body: Record<string, unknown>) {",
    '    prisma.user.create({ data: { ...rest } });',
    '    prisma.user.update({ data: body });',
    '    prisma.user.update({ data: { profile: { ...rest } } });',
    '    users.create({ data: { ...rest } });',
    '    db.user.update({ data: { ...rest } });',
    '    prisma.user.upsert({ where: {}, create: { ...rest }, update: { ...rest } });',
    '    prisma.user.updateMany({ where: {}, data: { ...rest } });',
    '    prisma.user.createMany({ data: [{ ...rest }] });',
    '    prisma.$transaction(async (tx) => tx.user.update({ data: { ...rest } }));',
    '    prisma.user.create({ data: { profile: Object.assign({}, body) } });',
    '    prisma.user.create({ data: request.body });',
    '    return body;',
    '  }',
    "  @Post() namespaced(@common.Body() body: unknown) { return body; }",
    "  @Post() requestBody(@Req() request: Request) { return prisma.user.create({ data: request.body }); }",
    '}',
  ].join('\n'));
  runSuccessfully('stage de la regresión de validación insegura', 'git', [
    'add',
    'apps/api/src/security-probe.ts',
  ]);
  const securityBlock = run('git', ['commit', '-m', 'test: entrada no validada']);
  assert.notEqual(securityBlock.status, 0, 'El hook permitió @Body sin DTO Zod o spread en Prisma.');
  assert.match(securityBlock.output, /body-requires-zod-dto/);
  assert.match(securityBlock.output, /no-prisma-data-spread/);
  console.log('✓ el hook bloquea @Body sin DTO Zod y spreads del cliente en Prisma');
  runSuccessfully('retira fixture de regresión de seguridad', 'git', [
    'restore',
    '--staged',
    '--',
    'apps/api/src/security-probe.ts',
  ]);
  await rm(securityProbe);

  const secretFixture = path.join(projectRoot, 'secret-fixture.txt');
  const fakeGithubToken = `ghp_${'A'.repeat(36)}`;
  const fakeStripeKey = `sk_live_${'B'.repeat(28)}`;
  const fakeSlackToken = `xoxb-${'C'.repeat(28)}`;
  const fakeShortPassword = `password="${'D'.repeat(16)}"`;
  await writeFile(secretFixture, [
    `github=${fakeGithubToken}`,
    `stripe=${fakeStripeKey}`,
    `slack=${fakeSlackToken}`,
    fakeShortPassword,
  ].join('\n'));
  runSuccessfully('stage del secreto falso temporal', 'git', ['add', 'secret-fixture.txt']);
  await writeFile(secretFixture, 'fixture sin secreto en el working tree\n');
  const secretScan = run('pnpm', ['scan:secrets', '--', '--staged']);
  assert.notEqual(secretScan.status, 0, 'El escáner no detectó el secreto en el índice Git.');
  assert.match(secretScan.output, /secret-fixture\.txt/);
  assert.doesNotMatch(secretScan.output, /ghp_A|sk_live_B|xoxb-C|password=D/);
  const secretBlock = run('git', ['commit', '-m', 'test: secreto en el índice']);
  assert.notEqual(secretBlock.status, 0, 'El hook permitió un commit con un secreto.');
  assert.match(secretBlock.output, /secret-fixture\.txt/);
  assert.doesNotMatch(secretBlock.output, /ghp_A|sk_live_B|xoxb-C|password=D/);
  console.log('✓ el escáner lee el índice Git y el hook bloquea secretos sin imprimirlos');

  await runNextSmokeTest(environment);
  await runSetupTest();
} finally {
  let sentinelPreserved = false;
  try {
    await assertSentinelEnv('al finalizar la ejecución');
    sentinelPreserved = true;
  } catch (error) {
    console.error(`La suite alteró o eliminó el .env de señuelo: ${error.message}`);
  }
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
  if (setupStarted) {
    // Por nombre de proyecto: no necesita leer su .env.
    const cleanup = run('docker', [
      'compose',
      '--project-name',
      setupProjectName,
      'down',
      '--volumes',
      '--remove-orphans',
    ], temporaryRoot);
    if (cleanup.status !== 0) {
      console.error(`No se pudieron retirar los servicios de setup:local:\n${cleanup.output}`);
    }
  }
  await rm(temporaryRoot, { recursive: true, force: true });
  assert.ok(sentinelPreserved, 'El .env de señuelo del proyecto temporal debe permanecer intacto.');
}
