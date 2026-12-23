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

# 7. Validar la lógica de captura de SHA-40 y rollback EXTRAYENDO los fragmentos reales
#    de cicd-deployment.md (deploy.sh + rollback.sh) y cicd-github-actions.md (deploy-production).
RB_DIR="$WORK_DIR/rollback-check"
mkdir -p "$RB_DIR/scripts" "$RB_DIR/bin"

node - "$RAIZ" "$RB_DIR/scripts" <<'NODE_EOF'
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const [repoRoot, outDir] = process.argv.slice(2);

const deployMd = fs.readFileSync(
  path.join(repoRoot, 'skills/fullstack/references/cicd-deployment.md'),
  'utf8',
);
const bashBlocks = [...deployMd.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
const deploySh = bashBlocks.find((b) => b.includes('# deploy.sh'));
const rollbackSh = bashBlocks.find((b) => b.includes('# rollback.sh'));
if (!deploySh || !rollbackSh) {
  console.error('✗ No se pudieron extraer deploy.sh / rollback.sh de cicd-deployment.md');
  process.exit(1);
}
fs.writeFileSync(path.join(outDir, 'deploy.sh'), deploySh, { mode: 0o755 });
fs.writeFileSync(path.join(outDir, 'rollback.sh'), rollbackSh, { mode: 0o755 });

const ghaMd = fs.readFileSync(
  path.join(repoRoot, 'skills/fullstack/references/cicd-github-actions.md'),
  'utf8',
);
const prodIdx = ghaMd.indexOf('deploy-production:');
if (prodIdx === -1) {
  console.error('✗ No se encontró deploy-production en cicd-github-actions.md');
  process.exit(1);
}
const prodSlice = ghaMd.slice(prodIdx);
const scriptMatch = prodSlice.match(/script:\s*\|\n((?: {12}.*\n|\n)+)/);
if (!scriptMatch) {
  console.error('✗ No se pudo extraer el bloque script de deploy-production en cicd-github-actions.md');
  process.exit(1);
}
const dedented = scriptMatch[1]
  .split('\n')
  .map((line) => (line.startsWith('            ') ? line.slice(12) : line))
  .join('\n')
  .replace('${{ needs.build-images.outputs.image-tag }}', '${TEST_IMAGE_TAG:-}');
fs.writeFileSync(
  path.join(outDir, 'gha-deploy-prod.sh'),
  `#!/usr/bin/env bash\n${dedented}\n`,
  { mode: 0o755 },
);
NODE_EOF

if command -v shellcheck >/dev/null 2>&1; then
  shellcheck -S error "$RB_DIR/scripts/deploy.sh" "$RB_DIR/scripts/rollback.sh" "$RB_DIR/scripts/gha-deploy-prod.sh"
fi

cat <<'EOF' > "$RB_DIR/bin/docker"
#!/usr/bin/env bash
set -euo pipefail
printf 'docker %s\n' "$*" >> "$MOCK_LOG"
case "${1:-}" in
  ps)
    if [[ "${MOCK_HAS_CONTAINER:-0}" == "1" ]]; then
      echo "container123"
    fi
    exit 0
    ;;
  inspect)
    if [[ "${MOCK_INSPECT_FAIL:-0}" == "1" ]]; then
      exit 1
    fi
    printf '%s\n' "${MOCK_INSPECT_IMAGE:-}"
    exit 0
    ;;
  compose)
    printf 'COMPOSE %s | IMAGE_TAG=%s\n' "$*" "${IMAGE_TAG:-}" >> "$MOCK_LOG"
    if [[ "$*" == *" up "* && "${MOCK_FAIL_FIRST_UP:-0}" == "1" && ! -f "$MOCK_UP_MARKER" ]]; then
      touch "$MOCK_UP_MARKER"
      exit 1
    fi
    exit 0
    ;;
esac
exit 0
EOF
cat <<'EOF' > "$RB_DIR/bin/curl"
#!/usr/bin/env bash
exit 0
EOF
chmod +x "$RB_DIR/bin/docker" "$RB_DIR/bin/curl"

SHA_OLD="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
SHA_NEW="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
SHA_STALE="cccccccccccccccccccccccccccccccccccccccc"

