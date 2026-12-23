# NestJS — Prisma 7 ORM

Integración de Prisma 7 con NestJS. Esta versión usa **driver adapters** obligatorios (`@prisma/adapter-pg`) y `prisma.config.ts` (sin `url` en `schema.prisma` ni middleware `$use`).

---

## Instalación (Prisma 7)

```bash
# Prisma 7 requiere driver adapters (fijar @7 para evitar instalar v8 RC)
pnpm add @prisma/client@7 @prisma/adapter-pg@7 pg
pnpm add -D prisma@7
```

---

## Schema canónico multi-tenant (verificado en CI)

```prisma
// sync:tests/ejemplos/api/prisma/schema.prisma
generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}

model Tenant {
  id        String   @id @default(uuid())
  name      String
  createdAt DateTime @default(now())
  users     User[]
}

model User {
  id           String   @id @default(uuid())
  tenantId     String
  email        String
  name         String
  passwordHash String
  role         String   @default("MEMBER")
  status       String   @default("ACTIVE")
  isActive     Boolean  @default(true)
  permissions  String[] @default([])
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Cascade)

  @@unique([tenantId, email])
  @@index([tenantId])
}
```

---

## `prisma.config.ts` (obligatorio en Prisma 7)

```typescript
// sync:tests/ejemplos/api/prisma.config.ts
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL ?? '',
  },
});
```

---

## `PrismaService` con driver adapter y `withTenant()` fail-closed (verificado en CI)

```typescript
// sync:tests/ejemplos/api/src/prisma/prisma.service.ts
import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { Prisma, PrismaClient } from '../generated/prisma/client';

export type TenantTransactionClient = Prisma.TransactionClient;

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;
  public readonly client: PrismaClient;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL es obligatoria');
    }
    this.pool = new Pool({ connectionString });
    const adapter = new PrismaPg(this.pool);
    this.client = new PrismaClient({ adapter });
  }

  async onModuleInit(): Promise<void> {
    await this.client.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
    await this.pool.end();
  }

  /**
   * Ejecuta una transacción fijando el tenant actual para RLS.
   * Falla cerrado (401) si falta el tenantId.
   */
  async withTenant<T>(
    tenantId: string | undefined,
    fn: (tx: TenantTransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!tenantId || tenantId.trim().length === 0) {
      throw new UnauthorizedException('Contexto de tenant obligatorio');
    }

    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      return fn(tx);
    });
  }
}
```

Registra `PrismaService` en un `PrismaModule` marcado con `@Global()` para inyectarlo en cualquier servicio ([NestJS + Prisma Guide](https://www.prisma.io/docs/guides/nestjs)).

---

## Reglas para servicios, relaciones, transacciones, paginación y soft delete

- **CRUD canónico de usuarios (probado en CI):** usa `tests/ejemplos/api/src/users/users.service.ts` y `users.controller.ts` (sincronizados en `skills/nestjs-security-hardening/SKILL.md` §9): Zod 4 `.strict()`, asignación explícita campo a campo, `withTenant()`, `USER_PUBLIC_SELECT` sin `passwordHash` y `updateMany`/`deleteMany` con `where: { id, tenantId }`.
- **Relaciones y filtros multi-tenant:** toda tabla de negocio debe declarar su propia columna `tenantId` (con `@@index([tenantId])` y política RLS en `rls.sql`), ejecutando lecturas y escrituras dentro de `withTenant(tenantId, tx => ...)` con `select` explícito para no filtrar `passwordHash` ni columnas internas.
- **Transacciones interactivas:** agrupa mutaciones multi-tabla dentro de la misma callback `withTenant(tenantId, async (tx) => ...)` para garantizar atomicidad y aislamiento RLS ([Prisma Transactions](https://www.prisma.io/docs/orm/prisma-client/queries/transactions)).
- **Paginación cursor-based:** acota siempre `take` (máximo 100), filtra por `tenantId` dentro de `withTenant()` y ordena por una clave estable (`createdAt`/`id`); referencia en [Prisma Cursor Pagination](https://www.prisma.io/docs/orm/prisma-client/queries/pagination#cursor-based-pagination).
- **Soft Delete en Prisma 7:** `$use()` fue eliminado; implementa borrado lógico mediante `$extends` (importando `Prisma` desde `../generated/prisma/client.js`) o con `deletedAt` explícito dentro de `withTenant()`. Ver `skills/prisma7-docs/soft-delete.md` y [Prisma Client Extensions](https://www.prisma.io/docs/orm/prisma-client/client-extensions).

---

## Comandos Prisma 7

```bash
npx prisma generate          # Regenerar cliente (en output path)
npx prisma db push           # Push schema a DB (dev sin migrations)
npx prisma migrate dev       # Crear y aplicar migración
npx prisma migrate deploy    # Aplicar migraciones (producción)
npx prisma studio            # UI web para la base de datos
npx prisma db seed           # Ejecutar seed
```
