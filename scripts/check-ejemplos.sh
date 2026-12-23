#!/usr/bin/env bash
# check-ejemplos.sh — verifica que las guías de backend y seguridad no contengan
# patrones inseguros ni APIs rotas fuera de ejemplos marcados como incorrectos (❌).
#
# Uso:
#   scripts/check-ejemplos.sh                 → revisa las guías de backend y seguridad del repo
#   scripts/check-ejemplos.sh --root DIR      → revisa todos los .md bajo DIR (para tests)
#   scripts/check-ejemplos.sh [rutas...]      → revisa rutas concretas
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$RAIZ"
CUSTOM_ROOT=0
TARGETS=()

while (( $# )); do
  case "$1" in
    --root)
      ROOT="$(cd "$2" && pwd)"
      CUSTOM_ROOT=1
      shift 2
      ;;
    -h|--help)
      sed -n '2,8p' "$0"
      exit 0
      ;;
    *)
      TARGETS+=("$1")
      shift
      ;;
  esac
done

exec node - "$ROOT" "$CUSTOM_ROOT" "${TARGETS[@]}" <<'NODE_EOF'
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const rootDir = process.argv[2];
const customRoot = process.argv[3] === '1';
const cliTargets = process.argv.slice(4);

// Rutas por defecto cubiertas por el control de ejemplos seguros de backend/datos.
const DEFAULT_INCLUDE = [
  'skills/nestjs-docs',
  'skills/prisma7-docs',
  'skills/redis-docs',
  'skills/minio-docs',
  'skills/docker-docs',
  'skills/typescript-docs',
  'skills/http-query-docs',
  'skills/erp-saas-core',
  'skills/microservicios',
  'skills/testing-actions',
  'skills/backend-quality-gate',
  'skills/nestjs-security-hardening',
  'skills/blindar',
  'skills/memory-bank-context/templates/techContext.md',
  'skills/fullstack/references',
  'agents/backend-architect.md',
  'agents/qa-engineer.md',
  'agents/security-auditor.md',
  'agents/db-migration-specialist.md',
];

const EXCLUDE_FULLSTACK_PREFIXES = [
  'stack-frontend',
  'testing-frontend',
  'performance-frontend',
  'performance-cache-de-frontend',
  'legacy-sass-bem',
  'mobile-',
];

function shouldExclude(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm.startsWith('skills/fullstack/references/')) {
    const base = path.basename(norm);
    return EXCLUDE_FULLSTACK_PREFIXES.some((p) => base.startsWith(p));
  }
  return false;
}

function collectMarkdownFiles(entryPath, out) {
  if (!fs.existsSync(entryPath)) return;
  const st = fs.statSync(entryPath);
  if (st.isFile()) {
    if (entryPath.endsWith('.md')) {
      const rel = path.relative(rootDir, entryPath).replace(/\\/g, '/');
      if (!shouldExclude(rel)) out.push(entryPath);
    }
    return;
  }
  if (!st.isDirectory()) return;
  for (const name of fs.readdirSync(entryPath).sort()) {
    if (name === 'node_modules' || name === '.git') continue;
    collectMarkdownFiles(path.join(entryPath, name), out);
  }
}

const files = [];
if (cliTargets.length > 0) {
  for (const t of cliTargets) {
    collectMarkdownFiles(path.isAbsolute(t) ? t : path.join(rootDir, t), files);
  }
} else if (customRoot) {
  collectMarkdownFiles(rootDir, files);
} else {
  for (const rel of DEFAULT_INCLUDE) {
    collectMarkdownFiles(path.join(rootDir, rel), files);
  }
}

const BAD_MARKER_RE = /(❌|\bANTI-?PATR[OÓ]N\b|\bVULNERABLE\b|\bINCORRECTO\b|\bPROHIBIDO\b|\bNUNCA\b|\bNO HACER\b|\bINSEGURO\b|\bBAD\b|\bWRONG\b|\bUNSAFE\b|\bLEGACY\b|código legado|solo en legado)/i;
const GOOD_MARKER_RE = /(✅|\bCORRECTO\b|\bSEGURO\b|\bRECOMENDADO\b|\bBIEN\b|\bGOOD\b|\bSAFE\b)/i;

