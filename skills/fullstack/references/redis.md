# Redis 7: caché, locks y colas

PostgreSQL es la fuente de verdad: si Redis se vacía, la app va más lenta pero no pierde datos de negocio. Sesiones y refresh tokens: `nestjs-security-hardening` §8. Límite de peticiones: §4.

## Dos instancias, no una

| Uso | `maxmemory-policy` | Persistencia |
|---|---|---|
| Caché | `allkeys-lru` | Ninguna |
| Sesiones y colas | `noeviction` | AOF (`appendonly yes`) |

Juntas, la caché expulsa sesiones y trabajos. BullMQ exige `noeviction`.

## Conexión segura

- Red privada, `requirepass` o usuarios ACL, y TLS si sale de la máquina. Nunca un puerto publicado en internet.
- Los comandos peligrosos se quitan por ACL a la cuenta de la app (`-@dangerous`); no uses `rename-command`, que rompe herramientas y scripts.
- Cliente `ioredis`: `connectTimeout`, `commandTimeout` en caché, `retryStrategy` con tope y un manejador de `error` que no registre la URL. Los workers de BullMQ llevan `maxRetriesPerRequest: null`.
- Si falla la **caché**, sigue contra la base de datos. Si fallan las **sesiones**, deniega.

## Claves

- `tenant:<tenantId>:<recurso>:<id>`, con **la misma función** para leer, escribir e invalidar. Sin tenant, un cliente ve datos de otro.
- Listados: hash SHA-256 de los filtros con las claves ordenadas, más una versión: `tenant:<id>:items:v<version>:<hash>`. Para invalidar todo, sube la versión.
- TTL en **todas**. Nunca `KEYS`: bloquea el servidor; `SCAN` por lotes y fuera de la petición.
- **Nunca en caché:** contraseñas ni sus hashes, tokens en claro, tarjetas, datos médicos ni documentos de identidad.

| Dato | TTL |
|---|---|
| Listas de referencia (ciudades, categorías) | 1 h |
| Un elemento concreto | 10 min |
| Búsquedas de catálogo, ficha de usuario | 5 min |
| Permisos, saldo, stock, disponibilidad | No se cachea |

Añade una variación al azar de ±10 % para que no venzan todas a la vez.

## Patrón canónico (probado con dos tenants)

```ts
// sync:nestjs-security-hardening/examples/api/src/cache/user-cache.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateUserInput } from '../users/user.schemas';
import { USER_PUBLIC_SELECT } from '../users/users.service';

export interface PublicUser {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  role: string;
  status: string;
  isActive: boolean;
  permissions: string[];
  createdAt: Date | string;
  updatedAt: Date | string;
}

const USER_CACHE_TTL_SECONDS = 300;

@Injectable()
export class UserCacheService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: Redis,
  ) {}

  private cacheKey(tenantId: string, id: string): string {
    return `tenant:${tenantId}:user:${id}`;
  }

  /** Cache-Aside: misma clave con tenantId para leer y escribir, proyección pública sin passwordHash. */
  async getUser(tenantId: string, id: string): Promise<PublicUser | null> {
    const key = this.cacheKey(tenantId, id);
    const cached = await this.redis.get(key);
    if (cached) {
      return JSON.parse(cached) as PublicUser;
    }

    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      }),
    );

    if (user) {
      await this.redis.setex(key, USER_CACHE_TTL_SECONDS, JSON.stringify(user));
    }
    return user;
  }

  /** Write-Through: actualiza en BD vía withTenant con asignación explícita y refresca la misma clave con tenant. */
  async updateUser(
    tenantId: string,
    id: string,
    input: UpdateUserInput,
  ): Promise<PublicUser> {
    const user = await this.prisma.withTenant(tenantId, async (tx) => {
      const res = await tx.user.updateMany({
        where: { id, tenantId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
      });
      if (res.count === 0) throw new NotFoundException('Usuario no encontrado');

      const fresh = await tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      });
      if (!fresh) throw new NotFoundException('Usuario no encontrado');
      return fresh;
    });

    await this.redis.setex(
      this.cacheKey(tenantId, id),
      USER_CACHE_TTL_SECONDS,
      JSON.stringify(user),
    );
    return user;
  }

  /** Invalidación por evento acotada al tenant. */
  async invalidateUser(tenantId: string, id: string): Promise<void> {
    await this.redis.del(this.cacheKey(tenantId, id));
  }
}
```

