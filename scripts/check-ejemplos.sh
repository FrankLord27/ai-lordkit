#!/usr/bin/env bash
# check-ejemplos.sh — verifica que las guías de backend y seguridad no contengan
# patrones inseguros ni APIs rotas fuera de ejemplos marcados como incorrectos (❌).
#
# Usa el parser AST oficial de TypeScript (fijado en skills/nestjs-security-hardening/examples/api
# y cargado vía CHECK_EJEMPLOS_TS en carpeta temporal para no dejar node_modules en skills/) para analizar
# llamadas Prisma (mass assignment) y guardas de roles (fail-open) sin falsos positivos
# en código ajeno (p. ej. response.json({ data: input }) o if (!requiredFields) return true).
#
# Uso:
#   scripts/check-ejemplos.sh                 → revisa las guías de backend y seguridad del repo
#   scripts/check-ejemplos.sh --root DIR      → revisa todos los .md bajo DIR (para tests)
#   scripts/check-ejemplos.sh [rutas...]      → revisa rutas concretas
#
# Limitaciones conocidas (lo que NO detecta este control estático):
#   - Semántica en tiempo de ejecución entre varios archivos o llamadas indirectas
#     (p. ej. pasar req.body por una función helper intermedia antes de llamar a Prisma).
#   - Compilación de tipos completa de cada bloque Markdown (solo parseo AST + reglas;
#     los snippets críticos se demuestran ejecutando skills/nestjs-security-hardening/examples/api vía tests/ejemplos/test-api.sh).
#   - Lógica interna de triggers SQL, políticas RLS o scripts bash complejos más allá
#     de las reglas explícitas declaradas abajo.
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
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *)
      TARGETS+=("$1")
      shift
      ;;
  esac
done

exec node - "$RAIZ" "$ROOT" "$CUSTOM_ROOT" "${TARGETS[@]}" <<'NODE_EOF'
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const repoRoot = process.argv[2];
const rootDir = process.argv[3];
const customRoot = process.argv[4] === '1';
const cliTargets = process.argv.slice(5);

function loadTypeScript() {
  const candidates = [];
  if (process.env.CHECK_EJEMPLOS_TS) {
    candidates.push(process.env.CHECK_EJEMPLOS_TS);
  }
  candidates.push(
    path.join(repoRoot, 'skills/mapa-bloque/scripts/node_modules/typescript'),
    'typescript',
  );
  for (const cand of candidates) {
    try {
      return require(cand);
    } catch {
      // probar siguiente ruta
    }
  }
  console.error(
    '✗ check-ejemplos requiere TypeScript para análisis AST.\n' +
      '  Instala TypeScript en una carpeta temporal y pásalo en CHECK_EJEMPLOS_TS, o ejecuta ./tests/ejemplos/test.sh',
  );
  process.exit(2);
}

const ts = loadTypeScript();

// Rutas por defecto cubiertas por el control de ejemplos seguros de backend/datos.
const DEFAULT_INCLUDE = [
  'skills/http-query-docs',
  'skills/erp-saas-core',
  'skills/microservicios',
  'skills/testing-actions',
  'skills/backend-quality-gate',
  'skills/nestjs-security-hardening',
  'skills/blindar',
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
    if (!fs.existsSync(path.join(rootDir, rel))) {
      console.error(`✗ check-ejemplos: falta ${rel}; actualiza DEFAULT_INCLUDE`);
      process.exit(2);
    }
    collectMarkdownFiles(path.join(rootDir, rel), files);
  }
  // b9a3790 revisaba 143 archivos. Tras consolidar las guías quedan 55.
  // Comparar rutas, no solo cantidades: una guía nueva no compensa una perdida.
  const expected = fs.readFileSync(path.join(rootDir, 'scripts/ejemplos.txt'), 'utf8').trim().split(/\r?\n/);
  const checked = new Set(files.map(f => path.relative(rootDir, f).split(path.sep).join('/')));
  for (const rel of expected) {
    if (!checked.has(rel)) {
      console.error(`✗ check-ejemplos: falta ${rel}`);
      process.exit(2);
    }
  }
}

const BAD_MARKER_RE = /(❌|\bANTI-?PATR[OÓ]N\b|\bVULNERABLE\b|\bINCORRECTO\b|\bPROHIBIDO\b|\bNUNCA\b|\bNO HACER\b|\bINSEGURO\b|\bBAD\b|\bWRONG\b|\bUNSAFE\b|\bLEGACY\b|código legado|solo en legado)/i;
const GOOD_MARKER_RE = /(✅|\bCORRECTO\b|\bSEGURO\b|\bRECOMENDADO\b|\bBIEN\b|\bGOOD\b|\bSAFE\b)/i;

