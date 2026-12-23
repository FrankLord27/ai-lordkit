#!/usr/bin/env bash
# Verifica que los ejemplos probados se instalen con la skill `nestjs-security-hardening`
# en un HOME temporal aislado (Claude Code + Codex/Copilot/Gemini), sin node_modules ni
# artefactos generados, que toda ruta citada en skills/ y agents/ exista en la copia instalada
# y que la imagen `migrator` se construya únicamente con esos archivos instalados.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
TMP_HOME="$(mktemp -d "${TMPDIR:-/tmp}/ejemplos-install-home-XXXXXX")"
MIG_TAG="ailordkit-migrator-install-$$"

cleanup() {
  docker image rm -f "$MIG_TAG" >/dev/null 2>&1 || true
  rm -rf "$TMP_HOME"
}
trap cleanup EXIT

# 1. El árbol de ejemplos en el repositorio debe estar limpio (sin node_modules ni generados)
if find "$RAIZ/skills/nestjs-security-hardening/examples" \
  \( -name node_modules -o -name dist -o -path '*/src/generated' \) | grep -q .; then
  echo "✗ Se encontraron node_modules, dist o src/generated dentro de skills/nestjs-security-hardening/examples/" >&2
  exit 1
fi

# 2. Cero referencias residuales a tests/ejemplos dentro de skills/ y agents/
if grep -rnE 'tests/ejemplos' "$RAIZ/skills" "$RAIZ/agents" >/dev/null 2>&1; then
  echo "✗ Quedan referencias a tests/ejemplos en skills/ o agents/:" >&2
  grep -rnE 'tests/ejemplos' "$RAIZ/skills" "$RAIZ/agents" >&2
  exit 1
fi

# 3. Instalar skills con install.sh en un HOME temporal completamente aislado
mkdir -p "$TMP_HOME/.claude" "$TMP_HOME/.codex" "$TMP_HOME/.gemini/antigravity-cli" "$TMP_HOME/.gemini/config/skills" "$TMP_HOME/.copilot"
JQDIR="$(dirname "$(command -v jq)"):$(dirname "$(command -v git)")"

run_install() {
  env -u COPILOT_HOME -u CODEX_HOME -u CLAUDE_CONFIG_DIR -u GEMINI_HOME -u XDG_CONFIG_HOME \
    HOME="$TMP_HOME" XDG_CONFIG_HOME="$TMP_HOME/.config" SHELL=/bin/bash \
    CLAUDE_YES=1 CLAUDE_PRIVATE_DIR="$TMP_HOME/sin-capa" AI_LORDKIT_TRANSITIONS=0 \
    PATH="/usr/bin:/bin:$JQDIR" \
    bash "$RAIZ/install.sh" "$@" >"$TMP_HOME/install-$1.log" 2>&1 || {
      echo "✗ install.sh $* falló:" >&2
      cat "$TMP_HOME/install-$1.log" >&2
      exit 1
    }
}

run_install update
run_install agentes

CLAUDE_SKILLS="$TMP_HOME/.claude/skills"
AGENTS_SKILLS="$TMP_HOME/.agents/skills"
GEMINI_SKILLS="$TMP_HOME/.gemini/config/skills"

for root in "$CLAUDE_SKILLS" "$AGENTS_SKILLS" "$GEMINI_SKILLS"; do
  [[ -d "$root/nestjs-security-hardening/examples/api" ]] || {
    echo "✗ Falta nestjs-security-hardening/examples/api en $root" >&2
    exit 1
  }
  if find "$root/nestjs-security-hardening/examples" \
    \( -name node_modules -o -name dist -o -path '*/src/generated' \) | grep -q .; then
    echo "✗ Se copiaron node_modules, dist o src/generated en $root/nestjs-security-hardening/examples" >&2
    exit 1
  fi
done

