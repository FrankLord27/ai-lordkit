import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const [mode, repository, confirmation] = process.argv.slice(2);
const usage = 'Uso: node scripts/protect-main.mjs --dry-run OWNER/REPO | --apply OWNER/REPO --confirm OWNER/REPO';

if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
  console.error(usage);
  process.exit(2);
}

const policy = {
  required_status_checks: {
    strict: true,
    contexts: ['template'],
  },
  enforce_admins: true,
  required_pull_request_reviews: {
    required_approving_review_count: 1,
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

if (mode === '--dry-run') {
  console.log(JSON.stringify({
    method: 'PUT',
    endpoint: `/repos/${repository}/branches/main/protection`,
    body: policy,
    applied: false,
  }, null, 2));
  process.exit(0);
}

if (mode !== '--apply' || confirmation !== '--confirm' || process.argv[5] !== repository || !stdin.isTTY) {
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

if (result.status !== 0) {
  console.error('GitHub no aplicó la protección de main.');
  process.exit(result.status ?? 1);
}
