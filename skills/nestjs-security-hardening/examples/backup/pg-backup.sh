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
