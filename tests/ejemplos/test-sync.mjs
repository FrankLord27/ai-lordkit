#!/usr/bin/env node
// Verifica que cada bloque Markdown marcado con `sync:<ruta>` en skills/ y agents/
// coincide literalmente con el archivo real ejecutado o compilado en tests/ejemplos/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');

const SEARCH_ROOTS = ['skills', 'agents'];
const SYNC_MARKER_RE = /^(?:\/\/|--|#)\s*sync:([A-Za-z0-9._/-]+)\s*$/;

function collectMarkdown(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectMarkdown(full, out);
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
}

const files = [];
for (const root of SEARCH_ROOTS) {
  collectMarkdown(path.join(repoRoot, root), files);
}

let checkedBlocks = 0;
const errors = [];

for (const mdFile of files.sort()) {
  const relMd = path.relative(repoRoot, mdFile).replace(/\\/g, '/');
  const lines = fs.readFileSync(mdFile, 'utf8').split(/\r?\n/);

  let inFence = false;
  let fenceStart = 0;
  let blockLines = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      if (!inFence) {
        inFence = true;
        fenceStart = i + 2;
        blockLines = [];
      } else {
        inFence = false;
        if (blockLines.length > 0) {
          const m = blockLines[0].trim().match(SYNC_MARKER_RE);
          if (m) {
            checkedBlocks++;
            const targetRel = m[1];
            const targetAbs = path.join(repoRoot, targetRel);
            if (!fs.existsSync(targetAbs)) {
              errors.push(`${relMd}:${fenceStart}: archivo referenciado no existe: ${targetRel}`);
            } else {
              const expected = fs.readFileSync(targetAbs, 'utf8').replace(/\r\n/g, '\n').trimEnd();
              const actual = blockLines.slice(1).join('\n').replace(/\r\n/g, '\n').trimEnd();
              if (actual !== expected) {
                const expLines = expected.split('\n');
                const actLines = actual.split('\n');
                let diffLine = 1;
                const maxLen = Math.max(expLines.length, actLines.length);
                for (let k = 0; k < maxLen; k++) {
                  if (expLines[k] !== actLines[k]) {
                    diffLine = k + 1;
                    break;
                  }
                }
                errors.push(
                  `${relMd}:${fenceStart}: desincronizado respecto a ${targetRel} (primera diferencia en línea ${diffLine})`,
                );
              }
            }
          }
        }
        blockLines = [];
      }
      continue;
    }
    if (inFence) blockLines.push(line);
  }
}

if (checkedBlocks === 0) {
  console.error('✗ test-sync: no se encontró ningún bloque marcado con sync:<ruta>');
  process.exit(1);
}

if (errors.length > 0) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}

console.log(`✓ test-sync: ${checkedBlocks} bloque(s) de documentación sincronizados literalmente con tests/ejemplos/`);