run_extracted_case() {
  local mode="$1"      # deploy_sh | gha_prod
  local case_name="$2"
  local new_tag="$3"
  local has_container="$4"
  local inspect_fail="$5"
  local inspect_image="$6"
  local fail_first_up="$7"
  local initial_prev="$8"
  local override_sha="${9:-}"

  local case_dir="$RB_DIR/case-${mode}-${case_name}"
  rm -rf "$case_dir"
  mkdir -p "$case_dir/app"
  cp "$RB_DIR/scripts/deploy.sh" "$RB_DIR/scripts/rollback.sh" "$RB_DIR/scripts/gha-deploy-prod.sh" "$case_dir/app/"
  if [[ -n "$initial_prev" ]]; then
    printf '%s\n' "$initial_prev" > "$case_dir/app/.prev-tag"
  fi

  local log_file="$case_dir/mock.log"
  local out_file="$case_dir/output.log"
  : > "$log_file"

  local rc=0
  if [[ "$mode" == "deploy_sh" ]]; then
    PATH="$RB_DIR/bin:$PATH" \
      APP_DIR="$case_dir/app" \
      HEALTH_URL="http://127.0.0.1:3001/api/v1/health" \
      MOCK_LOG="$log_file" \
      MOCK_UP_MARKER="$case_dir/up-failed" \
      MOCK_HAS_CONTAINER="$has_container" \
      MOCK_INSPECT_FAIL="$inspect_fail" \
      MOCK_INSPECT_IMAGE="$inspect_image" \
      MOCK_FAIL_FIRST_UP="$fail_first_up" \
      PREV_SHA_OVERRIDE="$override_sha" \
      bash "$case_dir/app/deploy.sh" "$new_tag" >"$out_file" 2>&1 || rc=$?
  else
    PATH="$RB_DIR/bin:$PATH" \
      APP_DIR="$case_dir/app" \
      HEALTH_URL="http://127.0.0.1:3001/api/v1/health" \
      TEST_IMAGE_TAG="$new_tag" \
      MOCK_LOG="$log_file" \
      MOCK_UP_MARKER="$case_dir/up-failed" \
      MOCK_HAS_CONTAINER="$has_container" \
      MOCK_INSPECT_FAIL="$inspect_fail" \
      MOCK_INSPECT_IMAGE="$inspect_image" \
      MOCK_FAIL_FIRST_UP="$fail_first_up" \
      PREV_SHA_OVERRIDE="$override_sha" \
      bash "$case_dir/app/gha-deploy-prod.sh" >"$out_file" 2>&1 || rc=$?
  fi

  CASE_RC="$rc"
  CASE_LOG="$log_file"
  CASE_OUT="$out_file"
  CASE_APP="$case_dir/app"
}

