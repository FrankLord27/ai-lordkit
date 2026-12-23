# Backend — NestJS 11 + Prisma + Redis + JWT

> ⚠️ **Prisma 7:** los ejemplos con `new PrismaClient()` / `extends PrismaClient` asumen el setup v7 con **driver adapter** (`@prisma/adapter-pg`) y `prisma.config.ts` — sin adapter NO compilan. Setup completo en `prisma7-docs`.

---

## Arquitectura de módulos

Cada dominio de negocio es un módulo autónomo. Un módulo no importa a otro directamente. Si dos módulos necesitan comunicarse, se expone el servicio y se importa el módulo, no el servicio directamente.

### Estructura de un módulo

```
modules/[dominio]/
├── [dominio].module.ts       ← Registra controllers, providers, imports
├── [dominio].controller.ts   ← HTTP: recibe, delega, retorna
├── [dominio].service.ts      ← Lógica de negocio + orquestación
├── repositories/
│   └── [entidad].repository.ts  ← Solo Prisma. Sin lógica.
└── dto/
    ├── create-[entidad].dto.ts
    ├── update-[entidad].dto.ts
    └── search-[entidad].dto.ts
```

### Responsabilidades por capa

**Controller — solo HTTP:**

```typescript
// ✅ Correcto — delega todo al service
@Post('search')
async search(@Body() dto: SearchItemsDto) {
  return this.itemsService.search(dto);
}

// ❌ Incorrecto — lógica de negocio en el controller
@Post('search')
async search(@Body() dto: SearchItemsDto) {
  const cacheKey = `search:${JSON.stringify(dto)}`;
  const cached = await this.redis.get(cacheKey);
  if (cached) return JSON.parse(cached);
  // ... esto va en el Service
}
```

**Service — orquesta lógica y cache:**

```typescript
@Injectable()
export class ItemsService {
  constructor(
    private readonly itemRepository: ItemRepository,
    private readonly redisService: RedisService,
  ) {}

  async search(tenantId: string, dto: SearchItemsDto) {
    const cacheKey = `tenant:${tenantId}:search:items:${hashFilters(dto)}`;

    const cached = await this.redisService.get(cacheKey);
    if (cached) return cached;

    const results = await this.itemRepository.findAvailable(tenantId, dto);
    await this.redisService.set(cacheKey, results, 300);

    return results;
  }
}
```

**Repository — solo Prisma:**

```typescript
@Injectable()
export class ItemRepository {
  constructor(private readonly prisma: PrismaService) {}

  // Métodos claros y enfocados — sin lógica de negocio
  async findAvailable(filters: SearchItemsDto) {
    return this.prisma.item.findMany({
      where: {
        status: "ACTIVE",
        price: filters.maxPrice ? { lte: filters.maxPrice } : undefined,
      },
      include: { images: { orderBy: { order: "asc" } } },
    });
  }

  async findById(id: string) {
    return this.prisma.item.findUnique({
      where: { id },
      include: { category: true, images: true },
    });
  }

  // Para operaciones críticas: transacción atómica con asignación explícita
  async createWithStock(tenantId: string, input: CreateItemData) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const item = await tx.item.create({
        data: {
          tenantId,
          name: input.name,
          price: input.price,
          categoryId: input.categoryId,
        },
      });
      await tx.inventory.create({
        data: { tenantId, itemId: item.id, quantity: input.stock },
      });
      return item;
    });
  }
}
```

---

## main.ts — configuración global completa

Este archivo va igual en todo proyecto desde el día 1:

```typescript
import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { SwaggerModule, DocumentBuilder } from "@nestjs/swagger";
import helmet from "helmet";
import { AppModule } from "./app.module";
import { HttpExceptionFilter } from "./common/filters/http-exception.filter";
import { TransformInterceptor } from "./common/interceptors/transform.interceptor";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  const logger = new Logger("Bootstrap");

  // Seguridad HTTP — siempre primero
  app.use(helmet());
  app.enableCors({
    origin: process.env.FRONTEND_URL,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  });

  // Prefijo global
  app.setGlobalPrefix("api/v1");

  // Validación global: registrar ZodValidationPipe en AppModule con APP_PIPE (ver nestjs-security-hardening §2 y §9)

  // Errores normalizados y respuesta envuelta en { data }
  app.useGlobalFilters(new HttpExceptionFilter());
  app.useGlobalInterceptors(new TransformInterceptor());

  // Swagger solo fuera de producción (o detrás de auth)
  if (process.env.NODE_ENV !== "production") {
    const config = new DocumentBuilder()
      .setTitle("API")
      .setDescription("Descripción de la API")
      .setVersion("1.0")
      .addBearerAuth()
      .build();
    SwaggerModule.setup("docs", app, SwaggerModule.createDocument(app, config));
  }

  const port = process.env.PORT ?? 3001;
  await app.listen(port);
  logger.log(`API corriendo en http://localhost:${port}/api/v1`);
}

