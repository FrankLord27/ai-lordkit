# Arquitectura Multi-Tenant — Aislamiento de Datos

Este documento cubre estrategias de multi-tenancy para aplicaciones SaaS B2B.
**Es opcional** — solo implementar si el proyecto lo requiere.

---

## ¿Necesitas multi-tenancy?

| Tipo de proyecto             | Multi-tenant | Ejemplo                         |
| ---------------------------- | ------------ | ------------------------------- |
| SaaS B2B                     | ✅ Sí        | Helpdesk (múltiples empresas)   |
| Marketplace con proveedores  | ✅ Sí        | Renta de autos (proveedores)    |
| App B2C con usuarios         | ❌ No        | App de notas personal           |
| App interna de una empresa   | ❌ No        | Dashboard interno               |
| Proyecto con un solo cliente | ❌ No        | Sitio web corporativo           |

**Regla:** Si múltiples organizaciones/empresas usan la misma instancia y sus datos deben estar completamente aislados → multi-tenant.

---

## Estrategias de aislamiento

### 1. Columna tenantId (recomendado para empezar)

Todos los datos en las mismas tablas, filtrados por `tenantId`.

```
✅ Ventajas:
- Simple de implementar
- Un solo schema de DB
- Fácil de escalar horizontalmente
- Costo bajo (una sola DB)

❌ Desventajas:
- Riesgo de data leak si olvidas filtrar
- Queries más complejas
- Un tenant grande puede afectar a otros
```

### 2. Schema por tenant (PostgreSQL)

Cada tenant tiene su propio schema en la misma DB.

```
✅ Ventajas:
- Aislamiento más fuerte
- Fácil de hacer backup por tenant
- Mejor para compliance estricto

❌ Desventajas:
- Migrations más complejas (aplicar a N schemas)
- Conexiones separadas por schema
- Más costoso de operar
```

### 3. Base de datos por tenant

Cada tenant tiene su propia base de datos.

```
✅ Ventajas:
- Aislamiento total
- Fácil de migrar tenants a otros servidores
- Ideal para enterprise con requisitos de compliance

❌ Desventajas:
- Muy costoso
- Operacionalmente complejo
- Overkill para la mayoría de casos
```

**Recomendación:** Empezar con **columna tenantId** + middleware. Migrar a schema por tenant solo si un cliente enterprise lo requiere.

---

## Implementación: Columna tenantId

### 1. Schema Prisma

```prisma
// prisma/schema.prisma

model Tenant {
  id        String   @id @default(uuid())
  name      String
  slug      String   @unique  // Para subdominio: acme.tuapp.com
  plan      Plan     @default(FREE)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  // Relaciones
  users     User[]
  // ... todas las entidades del tenant
}

model User {
  id        String   @id @default(uuid())
  email     String
  tenantId  String
  tenant    Tenant   @relation(fields: [tenantId], references: [id])
  // ...

  @@unique([email, tenantId])  // Email único por tenant
  @@index([tenantId])
}

model Ticket {
  id          String   @id @default(uuid())
  title       String
  description String?
  status      TicketStatus @default(OPEN)
  tenantId    String
  tenant      Tenant   @relation(fields: [tenantId], references: [id])
  createdById String
  createdBy   User     @relation(fields: [createdById], references: [id])
  // ...

  @@index([tenantId])
  @@index([tenantId, status])
  @@index([tenantId, createdById])
}

// REGLA: Toda tabla que contenga datos de negocio DEBE tener tenantId
// Excepciones: tablas de sistema (audit_log, migrations, etc.)
```

### 2. Extraer y fijar `tenantId` después del Guard de Auth (Interceptor + CLS)

> ⚠️ **Error común (no usar `NestMiddleware` para leer `req.user`):** en el ciclo de vida de NestJS los middlewares corren **antes** que los Guards (`JwtAuthGuard`), por lo que `req.user` siempre es `undefined` en un middleware. Fija el contexto de tenant en un **Interceptor** (o dentro del propio `JwtAuthGuard`), después de verificar el JWT, y **falla cerrado** (`UnauthorizedException`) si falta.

```typescript
// common/interceptors/tenant-context.interceptor.ts
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ClsService } from "nestjs-cls";
import { Observable } from "rxjs";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";

@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(
    private readonly cls: ClsService,
    private readonly reflector: Reflector,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return next.handle();

    const req = ctx.switchToHttp().getRequest();
    const tenantId: string | undefined = req.user?.tenantId;

    // Fail-closed: nunca continuar una ruta protegida sin tenantId del JWT
    if (!tenantId) {
      throw new UnauthorizedException("Tenant no identificado");
    }

    req.tenantId = tenantId;
    this.cls.set("tenantId", tenantId);
    this.cls.set("userId", req.user?.userId ?? req.user?.sub);

    return next.handle();
  }
}
```

