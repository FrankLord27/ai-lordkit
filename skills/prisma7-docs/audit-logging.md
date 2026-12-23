# Prisma 7 — Audit Logging

Registrar automáticamente quién creó/modificó cada registro y cuándo.

---

## Campos de auditoría en el schema

```prisma
model Ticket {
  id          String   @id @default(uuid())
  title       String
  description String?
  status      Status   @default(OPEN)

  // Campos de auditoría
  createdAt   DateTime @default(now())
  createdById String
  createdBy   User     @relation("TicketsCreated", fields: [createdById], references: [id])

  updatedAt   DateTime @updatedAt
  updatedById String?
  updatedBy   User?    @relation("TicketsUpdated", fields: [updatedById], references: [id])

  // Multi-tenant
  tenantId    String
  tenant      Tenant   @relation(fields: [tenantId], references: [id])

  @@index([tenantId])
  @@index([createdById])
  @@map("tickets")
}

model User {
  id              String   @id @default(uuid())
  email           String   @unique

  // Relaciones inversas de auditoría
  ticketsCreated  Ticket[] @relation("TicketsCreated")
  ticketsUpdated  Ticket[] @relation("TicketsUpdated")

  @@map("users")
}
```

---

## Extensión de auditoría con $extends()

```typescript
// src/prisma/audit.extension.ts
import { UnauthorizedException } from "@nestjs/common";
import { Prisma } from "../generated/prisma/client.js";
import { ClsService } from "nestjs-cls";

// Modelos que requieren auditoría
const AUDITED_MODELS = ["Ticket", "Asset", "Comment"] as const;

export function auditExtension(cls: ClsService) {
  return Prisma.defineExtension({
    name: "audit",

    query: {
      $allModels: {
        // Inyectar createdById en create
        async create({ model, operation, args, query }) {
          if (AUDITED_MODELS.includes(model as any)) {
            const userId = cls.get("userId");
            const tenantId = cls.get("tenantId");

            if (userId) {
              args.data = {
                ...args.data,
                createdById: userId,
              };
            }

            // Fail-closed: exigir tenantId y sobrescribir SIEMPRE cualquier valor enviado por el cliente
            if (!tenantId) {
              throw new UnauthorizedException("Contexto de tenant obligatorio");
            }
            args.data = {
              ...args.data,
              tenantId,
            };
          }
          return query(args);
        },

        // Inyectar en createMany
        async createMany({ model, operation, args, query }) {
          if (AUDITED_MODELS.includes(model as any)) {
            const userId = cls.get("userId");
            const tenantId = cls.get("tenantId");
            if (!tenantId) {
              throw new UnauthorizedException("Contexto de tenant obligatorio");
            }

            if (Array.isArray(args.data)) {
              args.data = args.data.map((item) => ({
                ...item,
                ...(userId && { createdById: userId }),
                tenantId, // Sobrescribir siempre desde CLS
              }));
            }
          }
          return query(args);
        },

        // Inyectar updatedById en update
        async update({ model, operation, args, query }) {
          if (AUDITED_MODELS.includes(model as any)) {
            const userId = cls.get("userId");

            if (userId) {
              args.data = {
                ...args.data,
                updatedById: userId,
              };
            }
          }
          return query(args);
        },

        // Inyectar en updateMany
        async updateMany({ model, operation, args, query }) {
          if (AUDITED_MODELS.includes(model as any)) {
            const userId = cls.get("userId");

            if (userId) {
              args.data = {
                ...args.data,
                updatedById: userId,
              };
            }
          }
          return query(args);
        },
      },
    },
  });
}
```

---

## Configuración de Context Local Storage (CLS)

```bash
pnpm add nestjs-cls
```

```typescript
// app.module.ts
import { APP_INTERCEPTOR } from "@nestjs/core";
import { ClsModule } from "nestjs-cls";
import { AuditContextInterceptor } from "./common/interceptors/audit-context.interceptor";

@Module({
  imports: [
    ClsModule.forRoot({
      global: true,
      // El middleware solo crea el almacén ALS; req.user aún NO existe aquí porque el guard de auth (SessionGuard/JwtAuthGuard) corre después.
      middleware: { mount: true },
    }),
  ],
  providers: [
    // El Interceptor corre DESPUÉS de SessionGuard/JwtAuthGuard, cuando la identidad ya está verificada en servidor
    { provide: APP_INTERCEPTOR, useClass: AuditContextInterceptor },
  ],
})
export class AppModule {}
```