for mode in deploy_sh gha_prod; do
  # Caso 1: SHA válido -> guarda .prev-tag y al fallar el arranque hace rollback al SHA anterior exacto
  run_extracted_case "$mode" "valid-sha-rollback" "$SHA_NEW" 1 0 "ghcr.io/org/api:${SHA_OLD}" 1 ""
  [[ "$CASE_RC" -ne 0 ]] || { echo "✗ [$mode/valid-sha-rollback] debía salir con error tras rollback" >&2; exit 1; }
  [[ "$(cat "$CASE_APP/.prev-tag")" == "$SHA_OLD" ]] || { echo "✗ [$mode/valid-sha-rollback] .prev-tag no guarda SHA_OLD" >&2; exit 1; }
  grep -qF "COMPOSE compose up -d --no-deps --wait api web | IMAGE_TAG=${SHA_OLD}" "$CASE_LOG" || {
    echo "✗ [$mode/valid-sha-rollback] rollback no usó IMAGE_TAG=${SHA_OLD}" >&2; cat "$CASE_LOG" >&2; exit 1;
  }

  # Caso 2: servicio previo en latest -> aborta ANTES de pull/migrator/up, indica PREV_SHA_OVERRIDE y limpia .prev-tag obsoleto
  run_extracted_case "$mode" "prev-latest" "$SHA_NEW" 1 0 "ghcr.io/org/api:latest" 0 "$SHA_STALE"
  [[ "$CASE_RC" -ne 0 ]] || { echo "✗ [$mode/prev-latest] debía abortar ante latest" >&2; exit 1; }
  ! grep -q '^COMPOSE ' "$CASE_LOG" || { echo "✗ [$mode/prev-latest] llamó a docker compose pese a latest" >&2; cat "$CASE_LOG" >&2; exit 1; }
  grep -q 'PREV_SHA_OVERRIDE' "$CASE_OUT" || { echo "✗ [$mode/prev-latest] faltó mensaje con PREV_SHA_OVERRIDE" >&2; exit 1; }
  [[ ! -e "$CASE_APP/.prev-tag" ]] || { echo "✗ [$mode/prev-latest] dejó .prev-tag obsoleto" >&2; exit 1; }

  # Caso 3: etiqueta vacía (imagen con puerto de registro sin tag) -> aborta ANTES de migrar/desplegar
  run_extracted_case "$mode" "prev-empty" "$SHA_NEW" 1 0 "ghcr.io:5000/org/api" 0 "$SHA_STALE"
  [[ "$CASE_RC" -ne 0 ]] || { echo "✗ [$mode/prev-empty] debía abortar ante etiqueta vacía" >&2; exit 1; }
  ! grep -q '^COMPOSE ' "$CASE_LOG" || { echo "✗ [$mode/prev-empty] llamó a docker compose con etiqueta vacía" >&2; exit 1; }
  grep -q 'PREV_SHA_OVERRIDE' "$CASE_OUT" || { echo "✗ [$mode/prev-empty] faltó mensaje con PREV_SHA_OVERRIDE" >&2; exit 1; }
  [[ ! -e "$CASE_APP/.prev-tag" ]] || { echo "✗ [$mode/prev-empty] dejó .prev-tag obsoleto" >&2; exit 1; }

  # Caso 4: docker inspect fallido con contenedor previo -> aborta ANTES de migrar/desplegar y borra .prev-tag obsoleto
  run_extracted_case "$mode" "inspect-fail" "$SHA_NEW" 1 1 "" 0 "$SHA_STALE"
  [[ "$CASE_RC" -ne 0 ]] || { echo "✗ [$mode/inspect-fail] debía abortar si falla inspect" >&2; exit 1; }
  ! grep -q '^COMPOSE ' "$CASE_LOG" || { echo "✗ [$mode/inspect-fail] llamó a docker compose tras fallar inspect" >&2; exit 1; }
  grep -q 'PREV_SHA_OVERRIDE' "$CASE_OUT" || { echo "✗ [$mode/inspect-fail] faltó mensaje con PREV_SHA_OVERRIDE" >&2; exit 1; }
  [[ ! -e "$CASE_APP/.prev-tag" ]] || { echo "✗ [$mode/inspect-fail] dejó .prev-tag obsoleto tras fallar inspect" >&2; exit 1; }

  # Caso 5: primer despliegue (sin contenedor previo) con .prev-tag obsoleto -> borra .prev-tag y despliega OK
  run_extracted_case "$mode" "first-deploy-ok" "$SHA_NEW" 0 0 "" 0 "$SHA_STALE"
  [[ "$CASE_RC" -eq 0 ]] || { echo "✗ [$mode/first-deploy-ok] primer despliegue debía completar OK" >&2; cat "$CASE_OUT" >&2; exit 1; }
  [[ ! -e "$CASE_APP/.prev-tag" ]] || { echo "✗ [$mode/first-deploy-ok] conservó .prev-tag obsoleto en primer despliegue" >&2; exit 1; }
  grep -qF "COMPOSE compose up -d --no-deps --wait api web | IMAGE_TAG=${SHA_NEW}" "$CASE_LOG" || {
    echo "✗ [$mode/first-deploy-ok] no desplegó con SHA_NEW" >&2; exit 1;
  }

  # Caso 6: primer despliegue que falla con .prev-tag obsoleto -> NO hace rollback al .prev-tag obsoleto
  run_extracted_case "$mode" "first-deploy-fail-stale" "$SHA_NEW" 0 0 "" 1 "$SHA_STALE"
  [[ "$CASE_RC" -ne 0 ]] || { echo "✗ [$mode/first-deploy-fail-stale] debía fallar" >&2; exit 1; }
  [[ ! -e "$CASE_APP/.prev-tag" ]] || { echo "✗ [$mode/first-deploy-fail-stale] dejó .prev-tag obsoleto" >&2; exit 1; }
  ! grep -qF "IMAGE_TAG=${SHA_STALE}" "$CASE_LOG" || {
    echo "✗ [$mode/first-deploy-fail-stale] intentó rollback con .prev-tag obsoleto" >&2; cat "$CASE_LOG" >&2; exit 1;
  }

  # Caso 7: transición desde latest con PREV_SHA_OVERRIDE comprobado -> guarda SHA válido y rollback seguro
  run_extracted_case "$mode" "override-transition" "$SHA_NEW" 1 0 "ghcr.io/org/api:latest" 1 "" "$SHA_OLD"
  [[ "$CASE_RC" -ne 0 ]] || { echo "✗ [$mode/override-transition] debía salir con error tras rollback" >&2; exit 1; }
  [[ "$(cat "$CASE_APP/.prev-tag")" == "$SHA_OLD" ]] || { echo "✗ [$mode/override-transition] no guardó PREV_SHA_OVERRIDE" >&2; exit 1; }
  grep -qF "COMPOSE compose up -d --no-deps --wait api web | IMAGE_TAG=${SHA_OLD}" "$CASE_LOG" || {
    echo "✗ [$mode/override-transition] rollback no usó PREV_SHA_OVERRIDE" >&2; exit 1;
  }

  # Caso 8: etiqueta nueva inválida (latest y multilínea con SHA válido en segunda línea) -> aborta sin llamar a docker compose
  run_extracted_case "$mode" "bad-new-tag-latest" "latest" 0 0 "" 0 ""
  [[ "$CASE_RC" -ne 0 ]] || { echo "✗ [$mode/bad-new-tag-latest] debía rechazar IMAGE_TAG=latest" >&2; exit 1; }
  ! grep -q '^COMPOSE ' "$CASE_LOG" || { echo "✗ [$mode/bad-new-tag-latest] llamó a docker compose con IMAGE_TAG=latest" >&2; exit 1; }

  run_extracted_case "$mode" "bad-new-tag-multiline" $'latest\n'"$SHA_NEW" 0 0 "" 0 ""
  [[ "$CASE_RC" -ne 0 ]] || { echo "✗ [$mode/bad-new-tag-multiline] debía rechazar IMAGE_TAG multilínea" >&2; exit 1; }
  ! grep -q '^COMPOSE ' "$CASE_LOG" || { echo "✗ [$mode/bad-new-tag-multiline] llamó a docker compose con IMAGE_TAG multilínea" >&2; exit 1; }
