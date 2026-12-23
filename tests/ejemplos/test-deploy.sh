#!/usr/bin/env bash
# Valida docker-compose.yml real con `docker compose config`, construye la imagen migrator
# y ejecuta `docker compose run --rm migrator` contra PostgreSQL 16 real.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
DEPLOY_DIR="$RAIZ/tests/ejemplos/deploy"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ejemplos-deploy-XXXXXX")"
PROJECT_NAME="ailordkit-deploy-$$"

cleanup() {
  ENV_DIR="$WORK_DIR" docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" \
    --profile migrate down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "✗ Se requiere Docker Compose para ejecutar test-deploy.sh" >&2
  exit 1
fi

cat <<'EOF' > "$WORK_DIR/.env.db"
POSTGRES_USER=postgres
POSTGRES_PASSWORD=testpass
POSTGRES_DB=deploy_test
EOF

cat <<'EOF' > "$WORK_DIR/.env.migrations"
DATABASE_URL=postgresql://postgres:testpass@postgres:5432/deploy_test
EOF

export ENV_DIR="$WORK_DIR"

# 1. Validar sintaxis real con Docker Compose
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" --profile migrate config -q

# 2. Levantar PostgreSQL y ejecutar la migración real desde la imagen migrator
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" up -d --wait postgres
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" build migrator
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" run --rm -T migrator

# 3. Verificar en PostgreSQL que la tabla "User" y _prisma_migrations existen
TABLES="$(docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" \
  exec -T postgres psql -U postgres -d deploy_test -tAc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('User','Tenant','_prisma_migrations')")"

if [[ "$TABLES" != "3" ]]; then
  echo "✗ Migración incompleta: esperaba 3 tablas (User, Tenant, _prisma_migrations), obtuvo '$TABLES'" >&2
  exit 1
fi

echo "✓ test-deploy: Docker Compose config, imagen migrator y prisma migrate deploy validados contra PostgreSQL 16"