// Reglas léxicas aplicadas sobre líneas fuera de bloques marcados con ❌.
// Las reglas `mass-assignment-prisma` y `roles-guard-fail-open` se evalúan por AST más abajo.
const LINE_RULES = [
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
    langs: null,
    re: /prohibido\s+tailwind/i,
    msg: 'Contradice el estándar del kit al prohibir Tailwind',
  },
];

const PRISMA_WRITE_METHODS = new Set([
  'create',
  'update',
  'updateMany',
  'upsert',
  'createMany',
  'createManyAndReturn',
]);
const PRISMA_RECEIVER_RE = /^(?:prisma|tx|db|database|prismaClient|prismaService|basePrisma|extendedPrisma|client)$/i;
// Nombres permitidos en fixtures/tests o salidas explícitas de un Mapper de dominio
const SAFE_DATA_IDENT_RE = /^(?:validEntry|category|items|lineItems|safeData|auditData|bookingData|productData|userData|overrides|persistenceData)$/i;

function unwrapExpr(node) {
  let cur = node;
  while (cur) {
    if (
      ts.isAsExpression(cur) ||
      ts.isParenthesizedExpression(cur) ||
      ts.isNonNullExpression(cur) ||
      ts.isTypeAssertionExpression(cur) ||
      (typeof ts.isSatisfiesExpression === 'function' && ts.isSatisfiesExpression(cur))
    ) {
      cur = cur.expression;
    } else {
      break;
    }
  }
  return cur;
}

function isUntrustedSpreadExpr(expr, sf, safeVars) {
  const unwrapped = unwrapExpr(expr);
  if (ts.isIdentifier(unwrapped)) {
    return (
      unwrapped.text.length > 0 &&
      !SAFE_DATA_IDENT_RE.test(unwrapped.text) &&
      !safeVars.has(unwrapped.text)
    );
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    const txt = unwrapped.getText(sf);
    return /\b(?:req\.body|request\.body|body|dto|input|payload)\b/i.test(txt);
  }
  return false;
}

function isSafeObjectLiteral(obj, sf, safeVars) {
  for (const prop of obj.properties) {
    if (ts.isSpreadAssignment(prop)) {
      if (isUntrustedSpreadExpr(prop.expression, sf, safeVars)) {
        return false;
      }
    }
  }
  return true;
}