bootstrap();
```

---

## ExceptionFilter — errores normalizados

Todos los errores retornan la misma estructura. El frontend siempre sabe qué esperar.

```typescript
// common/filters/http-exception.filter.ts
import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import { Request, Response } from "express";

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? exception.message
        : "Error interno del servidor";

    const routePath = req.route?.path ? `${req.baseUrl}${req.route.path}` : req.path;
    this.logger.error(`${req.method} ${routePath} → ${status}: ${message}`);

    res.status(status).json({
      statusCode: status,
      message,
      error: HttpStatus[status],
      timestamp: new Date().toISOString(),
      path: routePath,
    });
  }
}
```

## TransformInterceptor — respuesta envuelta en { data }

```typescript
// common/interceptors/transform.interceptor.ts
import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from "@nestjs/common";
import { Observable } from "rxjs";
import { map } from "rxjs/operators";

@Injectable()
export class TransformInterceptor<T> implements NestInterceptor<
  T,
  { data: T }
> {
  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<{ data: T }> {
    return next.handle().pipe(map((data) => ({ data })));
  }
}
```

---

## DTOs con Zod 4 + nestjs-zod

> Para crear y editar usuarios usa el patrón canónico único de `skills/nestjs-security-hardening/SKILL.md` (sección 9).

```typescript
// dto/search-items.dto.ts
import { z } from "zod";
import { createZodDto } from "nestjs-zod";

export const SearchItemsSchema = z
  .object({
    locationId: z.uuid(),
    maxPrice: z.coerce.number().min(0).optional(),
    category: z.enum(["category_a", "category_b"]).optional(),
  })
  .strict();

export class SearchItemsDto extends createZodDto(SearchItemsSchema) {}

// Paginación reutilizable — importar en cualquier módulo que liste
export const PaginationSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export class PaginationDto extends createZodDto(PaginationSchema) {}
```

---

## Prisma — patrones y buenas prácticas

### Schema — reglas fijas

```prisma
model Item {
  id          String      @id @default(uuid())    // ← Siempre UUID
  name        String
  price       Decimal     @db.Decimal(10, 2)       // ← Decimal para dinero, nunca Float
  status      ItemStatus  @default(ACTIVE)
  categoryId  String
  createdAt   DateTime    @default(now())           // ← Siempre timestamps
  updatedAt   DateTime    @updatedAt

  category    Category    @relation(fields: [categoryId], references: [id])
  images      ItemImage[]

  @@index([categoryId, status])   // ← Índice en columnas WHERE frecuentes
  @@index([createdAt])
}

enum ItemStatus {
  ACTIVE
  INACTIVE
  ARCHIVED
}
```

### PrismaService (Prisma 7 con `@prisma/adapter-pg` y `withTenant`)

> **Fuente única ejecutada en CI:** usa `tests/ejemplos/api/src/prisma/prisma.service.ts` (sincronizado en `skills/fullstack/references/multi-tenant.md`). En Prisma 7 es obligatorio `@prisma/adapter-pg` e importar desde `../generated/prisma/client.js`.

### Mapper — nunca exponer entidades de Prisma directamente

```typescript
// mappers/item.mapper.ts
import { Item, ItemImage } from "../generated/prisma/client.js";

type ItemWithImages = Item & { images: ItemImage[] };

export class ItemMapper {
  static toDto(item: ItemWithImages) {
    return {
      id: item.id,
      name: item.name,
      price: item.price.toFixed(2), // Decimal → string exacto (nunca Number/float para dinero)
      status: item.status,
      images: item.images.map((img) => ({ url: img.url, order: img.order })),
      createdAt: item.createdAt.toISOString(),
      // ❌ Nunca incluir: internalNotes, costPrice, campos sensibles
    };
  }
}
```

### Paginación estándar en repository

```typescript
async findAll({ page = 1, limit = 20 }: PaginationDto) {
  const skip = (page - 1) * limit;
  const [data, total] = await Promise.all([
    this.prisma.item.findMany({ skip, take: limit, orderBy: { createdAt: 'desc' } }),
    this.prisma.item.count(),
  ]);
  return {
    data: data.map(ItemMapper.toDto),
    total,
    page,
    limit,
    hasNextPage: skip + limit < total,
  };
}
```

---

## Redis — cache patterns

### RedisService

```typescript
// redis/redis.service.ts
import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from "@nestjs/common";
import Redis from "ioredis";

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private client: Redis;
  private readonly logger = new Logger(RedisService.name);

  onModuleInit() {
    this.client = new Redis({
      host: process.env.REDIS_HOST ?? "localhost",
      port: Number(process.env.REDIS_PORT ?? 6379),
    });
    this.client.on("error", (err) => this.logger.error("Redis error:", err));
  }

  async onModuleDestroy() {
    await this.client.quit();
  }

  async get<T>(key: string): Promise<T | null> {
    const value = await this.client.get(key);
    return value ? JSON.parse(value) : null;
  }

  async set(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    const serialized = JSON.stringify(value);
    if (ttlSeconds) {
      await this.client.setex(key, ttlSeconds, serialized);
    } else {
      await this.client.set(key, serialized);
    }
  }

  async del(key: string): Promise<void> {
    await this.client.del(key);
  }

  async delByPattern(pattern: string): Promise<void> {
    let cursor = "0";
    do {
      const [nextCursor, keys] = await this.client.scan(
        cursor,
        "MATCH",
        pattern,
        "COUNT",
        100,
      );
      cursor = nextCursor;
      if (keys.length) await this.client.del(...keys);
    } while (cursor !== "0");
  }
}
```

### TTLs recomendados

| Tipo de dato                                | TTL               |
| ------------------------------------------- | ----------------- |
| Búsquedas de catálogo                       | 5 minutos (300s)  |
| Datos de un item específico                 | 10 minutos (600s) |
| Perfil de usuario                           | 1 minuto (60s)    |
| Listas de referencia (ciudades, categorías) | 1 hora (3600s)    |
| Datos en tiempo real                        | No cachear        |

### Invalidación de cache al mutar

```typescript
// En el service, al crear/actualizar/eliminar un item:
async createItem(tenantId: string, dto: CreateItemDto) {
  const item = await this.itemRepository.create(tenantId, dto);
  // Invalida únicamente el caché del tenant afectado
  await this.redis.delByPattern(`tenant:${tenantId}:search:items:*`);
  return ItemMapper.toDto(item);
}
```

---

## JWT + Passport — Auth completa

### Flujo de tokens

```
POST /api/v1/auth/login
  → Valida credenciales
  → Genera Access Token (15 min) — retorna en JSON
  → Genera Refresh Token (7 días) — guarda en cookie httpOnly
  → Guarda Refresh Token en Redis (para invalidación en logout)

