# Redis — Patrones de Cache

Estrategias de caching para alto rendimiento.

## Patrones Principales (probados con dos tenants en `tests/ejemplos/api/src/cache/user-cache.service.ts`)

> **Regla obligatoria:** toda clave de caché de datos de negocio debe incluir `tenant:${tenantId}:` y usar **exactamente la misma clave** al leer, escribir e invalidar. Jamás cachees entidades con `passwordHash` ni aceptes campos arbitrarios; usa `withTenant()` y proyección pública (`USER_PUBLIC_SELECT`).

### Cache-Aside, Write-Through e invalidación por evento

```typescript
// sync:tests/ejemplos/api/src/cache/user-cache.service.ts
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

### Write-Behind (async)

**Regla:** no uses write-behind para entidades sensibles o multi-tenant sin incluir `tenantId` en la clave y en la cola, validar campos explícitos y garantizar idempotencia/reintentos (puede perder escrituras si Redis cae antes de persistir en PostgreSQL). Consulta los patrones oficiales en [Redis Caching Solutions](https://redis.io/solutions/caching/).

---

## Invalidación de Cache

### TTL (automático)

Toda clave escrita en Redis debe llevar TTL explícito (`EX` / `SETEX`) y prefijo `tenant:${tenantId}:` cuando contenga datos de un cliente. Ver `invalidateUser(tenantId, id)` arriba y [Redis EXPIRE](https://redis.io/docs/latest/commands/expire/).

### Tag-based (namespaces con `tenantId`)

Si agrupas claves por etiqueta, incluye `tenant:${tenantId}:` en el nombre del tag (`tag:tenant:${tenantId}:products`) para que invalidar un tenant jamás borre caché de otro. Ver `CacheHelper` con versionado de namespace en `skills/nestjs-docs/references/21-caching-redis.md`.

// Uso
await cache.set("product:123", product, 3600, [
  "products",
  "category:electronics",
]);
await cache.invalidateTag("category:electronics"); // Invalida todos
```

---

## Problemas y Soluciones

### Cache Stampede (Thundering Herd)

Múltiples requests regeneran el cache simultáneamente.

```typescript
async function getOrSetWithLock<T>(
  key: string,
  loader: () => Promise<T>,
  ttl: number,
): Promise<T> {
  const cached = await redis.get(key);
  if (cached) return JSON.parse(cached);

  const lockKey = `lock:${key}`;
  const token = crypto.randomUUID();
  const acquired = await redis.set(lockKey, token, "EX", 10, "NX");

  if (acquired) {
    try {
      const data = await loader();
      await redis.setex(key, ttl, JSON.stringify(data));
      return data;
    } finally {
      await redis.eval(
        `if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('DEL',KEYS[1]) end`,
        1,
        lockKey,
        token,
      );
    }
  } else {
    await new Promise((r) => setTimeout(r, 100));
    return getOrSetWithLock(key, loader, ttl); // Retry
  }
}
```

### TTL Jitter (evitar expiraciones masivas)

```typescript
function getTTLWithJitter(baseTTL: number): number {
  return baseTTL + Math.floor(Math.random() * baseTTL * 0.1); // ±10%
}

await redis.setex(key, getTTLWithJitter(300), value);
```

### Stale-While-Revalidate

```typescript
async function getWithSWR<T>(
  key: string,
  loader: () => Promise<T>,
  ttl: number,
  stale = 60,
): Promise<T> {
  const data = await redis.hgetall(key);

  if (data.value) {
    const age = Date.now() - parseInt(data.ts);
    const value = JSON.parse(data.value);

    if (age < ttl * 1000) return value; // Fresh
    if (age < (ttl + stale) * 1000) {
      // Stale pero usable - refrescar en background
      loader()
        .then((fresh) => {
          redis.hset(key, { value: JSON.stringify(fresh), ts: Date.now() });
        })
        .catch(console.error);
      return value;
    }
  }

  // Cargar síncronamente
  const fresh = await loader();
  await redis.hset(key, {
    value: JSON.stringify(fresh),
    ts: Date.now().toString(),
  });
  await redis.expire(key, ttl + stale);
  return fresh;
}
```

---

## Cache de Producción

```typescript
class ProductionCache {
  constructor(private redis: Redis) {}

  async get<T>(
    key: string,
    loader: () => Promise<T>,
    opts: { ttl: number; tags?: string[] },
  ): Promise<T> {
    const cached = await this.redis.get(`cache:${key}`);
    if (cached) return JSON.parse(cached);

    return this.loadWithLock(key, loader, opts);
  }

  private async loadWithLock<T>(
    key: string,
    loader: () => Promise<T>,
    opts: { ttl: number; tags?: string[] },
  ): Promise<T> {
    const lockKey = `lock:cache:${key}`;
    const token = crypto.randomUUID();
    const acquired = await this.redis.set(lockKey, token, "EX", 30, "NX");

    if (!acquired) {
      await new Promise((r) => setTimeout(r, 50 + Math.random() * 100));
      return this.get(key, loader, opts);
    }

    try {
      const data = await loader();
      const ttl = opts.ttl + Math.floor(Math.random() * opts.ttl * 0.1); // Jitter
      await this.redis.setex(`cache:${key}`, ttl, JSON.stringify(data));

      if (opts.tags) {
        for (const tag of opts.tags)
          await this.redis.sadd(`tag:${tag}`, `cache:${key}`);
      }
      return data;
    } finally {
      await this.redis.eval(
        `if redis.call('GET',KEYS[1])==ARGV[1] then redis.call('DEL',KEYS[1]) end`,
        1,
        lockKey,
        token,
      );
    }
  }

  async invalidate(key: string): Promise<void> {
    await this.redis.del(`cache:${key}`);
  }

  async invalidateTag(tag: string): Promise<void> {
    const keys = await this.redis.smembers(`tag:${tag}`);
    if (keys.length) await this.redis.del(...keys, `tag:${tag}`);
  }
}
```
