# Estrategias de Cache con Redis

---

## Cache-Aside — el patrón estándar (verificado en CI)

El patrón más usado: la app gestiona el caché explícitamente con clave `tenant:${tenantId}:...`, misma clave para leer/escribir/invalidar, `withTenant()` y proyección pública (nunca `passwordHash`).

> **Implementación probada con dos tenants contra PostgreSQL 16 + Redis 7 en CI:** `nestjs-security-hardening/examples/api/src/cache/user-cache.service.ts` (sincronizada en `redis-docs/20-cache-patterns.md`).

---

## Nomenclatura de keys y hashing determinista

- **Formato obligatorio multi-tenant:** `tenant:${tenantId}:<entidad>:<id>` (y añade `:user:${userId}` cuando el dato dependa de permisos de usuario). Para refresh tokens guarda solo `rt:${sha256(token)}` (ver `skills/nestjs-security-hardening/SKILL.md` §8).
- **Consultas con filtros:** ordena recursivamente las claves del objeto de filtros antes de serializar y calcula un hash **SHA-256** (nunca MD5 ni `JSON.stringify` sin ordenar) prefijado siempre con `tenant:${tenantId}:...`. Ver [Redis Key Naming](https://redis.io/docs/latest/develop/use/patterns/).

---

## TTL correcto por tipo de dato

```typescript
// Constantes de TTL — definir en un archivo centralizado
export const CACHE_TTL = {
  // Datos que cambian con cada acción del usuario
  USER_PROFILE: 60, // 1 minuto
  USER_BOOKINGS: 30, // 30 segundos

  // Búsquedas y listados
  SEARCH_RESULTS: 300, // 5 minutos
  ITEM_LIST: 300, // 5 minutos
  ITEM_DETAIL: 600, // 10 minutos

  // Datos de referencia — cambian raramente
  LOCATIONS: 3600, // 1 hora
  CATEGORIES: 3600, // 1 hora
  CONFIGURATION: 86400, // 24 horas

  // Sesiones y tokens
  REFRESH_TOKEN: 604800, // 7 días
  SESSION: 3600, // 1 hora
} as const;
```

---

## Invalidación de cache — los patrones correctos

- **Clave exacta:** tras mutar un registro, borra `tenant:${tenantId}:<entidad>:${id}` (ver `UserCacheService.updateUser` en `nestjs-security-hardening/examples/api/src/cache/user-cache.service.ts`).
- **Listados y tags por tenant:** evita `KEYS *` (bloquea Redis); usa versionado de namespace por tenant (`tenant:${tenantId}:<recurso>:v`, ver `skills/nestjs-docs/references/21-caching-redis.md`) o `SCAN` incremental / sets de tags siempre con prefijo `tenant:${tenantId}:` ([Redis `SCAN`](https://redis.io/docs/latest/commands/scan/)).

---

## Thundering Herd — cuando el cache expira y todos piden a la vez

- Usa un TTL escalonado con jitter (±10–20%) para repartir expiraciones y, en claves calientes de alto costo, serializa la recarga por clave `tenant:${tenantId}:...` (singleflight / lock distribuido con TTL acotado) volviendo a consultar caché antes de golpear PostgreSQL ([Redis Distributed Locks](https://redis.io/docs/latest/develop/use/patterns/distributed-locks/)).

---

## Cache warming — precalentar antes de que los usuarios lleguen

```typescript
// Calentar el cache de datos críticos al iniciar la app
// O como job programado antes de hora pico

@Injectable()
export class CacheWarmingService implements OnModuleInit {
  async onModuleInit() {
    if (process.env.NODE_ENV !== "production") return;

    this.logger.log("Calentando cache...");

    await Promise.all([
      this.warmLocations(),
      this.warmCategories(),
      this.warmFeaturedItems(),
    ]);

    this.logger.log("Cache calentado");
  }

  private async warmLocations() {
    const locations = await this.prisma.location.findMany();
    await this.redis.set("locations:all", locations, CACHE_TTL.LOCATIONS);
  }

  private async warmFeaturedItems() {
    const items = await this.prisma.item.findMany({
      where: { featured: true },
      take: 20,
    });
    await this.redis.set("items:featured", items, CACHE_TTL.ITEM_LIST);
  }
}
```

---

## Qué NO cachear

```
❌ Nunca cachear:
  - Contraseñas (ni hasheadas)
  - Tokens de acceso completos
  - Datos médicos o información personal sensible
  - Resultados de búsquedas personalizadas con datos de otros usuarios
  - Datos que deben ser exactos en tiempo real (saldos de cuenta, inventario crítico)

⚠️ Cachear con cuidado:
  - Datos del usuario autenticado — TTL corto (< 60s), invalidar en logout
  - Precios — TTL muy corto si cambian frecuentemente
  - Disponibilidad — considerar si la precisión importa más que la velocidad
```

---

## Métricas de cache — saber si el cache está funcionando

```typescript
// Instrumentar el RedisService para medir hit rate
@Injectable()
export class RedisService {
  private hits = 0;
  private misses = 0;

  async get<T>(key: string): Promise<T | null> {
    const value = await this.client.get(key);

    if (value) {
      this.hits++;
    } else {
      this.misses++;
    }

    return value ? JSON.parse(value) : null;
  }

  // Endpoint de métricas — llamar periódicamente
  getStats() {
    const total = this.hits + this.misses;
    return {
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? ((this.hits / total) * 100).toFixed(1) + "%" : "0%",
    };
  }
}

// Hit rate objetivo: > 80%
// Si es < 50%: el cache no está ayudando — revisar TTL y qué se cachea
// Si es > 95%: puede que el TTL sea demasiado largo — datos pueden ser stale
```
