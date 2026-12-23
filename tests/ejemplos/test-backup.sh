#!/usr/bin/env bash
# Prueba de ida y vuelta (backup cifrado + fallo controlado de pg_dump + restauración)
# SIEMPRE contra su propio contenedor efímero postgres:16-alpine (nunca toca ni hace DROP en un servidor existente).
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
BACKUP_SCRIPT="$RAIZ/skills/nestjs-security-hardening/examples/backup/pg-backup.sh"
RESTORE_SCRIPT="$RAIZ/skills/nestjs-security-hardening/examples/backup/pg-restore.sh"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ejemplos-backup-XXXXXX")"
PG_CONTAINER="ai-lordkit-backup-pg-$$"

cleanup() {
  docker rm -f "$PG_CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "✗ Se requiere Docker para ejecutar test-backup.sh en contenedor aislado" >&2
  exit 1
fi

PG_USER="postgres"
export PGPASSWORD="testpass"

# Contenedor exclusivo y sin exponer puertos al host (nunca toca instancias existentes)
docker run -d --rm \
  --name "$PG_CONTAINER" \
  -e POSTGRES_USER="$PG_USER" \
  -e POSTGRES_PASSWORD="$PGPASSWORD" \
  -e POSTGRES_DB=postgres \
  postgres:16-alpine >/dev/null

for _ in $(seq 1 30); do
  # -h 127.0.0.1 evita falso positivo durante el arranque temporal de initdb (que solo abre socket Unix)
  if docker exec "$PG_CONTAINER" pg_isready -h 127.0.0.1 -U "$PG_USER" -d postgres >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

# Wrappers de pg_dump/psql que ejecutan los binarios PG 16 del propio contenedor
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

export BACKUP_ENCRYPTION_KEY="test-backup-key-not-secret-32chars"
export BACKUP_DIR="$WORK_DIR/backups"
export DB_HOST="127.0.0.1"
export DB_PORT="5432"
export DB_USER="$PG_USER"

# 1. Crear BDs nuevas en el contenedor limpio (sin DROP DATABASE)
psql -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" postgres <<'SQL' >/dev/null
CREATE DATABASE backup_src;
CREATE DATABASE backup_dst;
SQL

psql -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" backup_src <<'SQL' >/dev/null
CREATE TABLE audit_probe (id SERIAL PRIMARY KEY, marker TEXT NOT NULL);
INSERT INTO audit_probe (marker) VALUES ('sentinel-roundtrip-2026');
SQL

# 2. Ejecutar backup cifrado
BACKUP_FILE="$(DB_NAME=backup_src "$BACKUP_SCRIPT")"
test -s "$BACKUP_FILE"

# 3. Envejecer el backup previo (> RETENTION_DAYS) y guardar su digest SHA-256;
#    simular fallo de pg_dump (exit 7): debe fallar y conservar intacta la copia antigua
touch -d '40 days ago' "$BACKUP_FILE"
BEFORE_SHA="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"

mkdir -p "$WORK_DIR/failbin"
printf '#!/usr/bin/env bash\nexit 7\n' > "$WORK_DIR/failbin/pg_dump"
chmod +x "$WORK_DIR/failbin/pg_dump"
set +e
PATH="$WORK_DIR/failbin:$PATH" DB_NAME=backup_src RETENTION_DAYS=30 "$BACKUP_SCRIPT" >/dev/null 2>&1
rc=$?
set -e
if [[ "$rc" -eq 0 ]]; then
  echo "✗ pg-backup.sh debía fallar cuando pg_dump sale con error" >&2
  exit 1
fi
test -s "$BACKUP_FILE"
AFTER_SHA="$(sha256sum "$BACKUP_FILE" | awk '{print $1}')"
if [[ "$BEFORE_SHA" != "$AFTER_SHA" ]]; then
  echo "✗ La copia previa envejecida se alteró o rotó tras un pg_dump fallido" >&2
  exit 1
fi

# 4. Restaurar en BD destino y verificar dato centinela
DB_NAME=backup_dst "$RESTORE_SCRIPT" "$BACKUP_FILE"
RESTORED="$(psql -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" backup_dst -tAc "SELECT marker FROM audit_probe LIMIT 1")"
if [[ "$RESTORED" != "sentinel-roundtrip-2026" ]]; then
  echo "✗ Restauración incorrecta: esperaba 'sentinel-roundtrip-2026', obtuvo '$RESTORED'" >&2
  exit 1
fi

echo "✓ test-backup: backup cifrado (PBKDF2), conservación de copia envejecida (SHA-256) ante fallo y restauración verificados en contenedor PG16 propio"
