# Prisma 7 — Seeding

Crear datos iniciales y fixtures para desarrollo, staging, y tests.

---

## Estructura de seeds

```
apps/api/
├── prisma/
│   ├── schema.prisma
│   ├── seed.ts              ← Archivo principal
│   └── seeds/
│       ├── index.ts
│       ├── users.seed.ts
│       ├── categories.seed.ts
│       ├── products.seed.ts
│       └── fixtures/
│           ├── dev.fixture.ts    ← Datos desarrollo
│           ├── staging.fixture.ts
│           └── demo.fixture.ts   ← Datos para demos
```

---

## Configuración (`prisma.config.ts` en Prisma 7)

> En Prisma 7, la clave `prisma.seed` en `package.json` fue retirada; declárala en `prisma.config.ts`.

```typescript
// prisma.config.ts
import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
```

---

## Reglas para scripts de seed en Prisma 7

- **Inicialización de cliente:** instancia `PrismaClient` desde `../src/generated/prisma/client` pasando `@prisma/adapter-pg` + `pg.Pool` (`DATABASE_URL` de la cuenta autorizada, cerrando `prisma.$disconnect()` y `pool.end()` en `finally`).
- **Idempotencia y separación por entorno:** usa `upsert` sobre claves compuestas multi-tenant (`@@unique([tenantId, email])`) para datos base (roles, categorías, admin), controla fixtures con `SEED_ENV` (`dev`/`staging`/`demo`/`prod`) y nunca siembres contraseñas fijas ni datos fake en producción.
- **Seguridad y precisión financiera:** hashea contraseñas de desarrollo/admin con `argon2id` (`nestjs-security-hardening/examples/api/src/common/password.ts`, leyendo el secreto desde `process.env.ADMIN_PASSWORD` fuera de `dev`), incluye `tenantId` en toda entidad de negocio y guarda importes monetarios como `Prisma.Decimal` / string exacto (nunca `parseFloat`/`number`).
- **Documentación oficial:** [Prisma Seeding](https://www.prisma.io/docs/orm/prisma-migrate/workflows/seeding).

---

## Reset y re-seed

```bash
# Reset completo: drop + migrate + seed
npx prisma migrate reset

# Solo seed (sin drop)
npx prisma db seed

# Seed con ambiente específico
SEED_ENV=staging npx prisma db seed

# Seed de demo para presentaciones
SEED_ENV=demo npx prisma db seed
```

---

## Script de desarrollo

```bash
#!/bin/bash
# scripts/reset-dev-db.sh

echo "🗑️  Dropping database..."
npx prisma migrate reset --force --skip-seed

echo "🔄 Running migrations..."
npx prisma migrate deploy

echo "🌱 Seeding..."
SEED_ENV=dev npx prisma db seed

echo "✅ Done!"
```

---

## CI/CD: Seed en staging

```yaml
# .github/workflows/deploy-staging.yml
- name: Run migrations
  run: npx prisma migrate deploy
  env:
    DATABASE_URL: ${{ secrets.STAGING_DATABASE_URL }}

- name: Seed staging data
  run: npx prisma db seed
  env:
    DATABASE_URL: ${{ secrets.STAGING_DATABASE_URL }}
    SEED_ENV: staging
```

---

## Checklist

- [ ] Separar seeds base (roles, categorías) de fixtures (usuarios fake)
- [ ] Usar `upsert` para datos que siempre deben existir
- [ ] Variable `SEED_ENV` para diferentes ambientes
- [ ] Usuario de prueba con credenciales conocidas en dev
- [ ] Faker para datos realistas
- [ ] Script de reset rápido para desarrollo
- [ ] No incluir datos sensibles en seeds de staging/demo
