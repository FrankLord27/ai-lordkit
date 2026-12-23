# 02 — Multi-Tenancy + Soft Delete

> ⚠️ **Prisma 7:** los ejemplos con `new PrismaClient()` / `extends PrismaClient` asumen el setup v7 con **driver adapter** (`@prisma/adapter-pg`) y `prisma.config.ts` — sin adapter NO compilan. Setup completo en `prisma7-docs`.

## Principio inquebrantable

**`tenantId` se obtiene del JWT en el backend, NUNCA del request body o query params.**

Si el cliente lo manda, lo ignorás. Si confiás en lo que manda el cliente, un atacante puede leer datos de otro tenant cambiando un UUID.

---

## Pattern obligatorio: Prisma Client Extension

En lugar de poner `tenantId` a mano en cada query (que se va a olvidar tarde o temprano), inyectarlo automáticamente:

```typescript
// shared/infrastructure/prisma/tenant.extension.ts
import { Prisma } from "@prisma/client";
import { AsyncLocalStorage } from "node:async_hooks";

export const tenantContext = new AsyncLocalStorage<{ tenantId: string }>();

const TENANT_MODELS = [
  "JournalEntry",
  "JournalLine",
  "Account",
  "Invoice",
  "Payment",
  "PosSession",
  "Product",
  "Customer",
  "Supplier",
  "CashShift",
  "AuditLog",
  // todos los modelos multi-tenant
] as const;

export const tenantExtension = Prisma.defineExtension({
  name: "tenant-isolation",
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (!model || !TENANT_MODELS.includes(model as any)) {
          return query(args);
        }

        const ctx = tenantContext.getStore();
        if (!ctx?.tenantId) {
          throw new Error(`Tenant context missing for ${model}.${operation}`);
        }

        // READ: inyectar where.tenantId + where.deletedAt
        if (
          [
            "findUnique",
            "findFirst",
            "findMany",
            "count",
            "aggregate",
          ].includes(operation)
        ) {
          args.where = {
            ...(args.where ?? {}),
            tenantId: ctx.tenantId,
            deletedAt: null,
          };
        }

        // WRITE create: inyectar data.tenantId
        if (["create", "createMany"].includes(operation)) {
          if (operation === "create") {
            args.data = { ...args.data, tenantId: ctx.tenantId };
          } else {
            args.data = args.data.map((d: any) => ({
              ...d,
              tenantId: ctx.tenantId,
            }));
          }
        }

        // UPDATE / DELETE: garantizar tenantId en where
        if (
          ["update", "updateMany", "delete", "deleteMany"].includes(operation)
        ) {
          args.where = {
            ...(args.where ?? {}),
            tenantId: ctx.tenantId,
          };
        }

        return query(args);
      },
    },
  },
});
```

## Activación en NestJS

```typescript
// shared/infrastructure/prisma/prisma.service.ts
import { Injectable, OnModuleInit } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { tenantExtension } from "./tenant.extension";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit {
  async onModuleInit() {
    await this.$connect();
  }
}

// Exportar cliente extendido
export const ExtendedPrismaProvider = {
  provide: "PRISMA",
  useFactory: (prisma: PrismaService) => prisma.$extends(tenantExtension),
  inject: [PrismaService],
};
```

## Interceptor que activa el contexto (después de JwtAuthGuard)

> ⚠️ En NestJS los `NestMiddleware` se ejecutan **antes** que `JwtAuthGuard`, donde `req.user` todavía es `undefined`. Activa el `AsyncLocalStorage` desde un `APP_INTERCEPTOR` (que corre después de los Guards) y falla cerrado si una ruta protegida no tiene `tenantId`.

```typescript
// shared/presentation/interceptors/tenant-context.interceptor.ts
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Observable } from "rxjs";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { tenantContext } from "../../infrastructure/prisma/tenant.extension";

@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return next.handle();

    const req = ctx.switchToHttp().getRequest();
    const tenantId: string | undefined = req.user?.tenantId;
    if (!tenantId) {
      throw new UnauthorizedException("Tenant context missing");
    }

    return new Observable((subscriber) => {
      tenantContext.run({ tenantId }, () => {
        next.handle().subscribe(subscriber);
      });
    });
  }
}
```

