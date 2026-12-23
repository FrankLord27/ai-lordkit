# Integración Óptima: NestJS 11 + Prisma 7

Este documento muestra cómo integrar NestJS 11 y Prisma 7 de manera óptima, aprovechando lo mejor de cada tecnología para crear una arquitectura robusta, mantenible y eficiente.

---

## Arquitectura de capas

```
┌─────────────────────────────────────────────────────────────┐
│                        Controller                            │
│  - Recibe HTTP requests                                      │
│  - Valida DTOs (ZodValidationPipe + nestjs-zod)              │
│  - Delega al Service                                         │
│  - NO conoce Prisma directamente                             │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                         Service                              │
│  - Lógica de negocio                                         │
│  - Orquesta Repository + otros services                      │
│  - Maneja transacciones                                      │
│  - Transforma entidades a DTOs de respuesta                  │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                       Repository                             │
│  - Acceso a datos via Prisma                                 │
│  - Queries optimizadas                                       │
│  - Retorna entidades Prisma                                  │
│  - Encapsula complejidad de queries                          │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                      PrismaService                           │
│  - Cliente Prisma 7 con driver adapter                       │
│  - Extensiones ($extends): soft delete, audit                │
│  - Singleton global (@Global)                                │
└─────────────────────────────────────────────────────────────┘
```

---

## PrismaService completo (Prisma 7)

