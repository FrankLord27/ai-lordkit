# NestJS — Prisma 7 ORM

Integración de Prisma 7 con NestJS. Esta versión usa **driver adapters** obligatorios.

---

## Instalación (Prisma 7)

```bash
# Prisma 7 requiere driver adapters (fijar @7 para evitar que `prisma` instale v8 RC)
pnpm add @prisma/client@7 @prisma/adapter-pg@7 pg
pnpm add -D prisma@7

npx prisma init
```

---

## schema.prisma (Prisma 7)

```prisma
// prisma/schema.prisma

generator client {
  provider   = "prisma-client"      // ← Nuevo nombre en v7
  output     = "../src/generated/prisma"
  engineType = "client"             // ← Requerido para driver adapters
}

datasource db {
  provider = "postgresql"
  // Prisma 7: la URL de conexión vive en prisma.config.ts, NO en schema.prisma
}

model User {
  id           String    @id @default(uuid())
  tenantId     String
  email        String
  passwordHash String
  name         String
  role         Role      @default(MEMBER)
  createdAt    DateTime  @default(now())
  updatedAt    DateTime  @updatedAt
  deletedAt    DateTime?
  posts        Post[]

  @@unique([tenantId, email])
  @@index([tenantId])
  @@map("users")
}

model Post {
  id        String   @id @default(uuid())
  title     String
  content   String?
  published Boolean  @default(false)
  authorId  String
  author    User     @relation(fields: [authorId], references: [id])
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@map("posts")
}

enum Role {
  MEMBER
  ADMIN
  SUPER_ADMIN
}
```

---

## PrismaService (Prisma 7 con driver adapter)

```typescript
// src/prisma/prisma.service.ts
import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import { Prisma, PrismaClient } from "../generated/prisma/client.js"; // ← Ruta generada
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly pool: pg.Pool;
  public readonly client: PrismaClient;

  constructor() {
    this.pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
    });

    const adapter = new PrismaPg(this.pool);
    this.client = new PrismaClient({ adapter });
  }

  async onModuleInit() {
    try {
      await this.client.$connect();
      this.logger.log("Database connected");
    } catch (error) {
      this.logger.error("Database connection failed", error);
      throw error;
    }
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
    await this.pool.end();
    this.logger.log("Database disconnected");
  }

  /**
   * Ejecuta operaciones fijando `app.current_tenant_id` para RLS en PostgreSQL.
   * Falla cerrado (401) si falta `tenantId`. Obligatorio cuando la app conecta con rol no-superusuario.
   */
  async withTenant<T>(
    tenantId: string | undefined,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!tenantId?.trim()) {
      throw new UnauthorizedException("Contexto de tenant obligatorio");
    }

    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      return fn(tx);
    });
  }
}
```

## PrismaModule (global)

```typescript
// src/prisma/prisma.module.ts
import { Global, Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";

@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
```

```typescript
// app.module.ts
@Module({
  imports: [PrismaModule, ...],
})
export class AppModule {}
```

## Uso en servicios

> **Crear y editar usuarios:** sigue el patrón canónico único de `skills/nestjs-security-hardening/SKILL.md` (sección 9) y `tests/ejemplos/api/` (Zod 4 `.strict()`, asignación explícita campo a campo, `withTenant` y `USER_PUBLIC_SELECT` sin `passwordHash`). Nunca pases `data: dto` directo a Prisma ni devuelvas el hash de contraseña.