---

## Soft Delete: regla unificada

Cada modelo multi-tenant tiene `deletedAt: DateTime?`. La extension ya filtra `deletedAt: null` en lecturas.

```prisma
model Product {
  id        String    @id @default(uuid())
  tenantId  String
  sku       String
  // ...
  deletedAt DateTime?

  @@unique([tenantId, sku])  // ojo: el unique debe incluir tenantId
  @@index([tenantId, deletedAt])
}
```

### Borrar = marcar deletedAt

```typescript
// en lugar de prisma.product.delete(...)
await prisma.product.update({
  where: { id: productId },
  data: { deletedAt: new Date() },
});
```

### Restaurar = poner deletedAt en null

Solo accesible para roles `ADMIN` y **siempre filtrado por `tenantId`** (nunca por `id` solo, para evitar restauración cross-tenant):

```typescript
async restore(tenantId: string, id: string) {
  return this.prisma.withTenant(tenantId, async (tx) => {
    const res = await tx.product.updateMany({
      where: { id, tenantId },
      data: { deletedAt: null },
    });
    if (res.count === 0) throw new NotFoundException("Producto no encontrado");
    return tx.product.findFirst({ where: { id, tenantId } });
  });
}
```

---

## Restricciones `@unique` con tenant

Mal:

```prisma
sku String @unique  // ❌ no permite dos tenants con mismo SKU
```

Bien:

```prisma
@@unique([tenantId, sku])  // ✅ aislamiento real
```

Aplicalo a: SKU, número de factura, código de cuenta contable, RNC de cliente, email de usuario por tenant, etc.

---

## RLS (Row-Level Security) en PostgreSQL — obligatorio en sistemas críticos

Segunda barrera en base de datos con cuenta **sin superusuario** (`NOSUPERUSER NOBYPASSRLS`), permisos explícitos **por tabla** (nunca `GRANT ... ON ALL TABLES` ni permisos sobre `"Tenant"`) y política fail-closed (`NULLIF` rechaza contexto vacío). Referencia única sincronizada con `tests/ejemplos/api/prisma/rls.sql` (ver también [PostgreSQL RLS](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)):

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

Para cada tabla adicional de negocio (p. ej. `"Product"`, `"JournalEntry"`), repite el mismo bloque `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "<Tabla>" TO appuser`, `ENABLE`/`FORCE ROW LEVEL SECURITY` y `CREATE POLICY`. Dentro de cada transacción Prisma usa `PrismaService.withTenant()` (`tests/ejemplos/api/src/prisma/prisma.service.ts`), que ejecuta `SELECT set_config('app.current_tenant_id', ${tenantId}, true)` y falla cerrado (`401`) si falta `tenantId`.

---

## Tests que protegen el aislamiento

```typescript
describe("Multi-tenant isolation", () => {
  it("does not leak data from tenant A to tenant B", async () => {
    const productA = await createProductForTenant("tenant-a");

    await tenantContext.run({ tenantId: "tenant-b" }, async () => {
      const result = await prisma.product.findUnique({
        where: { id: productA.id },
      });
      expect(result).toBeNull();
    });
  });

  it("throws if tenant context is missing", async () => {
    await expect(prisma.product.findMany()).rejects.toThrow(
      /Tenant context missing/,
    );
  });
});
```

---

## Antipatrones comunes

| Antipatrón                               | Por qué falla                        | Reemplazo                                     |
| ---------------------------------------- | ------------------------------------ | --------------------------------------------- |
| `where: { tenantId: req.body.tenantId }` | Atacante manipula el body            | `tenantId` del JWT vía middleware             |
| `findMany()` sin filtro                  | Devuelve todo de todos los tenants   | Extension obligatoria                         |
| `@unique` sin tenant                     | Bloquea SKUs entre tenants distintos | `@@unique([tenantId, sku])`                   |
| `prisma.product.delete(...)`             | Pierde auditoría                     | `update({ data: { deletedAt: new Date() } })` |
| Restaurar sin chequear rol               | Cualquiera revive datos eliminados   | Solo `ADMIN`, registro en `AuditLog`          |
