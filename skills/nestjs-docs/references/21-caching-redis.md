# Caching con Redis — @nestjs/cache-manager

## Instalación (`@nestjs/cache-manager` v3 + Keyv para NestJS 11)

> En `@nestjs/cache-manager` v3 (NestJS 11), `cache-manager` v6 migró a **Keyv** (`stores: [createKeyv(...)]`). La opción antigua `store: redisStore` falla o cae silenciosamente a memoria local.

```bash
pnpm add @nestjs/cache-manager cache-manager @keyv/redis keyv
```

---

## Configuración del módulo

```typescript
// app.module.ts
import { Module } from "@nestjs/common";
import { CacheModule } from "@nestjs/cache-manager";
import { createKeyv } from "@keyv/redis";

@Module({
  imports: [
    CacheModule.registerAsync({
      isGlobal: true,
      useFactory: () => ({
        stores: [
          createKeyv(process.env.REDIS_URL ?? "redis://localhost:6379"),
        ],
        ttl: 60_000, // TTL default: 60 segundos (en ms)
      }),
    }),
  ],
})
export class AppModule {}
```

---

## Uso básico con `@CacheInterceptor` (SOLO para catálogos públicos globales)

> ⚠️ **Solo para datos públicos no multi-tenant:** `CacheInterceptor` con `@CacheKey("public-categories")` comparte la misma entrada entre todos los solicitantes. Jamás lo uses en endpoints autenticados ni multi-tenant (mezclaría datos entre empresas); para esos casos usa el patrón manual con `tenantId` abajo.

```typescript
// catalog/public-catalog.controller.ts
import { Controller, Get, UseInterceptors } from "@nestjs/common";
import { CacheInterceptor, CacheTTL, CacheKey } from "@nestjs/cache-manager";

@Controller("public/categories")
@UseInterceptors(CacheInterceptor) // Solo datos 100% públicos (sin tenant ni sesión)
export class PublicCatalogController {
  constructor(private readonly catalogService: PublicCatalogService) {}

  @Get()
  @CacheTTL(300_000) // 5 minutos en ms
  @CacheKey("public:categories:all")
  findAll() {
    return this.catalogService.findAllPublic();
  }
}
```

---

## Uso manual en Services (recomendado — con `tenantId` y versionado de caché)

> En `cache-manager` v6 / `@nestjs/cache-manager` v3 (`Keyv`), **no existe `cache.store.client`** (la propiedad interna es `stores` y no expone `KEYS`). Para invalidar listados con múltiples combinaciones de filtros usando solo la **API pública** de `cache-manager` (`get`/`set`/`del`), incluye una clave de versión por tenant (`tenant:${tenantId}:products:v`).

