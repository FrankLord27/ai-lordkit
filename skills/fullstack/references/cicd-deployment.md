# Deploy y Servidores

---

## Estructura de archivos en el servidor

```
/apps/
├── production/
│   ├── docker-compose.yml    ← El compose de producción
│   ├── .env                  ← Variables de entorno de la API (appuser sin superusuario, permisos 600)
│   ├── .env.migrations       ← SOLO DATABASE_URL de la cuenta migradora (nunca montado en la API, permisos 600)
│   ├── .env.db               ← Solo credenciales de PostgreSQL admin (permisos 600)
│   └── .prev-tag             ← Tag del deploy anterior (para rollback)
│
└── staging/
    ├── docker-compose.yml
    ├── .env
    ├── .env.migrations
    └── .env.db
```

```bash
# Permisos correctos para archivos de entorno
chmod 600 /apps/production/.env /apps/production/.env.migrations /apps/production/.env.db
chown appuser:appuser /apps/production/.env /apps/production/.env.migrations /apps/production/.env.db
```

---

## Variables de entorno en producción

El archivo `.env` vive en el servidor, no en el repo.

```bash
# /apps/production/.env
# Gestionado manualmente en el servidor o via secrets manager

NODE_ENV=production
PORT=3001
FRONTEND_URL=https://tudominio.com

# Base de datos (host del servicio Compose `postgres`, nunca localhost dentro del contenedor)
# Cuenta de aplicación: rol SIN superusuario y SIN BYPASSRLS (jamás usar POSTGRES_USER ni la cuenta migradora aquí)
DATABASE_URL=postgresql://appuser:PASSWORD_PROD@postgres:5432/myapp_prod

# Redis (host del servicio Compose `redis`)
REDIS_HOST=redis
REDIS_PORT=6379
REDIS_PASSWORD=PASSWORD_REDIS_PROD

# JWT — generar con: openssl rand -hex 32
JWT_SECRET=SECRETO_GENERADO_CON_OPENSSL_32_BYTES_MINIMO
JWT_EXPIRES_IN=15m
REFRESH_TOKEN_EXPIRES_IN=7d

# Sentry
SENTRY_DSN=https://...@sentry.io/...

# Otros servicios
SENDGRID_API_KEY=SG....
STRIPE_SECRET_KEY=sk_live_...
```

```bash
# /apps/production/.env.migrations — archivo exclusivo para `prisma migrate deploy` (la API nunca lo recibe)
DATABASE_URL=postgresql://migrator:PASSWORD_MIGRATOR@postgres:5432/myapp_prod
```

```bash
# /apps/production/.env.db — solo para el contenedor de PostgreSQL (crea el superusuario de administración)
# IMPORTANTE: nunca usar esta cuenta en DATABASE_URL de la app; crear un rol appuser con NOSUPERUSER NOBYPASSRLS.
POSTGRES_USER=postgres_admin
POSTGRES_PASSWORD=PASSWORD_ADMIN
POSTGRES_DB=myapp_prod
```

---

## Deploy con Docker Compose (migraciones separadas y rollback)

