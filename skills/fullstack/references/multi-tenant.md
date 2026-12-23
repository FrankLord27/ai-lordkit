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

> **Fuente única de verdad instalada y probada en CI:** el esquema, los permisos por tabla (`NOSUPERUSER NOBYPASSRLS`, sin acceso a `"Tenant"`), las políticas RLS, `PrismaService.withTenant()` y las pruebas E2E viven en `nestjs-security-hardening/examples/api/` y se ejecutan contra PostgreSQL 16.

### 1. Schema Prisma (`nestjs-security-hardening/examples/api/prisma/schema.prisma`)

- Tablas canónicas: `"Tenant"` (`id`, `name`, `createdAt`) y `"User"` (`id`, `tenantId`, `email`, `name`, `passwordHash`, `role`, `status`, `isActive`, `permissions`, `createdAt`, `updatedAt`, relación `onDelete: Cascade`, `@@unique([tenantId, email])`, `@@index([tenantId])`). Ver el bloque completo sincronizado en `nestjs-docs/references/18-prisma-recipe.md`.
- **Regla:** toda tabla de negocio debe declarar `tenantId` (con `@@index([tenantId])` y restricciones `@@unique([tenantId, ...])`). Nunca concedas `GRANT ... ON ALL TABLES` ni permisos de lectura/escritura/borrado sobre `"Tenant"` al rol de aplicación (`appuser`).

### 2. Extraer y fijar `tenantId` después del Guard de Auth

> ⚠️ **Error común (no usar `NestMiddleware` para leer `req.user`):** en el ciclo de vida de NestJS los middlewares corren **antes** que los Guards (`SessionGuard` en web o `JwtAuthGuard` en móvil/servicios), por lo que la identidad autenticada aún no existe en un middleware. El `tenantId`, el rol y el estado **nunca** vienen del cliente: en web se resuelven en el servidor desde la sesión activa y la BD (`SessionGuard`); en móvil/servicios desde el JWT verificado (`JwtAuthGuard`). Lee `tenantId` después del Guard (vía `@CurrentUser()` o un `APP_INTERCEPTOR` con `nestjs-cls`) y **falla cerrado** (`401 UnauthorizedException`) si falta en cualquier ruta no marcada `@Public()`. Ver `nestjs-security-hardening/examples/api/src/users/users.controller.ts` y [NestJS Request Lifecycle](https://docs.nestjs.com/faq/request-lifecycle).

### 3. Servicio con `withTenant()` y asignación explícita

Usa siempre `this.prisma.withTenant(tenantId, (tx) => ...)` en cada operación (ver implementación probada en `nestjs-security-hardening/examples/api/src/users/users.service.ts` y `nestjs-security-hardening/SKILL.md` §9). Nunca llames a `prisma.<modelo>` fuera de `withTenant()` ni hagas `update`/`delete` solo por `id` sin `tenantId`.

---

## Row-Level Security (RLS) en PostgreSQL

RLS es la segunda capa obligatoria en base de datos: incluso si el código olvida filtrar, PostgreSQL bloquea lecturas y escrituras sin contexto. Documentación oficial: [PostgreSQL Row Security Policies](https://www.postgresql.org/docs/16/ddl-rowsecurity.html).

### Rol sin superusuario, permisos explícitos por tabla y política fail-closed

> **Crítico:** el usuario de la app (`appuser`) **jamás puede ser superusuario ni tener `BYPASSRLS`** y **nunca** recibe `GRANT ALL TABLES` ni permisos sobre `"Tenant"` (cuyo borrado en cascada eliminaría usuarios). Cada tabla de negocio recibe su `GRANT` explícito (`SELECT, INSERT, UPDATE, DELETE ON TABLE "<Tabla>" TO appuser`), `ENABLE`/`FORCE ROW LEVEL SECURITY` y su política con `"tenantId" = NULLIF(current_setting('app.current_tenant_id', true), '')` matching el tipo `TEXT` de Prisma `String`.

- **SQL canónico probado e instalado:** `nestjs-security-hardening/examples/api/prisma/rls.sql` (sincronizado en `nestjs-security-hardening/SKILL.md` §11).

### Setear el tenant dentro de cada transacción (`withTenant`, fail-closed)

> ⚠️ Nunca llames `set_config(..., true)` en `onModuleInit()` ni fuera de una transacción: `is_local = true` caduca al acabar la sentencia y el pool puede asignar otra conexión.

- **Servicio canónico probado e instalado:** `nestjs-security-hardening/examples/api/src/prisma/prisma.service.ts` (sincronizado en `nestjs-security-hardening/SKILL.md` §11): usa `@prisma/adapter-pg` + `Pool`, exige `tenantId` no vacío (`401 UnauthorizedException` si falta) y fija `SELECT set_config('app.current_tenant_id', ${tenantId}, true)` dentro de `$transaction`.

### Alternativa complementaria: Client Extension `$extends` (Prisma 7)

Si además usas una Client Extension en Prisma 7 (`$use()` fue eliminado), debe ser **fail-closed** (lanzar `UnauthorizedException` si falta `tenantId` en modelos multi-tenant), cubrir todas las operaciones de lectura/escritura (`upsert` y `createManyAndReturn` incluidos) y respaldarse siempre con `withTenant()` + RLS. Documentación oficial: [Prisma Client Extensions](https://www.prisma.io/docs/orm/prisma-client/client-extensions).

---

## Testing de aislamiento

La suite real ejecutable contra PostgreSQL 16 (con `ADMIN_DATABASE_URL` para sembrar tenants y `DATABASE_URL` con `appuser` sin superusuario) está instalada en `nestjs-security-hardening/examples/api/src/users.e2e.test.ts` y se ejecuta en CI. Comprueba:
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
- [ ] Resolver `tenantId` tras el guard de autenticación (`SessionGuard` en web o `JwtAuthGuard` en móvil/servicios; nunca desde el cliente ni desde un `NestMiddleware`)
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
