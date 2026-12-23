# Seguridad en Base de Datos — PostgreSQL y Redis

---

## SQL Injection — prevención total con Prisma

Con Prisma ORM no hay interpolación de strings en queries. Las queries son
generadas con parámetros tipados. La inyección SQL es prácticamente imposible
usando el cliente tipado de Prisma correctamente.

```typescript
// ❌ Vulnerable — interpolación directa de input del usuario
const query = `SELECT * FROM users WHERE email = '${userInput}'`;
// Un atacante puede enviar: ' OR '1'='1 -- y acceder a todos los usuarios

// ✅ Prisma — parámetros tipados, imposible inyectar
const user = await prisma.user.findUnique({
  where: { email: userInput }, // ← Prisma escapa automáticamente
});
```

### Si necesitas queries raw — usa siempre parámetros

```typescript
// ❌ Vulnerable — interpolación en raw query
await prisma.$queryRawUnsafe(`SELECT * FROM items WHERE name = '${name}'`);

// ✅ Siempre con parámetros en queries raw
await prisma.$queryRaw`SELECT * FROM items WHERE name = ${name}`;
// o con array de parámetros:
await prisma.$queryRaw(
  Prisma.sql`SELECT * FROM items WHERE category = ${category} AND price < ${maxPrice}`,
);
```

---

## Configuración segura de PostgreSQL

### Usuario de base de datos con privilegios mínimos (por tabla, nunca `ALL TABLES`)