> ⚠️ **Sin falsas promesas de zero-downtime:** con un **único contenedor** enlazado a un puerto fijo del host (`127.0.0.1:3001:3001`), `docker compose up -d` detiene el contenedor anterior antes de crear el nuevo, provocando un breve corte durante el reinicio. Si necesitas despliegue sin cortes, usa **blue-green** (dos réplicas detrás de Nginx/balanceador) o un orquestador con rolling updates reales ([Docker Compose up](https://docs.docker.com/reference/cli/docker/compose/up/)).

```bash
#!/usr/bin/env bash
# deploy.sh — script ejecutado por GitHub Actions vía SSH
set -euo pipefail

IMAGE_TAG="${1:-}"
APP_DIR="${APP_DIR:-/apps/production}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3001/api/v1/health}"

is_full_sha() {
  local val="${1:-}"
  [[ "$val" =~ ^[0-9a-f]{40}$ && ${#val} -eq 40 ]]
}

if ! is_full_sha "$IMAGE_TAG"; then
  echo "Error: IMAGE_TAG debe ser un SHA completo de 40 hexadecimales (recibido: '${IMAGE_TAG}')." >&2
  exit 1
fi

echo "Iniciando deploy: $IMAGE_TAG"
cd "$APP_DIR"

EXISTING_CONTAINER="$(docker ps -a --filter 'name=^/myapp-api$' --format '{{.ID}}')"
PREV_TAG=""

if [[ -z "$EXISTING_CONTAINER" ]]; then
  # Primer despliegue: eliminar cualquier .prev-tag obsoleto para no usarlo por error
  rm -f .prev-tag
else
  PREV_IMAGE="$(docker inspect --format='{{.Config.Image}}' myapp-api 2>/dev/null || true)"
  PREV_NO_DIGEST="${PREV_IMAGE%%@*}"
  PREV_REF="${PREV_NO_DIGEST##*/}"
  if [[ "$PREV_REF" == *:* ]]; then
    PREV_TAG="${PREV_REF##*:}"
  fi

  if ! is_full_sha "$PREV_TAG"; then
    if is_full_sha "${PREV_SHA_OVERRIDE:-}"; then
      PREV_TAG="$PREV_SHA_OVERRIDE"
    else
      rm -f .prev-tag
      echo "Error: existe el contenedor previo myapp-api pero su etiqueta ('${PREV_TAG:-vacía/inspect fallido}') no es un SHA completo de 40 hexadecimales." >&2
      echo "Aborta antes de migrar o desplegar. Para la transición, exporta PREV_SHA_OVERRIDE=<sha-anterior-40-hex> comprobado y reintenta." >&2
      exit 1
    fi
  fi

  printf '%s\n' "$PREV_TAG" > .prev-tag
  echo "Tag anterior validado y guardado: $PREV_TAG"
fi

# Pull nuevas imágenes (incluye el servicio `migrator` bajo profile `migrate`)
IMAGE_TAG="$IMAGE_TAG" docker compose --profile migrate pull api web migrator

# Aplicar migraciones con la imagen `migrator` publicada por SHA (usa .env.migrations; la API nunca recibe credenciales migradoras)
echo "Aplicando migraciones..."
IMAGE_TAG="$IMAGE_TAG" docker compose run --rm -T migrator

# Actualizar contenedores y verificar health check; incluir `up --wait` en el if para que `set -e` no aborte antes del rollback
echo "Actualizando contenedores y verificando health check..."
if ! IMAGE_TAG="$IMAGE_TAG" docker compose up -d --no-deps --wait api web \
   || ! curl --fail --retry 5 --retry-delay 2 "$HEALTH_URL"; then
  echo "Deploy o health check falló. Verificando rollback..."
  if [[ -n "$PREV_TAG" ]]; then
    ./rollback.sh
  else
    echo "Primer despliegue sin versión previa para rollback." >&2
  fi
  exit 1
fi

echo "Deploy completado exitosamente: $IMAGE_TAG"
```

```bash
#!/usr/bin/env bash
# rollback.sh
set -euo pipefail

APP_DIR="${APP_DIR:-/apps/production}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3001/api/v1/health}"
cd "$APP_DIR"

is_full_sha() {
  local val="${1:-}"
  [[ "$val" =~ ^[0-9a-f]{40}$ && ${#val} -eq 40 ]]
}

PREV_TAG="$(cat .prev-tag 2>/dev/null || true)"

if ! is_full_sha "$PREV_TAG"; then
  echo "Error: .prev-tag ausente o inválido ('${PREV_TAG:-vacío}'); se requiere un SHA completo de 40 hexadecimales para rollback." >&2
  exit 1
fi

echo "Rollback a: $PREV_TAG"

IMAGE_TAG="$PREV_TAG" docker compose up -d --no-deps --wait api web

if curl --fail --retry 5 --retry-delay 2 "$HEALTH_URL"; then
  echo "Rollback completado a: $PREV_TAG"
else
  echo "Rollback falló también. Intervención manual requerida." >&2
  exit 1
fi
```

---

## Migraciones de Prisma — manejo seguro

Las migraciones son el punto más delicado del deploy. Un error puede
dejar la DB en estado inconsistente.

### Reglas de migraciones seguras

```
✅ Permitido — backward compatible:
   Agregar tabla nueva
   Agregar columna opcional (con DEFAULT o nullable)
   Agregar índice

⚠️ Requiere cuidado — dos fases:
   Renombrar columna → agregar nueva, migrar datos, eliminar antigua
   Cambiar tipo de columna → idem

❌ Peligroso — puede romper la app anterior:
   Eliminar columna que usa la app actual
   Renombrar columna directamente
   Cambiar tipo de columna con datos existentes
```

### Estrategia expand-contract para cambios destructivos

```
Fase 1 (Deploy 1): Agregar nueva columna, mantener la antigua
  - La app lee de la nueva columna si existe, si no de la antigua
  - Migrar datos existentes a la nueva columna

Fase 2 (Deploy 2): La app solo usa la nueva columna

Fase 3 (Deploy 3): Eliminar la columna antigua
```

### Verificar migration antes del deploy

```bash
# Ver qué migrations pendientes hay
npx prisma migrate status

# Ver el SQL que se va a ejecutar — revisarlo antes de deploy en producción
npx prisma migrate diff \
  --from-schema-datasource prisma/schema.prisma \
  --to-schema-datamodel prisma/schema.prisma \
  --script

# Aplicar en producción — nunca prisma migrate dev en producción
npx prisma migrate deploy
```

---

## Nginx como reverse proxy — configuración de producción

```nginx
# /etc/nginx/sites-available/myapp
# Ver configuración completa en cybersecurity-web → server-security.md

# Lo específico para el proxy a Docker:
upstream api_backend {
    server 127.0.0.1:3001;
    keepalive 32;
}

upstream web_frontend {
    server 127.0.0.1:3000;
    keepalive 32;
}

server {
    listen 443 ssl http2;
    server_name tudominio.com;

    # Proxy al frontend
    location / {
        proxy_pass http://web_frontend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }

    # Proxy al API
    location /api/ {
        proxy_pass http://api_backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 30s;
    }
}
```

---

## Gestión de entornos — qué va en cada uno

| Aspecto          | Development             | Staging              | Production            |
| ---------------- | ----------------------- | -------------------- | --------------------- |
| Base de datos    | Local Docker            | Servidor staging     | Servidor producción   |
| Datos            | Seeds de desarrollo     | Seeds realistas      | Datos reales          |
| Deploy           | Manual (`pnpm dev`)     | Auto en merge a main | Manual con aprobación |
| Debug            | Activo                  | Desactivado          | Desactivado           |
| Logs             | Pretty print            | JSON estructurado    | JSON estructurado     |
| Sentry           | Desactivado             | Habilitado           | Habilitado            |
| HTTPS            | No                      | Sí                   | Sí                    |
| Rate limiting    | Relajado                | Igual a producción   | Activo                |
| Variables `.env` | Local en repo (example) | GitHub Secrets       | En el servidor        |

---

## Comandos de diagnóstico rápido en producción

```bash
# Estado general de los contenedores
docker compose ps

# Logs del API en tiempo real
docker compose logs -f api --tail=50

# Logs del Web
docker compose logs -f web --tail=50

# Health check manual
curl http://localhost:3001/api/v1/health

# Ver qué imagen está corriendo exactamente
docker inspect myapp-api --format='{{.Config.Image}}'

# Uso de recursos
docker stats --no-stream

# Espacio en disco
df -h
docker system df

# Limpiar imágenes y caché de build antiguos (libera espacio)
docker system prune -f
```

Para consultar conexiones activas de PostgreSQL sin exponer credenciales ni SQL inline, usa `pg_stat_activity` con una cuenta de monitoreo de solo lectura ([PostgreSQL `pg_stat_activity`](https://www.postgresql.org/docs/16/monitoring-stats.html#MONITORING-PG-STAT-ACTIVITY-VIEW)).