# 4. Comprobar que TODA ruta citada bajo nestjs-security-hardening/examples/ (y examples/ dentro de SKILL.md)
#    existe en los tres árboles instalados (Claude Code, Codex/Copilot y Gemini)
node - "$RAIZ" "$CLAUDE_SKILLS" "$AGENTS_SKILLS" "$GEMINI_SKILLS" <<'NODE_EOF'
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const [repoRoot, claudeSkills, agentsSkills, geminiSkills] = process.argv.slice(2);
const roots = [
  ['~/.claude/skills', claudeSkills],
  ['~/.agents/skills', agentsSkills],
  ['~/.gemini/config/skills', geminiSkills],
];

function collectMd(dir, out) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectMd(full, out);
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(full);
  }
}

const files = [];
collectMd(path.join(repoRoot, 'skills'), files);
collectMd(path.join(repoRoot, 'agents'), files);

const crossSkillRe = /nestjs-security-hardening\/examples(?:\/[A-Za-z0-9._-]+)*/g;
const localExampleRe = /(?:^|[^A-Za-z0-9/_-])(examples\/(?:api|deploy|backup)(?:\/[A-Za-z0-9._-]+)*)/g;

const cited = new Map();
for (const file of files.sort()) {
  const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
  const text = fs.readFileSync(file, 'utf8');

  for (const m of text.matchAll(crossSkillRe)) {
    const p = m[0].replace(/[.,;:]+$/, '');
    if (!cited.has(p)) cited.set(p, new Set());
    cited.get(p).add(rel);
  }

  if (rel.startsWith('skills/nestjs-security-hardening/') && !rel.includes('/examples/')) {
    for (const m of text.matchAll(localExampleRe)) {
      const p = `nestjs-security-hardening/${m[1].replace(/[.,;:]+$/, '')}`;
      if (!cited.has(p)) cited.set(p, new Set());
      cited.get(p).add(rel);
    }
  }
}

if (cited.size === 0) {
  console.error('✗ No se encontró ninguna referencia a nestjs-security-hardening/examples en skills/ ni agents/');
  process.exit(1);
}

const missing = [];
for (const [skillRel, sources] of [...cited.entries()].sort()) {
  for (const [label, rootDir] of roots) {
    const abs = path.join(rootDir, skillRel);
    if (!fs.existsSync(abs)) {
      missing.push(`${label}/${skillRel} (citado desde: ${[...sources].join(', ')})`);
    }
  }
}

if (missing.length > 0) {
  console.error('✗ Rutas citadas ausentes en la instalación:');
  for (const m of missing) console.error(`  - ${m}`);
  process.exit(1);
}

console.log(`✓ test-install-ejemplos: ${cited.size} ruta(s) única(s) verificada(s) en Claude, Codex/Copilot y Gemini`);
NODE_EOF

# 5. Construir la imagen migrator ÚNICAMENTE con los archivos instalados en TMP_HOME
#    y comprobar que el schema-engine de Prisma quedó precargado sin depender de red.
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  INSTALLED_EXAMPLES="$CLAUDE_SKILLS/nestjs-security-hardening/examples"
  docker build -q \
    -f "$INSTALLED_EXAMPLES/deploy/Dockerfile.migrator" \
    -t "$MIG_TAG" \
    "$INSTALLED_EXAMPLES/api" >/dev/null

  docker run --rm --network none "$MIG_TAG" sh -c \
    './node_modules/.bin/prisma -v >/dev/null && test -f prisma/apply-rls.mjs && test -f prisma/rls.sql'

  echo "✓ test-install-ejemplos: migrator construido solo desde la instalación y schema-engine operativo sin red"
elif [[ "${REQUIRE_DB:-0}" == "1" ]]; then
  echo "✗ REQUIRE_DB=1 pero Docker no está disponible para construir el migrator desde la copia instalada" >&2
  exit 1
else
  echo "⚠ Saltando build de migrator desde la instalación (sin Docker)"
fi