done

# Caso 9: rollback.sh directo contra .prev-tag inválido (latest, vacío, corto y multilínea) nunca invoca docker compose
for bad_idx in 0 1 2 3 4; do
  case "$bad_idx" in
    0) bad_label="latest"; bad_prev="latest" ;;
    1) bad_label="empty"; bad_prev="" ;;
    2) bad_label="short"; bad_prev="abc1234" ;;
    3) bad_label="multiline-sha2"; bad_prev=$'latest\n'"$SHA_OLD" ;;
    4) bad_label="multiline-split"; bad_prev=$'aaaaaaaaaaaaaaaaaaaa\naaaaaaaaaaaaaaaaaaaa' ;;
  esac
  rb_direct="$RB_DIR/case-rollback-direct-${bad_label}"
  mkdir -p "$rb_direct"
  printf '%s\n' "$bad_prev" > "$rb_direct/.prev-tag"
  rb_log="$rb_direct/mock.log"
  : > "$rb_log"
  if PATH="$RB_DIR/bin:$PATH" APP_DIR="$rb_direct" MOCK_LOG="$rb_log" bash "$RB_DIR/scripts/rollback.sh" >/dev/null 2>&1; then
    echo "✗ rollback.sh debía rechazar .prev-tag ($bad_label)" >&2
    exit 1
  fi
  ! grep -q '^COMPOSE ' "$rb_log" || { echo "✗ rollback.sh llamó a docker compose con .prev-tag ($bad_label)" >&2; exit 1; }
done

