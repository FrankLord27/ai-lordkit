# PostgreSQL 16: seguridad, respaldo y operación

Schema, consultas, índices y migraciones: `references/prisma.md`. RLS y permisos por tabla: `nestjs-security-hardening` §11.

## Cuentas

| Cuenta | Puede | No puede |
|---|---|---|
| `appuser` (la API) | `SELECT/INSERT/UPDATE/DELETE` tabla por tabla | Ser superusuario, `BYPASSRLS`, crear tablas, tocar `"Tenant"` |
| Migraciones | Cambiar el schema | Usarse desde la API; vive en su propio archivo de entorno |
| Lectura y monitoreo | `pg_monitor`, consultas | Escribir |

Nunca `GRANT ... ON ALL TABLES` ni `ALL PRIVILEGES`. Cada tabla nueva trae en su migración el `GRANT`, `ENABLE` y `FORCE ROW LEVEL SECURITY` y la política. Contraseñas únicas por entorno, del gestor de secretos.

## Red y conexión

- `listen_addresses = 'localhost'` o la red privada del contenedor; el puerto 5432 nunca se publica en internet.
- `pg_hba.conf`: `scram-sha-256`, solo desde las direcciones de la app, y `reject` al final. Nunca `trust` ni `md5`. Fuera de la máquina, `hostssl`.
- Si la base está en otro servidor, `sslmode=verify-full` con el certificado de la CA: `require` cifra, pero no comprueba con quién hablas.
- `log_connections = on` y `log_disconnections = on`. Las entradas fallidas ya salen como `FATAL`; `log_failed_login` no existe e impide arrancar.
- `log_min_duration_statement = 1000`, `idle_in_transaction_session_timeout = '30s'` y `statement_timeout` en la cuenta de la app.

## Cifrar no es lo mismo que hashear

- **Hash (no vuelve):** contraseñas con argon2id. Tokens aleatorios largos con SHA-256. Un PIN corto se adivina probando aunque esté hasheado: argon2id y límite de intentos.
- **Cifrado (vuelve):** documentos de identidad, cuentas bancarias, datos médicos y claves de terceros, con el `CryptoService` AES-256-GCM de `nestjs-security-hardening` §12. La clave no toca la base de datos.
- **Tarjetas:** no se guardan; se guarda el token de la pasarela.
- Para buscar por un dato cifrado, guarda aparte un HMAC-SHA-256 con otra clave.

## Respaldo y restauración

Mismos scripts que se prueban de ida y vuelta en CI. Usa la misma versión mayor de `pg_dump` y `psql` que el servidor.

```bash
# sync:nestjs-security-hardening/examples/backup/pg-backup.sh
#!/usr/bin/env bash
# Backup cifrado de PostgreSQL con validación antes de rotar copias anteriores.
set -euo pipefail

: "${BACKUP_ENCRYPTION_KEY:?definir BACKUP_ENCRYPTION_KEY}"
DB_NAME="${DB_NAME:-myapp_db}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5432}"
DB_USER="${DB_USER:-postgres}"
BACKUP_DIR="${BACKUP_DIR:-/backups/postgres}"
RETENTION_DAYS="${RETENTION_DAYS:-30}"
DATE="$(date -u +%Y%m%d_%H%M%S)"
FINAL_FILE="$BACKUP_DIR/${DB_NAME}_${DATE}.sql.gz.enc"
TMP_FILE="$BACKUP_DIR/.${DB_NAME}_${DATE}.sql.gz.enc.tmp"

mkdir -p "$BACKUP_DIR"
trap 'rm -f "$TMP_FILE"' EXIT

pg_dump -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" "$DB_NAME" \
  | gzip \
  | openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_ENCRYPTION_KEY \
  > "$TMP_FILE"

test -s "$TMP_FILE"
mv "$TMP_FILE" "$FINAL_FILE"

find "$BACKUP_DIR" -name "${DB_NAME}_*.sql.gz.enc" -mtime "+$RETENTION_DAYS" -delete
echo "$FINAL_FILE"
```

```bash
# sync:nestjs-security-hardening/examples/backup/pg-restore.sh
#!/usr/bin/env bash
# Restauración cifrada de PostgreSQL (mismo -pbkdf2 que pg-backup.sh y ON_ERROR_STOP=1).
set -euo pipefail

: "${BACKUP_ENCRYPTION_KEY:?definir BACKUP_ENCRYPTION_KEY}"
BACKUP_FILE="${1:?uso: pg-restore.sh <archivo.sql.gz.enc>}"
DB_NAME="${DB_NAME:-myapp_db}"
DB_HOST="${DB_HOST:-127.0.0.1}"
DB_PORT="${DB_PORT:-5432}"
DB_USER="${DB_USER:-postgres}"

test -s "$BACKUP_FILE"

openssl enc -aes-256-cbc -pbkdf2 -d -pass env:BACKUP_ENCRYPTION_KEY -in "$BACKUP_FILE" \
  | gunzip \
  | psql -v ON_ERROR_STOP=1 -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" "$DB_NAME" >/dev/null
```

- Diario por cron, con copia **fuera del servidor** y la clave de cifrado guardada en otro sitio: sin ella el respaldo no sirve.
- **Restaura una vez al mes** en una base nueva y compara el número de filas. Un respaldo sin probar no cuenta.
- Siempre antes de una migración destructiva. Nunca restaures encima de producción sin respaldar antes lo que hay.
- Un respaldo contiene datos personales: mismos permisos y plazo de borrado que la base. No se copia a desarrollo sin anonimizar.
- Si perder un día no es aceptable, archivo continuo de WAL (pgBackRest o el servicio gestionado).

## Auditoría

`AuditLog` de solo inserción: a `appuser` se le quita `UPDATE` y `DELETE`. Guarda tenant, actor, acción, recurso y cambios, con las columnas secretas ocultas. Para registrar accesos por SQL, `pgaudit`.

## Vigilar

| Qué | Dónde |
|---|---|
| Consultas lentas o bloqueadas | `pg_stat_statements`, `pg_stat_activity` |
| Índices que nadie usa | `pg_stat_user_indexes` con `idx_scan = 0` |
| Filas muertas, falta de `VACUUM` | `pg_stat_user_tables.n_dead_tup` |
| Conexiones | `pg_stat_activity` frente a `max_connections` |

## Herramientas con interfaz

Prisma Studio, pgAdmin, DBeaver y RedisInsight: puertos en `127.0.0.1`. En staging y producción, solo por VPN o túnel SSH y con cuenta de lectura; Prisma Studio, nunca. Sin contraseñas de ejemplo en `compose.yaml`: `${VAR:?}` obliga a definirlas.

Ensaya una restauración mensual en una base aislada y comprueba la integridad antes de dar el respaldo por válido.
