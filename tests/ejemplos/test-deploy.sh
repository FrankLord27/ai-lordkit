#!/usr/bin/env bash
# Valida docker-compose.yml real con `docker compose config`, construye y ejecuta la imagen migrator
# con etiquetas únicas por ejecución usando las cuentas documentadas (`migrator` y `appuser`, nunca `postgres`),
# aplica `rls.sql`, comprueba persistencia tras `down` + `up` y ejecuta una segunda migración sobre datos existentes.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
DEPLOY_DIR="$RAIZ/skills/nestjs-security-hardening/examples/deploy"
API_DIR="$RAIZ/skills/nestjs-security-hardening/examples/api"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ejemplos-deploy-XXXXXX")"
RUN_ID="$$"
PROJECT_NAME="ailordkit-deploy-${RUN_ID}"
TAG_V1="sha-v1-${RUN_ID}"
TAG_V2="sha-v2-${RUN_ID}"
export MIGRATOR_IMAGE="ailordkit-migrator-test"

cleanup() {
  ENV_DIR="$WORK_DIR" IMAGE_TAG="$TAG_V1" docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" \
    --profile migrate down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm -f "${MIGRATOR_IMAGE}:${TAG_V1}" "${MIGRATOR_IMAGE}:${TAG_V2}" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

if ! command -v docker >/dev/null 2>&1 || ! docker compose version >/dev/null 2>&1; then
  echo "✗ Se requiere Docker Compose para ejecutar test-deploy.sh" >&2
  exit 1
fi

cat <<'EOF' > "$WORK_DIR/.env.db"
POSTGRES_USER=postgres_admin
POSTGRES_PASSWORD=testpass
POSTGRES_DB=deploy_test
EOF

# Cuenta migradora dedicada (NO postgres_admin / superusuario)
cat <<'EOF' > "$WORK_DIR/.env.migrations"
DATABASE_URL=postgresql://migrator:testpass@postgres:5432/deploy_test
EOF

export ENV_DIR="$WORK_DIR"
export IMAGE_TAG="$TAG_V1"

# 1. Validar sintaxis real con Docker Compose
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" --profile migrate config -q

# 2. Construir imagen v1 con etiqueta única por ejecución, levantar PostgreSQL (init-roles.sql) y ejecutar migrator
docker build -q -f "$DEPLOY_DIR/Dockerfile.migrator" -t "${MIGRATOR_IMAGE}:${TAG_V1}" "$API_DIR" >/dev/null
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" up -d --wait postgres
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" run --rm -T migrator

psql_as() {
  local role="$1"
  shift
  docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" \
    exec -T -e PGPASSWORD=testpass postgres \
    psql -v ON_ERROR_STOP=1 -U "$role" -d deploy_test "$@"
}

# 3. Verificar que migrator y appuser NO son superusuarios ni tienen BYPASSRLS
ROLES_CHECK="$(psql_as postgres_admin -tAc \
  "SELECT count(*) FROM pg_roles WHERE rolname IN ('migrator','appuser') AND NOT rolsuper AND NOT rolbypassrls")"
[[ "$ROLES_CHECK" == "2" ]] || { echo "✗ migrator/appuser deben ser NOSUPERUSER NOBYPASSRLS" >&2; exit 1; }

# 4. Insertar datos iniciales (Tenant como migrator; User como appuser dentro de su tenant) y comprobar RLS + no acceso a Tenant
psql_as migrator -c "INSERT INTO \"Tenant\" (id, name) VALUES ('tenant-a', 'Empresa A'), ('tenant-b', 'Empresa B');" >/dev/null

if psql_as appuser -c 'SELECT count(*) FROM "Tenant";' >/dev/null 2>&1; then
  echo "✗ appuser no debe tener permisos de lectura sobre Tenant" >&2
  exit 1
fi

# Sin contexto de tenant -> appuser ve 0 filas
NO_CTX_COUNT="$(psql_as appuser -tAc 'SELECT count(*) FROM "User";')"
[[ "$NO_CTX_COUNT" == "0" ]] || { echo "✗ RLS falló sin contexto: esperaba 0, obtuvo $NO_CTX_COUNT" >&2; exit 1; }

# Insertar fila de tenant-a con appuser + set_config y comprobar aislamiento desde tenant-b
psql_as appuser >/dev/null <<'SQL'
BEGIN;
SELECT set_config('app.current_tenant_id', 'tenant-a', true);
INSERT INTO "User" (id, "tenantId", email, name, "passwordHash", role, status, "isActive", "updatedAt")
VALUES ('user-1', 'tenant-a', 'ana@example.com', 'Ana', 'hash-placeholder', 'MEMBER', 'ACTIVE', true, NOW());
COMMIT;
SQL

TENANT_B_SEES="$(psql_as appuser -qtA -c "BEGIN; SELECT set_config('app.current_tenant_id', 'tenant-b', true); SELECT count(*) FROM \"User\"; COMMIT;" | tail -n 1)"
[[ "$TENANT_B_SEES" == "0" ]] || { echo "✗ tenant-b vio filas de tenant-a ($TENANT_B_SEES)" >&2; exit 1; }

