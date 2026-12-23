#!/usr/bin/env bash
# Suite completa de tests/ejemplos:
# 1. Pruebas unitarias de scripts/check-ejemplos.sh (AST + reglas)
# 2. Sincronización literal entre bloques `sync:` de las guías y skills/nestjs-security-hardening/examples/
# 3. Revisión de las guías reales del repositorio con scripts/check-ejemplos.sh
# 4. Instalación real en HOME temporal, comprobación de rutas y build de migrator desde la copia instalada
# 5. Demostración ejecutable NestJS 11 + Zod 4 + Prisma 7 + RLS + Redis 7 (si hay DB/Docker o REQUIRE_DB=1)
# 6. Validación real de Docker Compose + imagen migrator y backup/restore cifrado (si hay Docker o REQUIRE_DB=1)
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
AST_WORK_DIR=""

cleanup() {
  if [[ -n "$AST_WORK_DIR" ]]; then
    rm -rf "$AST_WORK_DIR"
  fi
}
trap cleanup EXIT

# Instalar TypeScript fijado en carpeta temporal (nunca dentro de skills/) si no se pasó CHECK_EJEMPLOS_TS
if [[ -z "${CHECK_EJEMPLOS_TS:-}" ]]; then
  AST_WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ejemplos-ast-XXXXXX")"
  cp "$RAIZ/skills/nestjs-security-hardening/examples/api/package.json" \
     "$RAIZ/skills/nestjs-security-hardening/examples/api/pnpm-lock.yaml" \
     "$RAIZ/skills/nestjs-security-hardening/examples/api/pnpm-workspace.yaml" \
     "$AST_WORK_DIR/"
  pnpm install --frozen-lockfile --ignore-scripts --dir "$AST_WORK_DIR" >/dev/null
  export CHECK_EJEMPLOS_TS="$AST_WORK_DIR/node_modules/typescript"
fi

"$RAIZ/tests/ejemplos/test-check.sh"
node "$RAIZ/tests/ejemplos/test-sync.mjs" --self-test
"$RAIZ/scripts/check-ejemplos.sh"
"$RAIZ/tests/ejemplos/test-install-ejemplos.sh"

HAS_DOCKER=0
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  HAS_DOCKER=1
fi

if [[ -n "${ADMIN_DATABASE_URL:-}" && -n "${DATABASE_URL:-}" ]] || [[ "$HAS_DOCKER" == "1" ]]; then
  "$RAIZ/tests/ejemplos/test-api.sh"
elif [[ "${REQUIRE_DB:-0}" == "1" ]]; then
  echo "✗ REQUIRE_DB=1 pero no hay PostgreSQL ni Docker disponible" >&2
  exit 1
else
  echo "⚠ Saltando test-api.sh (sin Docker ni DATABASE_URL); ejecuta con Docker o en CI."
fi

if [[ "$HAS_DOCKER" == "1" ]]; then
  "$RAIZ/tests/ejemplos/test-deploy.sh"
  "$RAIZ/tests/ejemplos/test-backup.sh"
elif [[ "${REQUIRE_DB:-0}" == "1" ]]; then
  echo "✗ REQUIRE_DB=1 pero Docker no está disponible para test-deploy.sh y test-backup.sh" >&2
  exit 1
else
  echo "⚠ Saltando test-deploy.sh y test-backup.sh (sin Docker); ejecuta con Docker o en CI."
fi