```typescript
// products/products.service.ts
import { Injectable, Inject, NotFoundException } from "@nestjs/common";
import { CACHE_MANAGER } from "@nestjs/cache-manager";
import { Cache } from "cache-manager";
import { createHash } from "node:crypto";

function hashFilters(filters: Record<string, unknown>): string {
  const ordered = Object.fromEntries(
    Object.keys(filters)
      .sort()
      .map((k) => [k, filters[k]]),
  );
  return createHash("sha256")
    .update(JSON.stringify(ordered))
    .digest("hex")
    .slice(0, 32);
}

@Injectable()
export class ProductsService {
  constructor(
    @Inject(CACHE_MANAGER) private readonly cache: Cache,
    private readonly prisma: PrismaService,
  ) {}

  private async getListVersion(tenantId: string): Promise<number> {
    const ver = await this.cache.get<number>(`tenant:${tenantId}:products:v`);
    return ver ?? 1;
  }

  private async bumpListVersion(tenantId: string): Promise<void> {
    const next = (await this.getListVersion(tenantId)) + 1;
    // Sin depender de store.client: incrementar la versión invalida todas las listas del tenant
    await this.cache.set(`tenant:${tenantId}:products:v`, next, 24 * 60 * 60 * 1000);
  }

  async findAll(tenantId: string, filters: ProductFiltersDto): Promise<Product[]> {
    const version = await this.getListVersion(tenantId);
    const cacheKey = `tenant:${tenantId}:products:v${version}:${hashFilters(filters)}`;

    const cached = await this.cache.get<Product[]>(cacheKey);
    if (cached) return cached;

    const products = await this.prisma.withTenant(tenantId, (tx) =>
      tx.product.findMany({
        where: {
          tenantId,
          ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
          isActive: true,
        },
        orderBy: { createdAt: "desc" },
      }),
    );

    await this.cache.set(cacheKey, products, 5 * 60 * 1000);
    return products;
  }

  async findOne(tenantId: string, id: string): Promise<Product | null> {
    const cacheKey = `tenant:${tenantId}:product:${id}`;
    const cached = await this.cache.get<Product>(cacheKey);
    if (cached) return cached;

    const product = await this.prisma.withTenant(tenantId, (tx) =>
      tx.product.findFirst({ where: { id, tenantId } }),
    );
    if (product) {
      await this.cache.set(cacheKey, product, 60 * 1000);
    }

    return product;
  }

  async create(tenantId: string, dto: CreateProductDto): Promise<Product> {
    const product = await this.prisma.withTenant(tenantId, (tx) =>
      tx.product.create({
        // Asignación explícita de campos — nunca pasar data: dto
        data: {
          tenantId,
          name: dto.name,
          categoryId: dto.categoryId,
        },
      }),
    );

    await this.bumpListVersion(tenantId);
    return product;
  }

  async update(tenantId: string, id: string, dto: UpdateProductDto): Promise<Product> {
    const product = await this.prisma.withTenant(tenantId, async (tx) => {
      const updated = await tx.product.updateMany({
        where: { id, tenantId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
        },
      });
      if (updated.count === 0) throw new NotFoundException("Product not found");
      return tx.product.findFirstOrThrow({ where: { id, tenantId } });
    });

    await this.cache.del(`tenant:${tenantId}:product:${id}`);
    await this.bumpListVersion(tenantId);
    return product;
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.prisma.withTenant(tenantId, async (tx) => {
      const deleted = await tx.product.deleteMany({ where: { id, tenantId } });
      if (deleted.count === 0) throw new NotFoundException("Product not found");
    });
    await this.cache.del(`tenant:${tenantId}:product:${id}`);
    await this.bumpListVersion(tenantId);
  }
}
```

---

## Patrón Cache-Aside con helper reutilizable (API pública de `cache-manager` v6)

```typescript
// common/cache/cache.helper.ts
import { Inject, Injectable } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';

@Injectable()
export class CacheHelper {
  constructor(@Inject(CACHE_MANAGER) private readonly cache: Cache) {}

  async getOrSet<T>(
    key: string,
    fetcher: () => Promise<T>,
    ttlMs: number = 60_000,
  ): Promise<T> {
    const cached = await this.cache.get<T>(key);
    if (cached !== undefined && cached !== null) {
      return cached;
    }

    const fresh = await fetcher();
    if (fresh !== undefined && fresh !== null) {
      await this.cache.set(key, fresh, ttlMs);
    }

    return fresh;
  }

  async getNamespaceVersion(namespace: string): Promise<number> {
    return (await this.cache.get<number>(`ns:${namespace}:v`)) ?? 1;
  }

  async bumpNamespace(namespace: string, ttlMs = 24 * 60 * 60 * 1000): Promise<number> {
    const next = (await this.getNamespaceVersion(namespace)) + 1;
    await this.cache.set(`ns:${namespace}:v`, next, ttlMs);
    return next;
  }

  async invalidateMany(keys: string[]): Promise<void> {
    await Promise.all(keys.map((key) => this.cache.del(key)));
  }
}

// Uso en service (siempre con prefijo tenantId y namespace versionado):
async findAll(tenantId: string, filters: ProductFiltersDto): Promise<Product[]> {
  const version = await this.cacheHelper.getNamespaceVersion(`tenant:${tenantId}:products`);
  return this.cacheHelper.getOrSet(
    `tenant:${tenantId}:products:v${version}:${hashFilters(filters)}`,
    () =>
      this.prisma.withTenant(tenantId, (tx) =>
        tx.product.findMany({
          where: {
            tenantId,
            ...(filters.categoryId ? { categoryId: filters.categoryId } : {}),
          },
        }),
      ),
    5 * 60 * 1000,
  );
}
```