```typescript
// common/interceptors/audit-context.interceptor.ts
import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import { ClsService } from "nestjs-cls";
import { Observable } from "rxjs";

@Injectable()
export class AuditContextInterceptor implements NestInterceptor {
  constructor(private readonly cls: ClsService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = ctx.switchToHttp().getRequest();
    this.cls.set("userId", req.user?.userId ?? req.user?.sub);
    this.cls.set("tenantId", req.user?.tenantId);
    this.cls.set("ipAddress", req.ip);
    this.cls.set("userAgent", req.headers["user-agent"]);
    return next.handle();
  }
}
```

---

## Integración completa

```typescript
// src/prisma/prisma.service.ts
import { Injectable, OnModuleInit, OnModuleDestroy } from "@nestjs/common";
import { PrismaClient } from "../generated/prisma/client.js";
import { PrismaPg } from "@prisma/adapter-pg";
import { ClsService } from "nestjs-cls";
import pg from "pg";
import { softDeleteExtension } from "./soft-delete.extension";
import { auditExtension } from "./audit.extension";

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  public client: ReturnType<typeof this.createClient>;

  constructor(private readonly cls: ClsService) {
    this.client = this.createClient();
  }

  private createClient() {
    const pool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
    });

    const basePrisma = new PrismaClient({
      adapter: new PrismaPg(pool),
    });

    // Encadenar extensiones definidas con Prisma.defineExtension(...)
    return basePrisma
      .$extends(softDeleteExtension(basePrisma))
      .$extends(auditExtension(this.cls));
  }

  async onModuleInit() {
    await this.client.$connect();
  }

  async onModuleDestroy() {
    await this.client.$disconnect();
  }
}
```

---

## Tabla de Audit Log (historial completo)

Para auditoría más detallada, crear una tabla separada:

```prisma
model AuditLog {
  id         String   @id @default(uuid())
  tableName  String
  recordId   String
  action     Action
  oldValues  Json?
  newValues  Json?
  userId     String
  user       User     @relation(fields: [userId], references: [id])
  tenantId   String
  ipAddress  String?
  userAgent  String?
  createdAt  DateTime @default(now())

  @@index([tableName, recordId])
  @@index([userId])
  @@index([tenantId])
  @@index([createdAt])
  @@map("audit_logs")
}

enum Action {
  CREATE
  UPDATE
  DELETE
  RESTORE
}
```

### Extensión de audit log completo

```typescript
// src/prisma/audit-log.extension.ts
import { Prisma, PrismaClient } from "../generated/prisma/client.js";
import { ClsService } from "nestjs-cls";

const REDACTED_KEYS = new Set([
  "password",
  "passwordHash",
  "refreshToken",
  "mfaSecret",
  "secret",
  "apiKey",
]);

function redactSensitive(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(redactSensitive);
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([k, v]) => [
      k,
      REDACTED_KEYS.has(k) ? "[REDACTED]" : redactSensitive(v),
    ]),
  );
}

export function auditLogExtension(basePrisma: PrismaClient, cls: ClsService) {
  return Prisma.defineExtension({
    name: "auditLog",

    query: {
      $allModels: {
        async create({ model, args, query }) {
          if (model === "AuditLog") return query(args);
          const result = await query(args);

          await logAudit(basePrisma, cls, {
            tableName: model,
            recordId: (result as { id: string }).id,
            action: "CREATE",
            newValues: redactSensitive(result),
          });

          return result;
        },

        async update({ model, args, query }) {
          if (model === "AuditLog") return query(args);
          // En hooks `query`, `this` no es un model delegate; usar basePrisma con nombre en camelCase
          const delegate = (basePrisma as Record<string, any>)[
            model.charAt(0).toLowerCase() + model.slice(1)
          ];
          const oldRecord = await delegate?.findFirst({
            where: { ...args.where, tenantId: cls.get("tenantId") },
          });

          const result = await query(args);

          await logAudit(basePrisma, cls, {
            tableName: model,
            recordId: (result as { id: string }).id,
            action: "UPDATE",
            oldValues: redactSensitive(oldRecord),
            newValues: redactSensitive(result),
          });

          return result;
        },

        async delete({ model, args, query }) {
          if (model === "AuditLog") return query(args);
          const delegate = (basePrisma as Record<string, any>)[
            model.charAt(0).toLowerCase() + model.slice(1)
          ];
          const oldRecord = await delegate?.findFirst({
            where: { ...args.where, tenantId: cls.get("tenantId") },
          });

          const result = await query(args);

          await logAudit(basePrisma, cls, {
            tableName: model,
            recordId: (oldRecord as { id: string })?.id ?? "",
            action: "DELETE",
            oldValues: redactSensitive(oldRecord),
          });

          return result;
        },
      },
    },
  });
}

async function logAudit(
  prisma: PrismaClient,
  cls: ClsService,
  data: {
    tableName: string;
    recordId: string;
    action: "CREATE" | "UPDATE" | "DELETE" | "RESTORE";
    oldValues?: unknown;
    newValues?: unknown;
  },
) {
  const userId = cls.get<string | undefined>("userId");
  const tenantId = cls.get<string | undefined>("tenantId");
  const ipAddress = cls.get<string | undefined>("ipAddress");
  const userAgent = cls.get<string | undefined>("userAgent");

  if (!userId || !tenantId) return;

  await prisma.auditLog.create({
    data: {
      tableName: data.tableName,
      recordId: data.recordId,
      action: data.action,
      oldValues: data.oldValues
        ? JSON.parse(JSON.stringify(data.oldValues))
        : null,
      newValues: data.newValues
        ? JSON.parse(JSON.stringify(data.newValues))
        : null,
      userId,
      tenantId,
      ipAddress,
      userAgent,
    },
  });
}
```

