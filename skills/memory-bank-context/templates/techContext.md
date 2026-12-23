# Tech Context

> **Cómo usar esta plantilla:** declarar el stack VIGENTE. Actualizar cuando
> agregás/quitás dependencias o subís versiones mayores. Debe matchear
> `package.json`.

---

## Stack canónico

| Capa             | Tecnología                         | Versión mínima | Notas                               |
| ---------------- | ---------------------------------- | -------------- | ----------------------------------- |
| Lenguaje         | TypeScript                         | 5.4+           | strict: true                        |
| Runtime          | Node.js                            | 24 LTS         | usar `engines` en package.json      |
| Package manager  | pnpm                               | 10+            | workspaces                          |
| Monorepo         | Turborepo                          | 2+             | cache local + remoto (`tasks`)      |
| Backend          | NestJS                             | 11+            | App Module + decorators             |
| ORM              | Prisma                             | 7+             | driver adapter + `prisma.config.ts` |
| BD               | PostgreSQL                         | 16+            | Triggers, JSONB, RLS sin superuser  |
| Cache / Colas    | Redis (ioredis)                    | 7+             | persistencia AOF (Multi-Part)       |
| Job queue        | BullMQ                             | 5+             | workers separados de la API         |
| Frontend         | Next.js                            | 16+            | App Router, RSC                     |
| UI Library       | React                              | 19+            | concurrent rendering                |
| Estado servidor  | TanStack Query                     | 5+             | offlineFirst networkMode            |
| Estado cliente   | Zustand                            | 5+             | estado cliente (sin tokens auth)    |
| Formularios      | React Hook Form + Zod              | 7+ / 4+        | validación cruzada                  |
| Validación API   | Zod + nestjs-zod                   | 4+ / 5+        | `ZodValidationPipe` + `.strict()`   |
| Estilos          | Tailwind CSS                       | 4+             | `@import "tailwindcss"` + `@theme`  |
| Dinero           | decimal.js                         | 10+            | ROUND_HALF_EVEN global              |
| Object storage   | MinIO                              | latest         | compatible S3                       |
| Auth             | Sesión en servidor (Redis)         | —              | Cookie HttpOnly/Secure/SameSite; JWT solo si hay app móvil o varios servicios |
| Tests            | Vitest                             | 1+             | jsdom para front                    |
| Property tests   | fast-check                         | 3+             | para precisión financiera           |
| Mutation testing | Stryker                            | —              | opcional, en CI nocturno            |
| Lint             | ESLint + Prettier                  | —              | + dependency-cruiser                |
| CI               | [GitHub Actions / GitLab CI / ...] | —              |                                     |

## Dependencias críticas (versiones fijas)

```json
{
  "decimal.js": "10.4.3",
  "prisma": "7.10.1",
  "@prisma/client": "7.10.1",
  "@prisma/adapter-pg": "7.10.1",
  "@nestjs/core": "11.2.12",
  "next": "16.1.0",
  "@tanstack/react-query": "5.x",
  "zustand": "5.x",
  "bullmq": "5.x",
  "ioredis": "5.x",
  "zod": "4.6.7",
  "nestjs-zod": "5.6.0",
  "argon2": "0.45.3",
  "fast-check": "3.x"
}
```

## Servicios externos

| Servicio   | Uso                      | Endpoint / Notas                        |
| ---------- | ------------------------ | --------------------------------------- |
| DGII e-CF  | Facturación electrónica  | TesteCF (sandbox), CerteCF (producción) |
| [Pasarela] | Pagos con tarjeta        | [URL / SDK]                             |
| MinIO      | XMLs, PDFs, comprobantes | self-hosted o S3 compatible             |
| SMTP       | Notificaciones           | [SES / Resend / ...]                    |

## Variables de entorno requeridas

```bash
# Database
DATABASE_URL=postgresql://user:pass@host:5432/dbname
SHADOW_DATABASE_URL=postgresql://user:pass@host:5432/shadow

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=...

# Origen web (CORS + CSRF por Origin)
WEB_ORIGIN=http://localhost:3000

# JWT (solo si hay app móvil o varios servicios que validan por su cuenta)
# JWT_ACCESS_SECRET=...
# JWT_EXPIRES_IN=15m
# REFRESH_TOKEN_EXPIRES_IN=7d

# MinIO
MINIO_ENDPOINT=...
MINIO_ACCESS_KEY=...
MINIO_SECRET_KEY=...
MINIO_BUCKET=...

# DGII
DGII_ENV=test|cert|prod
DGII_RNC_EMISOR=...
DGII_CERT_PATH=...
DGII_CERT_PASSWORD=...

# Tenant
DEFAULT_TENANT_ID=...  # solo para dev
```

## Comandos críticos

```bash
# Desarrollo
pnpm install
pnpm dev                            # arranca todos los apps en watch
pnpm dev --filter=api               # solo backend
pnpm dev --filter=web               # solo frontend

# Database
pnpm prisma generate
pnpm prisma migrate dev --name [nombre]
pnpm prisma migrate deploy          # CI / producción
pnpm prisma studio

# Tests
pnpm test                           # vitest
pnpm test:watch
pnpm test:coverage
pnpm test:integration               # con DB de test

# Lint / Arquitectura
pnpm lint
pnpm dep:check                      # dependency-cruiser

# Build / Deploy
pnpm build
pnpm start
```

## Versiones de runtime requeridas

```json
{
  "engines": {
    "node": ">=24.0.0",
    "pnpm": ">=10.0.0"
  }
}
```

## Dependencias deprecated / a remover

- [ ] [Si hay alguna lib en proceso de salida, listarla]

## Dependencias candidatas (evaluando)

- [ ] [Cosas que estamos considerando agregar]

## Notas de upgrade

- **YYYY-MM-DD:** [Si subiste algo importante, dejar nota — ej. "Subido a Prisma 7, breaking changes en X migrados."]

---

_Última actualización: [YYYY-MM-DD]_
