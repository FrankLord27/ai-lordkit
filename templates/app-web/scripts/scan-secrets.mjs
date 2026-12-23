import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const stagedOnly = process.argv.includes('--staged');
const command = stagedOnly
  ? ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']
  : ['ls-files', '-co', '--exclude-standard', '-z'];
const listed = spawnSync('git', command, { cwd: root, encoding: 'utf8' });

if (listed.status !== 0) {
  console.error('No se pudieron enumerar los archivos Git para el escaneo de secretos.');
  process.exit(listed.status ?? 1);
}

const secretPatterns = [
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{30,}/,
  /\bsk_live_[A-Za-z0-9]{16,}\b/,
  /\bxox(?:[abprs]-)?[A-Za-z0-9-]{10,}\b/,
  /AKIA[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:@/\s]+:[^@/\s]{6,}@/i,
  /(?:api[_-]?key|secret|password|token)\s*[:=]\s*["'][A-Za-z0-9_./+=-]{16,}["']/i,
  /^\s*(?:api[_-]?key|secret|password|token)\s*=\s*[A-Za-z0-9_./+=-]{16,}\s*$/im,
];
const errors = [];

for (const relativePath of new Set(listed.stdout.split('\0').filter(Boolean))) {
  if (relativePath === 'scripts/scan-secrets.mjs' || relativePath.startsWith('.git/')) continue;

  let contents;
  try {
    if (stagedOnly) {
      const staged = spawnSync('git', ['show', `:./${relativePath}`], {
        cwd: root,
        encoding: 'utf8',
      });
      if (staged.status !== 0) {
        console.error(`No se pudo leer del índice Git: ${relativePath}`);
        process.exit(staged.status ?? 1);
      }
      contents = staged.stdout;
    } else {
      const filePath = path.join(root, relativePath);
      if (lstatSync(filePath).isSymbolicLink()) continue;
      contents = readFileSync(filePath, 'utf8');
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
    throw error;
  }

  for (const pattern of secretPatterns) {
    if (pattern.test(contents)) {
      errors.push(relativePath);
      break;
    }
  }
}

if (errors.length > 0) {
  console.error(`Posibles secretos encontrados en:\n${[...new Set(errors)].map((file) => `- ${file}`).join('\n')}`);
  process.exit(1);
}

console.log('Sin patrones de secretos detectados.');
