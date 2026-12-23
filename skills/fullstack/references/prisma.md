# Prisma 7 y consultas a PostgreSQL

Casi todo lo escrito sobre Prisma es de la v5 o v6 y no vale aquí. Versión del kit: 7.10.1 con Node 24. Para detalles de API, Context7.

## Qué cambió en la v7

- `prisma.config.ts` es obligatorio y ahí va la URL; `schema.prisma` ya no la lleva. No carga `.env` por su cuenta: importa `dotenv/config` si lo necesitas.
- `new PrismaClient()` exige un **driver adapter**: `@prisma/adapter-pg`.
- Generador `prisma-client` con `output` obligatorio; se importa de esa carpeta, no de `@prisma/client`. La carpeta generada no se commitea.
- `$use()` no existe: usa `$extends`.
- `migrate dev` ya no ejecuta `generate` ni el seed: córrelos tú.
- El pool es el de `pg`: `?connection_limit` y `?pool_timeout` en la URL no hacen nada.

```prisma
// sync:nestjs-security-hardening/examples/api/prisma/schema.prisma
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

```ts
// sync:nestjs-security-hardening/examples/api/prisma.config.ts
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    url: process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL ?? '',
  },
});
```

El seed se declara en ese archivo: `migrations: { seed: 'tsx prisma/seed.ts' }`. El `PrismaService` con `withTenant()` está en `nestjs-security-hardening` §11: cópialo de allí.

## Reglas del schema

- `id` UUID, `createdAt` y `updatedAt` en toda tabla. Dinero en `Decimal @db.Decimal(12, 2)`, nunca `Float`.
- Toda tabla de negocio lleva `tenantId`, `@@index([tenantId, ...])`, `@@unique([tenantId, ...])` y su política RLS. Un `@unique` sin tenant revela que el dato existe en otra empresa.
- `onDelete` escrito siempre. `Cascade` solo si el hijo no tiene sentido sin el padre; nunca sobre dinero ni auditoría.

## Consultas

- **Con tenant:** todo dentro de `withTenant(tenantId, (tx) => ...)`, y además `tenantId` en el `where`.
- **Editar y borrar:** `updateMany` / `deleteMany` con `where: { id, tenantId }` y comprobar `count`; si es 0, `404`. Nunca `update({ where: { id } })`.
- **`data`** campo a campo; nunca `data: dto`.
- **`select` explícito** siempre. `include` trae todas las columnas, también `passwordHash`.
- **SQL crudo:** solo `$queryRaw` con plantilla, que parametriza. `$queryRawUnsafe` y `$executeRawUnsafe` están prohibidos. Columna u orden dinámicos salen de un `z.enum`. En SQL dinámico de PostgreSQL, `format('%I', nombre)`.
- **Errores:** `P2002` → `409`, `P2025` → `404`, con mensaje propio. Nunca devuelvas `error.meta` ni el mensaje de Prisma: dicen qué columnas hay.
- **Transacciones:** cortas y sin llamadas externas dentro. En dinero, `isolationLevel: 'Serializable'` y reintento ante `P2034`.
- **Existe o no:** `findFirst({ where, select: { id: true } })`, no `count`.

## N+1 e índices

```ts
import type { TenantTransactionClient } from '../prisma/prisma.service.js';