```typescript
const USER_PUBLIC_SELECT = {
  id: true,
  tenantId: true,
  email: true,
  name: true,
  role: true,
  createdAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  // Create — asignación explícita y contexto RLS con withTenant (ver patrón canónico en nestjs-security-hardening §9)
  async create(tenantId: string, dto: CreateUserDto, passwordHash: string) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.user.create({
        data: {
          tenantId,
          email: dto.email,
          name: dto.name,
          passwordHash,
          role: "MEMBER",
        },
        select: USER_PUBLIC_SELECT,
      }),
    );
  }

  // FindAll con paginación y contexto RLS
  async findAll(tenantId: string, page = 1, limit = 10) {
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;
    return this.prisma.withTenant(tenantId, async (tx) => {
      const [data, total] = await Promise.all([
        tx.user.findMany({
          where: { tenantId, deletedAt: null },
          select: USER_PUBLIC_SELECT,
          skip,
          take: safeLimit,
        }),
        tx.user.count({ where: { tenantId, deletedAt: null } }),
      ]);
      return { data, total, page, limit: safeLimit };
    });
  }

  // FindOne con withTenant y sin exponer passwordHash
  async findOne(tenantId: string, id: string) {
    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({
        where: { id, tenantId, deletedAt: null },
        select: USER_PUBLIC_SELECT,
      }),
    );
    if (!user) throw new NotFoundException(`User ${id} not found`);
    return user;
  }

  // Update — asignación explícita y filtro atómico dentro de withTenant
  async update(tenantId: string, id: string, dto: UpdateUserDto) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const res = await tx.user.updateMany({
        where: { id, tenantId, deletedAt: null },
        data: { ...(dto.name !== undefined ? { name: dto.name } : {}) },
      });
      if (res.count === 0) throw new NotFoundException(`User ${id} not found`);
      const user = await tx.user.findFirst({
        where: { id, tenantId, deletedAt: null },
        select: USER_PUBLIC_SELECT,
      });
      if (!user) throw new NotFoundException(`User ${id} not found`);
      return user;
    });
  }

  // Delete (soft delete con withTenant)
  async remove(tenantId: string, id: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const res = await tx.user.updateMany({
        where: { id, tenantId, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (res.count === 0) throw new NotFoundException(`User ${id} not found`);
    });
  }
}
```

## Queries con relaciones (siempre dentro de `withTenant`)

```typescript
// Select con relaciones (sin exponer passwordHash)
const userWithPosts = await this.prisma.withTenant(tenantId, (tx) =>
  tx.user.findFirst({
    where: { id, tenantId, deletedAt: null },
    select: { ...USER_PUBLIC_SELECT, posts: true },
  }),
);

// Filtros acotados al tenant
const activeAdmins = await this.prisma.withTenant(tenantId, (tx) =>
  tx.user.findMany({
    where: {
      tenantId,
      role: "ADMIN",
      deletedAt: null,
      createdAt: { gte: new Date("2024-01-01") },
    },
    select: USER_PUBLIC_SELECT,
    orderBy: { createdAt: "desc" },
  }),
);

// Búsqueda por texto acotada al tenant
const users = await this.prisma.withTenant(tenantId, (tx) =>
  tx.user.findMany({
    where: {
      tenantId,
      deletedAt: null,
      OR: [
        { name: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
      ],
    },
    select: USER_PUBLIC_SELECT,
  }),
);
```

## Transacciones (con `withTenant`)

```typescript
// Transacción interactiva con RLS activo (rollback automático si falla cualquier paso)
await this.prisma.withTenant(tenantId, async (tx) => {
  const post = await tx.post.create({
    data: { title, authorId: userId, tenantId },
  });
  await tx.user.updateMany({
    where: { id: userId, tenantId },
    data: { updatedAt: new Date() },
  });
  return post;
});
```

## Soft Delete con `$extends` (Prisma 7)

En Prisma 7 `$use()` fue eliminado; implementa borrado lógico mediante `$extends` (o un método explícito dentro de `withTenant()` que fije `deletedAt: new Date()` y filtre `deletedAt: null` en cada lectura) importando siempre `Prisma` desde el cliente generado (`../generated/prisma/client.js`). Ver `skills/prisma7-docs/soft-delete.md` y la documentación oficial de [Prisma Client Extensions](https://www.prisma.io/docs/orm/prisma-client/client-extensions).

---

## Paginación cursor-based (con `withTenant`)

```typescript
async findAllCursor(tenantId: string, cursor?: string, limit = 10) {
  const safeLimit = Math.min(limit, 100);
  return this.prisma.withTenant(tenantId, (tx) =>
    tx.post.findMany({
      where: { tenantId },
      take: safeLimit,
      skip: cursor ? 1 : 0,
      cursor: cursor ? { id: cursor } : undefined,
      orderBy: { createdAt: "desc" },
    }),
  );
}
```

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
