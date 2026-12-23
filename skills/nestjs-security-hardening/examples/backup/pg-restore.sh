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
