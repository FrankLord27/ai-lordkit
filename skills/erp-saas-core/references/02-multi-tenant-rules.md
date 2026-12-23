# 02 — Multi-Tenancy + Soft Delete

> ⚠️ **Prisma 7:** los ejemplos con `new PrismaClient()` / `extends PrismaClient` asumen el setup v7 con **driver adapter** (`@prisma/adapter-pg`) y `prisma.config.ts` — sin adapter NO compilan. Setup completo en `prisma7-docs`.

## Principio inquebrantable

**`tenantId` se obtiene del JWT en el backend, NUNCA del request body o query params.**

Si el cliente lo manda, lo ignorás. Si confiás en lo que manda el cliente, un atacante puede leer datos de otro tenant cambiando un UUID.

---

## Pattern obligatorio: `withTenant()` fail-closed + RLS (fuente única en CI)

En lugar de duplicar middlewares o extensiones sin probar, usa el patrón probado en `tests/ejemplos/api/src/prisma/prisma.service.ts` (sincronizado en `skills/fullstack/references/multi-tenant.md` y `skills/nestjs-security-hardening/SKILL.md` §11): cada operación multi-tenant corre dentro de `this.prisma.withTenant(tenantId, tx => ...)` que fija `set_config('app.current_tenant_id', tenantId, true)` y lanza `401 UnauthorizedException` si falta `tenantId`.

- **Activación del contexto en NestJS:** en el ciclo de vida de NestJS los `NestMiddleware` corren **antes** que `JwtAuthGuard` (donde `req.user` aún no existe). Lee `req.user.tenantId` después del guard (en el controlador vía `@CurrentUser()`, o en un `APP_INTERCEPTOR` con `AsyncLocalStorage`/`nestjs-cls`), y falla cerrado (`401`) si falta en cualquier ruta no marcada `@Public()`. Ver [NestJS Request Lifecycle](https://docs.nestjs.com/faq/request-lifecycle).
- **Si añades una Prisma Client Extension (`$extends`):** importa `Prisma` desde el cliente generado (`../generated/prisma/client`), lanza error si falta `tenantId` en modelos multi-tenant (fail-closed), cubre lecturas y escrituras (`upsert` y `createManyAndReturn` incluidos) y respalda siempre con RLS. Ver [Prisma Client Extensions](https://www.prisma.io/docs/orm/prisma-client/client-extensions).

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

### Borrar y restaurar (siempre con `tenantId` + `withTenant`)

- **Borrado lógico:** nunca ejecutes `update({ where: { id } })` solo por `id`; usa siempre `withTenant(tenantId, tx => tx.product.updateMany({ where: { id, tenantId, deletedAt: null }, data: { deletedAt: new Date() } }))` verificando `count > 0`.
- **Restauración:** restringida a `ADMIN`, auditada en `AuditLog` y ejecutada con `updateMany({ where: { id, tenantId }, data: { deletedAt: null } })` dentro de `withTenant()` (ver patrón `update` probado en `tests/ejemplos/api/src/users/users.service.ts`).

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
