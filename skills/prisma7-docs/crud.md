# 04 - CRUD Services and Controllers (Prisma 7)

> **Patrón canónico de usuarios (obligatorio):** para crear y editar usuarios (schemas Zod 4 `.strict()` por operación, asignación explícita en servidor sin `role`/`status`/`isActive`/`tenantId`/`permissions`, salida sin `passwordHash` y prueba de mass assignment) sigue la fuente única en `skills/nestjs-security-hardening/SKILL.md` (sección 9) y la demostración ejecutable en `tests/ejemplos/api/`. Aquí se muestra el patrón de manejo de errores Prisma 7 aplicado a ese estándar.

Note: Query patterns are the same as v6. The only difference is the import path for Prisma types (`../generated/prisma/client.js`).

## Full Service with Error Handling

```typescript
// src/users/users.service.ts
import {
  Injectable,
  NotFoundException,
  ConflictException,
} from "@nestjs/common";
import * as argon2 from "argon2";
import { CreateUserInput, UpdateUserInput } from "@repo/shared-types";
import { PrismaService } from "../prisma/prisma.service.js";
import { Prisma } from "../generated/prisma/client.js";

const USER_PUBLIC_SELECT = {
  id: true,
  tenantId: true,
  email: true,
  name: true,
  role: true,
  status: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  findAll(tenantId: string, params?: { skip?: number; take?: number }) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findMany({
        skip: params?.skip ?? 0,
        take: Math.min(params?.take ?? 20, 100),
        where: { tenantId },
        select: USER_PUBLIC_SELECT,
        orderBy: { createdAt: "desc" },
      }),
    );
  }

  async findOne(tenantId: string, id: string) {
    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      }),
    );
    if (!user) throw new NotFoundException(`User ${id} not found`);
    return user;
  }

  async create(tenantId: string, input: CreateUserInput) {
    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
    });
    try {
      return await this.prisma.withTenant(tenantId, (tx) =>
        tx.user.create({
          // Asignación explícita: jamás pasar el DTO crudo a Prisma
          data: {
            tenantId,
            email: input.email,
            name: input.name,
            passwordHash,
            role: "MEMBER",
            status: "ACTIVE",
            isActive: true,
          },
          select: USER_PUBLIC_SELECT,
        }),
      );
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2002"
      )
        throw new ConflictException("Email already in use");
      throw e;
    }
  }

  async update(tenantId: string, id: string, input: UpdateUserInput) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const result = await tx.user.updateMany({
        where: { id, tenantId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
      });
      if (result.count === 0) throw new NotFoundException(`User ${id} not found`);
      const user = await tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      });
      if (!user) throw new NotFoundException(`User ${id} not found`);
      return user;
    });
  }

  async remove(tenantId: string, id: string) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const result = await tx.user.deleteMany({ where: { id, tenantId } });
      if (result.count === 0) throw new NotFoundException(`User ${id} not found`);
    });
  }
}
```

## Controller

```typescript
// src/users/users.controller.ts
import {
  Controller,
  Get,
  Post,
  Body,
  Patch,
  Param,
  Delete,
  ParseUUIDPipe,
  Query,
  HttpCode,
  HttpStatus,
} from "@nestjs/common";
import { ApiTags, ApiBearerAuth } from "@nestjs/swagger";
import { CurrentUser, AuthUser } from "../common/decorators/current-user.decorator.js";
import { Roles } from "../common/guards/roles.guard.js";
import { CreateUserDto, UpdateUserDto } from "./dto/user.dto.js";
import { UsersService } from "./users.service.js";

@ApiTags("users")
@ApiBearerAuth()
@Controller("users")
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Post()
  @Roles("ADMIN")
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateUserDto) {
    return this.usersService.create(user.tenantId, dto);
  }

  @Get()
  @Roles("ADMIN")
  findAll(
    @CurrentUser() user: AuthUser,
    @Query("skip") skip?: string,
    @Query("take") take?: string,
  ) {
    return this.usersService.findAll(user.tenantId, {
      skip: skip ? Number(skip) : 0,
      take: take ? Number(take) : 20,
    });
  }

  @Get(":id")
  @Roles("ADMIN")
  findOne(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.usersService.findOne(user.tenantId, id);
  }

  @Patch(":id")
  @Roles("ADMIN")
  update(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
  ) {
    return this.usersService.update(user.tenantId, id, dto);
  }

  @Delete(":id")
  @Roles("ADMIN")
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentUser() user: AuthUser,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return this.usersService.remove(user.tenantId, id);
  }
}
```

## DTOs y validación (Zod 4 + nestjs-zod)

Ver schemas y DTOs canónicos (`CreateUserSchema`, `UpdateUserSchema` con `.strict()` y `createZodDto`) en `skills/nestjs-security-hardening/SKILL.md` (sección 9).

```bash
pnpm add zod nestjs-zod
```

app.module.ts:

```typescript
import { APP_PIPE } from "@nestjs/core";
import { ZodValidationPipe } from "nestjs-zod";

@Module({
  providers: [{ provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
```

## Pagination Patterns

Offset pagination:

```typescript
async paginate(page = 1, limit = 20) {
  const [data, total] = await this.prisma.$transaction([
    this.prisma.user.findMany({ skip: (page - 1) * limit, take: limit }),
    this.prisma.user.count(),
  ]);
  return { data, meta: { total, page, limit, lastPage: Math.ceil(total / limit) } };
}
```

Cursor pagination:

```typescript
async cursor(cursor?: number, take = 20) {
  return this.prisma.user.findMany({
    take,
    skip: cursor ? 1 : 0,
    cursor: cursor ? { id: cursor } : undefined,
    orderBy: { id: 'asc' },
  });
}
```