---

## TTL recomendados por tipo de dato

| Tipo de dato                   | TTL            | Razón                               |
| ------------------------------ | -------------- | ----------------------------------- |
| Catálogos (categorías, países) | 1-24 horas     | Casi nunca cambian                  |
| Listas de productos            | 5-15 minutos   | Cambian moderadamente               |
| Detalle de producto            | 1-5 minutos    | Puede cambiar por stock             |
| Usuario autenticado            | 5 minutos      | Balance seguridad/performance       |
| Configuración del tenant       | 1 hora         | Cambia raramente                    |
| Resultados de búsqueda         | 1-5 minutos    | Depende de la frecuencia de updates |
| Datos en tiempo real           | 0 (no cachear) | Siempre frescos                     |

---

## Cache en multi-tenant

```typescript
// Siempre incluir tenantId y versión de namespace en la cache key
const version = await this.cacheHelper.getNamespaceVersion(`tenant:${tenantId}:products`);
const cacheKey = `tenant:${tenantId}:products:v${version}:${hashFilters(filters)}`;

// Invalidar todo el listado del tenant sin usar KEYS ni acceder a internals de cache-manager
await this.cacheHelper.bumpNamespace(`tenant:${tenantId}:products`);
```

---

## Testing con cache mockeado (API pública de `cache-manager` v6)

```typescript
// products.service.spec.ts
describe("ProductsService", () => {
  let service: ProductsService;
  let cacheManager: jest.Mocked<Pick<Cache, "get" | "set" | "del">>;

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      providers: [
        ProductsService,
        {
          provide: CACHE_MANAGER,
          useValue: {
            get: jest.fn(),
            set: jest.fn(),
            del: jest.fn(),
          },
        },
        // ... otros providers
      ],
    }).compile();

    service = module.get(ProductsService);
    cacheManager = module.get(CACHE_MANAGER);
  });

  it("should return cached data on cache hit for the tenant", async () => {
    const cachedProducts = [{ id: "1", tenantId: "tenant-a", name: "Product" }];
    cacheManager.get
      .mockResolvedValueOnce(1) // versión de namespace
      .mockResolvedValueOnce(cachedProducts);

    const result = await service.findAll("tenant-a", {});

    expect(result).toEqual(cachedProducts);
    expect(cacheManager.get).toHaveBeenCalledWith("tenant:tenant-a:products:v");
  });

  it("should fetch from DB and cache on cache miss", async () => {
    cacheManager.get.mockResolvedValue(undefined);
    // ... mock prisma

    await service.findAll("tenant-a", {});

    expect(cacheManager.set).toHaveBeenCalled();
  });
});
```

---

## Errores comunes y soluciones

| Error                         | Causa                                     | Solución                                                              |
| ----------------------------- | ----------------------------------------- | --------------------------------------------------------------------- |
| Cache nunca expira            | TTL en segundos en vez de ms              | Usar milisegundos: `60 * 1000`                                        |
| Datos stale después de update | No invalidaste el cache                   | Llamar `cache.del()` en create/update/delete                          |
| Memory leak en Redis          | Keys sin TTL                              | Siempre pasar TTL, nunca `cache.set(key, value)` sin tercer parámetro |
| Cache key collision           | Keys muy genéricas                        | Incluir entidad, tenantId, y filtros en la key                        |
| Thundering herd               | Muchos requests simultáneos cuando expira | Usar lock distribuido o stale-while-revalidate                        |

---

## Checklist de implementación

- [ ] Instalar dependencias: `@nestjs/cache-manager`, `cache-manager`, `@keyv/redis`, `keyv`
- [ ] Configurar `CacheModule.registerAsync()` con Redis
- [ ] Crear `CacheHelper` para patrón cache-aside
- [ ] Definir TTLs por tipo de dato
- [ ] Implementar invalidación en create/update/delete
- [ ] Incluir `tenantId` en keys para multi-tenant
- [ ] Agregar tests con cache mockeado
- [ ] Monitorear hit rate en producción
