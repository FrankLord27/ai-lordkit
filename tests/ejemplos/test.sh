#!/usr/bin/env bash
# Suite completa de tests/ejemplos:
# 1. Pruebas unitarias de scripts/check-ejemplos.sh
# 2. Verificación de las guías reales del repositorio con scripts/check-ejemplos.sh
# 3. Demostración ejecutable NestJS 11 + Zod 4 + Prisma 7 + RLS sin superusuario (si hay DB/Docker o REQUIRE_DB=1)
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"

"$RAIZ/tests/ejemplos/test-check.sh"
"$RAIZ/scripts/check-ejemplos.sh"

if [[ -n "${ADMIN_DATABASE_URL:-}" && -n "${DATABASE_URL:-}" ]] || \
   (command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1); then
  "$RAIZ/tests/ejemplos/test-api.sh"
elif [[ "${REQUIRE_DB:-0}" == "1" ]]; then
  echo "✗ REQUIRE_DB=1 pero no hay PostgreSQL ni Docker disponible" >&2
  exit 1
else
  echo "⚠ Saltando test-api.sh (sin Docker ni DATABASE_URL); ejecuta con Docker o en CI."
fi
