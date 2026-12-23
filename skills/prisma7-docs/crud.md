# 04 - CRUD Services and Controllers (Prisma 7)

> **Fuente única ejecutada en CI:** para crear, listar, consultar y editar usuarios en NestJS 11 + Prisma 7 sigue el patrón canónico probado contra PostgreSQL 16 en `tests/ejemplos/api/` (sincronizado en `skills/nestjs-security-hardening/SKILL.md` §9):
> - Schemas **Zod 4 `.strict()`** por operación (`tests/ejemplos/api/src/users/user.schemas.ts` y `user.dto.ts`) + `APP_PIPE` → `ZodValidationPipe`.
> - **Asignación explícita** campo a campo en `UsersService` (`tests/ejemplos/api/src/users/users.service.ts`), siempre dentro de `this.prisma.withTenant(tenantId, ...)` y devolviendo únicamente `USER_PUBLIC_SELECT` (sin `passwordHash`).
> - Controlador protegido por `RolesGuard` fail-closed (`tests/ejemplos/api/src/users/users.controller.ts` y `src/common/guards.ts`).

## Reglas de CRUD, errores y paginación en Prisma 7

- **Importación del cliente:** importa `Prisma` y `PrismaClient` desde `../generated/prisma/client` (nunca `@prisma/client` sin adapter).
- **Manejo de errores conocidos:** captura `Prisma.PrismaClientKnownRequestError` (`P2002` → `409 ConflictException`, `P2025` → `404 NotFoundException`) sin exponer `error.meta` ni detalles SQL ([Prisma Error Reference](https://www.prisma.io/docs/orm/reference/error-reference)).
- **Actualización y borrado seguros multi-tenant:** usa `updateMany`/`deleteMany` con `where: { id, tenantId }` dentro de `withTenant()` y comprueba `result.count === 0` → `404 NotFoundException`.
- **Paginación:** acota `take` (máximo 100), filtra por `tenantId` dentro de `withTenant()`, aplica `select` explícito y usa paginación por cursor en tablas grandes ([Prisma Pagination](https://www.prisma.io/docs/orm/prisma-client/queries/pagination)).
