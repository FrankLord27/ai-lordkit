import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { resolveGitleaks } from './gitleaks.mjs';
import { spawnPnpmSync } from './pnpm-command.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run(command, args, cwd, expected = 0) {
  const result = command === 'pnpm'
    ? spawnPnpmSync(args, { cwd, encoding: 'utf8' })
    : spawnSync(command, args, { cwd, encoding: 'utf8' });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  if (result.error) throw result.error;
  if (result.status !== expected) {
    throw new Error(`${command} ${args.join(' ')} terminó con ${result.status}, se esperaba ${expected}:\n${output}`);
  }
  if (output) process.stdout.write(output);
  return output;
}

function runChecks(cwd, { install }) {
  const gitleaks = resolveGitleaks(process.env);
  if (install) run('pnpm', ['install', '--frozen-lockfile'], cwd);
  for (const command of [
    ['db:migrate'],
    ['lint'],
    ['typecheck'],
    ['test'],
    ['build'],
    ['audit', '--audit-level=high'],
    ['scan:secrets'],
  ]) {
    run('pnpm', command, cwd);
  }
  if (gitleaks.binary) {
    run(gitleaks.binary, ['git', '--no-banner', '--redact'], cwd);
  } else {
    console.warn(gitleaks.warning);
  }
}

async function runWindowsSmoke() {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'app-web-windows-ci-'));
  const cleanProject = path.join(temporaryRoot, 'project');
  try {
    await cp(projectRoot, cleanProject, {
      recursive: true,
      filter: (source) => {
        const name = path.basename(source);
        if (['.git', 'node_modules', '.next', '.turbo', 'dist', '.mail'].includes(name)) return false;
        if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) return false;
        return true;
      },
    });
    run('pnpm', ['install', '--frozen-lockfile'], cleanProject);
    run('git', ['init', '--quiet'], cleanProject);
    run('git', ['config', '--local', 'user.name', 'Template CI'], cleanProject);
    run('git', ['config', '--local', 'user.email', 'ci@users.noreply.github.com'], cleanProject);
    run('git', ['config', '--local', 'commit.gpgsign', 'false'], cleanProject);
    run('pnpm', ['prepare'], cleanProject);
    if (run('git', ['config', '--get', 'core.hooksPath'], cleanProject).trim() !== '.githooks') {
      throw new Error('El hook Git no quedó configurado como .githooks.');
    }
    run('pnpm', ['lint'], cleanProject);
    run('pnpm', ['typecheck'], cleanProject);
    run('pnpm', ['build'], cleanProject);
    run('pnpm', ['test:scripts'], cleanProject);
    run('git', ['add', '-A'], cleanProject);
    if (process.platform === 'win32') {
      run('git', ['update-index', '--chmod=+x', '.githooks/pre-commit'], cleanProject);
    }
    run('git', ['commit', '-m', 'test: commit con hook'], cleanProject);

    const invalidFile = path.join(cleanProject, 'apps/api/src/hook-probe.ts');
    await writeFile(invalidFile, 'const rejected: = true;\n');
    run('git', ['add', 'apps/api/src/hook-probe.ts'], cleanProject);
    run('git', ['commit', '-m', 'test: sintaxis invalida'], cleanProject, 1);
    run('git', ['restore', '--staged', '--', 'apps/api/src/hook-probe.ts'], cleanProject);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

const [mode, option] = process.argv.slice(2);
if (mode === '--verify') {
  if (option && option !== '--skip-install') throw new Error(`Opción desconocida: ${option}`);
  runChecks(projectRoot, { install: option !== '--skip-install' });
} else if (mode === '--windows' && !option) {
  await runWindowsSmoke();
} else {
  throw new Error('Uso: node scripts/ci.mjs --verify [--skip-install] | --windows');
}