### 3. Registrar ClsModule y el Interceptor global

```typescript
// app.module.ts
import { Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { ClsModule } from "nestjs-cls";
import { TenantContextInterceptor } from "./common/interceptors/tenant-context.interceptor";

@Module({
  imports: [
    ClsModule.forRoot({
      global: true,
      middleware: { mount: true }, // Solo inicializa el contexto AsyncLocalStorage; los valores se setean en el Interceptor tras JwtAuthGuard
    }),
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: TenantContextInterceptor },
  ],
})
export class AppModule {}
```

### 4. Decorator @CurrentTenant

```typescript
// common/decorators/current-tenant.decorator.ts
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export const CurrentTenant = createParamDecorator(
  (data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest();
    return request.tenantId;
  },
);

// Uso en controller:
@Get()
findAll(@CurrentTenant() tenantId: string) {
  return this.ticketsService.findAll(tenantId);
}
```

### 5. Repository con tenantId obligatorio

```typescript
// modules/tickets/repositories/ticket.repository.ts
import { Injectable } from "@nestjs/common";
import { PrismaService } from "../../../prisma/prisma.service";

@Injectable()
export class TicketRepository {
  constructor(private readonly prisma: PrismaService) {}

  // TODAS las queries filtran por tenantId
  async findAll(tenantId: string, filters: FindTicketsDto) {
    return this.prisma.ticket.findMany({
      where: {
        tenantId, // ← SIEMPRE presente
        status: filters.status,
      },
      orderBy: { createdAt: "desc" },
    });
  }

  async findById(tenantId: string, id: string) {
    return this.prisma.ticket.findFirst({
      where: {
        id,
        tenantId, // ← Evita acceso cross-tenant
      },
    });
  }

  async create(tenantId: string, data: CreateTicketDto, userId: string) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.ticket.create({
        // Asignación explícita — nunca hacer spread de DTO crudo
        data: {
          title: data.title,
          description: data.description,
          tenantId, // ← SIEMPRE se inyecta desde el servidor
          createdById: userId,
        },
      }),
    );
  }

  async update(tenantId: string, id: string, data: UpdateTicketDto) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      // Filtro atómico por id + tenantId en la misma sentencia
      const res = await tx.ticket.updateMany({
        where: { id, tenantId },
        data: {
          ...(data.title !== undefined ? { title: data.title } : {}),
          ...(data.description !== undefined
            ? { description: data.description }
            : {}),
        },
      });
      if (res.count === 0) {
        throw new NotFoundException("Ticket no encontrado");
      }
      return tx.ticket.findFirst({ where: { id, tenantId } });
    });
  }

  async delete(tenantId: string, id: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const res = await tx.ticket.deleteMany({ where: { id, tenantId } });
      if (res.count === 0) {
        throw new NotFoundException("Ticket no encontrado");
      }
    });
  }
}
```

---

## Row-Level Security (RLS) en PostgreSQL

RLS es una capa adicional de seguridad a nivel de base de datos. Incluso si olvidas filtrar en el código, PostgreSQL bloquea el acceso.

### Habilitar RLS

```sql
-- Habilitar RLS en tablas con datos de tenant
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
ALTER TABLE assets ENABLE ROW LEVEL SECURITY;
-- ... todas las tablas multi-tenant

-- Forzar RLS incluso para el owner de la tabla
ALTER TABLE tickets FORCE ROW LEVEL SECURITY;
```

### Crear rol sin superusuario y políticas fail-closed

> **Crítico:** el usuario de PostgreSQL que usa la aplicación (`DATABASE_URL`) **jamás puede ser superusuario ni tener `BYPASSRLS`** (ambos saltan RLS incluso con `FORCE ROW LEVEL SECURITY`). Las migraciones usan una cuenta distinta (`MIGRATION_DATABASE_URL`). Ver demostración real ejecutable en `tests/ejemplos/api/`.

```sql
-- 1. Rol dedicado de la aplicación (sin superusuario y sin BYPASSRLS)
CREATE ROLE appuser LOGIN PASSWORD 'CAMBIAR_EN_PROD' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
GRANT USAGE ON SCHEMA public TO appuser;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO appuser;

-- 2. Política combinada fail-closed: NULLIF hace que sin setting o con '' devuelva 0 filas y bloquee escrituras
CREATE POLICY tenant_isolation ON tickets
  FOR ALL
  TO appuser
  USING (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
```

