---
name: docker-docs
description: >
  Referencia completa de Docker y Docker Compose para desarrollo y producción del
  stack fullstack. Úsala cuando trabajes con: Dockerfiles multi-stage para NestJS
  y Next.js, docker-compose.yml para entorno local (PostgreSQL, Redis, MinIO),
  redes y volúmenes, variables de entorno en contenedores, health checks, o cuando
  debas dockerizar un servicio nuevo. También activa para: CI/CD con Docker, build
  cache optimization, configuración de registries, o problemas de networking entre
  contenedores.
---

# Docker — Referencia Completa

## Documentación oficial (Context7)

Para la doc oficial y actualizada de Docker, consulta el MCP **Context7** (`resolve-library-id` → `query-docs`) antes de generar código con APIs que no domines al 100%. Si contradice esta skill en una regla del estándar, gana la skill; si es un detalle de API, gana Context7.

## Dockerfile multi-stage (NestJS + pnpm)

```dockerfile
# Stage 1: build (con devDependencies)
FROM node:24-alpine AS builder
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY . .
RUN pnpm run build
# Exporta un árbol autocontenido solo con dependencias de producción
RUN pnpm deploy --prod --legacy /prod

# Stage 2: producción (sin devDependencies, sin root)
FROM node:24-alpine AS production
WORKDIR /app
ENV NODE_ENV=production
USER node
COPY --from=builder --chown=node:node /prod/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/v1/health || exit 1
CMD ["node", "dist/main.js"]
```

## docker-compose.yml estándar (entorno local)

> Las contraseñas vienen de `.env` local (nunca hardcodeadas en producción) y los puertos solo escuchan en `127.0.0.1`. Para entornos multi-tenant con RLS, usa una cuenta de app distinta de `POSTGRES_USER` (`NOSUPERUSER NOBYPASSRLS`, ver `skills/fullstack/references/cicd-deployment.md`).

```yaml
services:
  postgres:
    image: postgres:16-alpine
    environment:
      POSTGRES_USER: ${POSTGRES_USER:-postgres_admin}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?definir POSTGRES_PASSWORD en .env}
      POSTGRES_DB: ${POSTGRES_DB:-app_dev}
    ports: ["127.0.0.1:5432:5432"]
    volumes: [postgres_data:/var/lib/postgresql/data]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U $$POSTGRES_USER -d $$POSTGRES_DB"]
      interval: 10s
      retries: 5

  redis:
    image: redis:7-alpine
    ports: ["127.0.0.1:6379:6379"]
    command: redis-server --appendonly yes --requirepass ${REDIS_PASSWORD:?definir REDIS_PASSWORD en .env}
    healthcheck:
      test: ["CMD", "redis-cli", "-a", "${REDIS_PASSWORD}", "ping"]
      interval: 10s
      retries: 5

  minio:
    image: minio/minio
    command: server /data --console-address ":9001"
    environment:
      MINIO_ROOT_USER: ${MINIO_ROOT_USER:?definir MINIO_ROOT_USER en .env}
      MINIO_ROOT_PASSWORD: ${MINIO_ROOT_PASSWORD:?definir MINIO_ROOT_PASSWORD en .env}
    ports: ["127.0.0.1:9000:9000", "127.0.0.1:9001:9001"]
    volumes: [minio_data:/data]

volumes:
  postgres_data:
  minio_data:
```

## Reglas no negociables

- **Multi-stage builds** siempre para producción — nunca imagen con devDependencies
- **`.dockerignore`** obligatorio: `node_modules`, `.next`, `dist`, `.env*`
- **Health checks** para servicios con dependencias (postgres, redis)
- **`depends_on` con `condition: service_healthy`** para garantizar orden de inicio
- **Variables de entorno** via `env_file` o secrets — nunca hardcodeadas en Compose
