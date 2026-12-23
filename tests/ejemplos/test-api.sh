#!/usr/bin/env bash
# Ejecuta la demostración real del patrón canónico de usuarios + RLS multi-tenant sin superusuario
# y la rotación atómica concurrente de refresh tokens contra Redis 7 real.
# Copia skills/nestjs-security-hardening/examples/api a una carpeta temporal para nunca dejar
# node_modules, dist ni src/generated dentro de skills/.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
SRC_API_DIR="$RAIZ/skills/nestjs-security-hardening/examples/api"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ejemplos-api-XXXXXX")"
PG_CONTAINER=""
REDIS_CONTAINER=""

cleanup() {
  if [[ -n "$PG_CONTAINER" ]]; then
    docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
  fi
  if [[ -n "$REDIS_CONTAINER" ]]; then
    docker rm -f "$REDIS_CONTAINER" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

if [[ -z "${ADMIN_DATABASE_URL:-}" || -z "${DATABASE_URL:-}" ]]; then
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "✗ Se requiere Docker o ADMIN_DATABASE_URL + DATABASE_URL para ejecutar test-api.sh" >&2
    exit 1
  fi

  PG_PORT="${EJEMPLOS_PG_PORT:-55432}"
  PG_CONTAINER="ai-lordkit-ejemplos-pg-$$"
  docker run -d --rm \
    --name "$PG_CONTAINER" \
    -e POSTGRES_USER=postgres \
    -e POSTGRES_PASSWORD=testpass \
    -e POSTGRES_DB=ejemplos_test \
    -p "127.0.0.1:${PG_PORT}:5432" \
    postgres:16-alpine >/dev/null

  for _ in $(seq 1 30); do
    if docker exec "$PG_CONTAINER" pg_isready -U postgres -d ejemplos_test >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  export ADMIN_DATABASE_URL="postgresql://postgres:testpass@127.0.0.1:${PG_PORT}/ejemplos_test"
  export DATABASE_URL="postgresql://appuser:testpass@127.0.0.1:${PG_PORT}/ejemplos_test"
fi

if [[ -z "${REDIS_URL:-}" ]]; then
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "✗ Se requiere Docker o REDIS_URL para ejecutar la prueba concurrente de refresh tokens" >&2
    exit 1
  fi

  REDIS_PORT="${EJEMPLOS_REDIS_PORT:-56379}"
  REDIS_CONTAINER="ai-lordkit-ejemplos-redis-$$"
  docker run -d --rm \
    --name "$REDIS_CONTAINER" \
    -p "127.0.0.1:${REDIS_PORT}:6379" \
    redis:7-alpine >/dev/null

  for _ in $(seq 1 30); do
    if docker exec "$REDIS_CONTAINER" redis-cli ping >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  export REDIS_URL="redis://127.0.0.1:${REDIS_PORT}"
fi

cp -r "$SRC_API_DIR/." "$WORK_DIR/"
cd "$WORK_DIR"
pnpm install --frozen-lockfile --ignore-scripts
pnpm run prisma:generate
pnpm exec prisma migrate deploy

# Aplicar rol sin superusuario y políticas RLS fail-closed usando el propio prisma/apply-rls.mjs
DATABASE_URL="$ADMIN_DATABASE_URL" node prisma/apply-rls.mjs

pnpm run build
pnpm test
