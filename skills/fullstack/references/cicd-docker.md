# Docker en Producción

---

## Imagen dedicada de migraciones (`Dockerfile.migrator`)

> **Regla:** nunca metas credenciales de migración ni `prisma migrate deploy` en el contenedor runtime de la API (Prisma 7 genera el cliente en el `output` del schema, por ejemplo `src/generated/prisma`, NO en `node_modules/.prisma`). Usa una imagen dedicada de migración que corra como usuario sin privilegios (`USER node`) y ejecute `./node_modules/.bin/prisma migrate deploy` sin descargas en arranque. Imagen verificada contra PostgreSQL 16 en CI (`tests/ejemplos/test-deploy.sh`, ver [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/) y [Prisma 7 deploy](https://www.prisma.io/docs/orm/prisma-migrate/workflows/development-and-production)):

```dockerfile
# sync:tests/ejemplos/deploy/Dockerfile.migrator
# Imagen dedicada exclusivamente a ejecutar `prisma migrate deploy` con credenciales de .env.migrations.
FROM node:24-alpine
WORKDIR /app

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate

COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts \
  && chown -R node:node /app/node_modules

COPY --chown=node:node prisma.config.ts ./
COPY --chown=node:node prisma ./prisma

USER node

CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]
```

Para las imágenes de aplicación:
- **API (NestJS + Prisma 7):** usa multi-stage con `node:24-alpine`, usuario sin root, copia `dist` (que ya incluye el cliente generado por Prisma 7 en su `output`), `node_modules` de producción y define `HEALTHCHECK` (`skills/docker-docs/SKILL.md`).
- **Web (Next.js):** activa `output: "standalone"` en `next.config` y copia `.next/standalone`, `.next/static` y `public` como usuario sin root ([Next.js Docker standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output)).

---

## Servicio `migrator` en Docker Compose (validado con `docker compose config`)

> **Regla:** `docker compose run` **no acepta `--env-file`** (flag global de `docker compose`, no de `run`; falla en Compose v2/v5). Define un servicio dedicado `migrator` bajo `profiles: ["migrate"]` con `env_file: .env.migrations` para separar la cuenta migradora de `.env` (`appuser`) y `.env.db` (admin). Validado y ejecutado contra PostgreSQL 16 en CI (`tests/ejemplos/test-deploy.sh`, ver [Docker Compose profiles](https://docs.docker.com/compose/how-tos/profiles/) y [Docker Compose run](https://docs.docker.com/reference/cli/docker/compose/run/)):

```yaml
# sync:tests/ejemplos/deploy/docker-compose.yml
# Servicio de migraciones separado del servicio de API:
# - `postgres` usa `.env.db` (cuenta admin)
# - `migrator` (profile `migrate`) usa `.env.migrations` (cuenta migradora exclusiva)
# - `api` usa `.env` (cuenta `appuser` NOSUPERUSER NOBYPASSRLS; nunca recibe `.env.migrations`)
services:
  postgres:
    image: postgres:16-alpine
    env_file:
      - ${ENV_DIR:-.}/.env.db
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $$POSTGRES_USER -d $$POSTGRES_DB"]
      interval: 5s
      timeout: 5s
      retries: 10
    networks:
      - app-network

  migrator:
    build:
      context: ../api
      dockerfile: ../deploy/Dockerfile.migrator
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
```

En producción añade a ese mismo `docker-compose.yml` los servicios `api`, `web` y `redis` conectados a `app-network`, enlazados solo a `127.0.0.1`, usando imágenes etiquetadas por SHA (`image: ghcr.io/org/repo/api:${IMAGE_TAG}`) y `.env` exclusivo de `appuser` (`NOSUPERUSER NOBYPASSRLS`). Ver `skills/docker-docs/SKILL.md`.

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

# Actualizar a una imagen específica
IMAGE_TAG=abc1234 docker compose up -d --no-deps api web

# Rollback al tag anterior
IMAGE_TAG=$(cat .prev-tag) docker compose up -d --no-deps api web

# Ver uso de recursos
docker stats

# Limpiar imágenes antiguas — liberar espacio en disco
docker image prune -f
docker system prune -f --volumes  # ⚠️ Borra volúmenes no usados — cuidado

# Ejecutar comando dentro del contenedor
docker exec -it myapp-api sh

# Correr migraciones con el servicio dedicado `migrator` (hereda app-network y usa .env.migrations exclusivo)
IMAGE_TAG=latest docker compose run --rm -T migrator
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
# Auditar la imagen con Trivy — busca CVEs en dependencias del sistema
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
  aquasec/trivy image ghcr.io/tu-usuario/tu-repo/api:latest
```
