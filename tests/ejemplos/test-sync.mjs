#!/usr/bin/env node
// Verifica que cada par guía/archivo declarado en sync-manifest.json exista con su marca
// `sync:<ruta-instalada-en-skills>` y coincida literalmente con el archivo probado en
// `skills/nestjs-security-hardening/examples/`, sin marcas huérfanas ni faltantes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, '../..');
const defaultManifestPath = path.join(__dirname, 'sync-manifest.json');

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

function resolveTarget(repoRoot, targetRel) {
  const inSkills = path.join(repoRoot, 'skills', targetRel);
  if (fs.existsSync(inSkills)) return inSkills;
  return path.join(repoRoot, targetRel);
}

export function verifySync({ repoRoot, manifestPath }) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest) || manifest.length === 0) {
    return { checkedBlocks: 0, errors: ['sync-manifest.json debe contener al menos un par guía/archivo'] };
  }

  const expectedCounts = new Map();
  for (const entry of manifest) {
    const key = `${entry.guide}::${entry.target}`;
    expectedCounts.set(key, (expectedCounts.get(key) ?? 0) + 1);
  }

  const files = [];
  for (const root of SEARCH_ROOTS) {
    collectMarkdown(path.join(repoRoot, root), files);
  }

  const foundCounts = new Map();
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
              const key = `${relMd}::${targetRel}`;
              foundCounts.set(key, (foundCounts.get(key) ?? 0) + 1);

              const targetAbs = resolveTarget(repoRoot, targetRel);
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

  for (const [key, expCount] of expectedCounts.entries()) {
    const got = foundCounts.get(key) ?? 0;
    if (got < expCount) {
      const [guide, target] = key.split('::');
      errors.push(`falta marca sync:${target} en ${guide} (esperaba ${expCount}, encontró ${got})`);
    }
  }

  for (const [key, got] of foundCounts.entries()) {
    const expCount = expectedCounts.get(key) ?? 0;
    if (got > expCount) {
      const [guide, target] = key.split('::');
      errors.push(`marca sync:${target} en ${guide} no declarada en sync-manifest.json (encontró ${got}, manifiesto tiene ${expCount})`);
    }
  }

  return { checkedBlocks, errors };
}

function runSelfTest() {
  const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ejemplos-sync-selftest-'));
  try {
    fs.mkdirSync(path.join(tmp, 'skills/demo'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'skills/nestjs-security-hardening/examples'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'skills/nestjs-security-hardening/examples/sample.ts'),
      'export const ok = 1;\n',
    );
    const manifestPath = path.join(tmp, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify([
        {
          guide: 'skills/demo/guia.md',
          target: 'nestjs-security-hardening/examples/sample.ts',
        },
      ]),
    );

    fs.writeFileSync(
      path.join(tmp, 'skills/demo/guia.md'),
      '```ts\n// sync:nestjs-security-hardening/examples/sample.ts\nexport const ok = 1;\n```\n',
    );
    const okRes = verifySync({ repoRoot: tmp, manifestPath });
    if (okRes.errors.length !== 0) {
      throw new Error(`self-test esperado OK falló: ${okRes.errors.join('; ')}`);
    }

    fs.writeFileSync(path.join(tmp, 'skills/demo/guia.md'), '```ts\nexport const ok = 1;\n```\n');
    const missingRes = verifySync({ repoRoot: tmp, manifestPath });
    if (!missingRes.errors.some((e) => e.includes('falta marca sync:nestjs-security-hardening/examples/sample.ts'))) {
      throw new Error('self-test debía fallar cuando se borra la marca sync:');
    }

    fs.writeFileSync(
      path.join(tmp, 'skills/demo/guia.md'),
      '```ts\n// sync:nestjs-security-hardening/examples/sample.ts\nexport const ok = 2;\n```\n',
    );
    const driftRes = verifySync({ repoRoot: tmp, manifestPath });
    if (!driftRes.errors.some((e) => e.includes('desincronizado'))) {
      throw new Error('self-test debía fallar cuando cambia el contenido del bloque');
    }

    console.log('✓ test-sync (--self-test): detecta marcas faltantes y desincronización');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args.includes('--self-test')) {
  runSelfTest();
}

const { checkedBlocks, errors } = verifySync({
  repoRoot: defaultRepoRoot,
  manifestPath: defaultManifestPath,
});

if (errors.length > 0) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exit(1);
}

console.log(
  `✓ test-sync: ${checkedBlocks} bloque(s) del manifiesto sincronizados literalmente con skills/nestjs-security-hardening/examples/`,
);
