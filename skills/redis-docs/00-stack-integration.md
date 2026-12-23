# Stack Integration Guide — NestJS + Prisma 7 + Redis

> **Archivo puente** que conecta las 3 skills del stack.
> Coloca este archivo en `/mnt/skills/user/fullstack/` o en cada skill individual.

---

## Arquitectura del Stack

```
┌─────────────────────────────────────────────────────────────────────────┐
│                              REQUEST                                     │
└─────────────────────────────────────────┬───────────────────────────────┘
                                          ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                         NestJS (Framework)                               │
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐                  │
│  │ Controller  │───▶│   Service   │───▶│   Guard     │                  │
│  │ (HTTP/REST) │    │  (Lógica)   │    │ (Auth/RBAC) │                  │
│  └─────────────┘    └──────┬──────┘    └─────────────┘                  │
│                            │                                             │
│         ┌──────────────────┼──────────────────┐                         │
│         ▼                  ▼                  ▼                         │
│  ┌─────────────┐    ┌─────────────┐    ┌─────────────┐                  │
│  │ CacheService│    │ Repository  │    │ QueueService│                  │
│  │   (Redis)   │    │  (Prisma)   │    │  (BullMQ)   │                  │
│  └──────┬──────┘    └──────┬──────┘    └──────┬──────┘                  │
└─────────┼──────────────────┼──────────────────┼─────────────────────────┘
          │                  │                  │
          ▼                  ▼                  ▼
┌─────────────────┐  ┌─────────────────┐  ┌─────────────────┐
│      Redis      │  │   PostgreSQL    │  │      Redis      │
│   (Cache/       │  │   (via Prisma)  │  │    (Queues)     │
│    Sessions)    │  │                 │  │                 │
└─────────────────┘  └─────────────────┘  └─────────────────┘
```

---

## Referencia Cruzada de Skills

### Cuándo usar cada skill

| Necesito...                                | Skill        | Archivos clave                                  |
| ------------------------------------------ | ------------ | ----------------------------------------------- |
| Estructura de módulos, controllers, guards | **NestJS**   | `03-modules.md`, `01-controllers.md`, `07-guards.md` |
| Validación de DTOs, pipes                  | **NestJS**   | `13-validation.md`, `06-pipes.md`               |
| Queries a PostgreSQL                       | **Prisma 7** | `crud.md`, `advanced-queries.md`                |
| Transacciones de DB                        | **Prisma 7** | `advanced-queries.md`                           |
| Soft delete, audit log                     | **Prisma 7** | `soft-delete.md`, `audit-logging.md`            |
| Cache de API responses                     | **Redis**    | `20-cache-patterns.md`, `10-strings.md`         |
| Sesiones de usuario                        | **Redis**    | `11-hashes.md`, `30-nestjs-integration.md`      |
| Rate limiting                              | **Redis**    | `14-sorted-sets.md`, `30-nestjs-integration.md` |
| Colas de trabajo async                     | **Redis**    | `23-queues-bullmq.md`                           |
| Eventos real-time                          | **Redis**    | `15-streams.md`, `16-pubsub.md`                 |

### Archivos de integración (los más importantes)

| Archivo                        | Skill    | Conecta         |
| ------------------------------ | -------- | --------------- |
| `30-nestjs-integration.md`     | Redis    | Redis ↔ NestJS  |
| `nestjs-prisma-integration.md` | Prisma 7 | Prisma ↔ NestJS |
| `23-queues-bullmq.md`          | Redis    | BullMQ ↔ NestJS |

---

## Flujo Completo: Request → Cache → DB → Response

> **Patrón ejecutado en CI (PostgreSQL 16 + Redis 7):** sigue la implementación probada con dos tenants en `redis-docs/20-cache-patterns.md` (`nestjs-security-hardening/examples/api/src/cache/user-cache.service.ts`), siempre con prefijo `tenant:${tenantId}:...`, `withTenant()` y proyección pública explícita (`select`). Para el patrón de invalidación por versión con `@nestjs/cache-manager` v3 (`Keyv`), ver `nestjs-docs/references/21-caching-redis.md`.

---

## Flujo: Operación Async con Cola (BullMQ + Prisma 7)