function collectSafeConstDecls(stmtList, sf, safeVars) {
  for (const stmt of stmtList) {
    if (!ts.isVariableStatement(stmt)) continue;
    if ((stmt.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const init = unwrapExpr(decl.initializer);
      if (ts.isObjectLiteralExpression(init) && isSafeObjectLiteral(init, sf, safeVars)) {
        safeVars.add(decl.name.text);
      } else if (
        ts.isCallExpression(init) &&
        ts.isPropertyAccessExpression(init.expression) &&
        init.expression.name.text === 'toPersistence'
      ) {
        safeVars.add(decl.name.text);
      }
    }
  }
}

function getMemberChain(expr) {
  const parts = [];
  let cur = unwrapExpr(expr);
  while (cur) {
    cur = unwrapExpr(cur);
    if (ts.isPropertyAccessExpression(cur)) {
      parts.unshift(cur.name.text);
      cur = cur.expression;
    } else if (ts.isIdentifier(cur)) {
      parts.unshift(cur.text);
      break;
    } else if (cur.kind === ts.SyntaxKind.ThisKeyword) {
      parts.unshift('this');
      break;
    } else {
      break;
    }
  }
  return parts;
}

function isPrismaWriteCall(callExpr) {
  if (!ts.isPropertyAccessExpression(callExpr.expression)) return false;
  const method = callExpr.expression.name.text;
  if (!PRISMA_WRITE_METHODS.has(method)) return false;
  const chain = getMemberChain(callExpr.expression);
  // Debe ser <prisma|tx>.<model>.<writeMethod> (mínimo 3 segmentos, ej. this.prisma.user.create o tx.user.create)
  if (chain.length < 3) return false;
  const receiverParts = chain.slice(0, -2);
  return receiverParts.some((p) => PRISMA_RECEIVER_RE.test(p));
}

function isReturnTrueStatement(stmt) {
  if (!stmt) return false;
  if (ts.isReturnStatement(stmt)) {
    return stmt.expression?.kind === ts.SyntaxKind.TrueKeyword;
  }
  if (ts.isBlock(stmt) && stmt.statements.length === 1) {
    return isReturnTrueStatement(stmt.statements[0]);
  }
  return false;
}

function isNegatedRoleCheck(expr, sf) {
  const text = expr.getText(sf);
  // Condición de negación sobre roles requeridos: !requiredRoles, !required?.length, !roles?.length, !roles
  return /!\s*(?:required\w*|\w*roles?\w*)(?:\?\.length|\.\s*length)?\b/i.test(text) && /role/i.test(text)
    || /^!\s*required(?:\?\.length)?$/.test(text.trim());
}

function parseTsBlock(code) {
  const sf = ts.createSourceFile('snippet.ts', code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (sf.parseDiagnostics && sf.parseDiagnostics.length > 0) {
    // Muchos snippets en guías muestran métodos de clase sueltos sin `class X { ... }`
    const wrapped = `class __Snippet__ {\n${code}\n}`;
    const wrappedSf = ts.createSourceFile('snippet.ts', wrapped, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    if (!wrappedSf.parseDiagnostics || wrappedSf.parseDiagnostics.length < sf.parseDiagnostics.length) {
      return { sf: wrappedSf, lineOffset: -1 };
    }
  }
  return { sf, lineOffset: 0 };
}

function analyzeTsBlockAst(rel, blockStartLine, codeLines, badLineFlags, out) {
  const code = codeLines.join('\n');
  const { sf, lineOffset } = parseTsBlock(code);

  function lineForNode(node) {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    return line + lineOffset; // 0-indexed dentro de codeLines
  }

  function isLineIgnored(localIdx) {
    if (localIdx < 0 || localIdx >= codeLines.length) return false;
    return badLineFlags[localIdx];
  }

  function report(localIdx, id, msg) {
    if (isLineIgnored(localIdx)) return;
    const lineNum = blockStartLine + localIdx;
    const sample = (codeLines[localIdx] || '').trim().slice(0, 120);
    out.push({ rel, lineNum, id, msg, sample });
  }

  function visit(node, ctx) {
    let nextCtx = ctx;

    if (ts.isSourceFile(node) || ts.isBlock(node)) {
      const safeVars = new Set(ctx.safeVars);
      collectSafeConstDecls(node.statements, sf, safeVars);
      nextCtx = { ...ctx, safeVars };
    } else if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      const name = node.name?.text ?? '';
      nextCtx = { ...ctx, inRolesClass: ctx.inRolesClass || /role/i.test(name) };
    } else if (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) {
      const name = node.name && ts.isIdentifier(node.name) ? node.name.text : '';
      const bodyText = node.getText(sf);
      const readsRolesMeta =
        /getAllAndOverride|getAllAndMerge/.test(bodyText) && /roles|ROLES_KEY/i.test(bodyText);
      nextCtx = {
        ...ctx,
        safeVars: new Set(ctx.safeVars),
        inCanActivateRoles: ctx.inCanActivateRoles || (name === 'canActivate' && (ctx.inRolesClass || readsRolesMeta)),
      };
    }

    // 1. AST: mass-assignment en escrituras Prisma (desenvolviendo as, satisfies, paréntesis y !)
    if (ts.isCallExpression(node) && isPrismaWriteCall(node)) {
      const arg0 = node.arguments[0] ? unwrapExpr(node.arguments[0]) : null;
      if (arg0 && ts.isObjectLiteralExpression(arg0)) {
        for (const prop of arg0.properties) {
          if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
          const propName = ts.isIdentifier(prop.name) ? prop.name.text : '';
          if (propName !== 'data' && propName !== 'create' && propName !== 'update') continue;

          if (ts.isShorthandPropertyAssignment(prop)) {
            // ej. prisma.user.create({ data })
            if (!SAFE_DATA_IDENT_RE.test(propName) && !nextCtx.safeVars.has(propName)) {
              report(
                lineForNode(prop),
                'mass-assignment-prisma',
                'Posible mass assignment: pasar objeto de entrada directo a Prisma sin asignación explícita de campos',
              );
            }
          } else if (ts.isPropertyAssignment(prop)) {
            const init = unwrapExpr(prop.initializer);
            if (ts.isIdentifier(init)) {
              if (!SAFE_DATA_IDENT_RE.test(init.text) && !nextCtx.safeVars.has(init.text)) {
                report(
                  lineForNode(prop),
                  'mass-assignment-prisma',
                  `Posible mass assignment: pasar '${init.text}' directo a Prisma sin asignación explícita de campos`,
                );
              }
            } else if (ts.isPropertyAccessExpression(init)) {
              // ej. data: req.body o data: req.body as any
              const txt = init.getText(sf);
              if (/\b(?:req\.body|request\.body|body|dto|input|payload)\b/i.test(txt)) {
                report(
                  lineForNode(prop),
                  'mass-assignment-prisma',
                  `Posible mass assignment: pasar '${txt}' directo a Prisma sin asignación explícita de campos`,
                );
              }
            } else if (ts.isObjectLiteralExpression(init)) {
              for (const inner of init.properties) {
                if (ts.isSpreadAssignment(inner)) {
                  const spreadExpr = unwrapExpr(inner.expression);
                  if (isUntrustedSpreadExpr(spreadExpr, sf, nextCtx.safeVars)) {
                    const txt = spreadExpr.getText(sf);
                    report(
                      lineForNode(inner),
                      'mass-assignment-prisma',
                      `Posible mass assignment: spread '...${txt}' dentro de data en Prisma`,
                    );
                  }
                }
              }
            }
          }
        }
      }
    }

    // 2. AST: RolesGuard fail-open
    if (
      ts.isIfStatement(node) &&
      (nextCtx.inRolesClass || nextCtx.inCanActivateRoles) &&
      isReturnTrueStatement(node.thenStatement) &&
      isNegatedRoleCheck(node.expression, sf)
    ) {
      report(
        lineForNode(node),
        'roles-guard-fail-open',
        'RolesGuard fail-open: ruta sin @Roles() queda abierta a cualquier usuario autenticado',
      );
    }

    ts.forEachChild(node, (child) => visit(child, nextCtx));
  }

  visit(sf, { inRolesClass: false, inCanActivateRoles: false, safeVars: new Set() });
}

const findings = [];

for (const filePath of files) {
  const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);

  let inFence = false;
  let fenceLang = '';
  let fenceStartLine = 0;
  let sectionIsBad = false;
  let lastNonEmptyProse = '';
  let blockLines = [];
  let blockBadFlags = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    const fenceMatch = line.match(/^\s*```([A-Za-z0-9_-]*)/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceLang = (fenceMatch[1] || '').toLowerCase();
        fenceStartLine = lineNum + 1;
        sectionIsBad =
          BAD_MARKER_RE.test(lastNonEmptyProse) && !GOOD_MARKER_RE.test(lastNonEmptyProse);
        blockLines = [];
        blockBadFlags = [];
      } else {
        if (['ts', 'typescript', 'js', 'javascript', ''].includes(fenceLang) && blockLines.length > 0) {
          analyzeTsBlockAst(rel, fenceStartLine, blockLines, blockBadFlags, findings);
        }
        inFence = false;
        fenceLang = '';
        sectionIsBad = false;
        blockLines = [];
        blockBadFlags = [];
      }
      continue;
    }

    if (!inFence) {
      if (line.trim().length > 0) {
        lastNonEmptyProse = line;
      }
      for (const rule of LINE_RULES) {
        if (rule.langs !== null) continue;
        if (/❌/.test(line)) continue;
        if (rule.re.test(line)) {
          findings.push({ rel, lineNum, id: rule.id, msg: rule.msg, sample: line.trim() });
        }
      }
      continue;
    }

    const trimmed = line.trim();
    const isAuditCmd = /^(?:rg|grep|git\s+grep)\s+/.test(trimmed);
    const isCommentLine = /^(\/\/|#|\/\*|\*|--)/.test(trimmed);

    if (isCommentLine) {
      if (BAD_MARKER_RE.test(trimmed) && !GOOD_MARKER_RE.test(trimmed)) {
        sectionIsBad = true;
      } else if (GOOD_MARKER_RE.test(trimmed) && !BAD_MARKER_RE.test(trimmed)) {
        sectionIsBad = false;
      }
    }

    const lineIsBad =
      isAuditCmd || sectionIsBad || (BAD_MARKER_RE.test(line) && !GOOD_MARKER_RE.test(line));
    blockLines.push(line);
    blockBadFlags.push(lineIsBad);

    if (lineIsBad || isCommentLine) continue;

    for (const rule of LINE_RULES) {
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

console.log(`✓ check-ejemplos (AST + reglas): ${files.length} archivo(s) revisado(s), 0 patrones peligrosos.`);
NODE_EOF