// ❌ una consulta por usuario: for (const id of userIds) await tx.user.findFirst(...)
// ✅ una sola consulta para todas
export function usersOf(tx: TenantTransactionClient, tenantId: string, userIds: string[]) {
  return tx.user.findMany({
    where: { tenantId, id: { in: userIds } },
    select: { id: true, name: true },
    take: 100,
  });
}
```

- Relaciones con `select` anidado y `take`. Para una lista de ids, `in`; en resolvers, DataLoader creado **por petición** (compartido, mezcla tenants).
- Índice en lo que va en `WHERE`, `ORDER BY` y claves foráneas (Prisma no las indexa solo). En los compuestos: primero `tenantId` y las igualdades, al final el rango o el orden.
- Compruébalo con `EXPLAIN (ANALYZE, BUFFERS)`: un `Seq Scan` en una tabla grande con filtro selectivo pide índice. En tablas de menos de unas 1.000 filas es normal.
- Muchos valores repetidos con un filtro fijo: índice parcial. Texto con `contains`: GIN con `pg_trgm`. En una tabla con datos, `CREATE INDEX CONCURRENTLY` en su propia migración.

## Paginación

`take` entre 1 y 100 en todo listado. Hasta unas 50.000 filas vale `skip`/`take` con `count`. Por encima, cursor: orden estable terminado en `id`, pedir `limit + 1` y devolver `nextCursor`. Ejemplo probado: `findAll` en `nestjs-security-hardening` §9.

## Pool de conexiones

```ts
import { PrismaPg } from '@prisma/adapter-pg';

export const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 5_000, // por defecto espera sin límite
  idleTimeoutMillis: 30_000,
});
```

`instancias × max` (API más workers) ≤ `max_connections` − 10. Si no alcanza, PgBouncer en modo transacción; `withTenant()` es compatible porque fija el tenant dentro de la transacción.

## Extensiones, borrado lógico y auditoría

- **Borrado lógico:** `deletedAt` explícito en el `where`, junto con `tenantId`. Los únicos pasan a ser índices parciales (`WHERE "deletedAt" IS NULL`).
- **`$extends`** devuelve un cliente nuevo: guárdalo, no encadenes sobre el original. Si filtra por tenant, falla cerrado y cubre todas las operaciones, `upsert` y `createManyAndReturn` incluidas. Es un complemento: RLS sigue siendo obligatoria.
- **Auditoría:** tabla `AuditLog` de solo inserción, con `tenantId`, actor, acción, recurso y cambios. Oculta `passwordHash`, tokens y secretos antes de guardar, escribe en la misma transacción y lee siempre filtrando por tenant.
- **JSON:** valida con Zod al leer y al escribir. Lo que se filtra a menudo merece columna propia.
- **Texto completo:** `fullTextSearchPostgres` sigue en preview; para español, columna `tsvector` con `$queryRaw`.

## Migraciones

- Desarrollo: `pnpm exec prisma migrate dev --name <cambio>` y `prisma generate`. Producción: solo `migrate deploy`, con la imagen `migrator` y una cuenta aparte (`references/cicd-docker.md`), antes de actualizar la API.
- Nunca edites una migración ya aplicada ni uses `db push`, `migrate dev` o `migrate reset` contra datos reales.
- **Destructiva** (renombrar, borrar, cambiar tipo): en varios despliegues. Añadir la columna → escribir en las dos → copiar los datos por lotes → leer de la nueva → borrar la vieja. La planifica `db-migration-specialist`, con respaldo probado antes.
- No hay marcha atrás automática: se corrige con una migración nueva o se restaura el respaldo.
- `prisma studio` solo en local: no tiene login. En producción, nunca.

## Seeds

- Idempotentes (`upsert` por clave con `tenantId`) y separados por `SEED_ENV`. El de producción solo crea catálogos.
- Contraseñas con argon2id y leídas del entorno; ninguna fija en el código. Nunca datos reales de clientes.

## Pruebas

Contra un PostgreSQL 16 real y desechable, con `appuser` (sin superusuario) para que RLS actúe. Un cliente simulado no detecta índices, restricciones ni fugas entre tenants. La URL de pruebas no puede ser la de producción: compruébalo antes de truncar.

Para SQL administrativo con identificadores dinámicos usa `format('%I', identificador)` y una lista permitida. Nunca abras Prisma Studio en producción. En `updateMany` filtra por tenant y verifica el conteo. Limita la página a 100 filas. Los seeds no llevan contraseñas fijas ni datos reales.