# 5. Persistencia real: `docker compose down` (SIN -v) + `up` conserva los datos en el volumen nombrado `postgres_data`
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" down >/dev/null
docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" up -d --wait postgres

SURVIVED="$(psql_as appuser -qtA -c "BEGIN; SELECT set_config('app.current_tenant_id', 'tenant-a', true); SELECT email FROM \"User\" WHERE id='user-1'; COMMIT;" | tail -n 1)"
[[ "$SURVIVED" == "ana@example.com" ]] || { echo "✗ Los datos no sobrevivieron a docker compose down + up (obtuvo '$SURVIVED')" >&2; exit 1; }

# 6. Segunda versión de la imagen migrator con una nueva migración sobre los datos existentes
mkdir -p "$WORK_DIR/api-v2"
cp "$API_DIR/package.json" "$API_DIR/pnpm-lock.yaml" "$API_DIR/pnpm-workspace.yaml" "$API_DIR/prisma.config.ts" "$WORK_DIR/api-v2/"
cp -r "$API_DIR/prisma" "$WORK_DIR/api-v2/prisma"
mkdir -p "$WORK_DIR/api-v2/prisma/migrations/20261223000001_add_locale"
cat <<'SQL' > "$WORK_DIR/api-v2/prisma/migrations/20261223000001_add_locale/migration.sql"
ALTER TABLE "User" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'es';
SQL

docker build -q -f "$DEPLOY_DIR/Dockerfile.migrator" -t "${MIGRATOR_IMAGE}:${TAG_V2}" "$WORK_DIR/api-v2" >/dev/null
IMAGE_TAG="$TAG_V2" docker compose -p "$PROJECT_NAME" -f "$DEPLOY_DIR/docker-compose.yml" run --rm -T migrator

MIG_COUNT="$(psql_as migrator -tAc 'SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL;')"
[[ "$MIG_COUNT" == "2" ]] || { echo "✗ Esperaba 2 migraciones aplicadas, obtuvo '$MIG_COUNT'" >&2; exit 1; }

LOCALE_VAL="$(psql_as appuser -qtA -c "BEGIN; SELECT set_config('app.current_tenant_id', 'tenant-a', true); SELECT locale FROM \"User\" WHERE id='user-1'; COMMIT;" | tail -n 1)"
[[ "$LOCALE_VAL" == "es" ]] || { echo "✗ La segunda migración no preservó la fila con default 'es' (obtuvo '$LOCALE_VAL')" >&2; exit 1; }

if psql_as appuser -c 'SELECT count(*) FROM "Tenant";' >/dev/null 2>&1; then
  echo "✗ appuser obtuvo permisos sobre Tenant tras la segunda migración" >&2
  exit 1
fi

echo "✓ test-deploy: volumen persistente (down/up), cuentas migrator/appuser, rls.sql y segunda migración (${TAG_V2}) validados contra PostgreSQL 16"