> **Regla:** nunca concedas `GRANT ... ON ALL TABLES` ni permisos sobre `"Tenant"` (evita lecturas cruzadas y borrados en cascada). Concede permisos explícitos **tabla por tabla** junto con RLS (`tests/ejemplos/api/prisma/rls.sql`, ver [PostgreSQL GRANT](https://www.postgresql.org/docs/16/sql-grant.html) y [PostgreSQL RLS](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)):

```sql
-- sync:tests/ejemplos/api/prisma/rls.sql
-- Configura rol sin privilegios de superusuario y RLS fail-closed para la prueba canónica.
-- appuser NO recibe permisos sobre "Tenant" (ni lectura ni escritura/borrado con cascada).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'appuser') THEN
    CREATE ROLE appuser LOGIN PASSWORD 'testpass' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

REVOKE ALL ON TABLE "Tenant" FROM appuser;
GRANT USAGE ON SCHEMA public TO appuser;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "User" TO appuser;

ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "User" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_tenant_isolation ON "User";
CREATE POLICY user_tenant_isolation ON "User"
  FOR ALL
  TO appuser
  USING ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), ''));
```

En producción sustituye `'testpass'` por un secreto único inyectado desde el gestor de secretos y repite `GRANT` + política RLS explícitamente para cada tabla de negocio nueva. Jamás otorgues `SUPERUSER`, `BYPASSRLS` ni `ALL PRIVILEGES`.

### postgresql.conf — configuración de seguridad

```ini
# /etc/postgresql/16/main/postgresql.conf

# Solo escuchar en localhost — nunca exponer a internet directamente
listen_addresses = 'localhost'

# Conexiones SSL obligatorias
ssl = on
ssl_cert_file = '/etc/ssl/certs/ssl-cert-snakeoil.pem'
ssl_key_file = '/etc/ssl/private/ssl-cert-snakeoil.key'

# Límite de conexiones — previene agotamiento de recursos
max_connections = 100

# Log de queries lentas — identifica problemas de performance y accesos sospechosos
log_min_duration_statement = 1000  # queries que tarden más de 1 segundo

# Log de conexiones
log_connections = on
log_disconnections = on

# Log de intentos de auth fallidos
log_failed_login = on
```

### pg_hba.conf — quién puede conectarse

```
# /etc/postgresql/16/main/pg_hba.conf
# TYPE  DATABASE    USER      ADDRESS         METHOD

# Solo conexiones locales por socket Unix
local   all         postgres                  peer

# Conexiones locales de la app — require SSL y password
host    myapp_db    appuser   127.0.0.1/32    scram-sha-256

# Conexiones desde la red interna (si la DB está en servidor separado)
host    myapp_db    appuser   10.0.1.0/24     scram-sha-256

# Rechazar todo lo demás
host    all         all       0.0.0.0/0       reject
```

### Conexión SSL desde la aplicación

```env
# .env — siempre SSL en producción
DATABASE_URL=postgresql://appuser:password@localhost:5432/myapp_db?sslmode=require
```

```typescript
// Verificar SSL en el PrismaService
// La URL con ?sslmode=require ya fuerza SSL en Prisma
// Para certificado propio de CA:
DATABASE_URL=postgresql://appuser:password@db.host:5432/myapp_db?sslmode=verify-full&sslrootcert=/path/to/ca.crt
```

---

## Cifrado de datos sensibles en PostgreSQL

### Qué cifrar vs qué hashear

```
Hashear (irreversible):        Cifrar (reversible):
- Contraseñas                  - Números de tarjeta
- Tokens de verificación       - DNI / documentos de identidad
- PINs                         - Datos médicos
                               - Información bancaria sensible
```

### Cifrado con `pgcrypto` vs capa de aplicación

Prefiere cifrar en la capa de aplicación con AES-256-GCM (clave de 32 bytes desde gestor de secretos, IV aleatorio de 12 bytes y `authTag` verificado, ver `skills/nestjs-security-hardening/SKILL.md` §12) para que la clave nunca toque PostgreSQL ni aparezca en logs de consultas. Si necesitas cifrado en BD, consulta [PostgreSQL `pgcrypto`](https://www.postgresql.org/docs/16/pgcrypto.html).

### Cifrado en la capa de aplicación (recomendado)

```typescript
// Mejor cifrar en la app — la clave no toca la base de datos
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "crypto";

const ALGORITHM = "aes-256-gcm";
const ENCRYPTION_KEY = scryptSync(process.env.ENCRYPTION_SECRET, "salt", 32);

export function encrypt(text: string): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv(ALGORITHM, ENCRYPTION_KEY, iv);

  let encrypted = cipher.update(text, "utf8", "hex");
  encrypted += cipher.final("hex");

  const authTag = cipher.getAuthTag();

  // Guardar iv + authTag + encrypted juntos
  return `${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted}`;
}

export function decrypt(encryptedText: string): string {
  const [ivHex, authTagHex, encrypted] = encryptedText.split(":");

  const iv = Buffer.from(ivHex, "hex");
  const authTag = Buffer.from(authTagHex, "hex");
  const decipher = createDecipheriv(ALGORITHM, ENCRYPTION_KEY, iv);

  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encrypted, "hex", "utf8");
  decrypted += decipher.final("utf8");

  return decrypted;
}
```

---

## Backups seguros

> **Regla:** usa la misma versión mayor de `pg_dump`/`psql` que el servidor PostgreSQL, cifra con `-pbkdf2` tanto al respaldar como al restaurar, y verifica la salida antes de rotar copias antiguas. Scripts verificados de ida y vuelta en CI (`tests/ejemplos/test-backup.sh`, ver [PostgreSQL Backup and Restore](https://www.postgresql.org/docs/16/backup.html)):

```bash
# sync:tests/ejemplos/backup/pg-backup.sh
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
# sync:tests/ejemplos/backup/pg-restore.sh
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

```
# Cron para backup diario a las 2am
0 2 * * * /scripts/pg-backup.sh >> /var/log/backup.log 2>&1
```

**Regla del backup:** Probar la restauración cada mes. Un backup que nunca se ha restaurado no es un backup, es una esperanza.

---

## Auditoría de accesos en PostgreSQL

Registra cambios sobre tablas sensibles mediante una tabla `audit_log` append-only (tabla, operación, `record_id`, `tenant_id`, actor y `old_data`/`new_data` redactando columnas secretas como `passwordHash`) o mediante triggers `AFTER INSERT OR UPDATE OR DELETE` + extensión `pgaudit` ([PostgreSQL Triggers](https://www.postgresql.org/docs/16/plpgsql-trigger.html) y [pgAudit](https://www.pgaudit.org/)).

---

## Redis — configuración segura

### redis.conf — hardening

```ini
# /etc/redis/redis.conf

# Contraseña obligatoria — mínimo 32 caracteres aleatorios
requirepass "TU_PASSWORD_REDIS_32_CHARS_MIN_AQUI"

# Solo escuchar en localhost — nunca exponer a internet
bind 127.0.0.1

# Desactivar comandos peligrosos
rename-command FLUSHALL ""       # Borra toda la DB — desactivar en prod
rename-command FLUSHDB  ""       # Borra la DB actual — desactivar en prod
rename-command CONFIG   ""       # Acceso a configuración — desactivar en prod
rename-command DEBUG    ""       # Información de debug — desactivar en prod
rename-command KEYS     "KEYS_DISABLED"  # Bloquea enumeración de keys

# Límite de memoria — previene que Redis consuma toda la RAM
maxmemory 256mb
maxmemory-policy allkeys-lru    # Elimina las keys menos usadas cuando llega al límite

# TLS en producción (Redis 6+)
tls-port 6380
tls-cert-file /etc/ssl/redis/redis.crt
tls-key-file /etc/ssl/redis/redis.key
tls-ca-cert-file /etc/ssl/redis/ca.crt
```

### Conexión segura a Redis desde la aplicación

```typescript
// redis/redis.service.ts
import Redis from 'ioredis';

onModuleInit() {
  this.client = new Redis({
    host: process.env.REDIS_HOST ?? 'localhost',
    port: Number(process.env.REDIS_PORT ?? 6379),
    password: process.env.REDIS_PASSWORD, // ← Siempre password en producción
    // TLS en producción
    tls: process.env.NODE_ENV === 'production' ? {} : undefined,
    // Reconexión automática
    retryStrategy: (times) => Math.min(times * 50, 2000),
    // Timeout de conexión
    connectTimeout: 5000,
    lazyConnect: true,
  });

  this.client.on('error', (err) => {
    this.logger.error('Redis connection error:', err.message);
  });
}
```

### Nunca almacenar en Redis

```
❌ Contraseñas (ni hasheadas)
❌ Números de tarjeta
❌ Datos médicos
❌ Documentos de identidad
✅ Refresh tokens (strings opacos con TTL)
✅ Sesiones
✅ Cache de queries (datos ya sanitizados)
✅ Rate limiting counters
✅ Locks distribuidos
```
