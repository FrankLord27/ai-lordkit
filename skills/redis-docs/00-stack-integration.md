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
| Estructura de módulos, controllers, guards | **NestJS**   | `01-project-structure.md`, `02-modules.md`      |
| Validación de DTOs, pipes                  | **NestJS**   | `validation.md`, `pipes.md`                     |
| Queries a PostgreSQL                       | **Prisma 7** | `03-queries.md`, `04-relations.md`              |
| Transacciones de DB                        | **Prisma 7** | `05-transactions.md`                            |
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

> **Patrón ejecutado en CI (PostgreSQL 16 + Redis 7):** sigue la implementación probada con dos tenants en `skills/redis-docs/20-cache-patterns.md` (`tests/ejemplos/api/src/cache/user-cache.service.ts`), siempre con prefijo `tenant:${tenantId}:...`, `withTenant()` y proyección pública explícita (`select`). Para el patrón de invalidación por versión con `@nestjs/cache-manager` v3 (`Keyv`), ver `skills/nestjs-docs/references/21-caching-redis.md`.

---

## Flujo: Operación Async con Cola

```typescript
// ========================================
// CONTROLLER - Encolar trabajo
// ========================================

@Post('orders')
async createOrder(
  @CurrentUser() user: AuthUser,
  @Body() dto: CreateOrderDto,
): Promise<{ orderId: string }> {
  // 1. Crear orden en DB (Prisma) con tenantId y userId del JWT
  const order = await this.ordersService.create(user.tenantId, user.userId, dto);

  // 2. Encolar procesamiento async (BullMQ/Redis) incluyendo tenantId en el payload
  await this.ordersService.queueProcessing(user.tenantId, order.id);

  return { orderId: order.id };
}

// ========================================
// SERVICE - Crear + Encolar
// ========================================
// Ver: prisma7-skill/05-transactions.md
// Ver: redis-skill/23-queues-bullmq.md

@Injectable()
export class OrdersService {
  constructor(
    private prisma: PrismaService,
    @InjectQueue('orders') private ordersQueue: Queue,
  ) {}

  async create(
    tenantId: string,
    userId: string,
    dto: CreateOrderDto,
  ): Promise<Order> {
    // Nunca confiar en userId, price ni total enviados por el cliente:
    // obtener precios reales de BD y calcular totales en el servidor con Decimal.
    return this.prisma.withTenant(tenantId, async (tx) => {
      const productIds = dto.items.map((i) => i.productId);
      const products = await tx.product.findMany({
        where: { tenantId, id: { in: productIds } },
        select: { id: true, price: true },
      });
      const priceById = new Map(products.map((p) => [p.id, new Decimal(p.price)]));

      let total = new Decimal(0);
      const lineItems = dto.items.map((item) => {
        const unitPrice = priceById.get(item.productId);
        if (!unitPrice) throw new BadRequestException("Producto no encontrado");
        total = total.plus(unitPrice.mul(item.quantity));
        return {
          productId: item.productId,
          quantity: item.quantity,
          price: unitPrice.toFixed(2),
        };
      });

      const order = await tx.order.create({
        data: {
          tenantId,
          userId, // Siempre desde el JWT
          status: "pending",
          total: total.toFixed(2),
        },
      });

      await tx.orderItem.createMany({
        data: lineItems.map((item) => ({
          orderId: order.id,
          ...item,
        })),
      });

      return order;
    });
  }

  async queueProcessing(tenantId: string, orderId: string): Promise<void> {
    await this.ordersQueue.add('process', { tenantId, orderId }, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 1000 },
    });
  }
}

// ========================================
// PROCESSOR - Trabajo async
// ========================================
// Ver: redis-skill/23-queues-bullmq.md

@Processor('orders')
export class OrdersProcessor extends WorkerHost {
  constructor(
    private prisma: PrismaService,
    private paymentService: PaymentService,
    private emailService: EmailService,
  ) {
    super();
  }

  async process(job: Job<{ tenantId: string; orderId: string }>): Promise<void> {
    const { tenantId, orderId } = job.data;

    // 1. Obtener orden de DB dentro de withTenant()
    const order = await this.prisma.withTenant(tenantId, (tx) =>
      tx.order.findFirst({
        where: { id: orderId, tenantId },
        include: { user: { select: { id: true, email: true, name: true } }, items: true },
      }),
    );
    if (!order) return;

    await job.updateProgress(25);

    // 2. Procesar pago
    await this.paymentService.charge(order);

    await job.updateProgress(50);

    // 3. Actualizar estado en DB acotado al tenant
    await this.prisma.withTenant(tenantId, (tx) =>
      tx.order.updateMany({
        where: { id: orderId, tenantId },
        data: { status: 'paid', paidAt: new Date() },
      }),
    );

    await job.updateProgress(75);

    // 4. Enviar confirmación (otra cola)
    await this.emailService.queueConfirmation(order);

    await job.updateProgress(100);
  }
}
```

---

## Flujo: Sesiones + Auth

