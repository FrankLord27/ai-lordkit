#!/usr/bin/env bash
# Ejecuta la demostración real del patrón canónico de usuarios + RLS multi-tenant sin superusuario.
# Usa ADMIN_DATABASE_URL + DATABASE_URL si ya existen (CI), o levanta un PostgreSQL 16 efímero con Docker.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
API_DIR="$RAIZ/tests/ejemplos/api"
CONTAINER_NAME=""

cleanup() {
  if [[ -n "$CONTAINER_NAME" ]]; then
    docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ -z "${ADMIN_DATABASE_URL:-}" || -z "${DATABASE_URL:-}" ]]; then
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "✗ Se requiere Docker o ADMIN_DATABASE_URL + DATABASE_URL para ejecutar tests/ejemplos/api" >&2
    exit 1
  fi

  PG_PORT="${EJEMPLOS_PG_PORT:-55432}"
  CONTAINER_NAME="ai-lordkit-ejemplos-pg-$$"
  docker run -d --rm \
    --name "$CONTAINER_NAME" \
    -e POSTGRES_USER=postgres \
    -e POSTGRES_PASSWORD=testpass \
    -e POSTGRES_DB=ejemplos_test \
    -p "127.0.0.1:${PG_PORT}:5432" \
    postgres:16-alpine >/dev/null

  for _ in $(seq 1 30); do
    if docker exec "$CONTAINER_NAME" pg_isready -U postgres -d ejemplos_test >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  export ADMIN_DATABASE_URL="postgresql://postgres:testpass@127.0.0.1:${PG_PORT}/ejemplos_test"
  export DATABASE_URL="postgresql://appuser:testpass@127.0.0.1:${PG_PORT}/ejemplos_test"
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
