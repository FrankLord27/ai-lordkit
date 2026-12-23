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

## Implementación canónica probada: columna `tenantId` + RLS fail-closed

> **Fuente única de verdad probada en CI:** el esquema, los permisos por tabla (`NOSUPERUSER NOBYPASSRLS`, sin acceso a `"Tenant"`), las políticas RLS, `PrismaService.withTenant()` y las pruebas E2E viven y se ejecutan contra PostgreSQL 16 en `tests/ejemplos/api/`.

### 1. Schema Prisma (sincronizado con `tests/ejemplos/api/prisma/schema.prisma`)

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

**Regla:** toda tabla de negocio debe declarar `tenantId` (con `@@index([tenantId])` y restricciones `@@unique([tenantId, ...])`). Nunca concedas `GRANT ... ON ALL TABLES` ni permisos de escritura/borrado sobre `"Tenant"` al rol de aplicación (`appuser`).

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

### 5. Servicio con `withTenant()` y asignación explícita

Usa siempre `this.prisma.withTenant(tenantId, (tx) => ...)` en cada operación (ver implementación probada en `tests/ejemplos/api/src/users/users.service.ts` y `skills/nestjs-security-hardening/SKILL.md` §9). Nunca llames a `prisma.<modelo>` fuera de `withTenant()` ni hagas `update`/`delete` solo por `id` sin `tenantId`.

---

## Row-Level Security (RLS) en PostgreSQL

RLS es la segunda capa obligatoria en base de datos: incluso si el código olvida filtrar, PostgreSQL bloquea lecturas y escrituras sin contexto. Documentación oficial: [PostgreSQL Row Security Policies](https://www.postgresql.org/docs/16/ddl-rowsecurity.html).

### Rol sin superusuario, permisos explícitos por tabla y política fail-closed

> **Crítico:** el usuario de la app (`appuser`) **jamás puede ser superusuario ni tener `BYPASSRLS`** y **nunca** recibe `GRANT ALL TABLES` ni permisos sobre `"Tenant"` (cuyo borrado en cascada eliminaría usuarios). Cada tabla de negocio recibe su `GRANT` explícito y su política RLS con `NULLIF(current_setting('app.current_tenant_id', true), '')` matching el tipo exacto de `"tenantId"` (`TEXT` en Prisma `String`).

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

### Setear el tenant dentro de cada transacción (`withTenant`, fail-closed)

> ⚠️ Nunca llames `set_config(..., true)` en `onModuleInit()` ni fuera de una transacción: `is_local = true` caduca al acabar la sentencia y el pool puede asignar otra conexión.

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

### Alternativa complementaria: Client Extension `$extends` (Prisma 7)

Si además usas una Client Extension en Prisma 7 (`$use()` fue eliminado), debe ser **fail-closed** (lanzar `UnauthorizedException` si falta `tenantId` en modelos multi-tenant), cubrir todas las operaciones de lectura/escritura (`upsert` y `createManyAndReturn` incluidos) y respaldarse siempre con `withTenant()` + RLS. Documentación oficial: [Prisma Client Extensions](https://www.prisma.io/docs/orm/prisma-client/client-extensions).

---

## Testing de aislamiento

La suite real ejecutable contra PostgreSQL 16 (con `ADMIN_DATABASE_URL` para sembrar tenants y `DATABASE_URL` con `appuser` sin superusuario) vive y se ejecuta en CI en `tests/ejemplos/api/src/users.e2e.test.ts`. Comprueba:
1. `rolsuper = false` y `rolbypassrls = false` para `current_user`.
2. `permission denied` en `SELECT`, `UPDATE` y `DELETE` de `appuser` sobre `"Tenant"`.
3. Aislamiento cross-tenant en `GET` y `PATCH` entre Tenant A y Tenant B.
4. Fail-closed sin contexto de tenant en app (`401`) y en PostgreSQL RLS (`0` filas).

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
