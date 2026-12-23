#!/usr/bin/env bash
# Prueba de ida y vuelta (backup cifrado + restauración + fallo controlado de pg_dump) contra PostgreSQL 16 real.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
BACKUP_SCRIPT="$RAIZ/tests/ejemplos/backup/pg-backup.sh"
RESTORE_SCRIPT="$RAIZ/tests/ejemplos/backup/pg-restore.sh"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ejemplos-backup-XXXXXX")"
PG_CONTAINER=""

cleanup() {
  if [[ -n "$PG_CONTAINER" ]]; then
    docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
  fi
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

PG_HOST="${PG_BACKUP_HOST:-127.0.0.1}"
PG_PORT="${PG_BACKUP_PORT:-55433}"
PG_USER="${PG_BACKUP_USER:-postgres}"
export PGPASSWORD="${PG_BACKUP_PASSWORD:-testpass}"

# Si no hay PostgreSQL externo listo en PG_HOST:PG_PORT, levantar postgres:16-alpine efímero
if ! command -v pg_dump >/dev/null 2>&1 || ! command -v psql >/dev/null 2>&1 || ! pg_isready -h "$PG_HOST" -p "$PG_PORT" -U "$PG_USER" >/dev/null 2>&1; then
  if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
    echo "✗ Se requiere PostgreSQL cliente o Docker para test-backup.sh" >&2
    exit 1
  fi
  PG_CONTAINER="ai-lordkit-backup-pg-$$"
  docker run -d --rm \
    --name "$PG_CONTAINER" \
    -e POSTGRES_USER="$PG_USER" \
    -e POSTGRES_PASSWORD="$PGPASSWORD" \
    -e POSTGRES_DB=postgres \
    -p "127.0.0.1:${PG_PORT}:5432" \
    postgres:16-alpine >/dev/null

  for _ in $(seq 1 30); do
    if docker exec "$PG_CONTAINER" pg_isready -U "$PG_USER" >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  # Usar pg_dump/psql del propio contenedor para garantizar misma versión mayor que el servidor PG 16
  mkdir -p "$WORK_DIR/bin"
  cat <<EOF > "$WORK_DIR/bin/pg_dump"
#!/usr/bin/env bash
exec docker exec -e PGPASSWORD="\$PGPASSWORD" "$PG_CONTAINER" pg_dump -U "$PG_USER" "\${@: -1}"
EOF
  cat <<EOF > "$WORK_DIR/bin/psql"
#!/usr/bin/env bash
args=()
while (( \$# )); do
  case "\$1" in
    -h|-p|-U) shift 2 ;;
    *) args+=("\$1"); shift ;;
  esac
done
exec docker exec -i -e PGPASSWORD="\$PGPASSWORD" "$PG_CONTAINER" psql -U "$PG_USER" "\${args[@]}"
EOF
  chmod +x "$WORK_DIR/bin/pg_dump" "$WORK_DIR/bin/psql"
  export PATH="$WORK_DIR/bin:$PATH"
fi

export BACKUP_ENCRYPTION_KEY="test-backup-key-not-secret-32chars"
export BACKUP_DIR="$WORK_DIR/backups"
export DB_HOST="$PG_HOST"
export DB_PORT="$PG_PORT"
export DB_USER="$PG_USER"

# 1. Crear BD origen con fila centinela
psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" postgres <<'SQL' >/dev/null
DROP DATABASE IF EXISTS backup_src;
DROP DATABASE IF EXISTS backup_dst;
CREATE DATABASE backup_src;
CREATE DATABASE backup_dst;
SQL

psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" backup_src <<'SQL' >/dev/null
CREATE TABLE audit_probe (id SERIAL PRIMARY KEY, marker TEXT NOT NULL);
INSERT INTO audit_probe (marker) VALUES ('sentinel-roundtrip-2026');
SQL

# 2. Ejecutar backup cifrado
BACKUP_FILE="$(DB_NAME=backup_src "$BACKUP_SCRIPT")"
test -s "$BACKUP_FILE"

# 3. Simular fallo de pg_dump (exit 7): debe fallar y conservar el backup previo intacto
mkdir -p "$WORK_DIR/failbin"
printf '#!/usr/bin/env bash\nexit 7\n' > "$WORK_DIR/failbin/pg_dump"
chmod +x "$WORK_DIR/failbin/pg_dump"
set +e
PATH="$WORK_DIR/failbin:$PATH" DB_NAME=backup_src RETENTION_DAYS=0 "$BACKUP_SCRIPT" >/dev/null 2>&1
rc=$?
set -e
if [[ "$rc" -eq 0 ]]; then
  echo "✗ pg-backup.sh debía fallar cuando pg_dump sale con error" >&2
  exit 1
fi
test -s "$BACKUP_FILE"

# 4. Restaurar en BD destino y verificar dato centinela
DB_NAME=backup_dst "$RESTORE_SCRIPT" "$BACKUP_FILE"
RESTORED="$(psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" backup_dst -tAc "SELECT marker FROM audit_probe LIMIT 1")"
if [[ "$RESTORED" != "sentinel-roundtrip-2026" ]]; then
  echo "✗ Restauración incorrecta: esperaba 'sentinel-roundtrip-2026', obtuvo '$RESTORED'" >&2
  exit 1
fi

echo "✓ test-backup: backup cifrado (PBKDF2), protección ante fallo de pg_dump y restauración verificados contra PostgreSQL 16"
