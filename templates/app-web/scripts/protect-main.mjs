import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const args = process.argv.slice(2);
const mode = args[0];
const repository = args[1];
const usage = 'Uso: node scripts/protect-main.mjs --dry-run OWNER/REPO | --apply OWNER/REPO --confirm OWNER/REPO';

function isValidRepository(value) {
  if (!value || value.split('/').length !== 2) return false;
  const [owner, repo] = value.split('/');
  return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)
    && /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/.test(repo);
}

if (!isValidRepository(repository)) {
  console.error(usage);
  process.exit(2);
}

const policy = {
  required_status_checks: {
    strict: true,
    contexts: ['template', 'windows', 'codeql'],
  },
  enforce_admins: true,
  required_pull_request_reviews: {
    required_approving_review_count: 0,
    dismiss_stale_reviews: true,
  },
  restrictions: null,
  required_linear_history: true,
  allow_force_pushes: false,
  allow_deletions: false,
  block_creations: false,
  required_conversation_resolution: true,
  lock_branch: false,
  allow_fork_syncing: true,
};

if (mode === '--dry-run' && args.length === 2) {
  console.log(JSON.stringify({
    method: 'PUT',
    endpoint: `/repos/${repository}/branches/main/protection`,
    body: policy,
    applied: false,
  }, null, 2));
  process.exit(0);
}

if (
  mode !== '--apply'
  || args.length !== 4
  || args[2] !== '--confirm'
  || args[3] !== repository
  || !stdin.isTTY
) {
  console.error(`${usage}\nLa aplicación requiere TTY y confirmación duplicada del mismo repo.`);
  process.exit(2);
}

const prompt = createInterface({ input: stdin, output: stdout });
const answer = await prompt.question(`Escribe ${repository} para proteger main: `);
prompt.close();

if (answer !== repository) {
  console.error('Confirmación incorrecta; no se cambió la protección.');
  process.exit(1);
}

const result = spawnSync('gh', [
  'api',
  `repos/${repository}/branches/main/protection`,
  '--method',
  'PUT',
  '--input',
  '-',
], {
  input: JSON.stringify(policy),
  encoding: 'utf8',
  stdio: ['pipe', 'inherit', 'inherit'],
});

if (result.error) {
  console.error(`No se pudo ejecutar gh: ${result.error.message}`);
  process.exit(1);
}
if (result.status !== 0) {
  console.error('GitHub no aplicó la protección de main.');
  process.exit(result.status ?? 1);
}