# 8. Extraer y ejecutar los 4 bloques manuales de skills/fullstack/references/cicd-docker.md
#    (actualizar, rollback, migrar y auditar con Trivy) SIN `set -e` (simulando terminal interactiva SSH)
MANUAL_DIR="$RB_DIR/manual-blocks"
mkdir -p "$MANUAL_DIR"
node - "$RAIZ" "$MANUAL_DIR" <<'NODE_EOF'
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const [repoRoot, outDir] = process.argv.slice(2);
const md = fs.readFileSync(
  path.join(repoRoot, 'skills/fullstack/references/cicd-docker.md'),
  'utf8',
);

const blocks = [
  ['update.sh', /# Actualizar a esa imagen específica[\s\S]*?\nfi/],
  ['rollback.sh', /# Rollback al tag anterior validado[\s\S]*?\nfi/],
  ['migrate.sh', /# Correr migraciones con el servicio dedicado[\s\S]*?\nfi/],
  ['trivy.sh', /# Auditar la imagen exacta del despliegue con Trivy[\s\S]*?\nfi/],
];

for (const [name, re] of blocks) {
  const m = md.match(re);
  if (!m) {
    console.error(`✗ No se encontró el bloque manual ${name} en cicd-docker.md`);
    process.exit(1);
  }
  const codeOnly = m[0].replace(/^\s*#.*$/gm, '');
  if (/\bexit\b/.test(codeOnly)) {
    console.error(`✗ El bloque manual ${name} usa 'exit' (cerraría la sesión SSH interactiva)`);
    process.exit(1);
  }
  fs.writeFileSync(path.join(outDir, name), `#!/usr/bin/env bash\n${m[0]}\n`, { mode: 0o755 });
}
NODE_EOF

if command -v shellcheck >/dev/null 2>&1; then
  shellcheck -S error "$MANUAL_DIR/update.sh" "$MANUAL_DIR/rollback.sh" "$MANUAL_DIR/migrate.sh" "$MANUAL_DIR/trivy.sh"
fi

for block in update rollback migrate trivy; do
  for val_idx in 0 1 2 3 4 5; do
    case "$val_idx" in
      0) vlabel="valid"; vval="$SHA_OLD"; expect_call=1 ;;
      1) vlabel="latest"; vval="latest"; expect_call=0 ;;
      2) vlabel="empty"; vval=""; expect_call=0 ;;
      3) vlabel="short"; vval="abc1234"; expect_call=0 ;;
      4) vlabel="multiline"; vval=$'latest\n'"$SHA_OLD"; expect_call=0 ;;
      5) vlabel="multiline-split"; vval=$'aaaaaaaaaaaaaaaaaaaa\naaaaaaaaaaaaaaaaaaaa'; expect_call=0 ;;
    esac

    mdir="$RB_DIR/manual-${block}-${vlabel}"
    mkdir -p "$mdir"
    mlog="$mdir/mock.log"
    : > "$mlog"

    if [[ "$block" == "rollback" ]]; then
      printf '%s\n' "$vval" > "$mdir/.prev-tag"
      (cd "$mdir" && PATH="$RB_DIR/bin:$PATH" MOCK_LOG="$mlog" bash "$MANUAL_DIR/rollback.sh") >/dev/null 2>&1 || true
    else
      (cd "$mdir" && PATH="$RB_DIR/bin:$PATH" MOCK_LOG="$mlog" IMAGE_TAG="$vval" bash "$MANUAL_DIR/${block}.sh") >/dev/null 2>&1 || true
    fi

    if [[ "$expect_call" == "1" ]]; then
      grep -q '^docker ' "$mlog" || {
        echo "✗ [cicd-docker/$block/$vlabel] debía ejecutar docker con SHA válido" >&2; exit 1;
      }
    else
      if grep -q '^docker ' "$mlog"; then
        echo "✗ [cicd-docker/$block/$vlabel] ejecutó docker pese a etiqueta inválida:" >&2
        cat "$mlog" >&2
        exit 1
      fi
    fi
  done
done

echo "✓ test-deploy: volumen persistente (down/up), cuentas migrator/appuser, rls.sql, segunda migración (${TAG_V2}), SHA-40/rollback y bloques manuales de cicd-docker.md verificados"