### Setear el tenant dentro de cada transacción (`withTenant`, fail-closed)

> ⚠️ Nunca llames `set_config(..., true)` en `onModuleInit()` ni fuera de una transacción: el tercer parámetro (`true` = `is_local`) se descarta al terminar la sentencia y el pool de conexiones puede asignar otra conexión a la siguiente query.

```typescript
// prisma/prisma.service.ts con Prisma 7 (@prisma/adapter-pg) y RLS fail-closed
import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  UnauthorizedException,
} from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { Pool } from "pg";
import { Prisma, PrismaClient } from "../generated/prisma/client";

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;
  public readonly client: PrismaClient;

  constructor() {
    this.pool = new Pool({ connectionString: process.env.DATABASE_URL });
    this.client = new PrismaClient({ adapter: new PrismaPg(this.pool) });
  }

  async onModuleInit() {
    await this.client.$connect();
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
    await this.pool.end();
  }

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

### Alternativa complementaria: Client Extension `$extends` fail-closed (Prisma 7)

> ⚠️ El middleware `$use()` fue **eliminado en Prisma 7**. Usa `Prisma.defineExtension` **siempre fail-closed** (deniega si falta `tenantId` en modelos multi-tenant) y combínalo con `withTenant()` + RLS en PostgreSQL.

```typescript
// prisma/tenant.extension.ts
import { UnauthorizedException } from "@nestjs/common";
import { Prisma } from "../generated/prisma/client";
import { ClsService } from "nestjs-cls";

// Modelos SIN tenantId (catálogos globales) — lista explícita y mínima
const GLOBAL_MODELS = new Set(["Tenant"]);

export const tenantExtension = (cls: ClsService) =>
  Prisma.defineExtension({
    name: "tenant-isolation",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          if (GLOBAL_MODELS.has(model)) return query(args);

          const tenantId = cls.get<string | undefined>("tenantId");
          // Fail-closed: nunca ejecutar una query de modelo multi-tenant sin contexto
          if (!tenantId) {
            throw new UnauthorizedException(
              `Contexto de tenant faltante al consultar ${model}.${operation}`,
            );
          }

          if (
            [
              "findMany",
              "findFirst",
              "findFirstOrThrow",
              "count",
              "aggregate",
              "groupBy",
              "updateMany",
              "deleteMany",
            ].includes(operation)
          ) {
            (args as Record<string, unknown>).where = {
              ...((args as Record<string, unknown>).where as object),
              tenantId,
            };
          }

          if (["findUnique", "findUniqueOrThrow", "update", "delete"].includes(operation)) {
            // Exigir where compuesto o usar findFirst/updateMany/deleteMany con tenantId
            const where = (args as Record<string, unknown>).where as Record<string, unknown> | undefined;
            if (!where || where.tenantId !== tenantId) {
              throw new UnauthorizedException(
                `Usa findFirst/updateMany/deleteMany con tenantId explícito en ${model}.${operation}`,
              );
            }
          }

          if (operation === "upsert") {
            // Bloquear upsert sin where compuesto del tenant y forzar tenantId en create (RLS protege como segunda capa)
            const a = args as { where?: Record<string, unknown>; create?: Record<string, unknown>; update?: Record<string, unknown> };
            if (!a.where || a.where.tenantId !== tenantId) {
              throw new UnauthorizedException(
                `upsert en ${model} exige where compuesto con tenantId del contexto`,
              );
            }
            if (a.create) a.create = { ...a.create, tenantId };
            if (a.update && "tenantId" in a.update) delete a.update.tenantId;
          }

          if (operation === "create") {
            // Sobrescribir SIEMPRE tenantId desde el contexto del servidor
            (args as Record<string, unknown>).data = {
              ...((args as Record<string, unknown>).data as object),
              tenantId,
            };
          }
          if (operation === "createMany" || operation === "createManyAndReturn") {
            const data = (args as Record<string, unknown>).data;
            (args as Record<string, unknown>).data = Array.isArray(data)
              ? data.map((d: object) => ({ ...d, tenantId }))
              : { ...(data as object), tenantId };
          }

          return query(args);
        },
      },
    },
  });
```

```typescript
// prisma/prisma.service.ts — aplicar la extensión al cliente base (Prisma 7 + driver adapter)
// El cliente extendido es un TIPO NUEVO: exponerlo desde el service y usarlo en repositories.
const extendedClient = basePrismaClient.$extends(tenantExtension(cls));
```

---

## Testing de aislamiento

```typescript
// test/tenant-isolation.integration.spec.ts
import { Test, TestingModule } from "@nestjs/testing";
import { Pool } from "pg";
import { PrismaService } from "../prisma/prisma.service";
import { TicketRepository } from "../modules/tickets/repositories/ticket.repository";

