#!/usr/bin/env bash
# Ejecuta la demostración real del patrón canónico de usuarios + RLS multi-tenant sin superusuario
# y la rotación atómica concurrente de refresh tokens contra Redis 7 real.
# Usa ADMIN_DATABASE_URL + DATABASE_URL + REDIS_URL si ya existen (CI), o levanta contenedores efímeros con Docker.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
API_DIR="$RAIZ/tests/ejemplos/api"
PG_CONTAINER=""
REDIS_CONTAINER=""

cleanup() {
  if [[ -n "$PG_CONTAINER" ]]; then
    docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
  fi
  if [[ -n "$REDIS_CONTAINER" ]]; then
    docker rm -f "$REDIS_CONTAINER" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ -z "${ADMIN_DATABASE_URL:-}" || -z "${DATABASE_URL:-}" ]]; then
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "✗ Se requiere Docker o ADMIN_DATABASE_URL + DATABASE_URL para ejecutar tests/ejemplos/api" >&2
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

cd "$API_DIR"
if [[ ! -d node_modules ]]; then
  pnpm install --frozen-lockfile --ignore-scripts
fi
pnpm run prisma:generate
pnpm exec prisma migrate deploy

# Aplicar rol sin superusuario y políticas RLS fail-closed usando el driver pg instalado
node -e '
  const fs = require("node:fs");
  const { Client } = require("pg");
  (async () => {
    const client = new Client({ connectionString: process.env.ADMIN_DATABASE_URL });
    await client.connect();
    await client.query(fs.readFileSync("prisma/rls.sql", "utf8"));
    await client.end();
  })().catch((err) => { console.error(err); process.exit(1); });
'

pnpm run build
pnpm test