```typescript
// ========================================
// AUTH SERVICE
// ========================================
// Ver: redis-skill/11-hashes.md (sesiones)
// Ver: prisma7-skill/03-queries.md (usuario)

@Injectable()
export class AuthService {
  constructor(
    private prisma: PrismaService,
    private sessionService: SessionService,
    private jwtService: JwtService,
  ) {}

  async login(email: string, password: string): Promise<LoginResponse> {
    // 1. Buscar usuario en DB (Prisma)
    const user = await this.prisma.user.findUnique({
      where: { email, deletedAt: null },
      include: { tenant: true },
    });

    if (!user || !(await argon2.verify(user.passwordHash, password))) {
      throw new UnauthorizedException();
    }

    // 2. Crear sesión en Redis
    const sessionId = crypto.randomUUID();
    await this.sessionService.create(sessionId, {
      userId: user.id,
      email: user.email,
      role: user.role,
      tenantId: user.tenantId,
      permissions: user.permissions,
    });

    // 3. Generar JWT con sessionId
    const token = this.jwtService.sign({ sessionId });

    return { token, user: this.mapToDto(user) };
  }

  async logout(sessionId: string): Promise<void> {
    await this.sessionService.destroy(sessionId);
  }
}

// ========================================
// SESSION SERVICE (Redis Hash)
// ========================================
// Ver: redis-skill/11-hashes.md

@Injectable()
export class SessionService {
  private readonly IDLE_TTL = 24 * 60 * 60; // 24 horas de inactividad
  private readonly MAX_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000; // 7 días máximo absoluto (sin sesiones eternas)

  constructor(@Inject(REDIS_CLIENT) private redis: Redis) {}

  async create(sessionId: string, data: SessionData): Promise<void> {
    const key = `session:${sessionId}`;
    const createdAt = Date.now();
    await this.redis.hset(key, {
      userId: data.userId,
      email: data.email,
      role: data.role,
      tenantId: data.tenantId,
      permissions: JSON.stringify(data.permissions),
      createdAt: String(createdAt),
    });
    await this.redis.expire(key, this.IDLE_TTL);
  }

  async get(sessionId: string): Promise<SessionData | null> {
    const data = await this.redis.hgetall(`session:${sessionId}`);
    if (!data.userId) return null;
    const createdAt = Number(data.createdAt ?? 0);
    if (Date.now() - createdAt > this.MAX_ABSOLUTE_MS) {
      await this.destroy(sessionId);
      return null;
    }
    return {
      ...data,
      permissions: JSON.parse(data.permissions || "[]"),
    } as SessionData;
  }

  async refresh(sessionId: string): Promise<void> {
    const data = await this.redis.hget(`session:${sessionId}`, "createdAt");
    if (!data) return;
    const remainingSec = Math.floor(
      (Number(data) + this.MAX_ABSOLUTE_MS - Date.now()) / 1000,
    );
    if (remainingSec <= 0) {
      await this.destroy(sessionId);
      return;
    }
    await this.redis.expire(
      `session:${sessionId}`,
      Math.min(this.IDLE_TTL, remainingSec),
    );
  }

  async destroy(sessionId: string): Promise<void> {
    await this.redis.del(`session:${sessionId}`);
  }
}

// ========================================
// SESSION GUARD
// ========================================
// Ver: nestjs-skill/guards.md

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private sessionService: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const token = this.extractToken(request);

    if (!token) throw new UnauthorizedException();

    const { sessionId } = this.jwtService.verify(token);
    const session = await this.sessionService.get(sessionId);

    if (!session) throw new UnauthorizedException("Session expired");

    // Renovar TTL en cada request
    await this.sessionService.refresh(sessionId);

    // Adjuntar al request
    request.user = session;
    request.sessionId = sessionId;

    return true;
  }
}
```

---

## Invalidación de Cache al Actualizar DB

**El patrón más importante del stack:**

```typescript
// Ver: redis-skill/20-cache-patterns.md
// Ver: prisma7-skill/03-queries.md

@Injectable()
export class ProductsService {
  async update(
    tenantId: string,
    id: string,
    dto: UpdateProductDto,
  ): Promise<Product> {
    // 1. ACTUALIZAR DB (Prisma) con asignación explícita y filtro por tenantId
    // Para crear/editar usuarios sigue el patrón canónico en skills/nestjs-security-hardening/SKILL.md §9
    const product = await this.prisma.withTenant(tenantId, async (tx) => {
      const updated = await tx.product.updateMany({
        where: { id, tenantId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.description !== undefined ? { description: dto.description } : {}),
        },
      });
      if (updated.count === 0) throw new NotFoundException("Producto no encontrado");
      return tx.product.findFirstOrThrow({ where: { id, tenantId } });
    });

    // 2. INVALIDAR CACHES (Redis) acotado al tenant
    await Promise.all([
      this.cache.del(`tenant:${tenantId}:product:${id}`),
      this.cache.del(`tenant:${tenantId}:product:${id}:details`),
      this.invalidateTag(`tenant:${tenantId}:products`),
      this.invalidateTag(`tenant:${tenantId}:category:${product.categoryId}`),
    ]);

    // 3. NOTIFICAR OTROS SERVICIOS (opcional, Pub/Sub)
    await this.redis.publish(
      "cache:invalidate",
      JSON.stringify({
        entity: "product",
        tenantId,
        id,
      }),
    );

    return product;
  }
}
```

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
| Crear módulo NestJS   | NestJS          | `02-modules.md`        |
| Query con relaciones  | Prisma 7        | `04-relations.md`      |
| Transacción DB        | Prisma 7        | `05-transactions.md`   |
| Cachear response      | Redis           | `20-cache-patterns.md` |
| Crear cola de trabajo | Redis           | `23-queues-bullmq.md`  |
| Sesiones de usuario   | Redis           | `11-hashes.md`         |
| Rate limiting         | Redis           | `14-sorted-sets.md`    |
| Eventos real-time     | Redis           | `15-streams.md`        |
| Soft delete           | Prisma 7        | `soft-delete.md`       |
| Health checks         | Redis           | `42-monitoring.md`     |