Requests autenticados:
  → Header: Authorization: Bearer <access_token>
  → Guard JwtAuthGuard verifica y decodifica

Access Token expirado:
  → POST /api/v1/auth/refresh
  → Lee cookie httpOnly con refresh token
  → Verifica contra Redis
  → Retorna nuevo Access Token

POST /api/v1/auth/logout:
  → Elimina Refresh Token de Redis
  → Limpia cookie
```

### Guard reutilizable

```typescript
// common/guards/jwt-auth.guard.ts
import { Injectable } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";

@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {}
```

### Decorator @CurrentUser

```typescript
// common/decorators/current-user.decorator.ts
import { createParamDecorator, ExecutionContext } from "@nestjs/common";

export interface UserPayload {
  sub: string;
  email: string;
  role: string;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): UserPayload => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
```

### Uso en controller

```typescript
@Get('profile')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
getProfile(@CurrentUser() user: UserPayload) {
  return this.usersService.findById(user.sub);
}
```

---

## Configuración de variables de entorno con Zod

```typescript
// config/configuration.ts
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  PORT: z.string().default("3001"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL es requerido"),
  REDIS_HOST: z.string().default("localhost"),
  REDIS_PORT: z.string().default("6379"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET debe tener mínimo 32 caracteres"),
  JWT_EXPIRES_IN: z.string().default("15m"),
  REFRESH_TOKEN_EXPIRES_IN: z.string().default("7d"),
  FRONTEND_URL: z.string().url("FRONTEND_URL debe ser una URL válida"),
});

const parsed = EnvSchema.safeParse(process.env);

// Si falta una variable, la app no inicia — falla rápido y claro
if (!parsed.success) {
  console.error("❌ Variables de entorno inválidas:");
  console.error(parsed.error.format());
  process.exit(1);
}

export const configuration = () => ({
  port: parseInt(parsed.data.PORT, 10),
  database: { url: parsed.data.DATABASE_URL },
  redis: {
    host: parsed.data.REDIS_HOST,
    port: parseInt(parsed.data.REDIS_PORT, 10),
  },
  jwt: {
    secret: parsed.data.JWT_SECRET,
    expiresIn: parsed.data.JWT_EXPIRES_IN,
    refreshExpiresIn: parsed.data.REFRESH_TOKEN_EXPIRES_IN,
  },
  frontendUrl: parsed.data.FRONTEND_URL,
  isProduction: parsed.data.NODE_ENV === "production",
});
```

---

## Buenas prácticas Backend

- **Helmet + CORS en main.ts desde el día 1** — no es seguridad de "fase 2", es el piso mínimo.
- **ZodValidationPipe global + schemas `.strict()`** — rechaza con 400 cualquier propiedad no declarada (ver `skills/nestjs-security-hardening/SKILL.md` §9).
- **Nunca `any` en TypeScript** — usa los tipos generados por Prisma 7 (`../generated/prisma/client.js`).
- **Nunca exponer entidades de Prisma directamente** — siempre pasar por Mapper.
- **Decimal para dinero** — nunca Float. `@db.Decimal(10, 2)` en Prisma.
- **UUID como primary key** — nunca IDs numéricos autoincrementales.
- **Índices en columnas WHERE** — definirlos en el schema desde la primera migration.
- **Transacciones para operaciones compuestas** — si dos operaciones deben ser atómicas, usar `prisma.$transaction`.
- **Logger de NestJS** — usar `new Logger(ClassName.name)` en cada service. Nunca `console.log` en producción.
- **Módulos autónomos** — si un módulo necesita algo de otro, importa el módulo y usa lo que expone, no el servicio directamente.
