# 02 — Multi-Tenancy + Soft Delete

> ⚠️ **Prisma 7:** los ejemplos con `new PrismaClient()` / `extends PrismaClient` asumen el setup v7 con **driver adapter** (`@prisma/adapter-pg`) y `prisma.config.ts` — sin adapter NO compilan. Setup completo en `fullstack/references/prisma.md`.

## Principio inquebrantable

**`tenantId`, rol y estado se obtienen en el servidor desde la sesión activa (o desde el JWT verificado solo cuando hay app móvil o varios servicios), NUNCA del cliente (request body, query params ni headers editables).**

- **Con sesión web en servidor (estándar del kit, `nestjs-security-hardening` §6 y `templates/app-web`):** `SessionGuard` valida la cookie `HttpOnly` opaca (hasheada con SHA-256 en Redis), verifica la generación de sesión del usuario y comprueba en BD su cuenta activa para adjuntar `{ userId, tenantId, role }` al request antes de cualquier servicio o `RolesGuard`.
- **Con JWT (solo app móvil o varios servicios):** `JwtAuthGuard` verifica firma, algoritmo y expiración y expone `req.user` (verificando estado/revocación en acciones críticas).

Si el cliente manda `tenantId`, `role` o `status`, se rechaza (`400` con Zod `.strict()`) o se ignora. Si confías en lo que manda el cliente, un atacante puede leer datos de otro tenant cambiando un UUID.

---

## Pattern obligatorio: `withTenant()` fail-closed + RLS (fuente única en CI)

En lugar de duplicar middlewares o extensiones sin probar, usa el patrón probado e instalado en `nestjs-security-hardening/examples/api/src/prisma/prisma.service.ts` (sincronizado en `nestjs-security-hardening/SKILL.md` §11): cada operación multi-tenant corre dentro de `this.prisma.withTenant(tenantId, tx => ...)` que fija `set_config('app.current_tenant_id', tenantId, true)` y lanza `401 UnauthorizedException` si falta `tenantId`.

- **Activación del contexto en NestJS:** en el ciclo de vida de NestJS los `NestMiddleware` corren **antes** que el guard de auth (`SessionGuard` en web o `JwtAuthGuard` en móvil/servicios), donde la identidad autenticada aún no existe. Lee `tenantId` después del guard (en el controlador vía `@CurrentUser()`, o en un `APP_INTERCEPTOR` con `AsyncLocalStorage`/`nestjs-cls`), y falla cerrado (`401`) si falta en cualquier ruta no marcada `@Public()`. Ver [NestJS Request Lifecycle](https://docs.nestjs.com/faq/request-lifecycle).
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
- **Restauración:** restringida a `ADMIN`, auditada en `AuditLog` y ejecutada con `updateMany({ where: { id, tenantId }, data: { deletedAt: null } })` dentro de `withTenant()` (ver patrón `update` probado en `nestjs-security-hardening/examples/api/src/users/users.service.ts`).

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

Segunda barrera en base de datos con cuenta **sin superusuario** (`NOSUPERUSER NOBYPASSRLS`), permisos explícitos **por tabla** (`REVOKE ALL ON TABLE "Tenant" FROM appuser`, `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "User" TO appuser`, nunca `GRANT ... ON ALL TABLES`) y política fail-closed (`"tenantId" = NULLIF(current_setting('app.current_tenant_id', true), '')` con `ENABLE`/`FORCE ROW LEVEL SECURITY`).

- **Fuente única probada e instalada:** `nestjs-security-hardening/examples/api/prisma/rls.sql` (sincronizada en `nestjs-security-hardening/SKILL.md` §11; ver también [PostgreSQL RLS](https://www.postgresql.org/docs/16/ddl-rowsecurity.html)).
- Para cada tabla adicional de negocio (p. ej. `"Product"`, `"JournalEntry"`), repite el mismo bloque `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "<Tabla>" TO appuser`, `ENABLE`/`FORCE ROW LEVEL SECURITY` y `CREATE POLICY`.
- Dentro de cada transacción Prisma usa `PrismaService.withTenant()` (`nestjs-security-hardening/examples/api/src/prisma/prisma.service.ts`), que ejecuta `SELECT set_config('app.current_tenant_id', ${tenantId}, true)` y falla cerrado (`401`) si falta `tenantId`.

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
| `where: { tenantId: req.body.tenantId }` | Atacante manipula el body            | `tenantId` resuelto en servidor tras `SessionGuard`/`JwtAuthGuard` |
| `findMany()` sin filtro                  | Devuelve todo de todos los tenants   | Extension obligatoria                         |
| `@unique` sin tenant                     | Bloquea SKUs entre tenants distintos | `@@unique([tenantId, sku])`                   |
| `prisma.product.delete(...)`             | Pierde auditoría                     | `update({ data: { deletedAt: new Date() } })` |
| Restaurar sin chequear rol               | Cualquiera revive datos eliminados   | Solo `ADMIN`, registro en `AuditLog`          |
