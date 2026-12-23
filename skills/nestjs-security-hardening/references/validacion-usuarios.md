# Validación, mass assignment y SQL

Parte de la skill `nestjs-security-hardening`; los números de sección son los de su índice y las rutas `examples/` salen de la carpeta de la skill.

## 9. Validación y mass assignment — patrón canónico de usuarios

> **Fuente única de verdad del kit.** Todas las guías que creen o editen usuarios apuntan aquí en lugar de duplicar el patrón. Los bloques siguientes están sincronizados literalmente con `examples/api/` (compilados y ejecutados en CI contra PostgreSQL 16).

Reglas no negociables:
- Todo input entra por un schema **Zod 4** por operación (`CreateUserSchema`, `UpdateUserSchema`) en `packages/contracts` (o `packages/shared-types` si el repo ya lo usa), convertido con `createZodDto` (`nestjs-zod`) y validado por `ZodValidationPipe` global (`APP_PIPE`).
- Todo schema de entrada usa **`.strict()`**: cualquier campo no declarado (`role`, `status`, `isActive`, `tenantId`, `permissions`) responde **400 Bad Request** en vez de ignorarse en silencio.
- **Nunca** `data: dto` ni `data: { ...dto }` hacia Prisma; asignar explícitamente campo a campo.
- Campos privilegiados (`role`, `status`, `isActive`, `tenantId`, `permissions`, `ownerId`) **jamás** vienen del cliente: siempre los fija el servidor desde la sesión verificada (o desde el JWT verificado en móvil/servicios) y reglas de negocio.
- Listados siempre paginados (`ListUsersQuerySchema`: 20 por defecto, 100 como máximo).
- Salida siempre con `select` explícito (`USER_PUBLIC_SELECT`): **nunca** devolver `passwordHash`, tokens ni secretos.

```ts
// sync:nestjs-security-hardening/examples/api/src/users/user.schemas.ts
import { z } from 'zod';

/**
 * Patrón canónico de usuarios (Zod 4 estricto por operación).
 * Ningún schema de entrada acepta role, status, isActive, tenantId ni permissions:
 * cualquier campo extra dispara 400 Bad Request vía ZodValidationPipe.
 */
export const CreateUserSchema = z
  .object({
    email: z.email().trim().toLowerCase().max(255),
    name: z.string().trim().min(2).max(100),
    password: z.string().min(12).max(128),
  })
  .strict();

export const UpdateUserSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
  })
  .strict();

/** Listado siempre paginado: 20 por página, 100 como máximo. */
export const ListUsersQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.uuid().optional(),
  })
  .strict();

export type CreateUserInput = z.infer<typeof CreateUserSchema>;
export type UpdateUserInput = z.infer<typeof UpdateUserSchema>;
export type ListUsersQuery = z.infer<typeof ListUsersQuerySchema>;
```

```ts
// sync:nestjs-security-hardening/examples/api/src/users/user.dto.ts
import { createZodDto } from 'nestjs-zod';
import { CreateUserSchema, ListUsersQuerySchema, UpdateUserSchema } from './user.schemas';

export class CreateUserDto extends createZodDto(CreateUserSchema) {}
export class UpdateUserDto extends createZodDto(UpdateUserSchema) {}
export class ListUsersQueryDto extends createZodDto(ListUsersQuerySchema) {}
```