// Reglas aplicadas sobre líneas de código dentro de bloques fenced (fuera de ejemplos ❌).
const RULES = [
  {
    id: 'mass-assignment-prisma',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /\bdata\s*:\s*(?:dto|create\w*Dto|update\w*Dto|body|req\.body|input)\s*(?:,|\})|\bdata\s*:\s*\{\s*\.\.\.(?:dto|create\w*Dto|update\w*Dto|body|req\.body|input)\b/,
    msg: 'Posible mass assignment: pasar dto/body directo a Prisma sin asignación explícita de campos',
  },
  {
    id: 'raw-sql-unsafe',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /\$(?:queryRawUnsafe|executeRawUnsafe)\b/,
    msg: 'Uso de $queryRawUnsafe/$executeRawUnsafe (riesgo de SQL injection)',
  },
  {
    id: 'bcrypt-nuevo',
    langs: ['ts', 'typescript', 'js', 'javascript', 'bash', 'sh', 'shell', ''],
    re: /(?:from\s+['"]bcrypt['"]|require\(\s*['"]bcrypt['"]\s*\)|\bbcrypt\.(?:hash|compare|genSalt)\b|pnpm\s+add\b[^\n]*\bbcrypt\b)/,
    msg: 'Uso de bcrypt en ejemplo nuevo (estándar del kit: argon2id)',
  },
  {
    id: 'class-validator-nuevo',
    langs: ['ts', 'typescript', 'js', 'javascript', 'bash', 'sh', 'shell', ''],
    re: /(?:from\s+['"]class-validator['"]|\bnew\s+ValidationPipe\s*\(|pnpm\s+add\b[^\n]*\bclass-validator\b)/,
    msg: 'Uso de class-validator/ValidationPipe (estándar del kit: Zod + nestjs-zod)',
  },
  {
    id: 'csurf-deprecated',
    langs: ['ts', 'typescript', 'js', 'javascript', 'bash', 'sh', 'shell', ''],
    re: /(?:from\s+['"]csurf['"]|require\(\s*['"]csurf['"]\s*\)|pnpm\s+add\b[^\n]*\bcsurf\b|\bapp\.use\(\s*csurf\b)/,
    msg: 'Uso de csurf (paquete deprecado/abandonado)',
  },
  {
    id: 'roles-guard-fail-open',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /if\s*\(\s*!required\w*(?:\?\.length)?\s*\)\s*return\s+true\b/,
    msg: 'RolesGuard fail-open: ruta sin @Roles() queda abierta a cualquier usuario autenticado',
  },
  {
    id: 'sentry-raw-body',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /Sentry\.captureException\([\s\S]*req\.body|extra\s*:\s*\{[^}]*\bbody\s*:\s*req\.body\b/,
    msg: 'Envío de req.body crudo a Sentry (fuga de contraseñas/tokens/PII)',
  },
  {
    id: 'tenant-extension-fail-open',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /if\s*\(\s*!tenantId\b[^\n]*\)\s*return\s+query\s*\(/,
    msg: 'Extensión multi-tenant fail-open: permite ejecutar la query si falta tenantId',
  },
  {
    id: 'path-traversal-upload',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /(?:join\([^)]*['"]uploads['"]\s*,\s*filename\)|ACL\s*:\s*['"]public-read['"])/,
    msg: 'Riesgo de path traversal o subida pública en ejemplos de archivos',
  },
  {
    id: 'bullboard-sin-auth',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /app\.use\(\s*['"]\/admin\/queues['"]\s*,\s*serverAdapter\.getRouter\(\)\s*\)/,
    msg: 'Panel de colas Bull Board montado sin middleware/guard de autenticación',
  },
  {
    id: 'prisma7-url-en-schema',
    langs: ['prisma'],
    re: /^\s*url\s*=\s*env\(\s*["']DATABASE_URL["']\s*\)/,
    msg: 'url = env("DATABASE_URL") retirado en Prisma 7 (debe vivir en prisma.config.ts)',
  },
  {
    id: 'prisma7-datasources-ctor',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /(?:new\s+PrismaClient\(\s*\{\s*datasources\s*:|^\s*datasources\s*:\s*\{\s*db\s*:)/,
    msg: 'datasources en new PrismaClient() retirado en Prisma 7 (usar driver adapter)',
  },
  {
    id: 'turbo-pipeline-v1',
    langs: ['json', 'jsonc'],
    re: /^\s*"pipeline"\s*:\s*\{/,
    msg: 'turbo.json usa "pipeline" (retirado en Turborepo v2; usar "tasks")',
  },
  {
    id: 'md5-cache-key',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /createHash\(\s*['"]md5['"]\s*\)/,
    msg: 'Uso de MD5 para cache keys (usar SHA-256 con prefijo de tenant)',
  },
  {
    id: 'nestjs-too-many-requests-inexistente',
    langs: ['ts', 'typescript', 'js', 'javascript', ''],
    re: /\bTooManyRequestsException\b/,
    msg: 'TooManyRequestsException no existe en @nestjs/common (usar HttpException + HttpStatus.TOO_MANY_REQUESTS o ThrottlerException)',
  },
  {
    id: 'postgres-superuser-appuser',
    langs: ['bash', 'sh', 'env', 'dotenv', 'yaml', 'yml', ''],
    re: /^\s*POSTGRES_USER\s*[:=]\s*appuser\b/,
    msg: 'POSTGRES_USER=appuser convierte al usuario de la app en superusuario y salta RLS',
  },
  {
    id: 'pnpm-test-run-jest',
    langs: ['bash', 'sh', 'shell', 'yaml', 'yml', ''],
    re: /\bpnpm\s+test\s+--run\b/,
    msg: 'pnpm test --run falla con Jest (usar script dedicado o pnpm test -- --watchAll=false)',
  },
  {
    id: 'tailwind-prohibido',
    langs: null, // también aplica fuera de bloques de código
    re: /prohibido\s+tailwind/i,
    msg: 'Contradice el estándar del kit al prohibir Tailwind',
  },
];

const findings = [];

for (const filePath of files) {
  const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);

  let inFence = false;
  let fenceLang = '';
  let fenceIsBad = false;
  let sectionIsBad = false;
  let lastNonEmptyProse = '';

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    const fenceMatch = line.match(/^\s*```([A-Za-z0-9_-]*)/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceLang = (fenceMatch[1] || '').toLowerCase();
        fenceIsBad = BAD_MARKER_RE.test(lastNonEmptyProse) && !GOOD_MARKER_RE.test(lastNonEmptyProse);
        sectionIsBad = fenceIsBad;
      } else {
        inFence = false;
        fenceLang = '';
        fenceIsBad = false;
        sectionIsBad = false;
      }
      continue;
    }

    if (!inFence) {
      if (line.trim().length > 0) {
        lastNonEmptyProse = line;
      }
      // Reglas que también aplican a prosa/tablas (langs === null)
      for (const rule of RULES) {
        if (rule.langs !== null) continue;
        if (/❌/.test(line)) continue;
        if (rule.re.test(line)) {
          findings.push({ rel, lineNum, id: rule.id, msg: rule.msg, sample: line.trim() });
        }
      }
      continue;
    }

    // Dentro de un bloque de código
    const trimmed = line.trim();

    // Ignorar comandos de auditoría (rg / grep) que buscan patrones malos
    if (/^(?:rg|grep|git\s+grep)\s+/.test(trimmed)) continue;

    // Detectar cambios de sección ❌ / ✅ dentro del mismo bloque de código
    const isCommentLine = /^(\/\/|#|\/\*|\*|--)/.test(trimmed);
    if (isCommentLine) {
      if (BAD_MARKER_RE.test(trimmed) && !GOOD_MARKER_RE.test(trimmed)) {
        sectionIsBad = true;
        continue;
      }
      if (GOOD_MARKER_RE.test(trimmed) && !BAD_MARKER_RE.test(trimmed)) {
        sectionIsBad = false;
        continue;
      }
    }

    // Si la línea o el bloque actual está marcado como ❌ / incorrecto, no reportar
    if (sectionIsBad) continue;
    if (BAD_MARKER_RE.test(line) && !GOOD_MARKER_RE.test(line)) continue;

    for (const rule of RULES) {
      if (rule.langs !== null && !rule.langs.includes(fenceLang)) continue;
      if (rule.re.test(line)) {
        findings.push({ rel, lineNum, id: rule.id, msg: rule.msg, sample: trimmed.slice(0, 120) });
      }
    }
  }
}

if (findings.length > 0) {
  for (const f of findings) {
    console.error(`  [${f.id}] ${f.rel}:${f.lineNum}: ${f.msg}`);
    console.error(`    → ${f.sample}`);
  }
  console.error(`\n✗ ${findings.length} ejemplo(s) inseguro(s) o roto(s) detectado(s).`);
  process.exit(1);
}

console.log(`✓ check-ejemplos: ${files.length} archivo(s) revisado(s), 0 patrones peligrosos.`);
NODE_EOF