- Primero confirma la transacción y después invalida o refresca: al revés, otra petición vuelve a guardar el valor viejo.
- Write-behind (guardar en Redis y persistir luego) puede perder datos: no lo uses en dinero, inventario ni permisos.
- `@nestjs/cache-manager` 3 usa Keyv (`stores: [createKeyv(url)]`) y sus TTL van en **milisegundos**. `CacheInterceptor` usa la URL como clave: solo en rutas públicas idénticas para todo el mundo.
- Clave muy pedida que vence: que un solo proceso la recalcule, con el lock de abajo; el resto usa el valor anterior.

## Lock distribuido

```ts
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';

const RELEASE_LUA = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

/** Devuelve null si otro proceso tiene el lock. */
export async function withLock<T>(
  redis: Redis,
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<T | null> {
  const token = randomUUID();
  if ((await redis.set(key, token, 'PX', ttlMs, 'NX')) !== 'OK') return null;
  try {
    return await fn();
  } finally {
    await redis.eval(RELEASE_LUA, 1, key, token); // solo borra el lock propio
  }
}
```

Si el trabajo dura más que el TTL, entran dos. Para dinero o stock, el lock no basta: transacción, restricción única o `SELECT … FOR UPDATE` en PostgreSQL.

## Colas con BullMQ

- **Al job solo van IDs y `tenantId`**, nunca tokens, contraseñas ni datos personales: quedan guardados en Redis y se ven en el panel. El worker relee el registro con `withTenant()`.
- **Idempotente:** el mismo job puede correr dos veces. `jobId` estable (sin `:`) y comprobar en la base de datos si ya se hizo.
- **Encola después de confirmar** la transacción; si no se puede perder, outbox.
- `attempts` con espera exponencial, `removeOnComplete` y `removeOnFail` con límite. Lo que agota sus intentos se registra con su tenant en una tabla de fallidos y avisa.
- `concurrency` y `limiter` van en `@Processor(nombre, { … })`. `limiter` es de toda la cola; el límite por grupo o tenant es de la versión Pro.
- Programados con `queue.upsertJobScheduler(...)`; `repeat` está retirado.
- Workers en un proceso aparte de la API, con `enableShutdownHooks()` para terminar lo que está en curso.
- **Bull Board** muestra datos y permite reintentar y borrar. `app.use()` no pasa por los guards de Nest: monta delante un middleware de Express que valide sesión **y** rol ADMIN, o no lo expongas.

Ejemplos de productor, worker y outbox: `erp-saas-core/references/06-async-queues.md`.

## Pub/Sub y Streams

Pub/Sub no guarda nada: si nadie escucha, el mensaje se pierde. Sirve para avisar a otras instancias (WebSocket con `@socket.io/redis-adapter`) y necesita su propia conexión. Si el mensaje importa, cola o Stream con grupo de consumidores.

## Respaldo y vigilancia

- Sesiones y colas: AOF con `appendfsync everysec` y copia con `redis-cli --rdb`. Para restaurar un RDB, arranca primero con `appendonly no`: si encuentra un AOF vacío, ignora el RDB.
- Mira `used_memory`, `evicted_keys` (0 en sesiones), aciertos de caché, `connected_clients` y `SLOWLOG`. `MONITOR` no se usa en producción.
- RedisInsight solo en `127.0.0.1` o por VPN.

Mantén copias del AOF y prueba la restauración. Conserva el tenant en la DLQ y excluye cualquier token de la caché.