```ts
// sync:nestjs-security-hardening/examples/api/src/users/users.service.ts
import { Injectable, NotFoundException } from '@nestjs/common';
import { hashPassword } from '../common/password';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserInput, ListUsersQuery, UpdateUserInput } from './user.schemas';

/**
 * Proyección explícita de salida: jamás incluye passwordHash.
 */
export const USER_PUBLIC_SELECT = {
  id: true,
  tenantId: true,
  email: true,
  name: true,
  role: true,
  status: true,
  isActive: true,
  permissions: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, input: CreateUserInput) {
    const passwordHash = await hashPassword(input.password);

    return this.prisma.withTenant(tenantId, (tx) =>
      tx.user.create({
        // Asignación explícita campo a campo; los privilegios siempre los fija el servidor.
        data: {
          tenantId,
          email: input.email,
          name: input.name,
          passwordHash,
          role: 'MEMBER',
          status: 'ACTIVE',
          isActive: true,
          permissions: [],
        },
        select: USER_PUBLIC_SELECT,
      }),
    );
  }

  /** Paginación por cursor: `id` desempata y evita repetir o saltar filas. */
  async findAll(tenantId: string, { limit, cursor }: ListUsersQuery) {
    const rows = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findMany({
        where: { tenantId },
        select: USER_PUBLIC_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
    );
    const items = rows.slice(0, limit);
    return { items, nextCursor: rows.length > limit ? items[items.length - 1].id : null };
  }

  async findById(tenantId: string, id: string) {
    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      }),
    );
    if (!user) throw new NotFoundException('Usuario no encontrado');
    return user;
  }

  async update(tenantId: string, id: string, input: UpdateUserInput) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id, tenantId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
      });
      if (updated.count === 0) {
        throw new NotFoundException('Usuario no encontrado');
      }
      const user = await tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      });
      if (!user) throw new NotFoundException('Usuario no encontrado');
      return user;
    });
  }
}
```

```ts
// sync:nestjs-security-hardening/examples/api/src/users/users.controller.ts
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { AuthenticatedOnly, Roles } from '../common/auth.decorators';
import { AuthenticatedRequest } from '../common/roles.guard';
import { CreateUserDto, ListUsersQueryDto, UpdateUserDto } from './user.dto';
import { UsersService } from './users.service';

@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @Roles('ADMIN')
  create(@Req() req: AuthenticatedRequest, @Body() dto: CreateUserDto) {
    return this.usersService.create(req.user!.tenantId, dto);
  }

  @Get()
  @Roles('ADMIN')
  findAll(@Req() req: AuthenticatedRequest, @Query() query: ListUsersQueryDto) {
    return this.usersService.findAll(req.user!.tenantId, query);
  }

  @Get('me')
  @AuthenticatedOnly()
  me(@Req() req: AuthenticatedRequest) {
    return { userId: req.user!.userId, tenantId: req.user!.tenantId };
  }

  /**
   * Ruta intencionalmente sin @Roles, @AuthenticatedOnly ni @Public
   * para verificar que RolesGuard falla cerrado (403).
   */
  @Get('undeclared-policy')
  undeclaredPolicy() {
    return { leaked: true };
  }

  @Get(':id')
  @Roles('ADMIN')
  findById(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.usersService.findById(req.user!.tenantId, id);
  }

  @Patch(':id')
  @Roles('ADMIN')
  update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.usersService.update(req.user!.tenantId, id, dto);
  }
}
```

> **Nota al copiar `UsersController`:** la ruta `GET /users/undeclared-policy` existe **exclusivamente** para la prueba E2E de `RolesGuard` fail-closed (verifica que una ruta sin metadato devuelve `403`); elimínala al copiar el controlador a una aplicación real.

**Pruebas obligatorias ejecutadas en CI:** ver `examples/api/src/users/users.service.unit.test.ts` (defensa en profundidad en el servicio aunque se omita Zod) y `examples/api/src/users.e2e.test.ts` (POST y PATCH rechazando con `400` `role`, `status`, `isActive`, `tenantId` y `permissions` y verificando la BD intacta).

## 10. SQL injection

- Permitido: métodos de Prisma y `$queryRaw` con template tag (parametriza solo).
- **Prohibido**: `$queryRawUnsafe`, `$executeRawUnsafe` y concatenar strings en SQL.
- `orderBy` o columnas dinámicas: validar contra una lista blanca con `z.enum([...])`.

Define un esquema Zod `.strict()` por operación. Nunca aceptes `Partial<User>` ni derives con `.partial()` entradas que contengan campos sensibles. Asigna campos explícitamente y usa un select público. `@Exclude` por sí solo no evita filtraciones.