- **Regla de seguridad e integridad:** lee siempre `tenantId`, `userId` y rol desde la sesión verificada en el servidor (o desde el JWT verificado solo cuando hay app móvil o varios servicios), nunca del cliente; calcula precios y totales en el servidor desde PostgreSQL usando `Decimal` (jamás aceptes `price`/`total` del cliente), incluye `tenantId` en el payload del job y ejecuta las consultas del `WorkerHost` dentro de `this.prisma.withTenant(tenantId, tx => ...)` (ver `skills/erp-saas-core/references/06-async-queues.md` y [BullMQ Guide](https://docs.bullmq.io/)).

---

## Flujo: Sesiones + Auth (fuente única en CI)

- **Estándar web del kit (`nestjs-security-hardening` §5–§8; referencia ejecutable: `templates/app-web/apps/api/src/auth/`):** los proyectos web guardan la sesión en un Redis standalone dedicado (`maxmemory-policy noeviction` + AOF) con cookie `HttpOnly`, `Secure` (`__Host-` en producción) y `SameSite=Strict`: identificador opaco aleatorio (`randomBytes(32)`), guardado como hash SHA-256, rotación al entrar y al cambiar privilegios, acceso de 15 min, inactividad de 24 h y límite absoluto de 7 días (sin renovación infinita), cierre de una y de todas las sesiones (versión/generación aleatoria opaca por usuario), defensa CSRF por `Origin` (`OriginGuard`), y `RolesGuard` fail-closed (`nestjs-security-hardening/examples/api/src/common/roles.guard.ts`). Rol, estado y `tenantId` nunca vienen del cliente.
- **Refresh opaco rotado con detección de reutilización (compartido por sesiones web y por JWT cuando hay app móvil o varios servicios):** usa el patrón probado contra Redis 7 real en `nestjs-security-hardening/examples/api/src/auth/refresh-token.service.ts` (sincronizado en `nestjs-security-hardening/references/auth.md` §8): contraseñas con `argon2id`, tokens opacos hasheados con SHA-256 y rotación/revocación atómicas vía Lua con `rt:user_ver:<userId>` fail-closed ([OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)).

---

## Invalidación de Cache al Actualizar DB (verificado en CI)

Actualiza PostgreSQL dentro de `this.prisma.withTenant(tenantId, ...)` con asignación explícita de campos e invalida únicamente las claves prefijadas con `tenant:${tenantId}:...`. Ver implementación probada con dos tenants en `nestjs-security-hardening/examples/api/src/cache/user-cache.service.ts` (sincronizada en `redis-docs/20-cache-patterns.md`).

---

## Módulo Común Integrado

```typescript
// common/common.module.ts
// Este módulo conecta Redis + Prisma con NestJS

@Global()
@Module({
  imports: [
    // Cache con Redis (`@nestjs/cache-manager` v3 + Keyv)
    CacheModule.registerAsync({
      useFactory: (config: ConfigService) => ({
        stores: [createKeyv(config.getOrThrow<string>("REDIS_URL"))],
        ttl: 300_000, // 5 minutos en ms
      }),
      inject: [ConfigService],
    }),

    // Colas con BullMQ
    BullModule.forRootAsync({
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get("REDIS_HOST"),
          port: config.get("REDIS_PORT"),
        },
      }),
      inject: [ConfigService],
    }),
  ],
  providers: [
    // Prisma
    PrismaService,

    // Redis directo
    {
      provide: REDIS_CLIENT,
      useFactory: (config: ConfigService) =>
        new Redis({
          host: config.get("REDIS_HOST"),
          port: config.get("REDIS_PORT"),
        }),
      inject: [ConfigService],
    },

    // Servicios comunes
    CacheService,
    SessionService,
    LockService,
  ],
  exports: [
    PrismaService,
    REDIS_CLIENT,
    CacheService,
    SessionService,
    LockService,
    CacheModule,
  ],
})
export class CommonModule {}
```

---

## Checklist de Integración

### Setup inicial

- [ ] PrismaService configurado como provider global
- [ ] RedisModule con conexión ioredis
- [ ] CacheModule con redis store
- [ ] BullModule configurado para colas

### Por cada feature

- [ ] Controller con validación (Zod 4 + `nestjs-zod`)
- [ ] Service con lógica de negocio
- [ ] Repository con queries Prisma
- [ ] Cache en lecturas frecuentes
- [ ] Invalidación de cache en escrituras
- [ ] Colas para operaciones async pesadas

### Patrones a seguir

- [ ] Soft delete en Prisma (deletedAt)
- [ ] TTL con jitter en cache
- [ ] Sesiones en Redis Hash
- [ ] Rate limiting con Sorted Sets o ThrottlerModule
- [ ] Locks distribuidos para operaciones críticas

---

## Quick Reference: Qué skill consultar

| Tarea                 | Skill Principal | Archivo                |
| --------------------- | --------------- | ---------------------- |
| Crear módulo NestJS   | NestJS          | `03-modules.md`        |
| Query con relaciones  | Prisma 7        | `advanced-queries.md`  |
| Transacción DB        | Prisma 7        | `advanced-queries.md`  |
| Cachear response      | Redis           | `20-cache-patterns.md` |
| Crear cola de trabajo | Redis           | `23-queues-bullmq.md`  |
| Sesiones de usuario   | Redis           | `11-hashes.md`         |
| Rate limiting         | Redis           | `14-sorted-sets.md`    |
| Eventos real-time     | Redis           | `15-streams.md`        |
| Soft delete           | Prisma 7        | `soft-delete.md`       |
| Health checks         | Redis           | `42-monitoring.md`     |
