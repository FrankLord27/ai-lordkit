# Docker en Producción

---

## Imagen dedicada de migraciones (`Dockerfile.migrator`)

> **Regla:** nunca metas credenciales de migración ni `prisma migrate deploy` en el contenedor runtime de la API (Prisma 7 genera el cliente en el `output` del schema, por ejemplo `src/generated/prisma`, NO en `node_modules/.prisma`). Publica una imagen dedicada `migrator` por SHA que corra como usuario sin privilegios (`USER node`), precargue el `schema-engine` en build, ejecute `./node_modules/.bin/prisma migrate deploy` y aplique `prisma/rls.sql` mediante `prisma/apply-rls.mjs` con la cuenta `migrator` (sin superusuario). Archivos probados contra PostgreSQL 16 (incluyendo segunda migración sobre datos existentes) en `nestjs-security-hardening/examples/deploy/` y `nestjs-security-hardening/examples/api/prisma/` (ver [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/) y [Prisma 7 deploy](https://www.prisma.io/docs/orm/prisma-migrate/workflows/development-and-production)):

```dockerfile
# sync:nestjs-security-hardening/examples/deploy/Dockerfile.migrator
# Imagen dedicada exclusivamente a ejecutar `prisma migrate deploy` y aplicar `rls.sql`
# con la cuenta migradora de `.env.migrations` (nunca en el contenedor runtime de la API).
FROM node:24-alpine
WORKDIR /app

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts \
  && chown -R node:node /app/node_modules

COPY --chown=node:node prisma.config.ts ./
COPY --chown=node:node prisma ./prisma

USER node
# Precarga el schema-engine de Prisma durante el build para no depender de red al migrar
RUN ./node_modules/.bin/prisma -v

CMD ["sh", "-c", "./node_modules/.bin/prisma migrate deploy && node prisma/apply-rls.mjs"]
```

Script `prisma/apply-rls.mjs` requerido por el `CMD` anterior (debe vivir junto a `prisma/rls.sql` — ver `nestjs-security-hardening/examples/api/prisma/rls.sql` — y con el paquete `pg` instalado en `package.json`):

```js
// sync:nestjs-security-hardening/examples/api/prisma/apply-rls.mjs
// Aplica prisma/rls.sql usando la misma cuenta migradora definida en DATABASE_URL.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sql = fs.readFileSync(path.join(__dirname, 'rls.sql'), 'utf8');
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL es obligatoria para aplicar rls.sql');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(sql);
} finally {
  await client.end();
}
```

Para las imágenes de aplicación:
- **API (NestJS + Prisma 7):** usa multi-stage con `node:24-alpine`, usuario sin root, copia `dist` (que ya incluye el cliente generado por Prisma 7 en su `output`), `node_modules` de producción y define `HEALTHCHECK` (`skills/fullstack/references/cicd-docker.md`).
- **Web (Next.js):** activa `output: "standalone"` en `next.config` y copia `.next/standalone`, `.next/static` y `public` como usuario sin root ([Next.js Docker standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)).

---

## Servicio `migrator` y persistencia PostgreSQL en Docker Compose

> **Regla:** `docker compose run` **no acepta `--env-file`** (falla en Compose v2/v5). Define el servicio `migrator` bajo `profiles: ["migrate"]` referenciando la imagen publicada por SHA (`image: ${MIGRATOR_IMAGE}:${IMAGE_TAG}`), monta el volumen nombrado `postgres_data` para persistir los datos tras `down`/`up`, e inicializa `migrator` y `appuser` (`NOSUPERUSER NOBYPASSRLS`) mediante `init-roles.sql`. Validado y ejecutado contra PostgreSQL 16 en `nestjs-security-hardening/examples/deploy/` (ver [Docker Compose profiles](https://docs.docker.com/compose/how-tos/profiles/) y [Docker Compose run](https://docs.docker.com/reference/cli/docker/compose/run/)):

```yaml
# sync:nestjs-security-hardening/examples/deploy/docker-compose.yml
# Servicio de migraciones separado del servicio de API:
# - `postgres` usa `.env.db` (cuenta admin), volumen nombrado `postgres_data` e `init-roles.sql`
# - `migrator` (profile `migrate`) usa imagen publicada por SHA (`${MIGRATOR_IMAGE}:${IMAGE_TAG}`) y `.env.migrations` (`migrator` sin superusuario)
# - `api` (añadir en producción) usa `.env` (`appuser` NOSUPERUSER NOBYPASSRLS; nunca recibe `.env.migrations`)
services:
  postgres:
    image: postgres:16-alpine
    env_file:
      - ${ENV_DIR:-.}/.env.db
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - ./init-roles.sql:/docker-entrypoint-initdb.d/01-init-roles.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $$POSTGRES_USER -d $$POSTGRES_DB"]
      interval: 5s
      timeout: 5s
      retries: 10
    networks:
      - app-network

  migrator:
    image: ${MIGRATOR_IMAGE:-ghcr.io/tu-usuario/tu-repo/migrator}:${IMAGE_TAG}
    profiles: ["migrate"]
    env_file:
      - ${ENV_DIR:-.}/.env.migrations
    depends_on:
      postgres:
        condition: service_healthy
    networks:
      - app-network

networks:
  app-network:
    driver: bridge

volumes:
  postgres_data:
```

```sql
-- sync:nestjs-security-hardening/examples/deploy/init-roles.sql
-- Inicializa los roles sin superusuario para despliegue y runtime.
-- - migrator: dueño del esquema public, aplica `prisma migrate deploy` y `rls.sql` (NOSUPERUSER NOBYPASSRLS).
-- - appuser: cuenta de la API en runtime (NOSUPERUSER NOBYPASSRLS; solo permisos por tabla concedidos por rls.sql).
-- En producción sustituye 'testpass' por contraseñas únicas del gestor de secretos.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN
    CREATE ROLE migrator LOGIN PASSWORD 'testpass' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'appuser') THEN
    CREATE ROLE appuser LOGIN PASSWORD 'testpass' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

ALTER SCHEMA public OWNER TO migrator;
GRANT USAGE, CREATE ON SCHEMA public TO migrator;
GRANT USAGE ON SCHEMA public TO appuser;
```

En producción añade a ese mismo `docker-compose.yml` los servicios `api`, `web` y `redis` conectados a `app-network`, enlazados solo a `127.0.0.1`, usando imágenes etiquetadas por SHA (`image: ghcr.io/org/repo/api:${IMAGE_TAG}`) y `.env` exclusivo de `appuser` (`NOSUPERUSER NOBYPASSRLS`). Ver `skills/fullstack/references/cicd-docker.md`.

---

## .dockerignore — optimizar el build context

```dockerignore
# apps/api/.dockerignore  y  apps/web/.dockerignore
node_modules
.next
dist
coverage
.env
.env.*
*.log
.git
.github
README.md
playwright-report
```

---

## Comandos de operación en el servidor

```bash
# Ver estado de todos los contenedores
docker compose ps

# Ver logs en tiempo real
docker compose logs -f api
docker compose logs -f web --tail=100

# Fijar el SHA completo de 40 hexadecimales antes de operar (nunca tag corto ni `latest`)
export IMAGE_TAG="0123456789abcdef0123456789abcdef01234567"

# Actualizar a esa imagen específica (condicionado a la validación de cadena completa; sin `exit` para no cerrar SSH)
if [[ "${IMAGE_TAG:-}" =~ ^[0-9a-f]{40}$ && ${#IMAGE_TAG} -eq 40 ]]; then
  docker compose up -d --no-deps --wait api web
else
  echo "IMAGE_TAG inválido: se requiere un SHA completo de 40 hexadecimales." >&2
fi

# Rollback al tag anterior validado (misma regla que rollback.sh en fullstack/references/cicd-deployment.md; sin `exit`)
PREV_TAG="$(cat .prev-tag 2>/dev/null || true)"
if [[ "${PREV_TAG:-}" =~ ^[0-9a-f]{40}$ && ${#PREV_TAG} -eq 40 ]]; then
  IMAGE_TAG="$PREV_TAG" docker compose up -d --no-deps --wait api web
else
  echo ".prev-tag inválido o ausente: se requiere un SHA completo de 40 hexadecimales." >&2
fi

# Ver uso de recursos
docker stats

# Limpiar imágenes antiguas — liberar espacio en disco
docker image prune -f
docker system prune -f --volumes  # ⚠️ Borra volúmenes no usados — cuidado

# Ejecutar comando dentro del contenedor
docker exec -it myapp-api sh

# Correr migraciones con el servicio dedicado `migrator` solo si IMAGE_TAG es un SHA completo válido (sin `exit`)
if [[ "${IMAGE_TAG:-}" =~ ^[0-9a-f]{40}$ && ${#IMAGE_TAG} -eq 40 ]]; then
  docker compose run --rm -T migrator
else
  echo "IMAGE_TAG inválido: se requiere un SHA completo de 40 hexadecimales." >&2
fi
```

---

## Seguridad en imágenes Docker

```dockerfile
# ✅ Usar imagen Alpine — menor superficie de ataque
FROM node:24-alpine

# ✅ Usuario sin privilegios
RUN adduser -S appuser
USER appuser

# ✅ No copiar archivos sensibles
# El .dockerignore excluye .env, node_modules, etc.

# ❌ Nunca secrets como ARG o ENV en el Dockerfile
# ARG DB_PASSWORD   ← Visible en docker history
# ENV JWT_SECRET=secreto   ← Visible en la imagen

# ✅ Los secrets entran como variables de entorno en runtime
# docker run --env-file .env  o  env_file en docker-compose
```

```bash
# Auditar la imagen exacta del despliegue con Trivy solo si IMAGE_TAG es un SHA completo válido (sin `exit`)
if [[ "${IMAGE_TAG:-}" =~ ^[0-9a-f]{40}$ && ${#IMAGE_TAG} -eq 40 ]]; then
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
    aquasec/trivy image "ghcr.io/tu-usuario/tu-repo/api:${IMAGE_TAG}"
else
  echo "IMAGE_TAG inválido: se requiere un SHA completo de 40 hexadecimales." >&2
fi
```

Escanea la imagen con Trivy antes de publicarla. Ejecuta sin root, excluye `.env*` en `.dockerignore` y publica los puertos locales solo en 127.0.0.1.