---

## Consultar historial de auditoría (siempre filtrado por tenantId)

```typescript
// modules/audit/audit.service.ts
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  // Historial de un registro específico (acotado al tenant)
  async getRecordHistory(tenantId: string, tableName: string, recordId: string) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { tenantId, tableName, recordId },
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: "desc" },
      }),
    );
  }

  // Actividad de un usuario dentro del tenant
  async getUserActivity(tenantId: string, userId: string, limit = 50) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.auditLog.findMany({
        where: { tenantId, userId },
        orderBy: { createdAt: "desc" },
        take: Math.min(limit, 100),
      }),
    );
  }

  // Actividad reciente del tenant
  async getTenantActivity(tenantId: string, since: Date) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.auditLog.findMany({
        where: {
          tenantId,
          createdAt: { gte: since },
        },
        include: { user: { select: { name: true } } },
        orderBy: { createdAt: "desc" },
      }),
    );
  }

  // Ver cambios específicos de un campo
  async getFieldChanges(
    tenantId: string,
    tableName: string,
    recordId: string,
    fieldName: string,
  ) {
    const logs = await this.getRecordHistory(tenantId, tableName, recordId);

    return logs
      .filter((log) => {
        const oldVal = (log.oldValues as Record<string, unknown> | null)?.[fieldName];
        const newVal = (log.newValues as Record<string, unknown> | null)?.[fieldName];
        return oldVal !== newVal;
      })
      .map((log) => ({
        changedAt: log.createdAt,
        changedBy: log.user,
        oldValue: (log.oldValues as Record<string, unknown> | null)?.[fieldName],
        newValue: (log.newValues as Record<string, unknown> | null)?.[fieldName],
      }));
  }
}
```

---

## Setear contexto en el middleware

```typescript
// common/middleware/audit-context.middleware.ts
import { Injectable, NestMiddleware } from "@nestjs/common";
import { ClsService } from "nestjs-cls";
import { Request, Response, NextFunction } from "express";

@Injectable()
export class AuditContextMiddleware implements NestMiddleware {
  constructor(private readonly cls: ClsService) {}

  use(req: Request, res: Response, next: NextFunction) {
    // IP del cliente (considerando proxies)
    const ip = req.headers["x-forwarded-for"] || req.socket.remoteAddress;
    this.cls.set("ipAddress", Array.isArray(ip) ? ip[0] : ip);

    // User agent
    this.cls.set("userAgent", req.headers["user-agent"]);

    next();
  }
}
```

---

## Checklist

- [ ] Agregar campos `createdAt`, `createdById`, `updatedAt`, `updatedById`
- [ ] Configurar nestjs-cls para contexto de request
- [ ] Implementar extensión de auditoría
- [ ] Crear tabla AuditLog para historial completo
- [ ] API para consultar historial de cambios
- [ ] Limpiar logs viejos periódicamente (GDPR)