describe("Tenant Isolation", () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let ticketRepo: TicketRepository;
  let adminPool: Pool;
  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    // Inicializar módulo NestJS (conecta como appuser NOSUPERUSER NOBYPASSRLS)
    moduleRef = await Test.createTestingModule({
      providers: [PrismaService, TicketRepository],
    }).compile();
    await moduleRef.init();

    prisma = moduleRef.get(PrismaService);
    ticketRepo = moduleRef.get(TicketRepository);

    // Sembrar tenants con conexión de administración (appuser no tiene permisos sobre Tenant)
    adminPool = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const resA = await adminPool.query<{ id: string }>(
      `INSERT INTO "Tenant" ("id", "name", "slug") VALUES (gen_random_uuid(), 'Tenant A', 'tenant-a') RETURNING "id"`,
    );
    const resB = await adminPool.query<{ id: string }>(
      `INSERT INTO "Tenant" ("id", "name", "slug") VALUES (gen_random_uuid(), 'Tenant B', 'tenant-b') RETURNING "id"`,
    );
    tenantA = resA.rows[0].id;
    tenantB = resB.rows[0].id;

    // Crear datos aislados usando withTenant()
    await ticketRepo.create(tenantA, { title: "Ticket de A" }, "user-a");
    await ticketRepo.create(tenantB, { title: "Ticket de B" }, "user-b");
  });

  afterAll(async () => {
    await moduleRef?.close();
    if (adminPool) {
      await adminPool.query(`DELETE FROM "Tenant" WHERE "id" IN ($1, $2)`, [tenantA, tenantB]);
      await adminPool.end();
    }
  });

  it("tenant A no puede ver tickets de tenant B", async () => {
    const tickets = await ticketRepo.findAll(tenantA, {});

    expect(tickets).toHaveLength(1);
    expect(tickets[0].title).toBe("Ticket de A");
    expect(tickets.some((t) => t.tenantId === tenantB)).toBe(false);
  });

  it("tenant A no puede acceder a ticket de tenant B por ID", async () => {
    const ticketsB = await ticketRepo.findAll(tenantB, {});

    // Intentar acceder desde tenant A
    const result = await ticketRepo.findById(tenantA, ticketsB[0].id);

    expect(result).toBeNull();
  });

  it("crear ticket siempre usa el tenantId del request", async () => {
    const ticket = await ticketRepo.create(
      tenantA,
      { title: "Nuevo" },
      "user-a",
    );

    expect(ticket.tenantId).toBe(tenantA);
  });
});
```

---

## Subdominios por tenant (opcional)

Para apps donde cada tenant accede por su propio subdominio: `acme.tuapp.com`

### Next.js middleware para subdominio

> Next 16.2+: el archivo se llama `proxy.ts` (mismo código, `middleware.ts` quedó renombrado). En Next 15/16.0-16.1 sigue siendo `middleware.ts`.

```typescript
// apps/web/middleware.ts
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const host = request.headers.get("host") ?? "";
  const subdomain = host.split(".")[0];

  // Ignorar www y el dominio principal
  if (subdomain === "www" || subdomain === "tuapp") {
    return NextResponse.next();
  }

  // Pasar el subdomain al API
  const response = NextResponse.next();
  response.headers.set("x-tenant-slug", subdomain);

  return response;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico).*)"],
};
```

### Configuración de DNS

```
# Wildcard DNS para subdominios
*.tuapp.com  →  A  →  IP_DEL_SERVIDOR

# O con Cloudflare/Vercel, el wildcard es automático
```

---

## Checklist de implementación

### Fase 1: Básico

- [ ] Agregar `tenantId` a todas las tablas de negocio
- [ ] Crear `TenantMiddleware` para extraer tenant del JWT
- [ ] Crear decorator `@CurrentTenant()`
- [ ] Actualizar todos los repositories para filtrar por `tenantId`
- [ ] Agregar índices `@@index([tenantId])` en schema Prisma

### Fase 2: Seguridad

- [ ] Tests de aislamiento entre tenants
- [ ] Habilitar RLS en PostgreSQL (opcional pero recomendado)
- [ ] Auditar todas las queries para verificar filtro de tenant

### Fase 3: Features avanzados

- [ ] Subdominios por tenant (si aplica)
- [ ] Planes y límites por tenant
- [ ] Admin de tenants (crear, suspender, migrar)
- [ ] Métricas por tenant