> **Fuente canónica ejecutada en CI:** usa `nestjs-security-hardening/examples/api/src/prisma/prisma.service.ts` (`PrismaClient` con `@prisma/adapter-pg` y `withTenant()` fail-closed). Para extensiones adicionales (`softDelete`, `audit`), encadena objetos creados con `Prisma.defineExtension(...)` (nunca pases el resultado de `$extends()` a otro `$extends()`) y sobrescribe siempre `tenantId` desde el contexto verificado fallando si falta; ver `prisma7-docs/soft-delete.md`, `prisma7-docs/audit-logging.md` y [Prisma Client Extensions](https://www.prisma.io/docs/orm/prisma-client/client-extensions).

---

## PrismaModule global

```typescript
// src/prisma/prisma.module.ts
import { Global, Module } from "@nestjs/common";
import { PrismaService } from "./prisma.service";

@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
```

---

## Repository, Service y Controller (reglas de arquitectura con Prisma 7)

- **Repository:** encapsula todas las consultas dentro de `this.prisma.withTenant(tenantId, tx => ...)` (`nestjs-security-hardening/examples/api/src/prisma/prisma.service.ts`), asigna cada campo explícitamente en `create`/`updateMany` (nunca `data: dto`), verifica `count === 0` → `NotFoundException` y selecciona solo columnas públicas en relaciones (`select: { id: true, name: true }`, nunca `include: { assignee: true }` con `passwordHash`).
- **Service:** orquesta lógica de negocio y transacciones compuestas dentro de la misma callback `withTenant(tenantId, async (tx) => ...)` y transforma resultados mediante mappers/proyecciones explícitas (ver `nestjs-security-hardening/examples/api/src/users/users.service.ts`).
- **Controller:** recibe HTTP con guards globales (`OriginGuard` + `SessionGuard` en web, o `JwtAuthGuard` en móvil/servicios, seguidos de `ThrottlerGuard` + `RolesGuard` fail-closed, `@Roles(...)` / `@AuthenticatedOnly()`), valida `@Param('id', ParseUUIDPipe)` y `@Body()` vía `APP_PIPE` (`ZodValidationPipe` + schemas Zod 4 `.strict()`), lee `tenantId` resuelto en el servidor desde la sesión activa (o del JWT verificado en móvil/servicios) vía `@CurrentUser()` y delega al Service (ver `nestjs-security-hardening/examples/api/src/users/users.controller.ts`). Rol, estado y `tenantId` nunca vienen del cliente.
- **Documentación oficial:** [NestJS + Prisma Guide](https://www.prisma.io/docs/guides/nestjs) y [Prisma Transactions](https://www.prisma.io/docs/orm/prisma-client/queries/transactions).

---

## Module completo

```typescript
// modules/tickets/tickets.module.ts
import { Module } from "@nestjs/common";
import { TicketsController } from "./tickets.controller";
import { TicketService } from "./services/ticket.service";
import { TicketRepository } from "./repositories/ticket.repository";

@Module({
  controllers: [TicketsController],
  providers: [TicketService, TicketRepository],
  exports: [TicketService],
})
export class TicketsModule {}
```

---

## DTOs con Zod (compartidos con frontend)

```typescript
// packages/shared-types/src/tickets.ts
import { z } from "zod";

export const CreateTicketSchema = z.object({
  title: z.string().min(3).max(200),
  description: z.string().max(5000).optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).default("MEDIUM"),
  assigneeId: z.string().uuid().optional(),
});

export const UpdateTicketSchema = CreateTicketSchema.partial().extend({
  status: z.enum(["OPEN", "IN_PROGRESS", "WAITING", "CLOSED"]).optional(),
});

export type CreateTicketInput = z.infer<typeof CreateTicketSchema>;
export type UpdateTicketInput = z.infer<typeof UpdateTicketSchema>;
```

```typescript
// modules/tickets/dto/create-ticket.dto.ts
import { createZodDto } from "nestjs-zod";
import { CreateTicketSchema } from "@repo/shared-types";

export class CreateTicketDto extends createZodDto(CreateTicketSchema) {}
```

---

## Manejo de errores Prisma → NestJS

```typescript
// common/filters/prisma-exception.filter.ts
import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpStatus,
} from "@nestjs/common";
import { Prisma } from "../../generated/prisma/client.js";
import { Response } from "express";

@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaExceptionFilter implements ExceptionFilter {
  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = "Database error";
    let code = exception.code;

    switch (exception.code) {
      case "P2002": // Unique constraint
        status = HttpStatus.CONFLICT;
        const field = (exception.meta?.target as string[])?.[0] ?? "field";
        message = `A record with this ${field} already exists`;
        break;

      case "P2025": // Record not found
        status = HttpStatus.NOT_FOUND;
        message = "Record not found";
        break;

      case "P2003": // Foreign key constraint
        status = HttpStatus.BAD_REQUEST;
        message = "Related record not found";
        break;

      case "P2014": // Required relation violation
        status = HttpStatus.BAD_REQUEST;
        message = "Required relation is missing";
        break;
    }

    response.status(status).json({
      statusCode: status,
      error: HttpStatus[status],
      message,
      code,
      timestamp: new Date().toISOString(),
    });
  }
}
```

---

## Resumen de responsabilidades

| Capa              | NestJS                           | Prisma                           |
| ----------------- | -------------------------------- | -------------------------------- |
| **Controller**    | Routing, validación, decoradores | -                                |
| **Service**       | Lógica de negocio, orquestación  | Transacciones ($transaction)     |
| **Repository**    | -                                | Queries, include/select, filtros |
| **PrismaService** | Lifecycle (OnModuleInit)         | Cliente, extensiones, pool       |
| **DTOs**          | Zod 4 + `nestjs-zod` (`.strict()`) | -                                |
| **Errores**       | ExceptionFilter                  | PrismaClientKnownRequestError    |
| **Auth context**  | Guards, decoradores              | $extends (audit)                 |
| **Multi-tenant**  | Middleware, CLS                  | $extends (filtro automático)     |

---

## Checklist de integración

- [ ] PrismaService con driver adapter y extensiones
- [ ] PrismaModule global
- [ ] Repository por cada dominio
- [ ] Service con lógica de negocio
- [ ] Controller solo routing/validación
- [ ] DTOs compartidos con frontend (Zod)
- [ ] PrismaExceptionFilter global
- [ ] nestjs-cls para contexto (userId, tenantId)
- [ ] Transacciones en operaciones compuestas
- [ ] Soft delete via $extends
- [ ] Audit automático via $extends
