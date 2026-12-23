import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const source = path.join(projectRoot, 'AGENTS.md');
const destination = path.join(projectRoot, '.github', 'copilot-instructions.md');

await writeFile(destination, await readFile(source, 'utf8'));
