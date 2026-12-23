# NestJS — Validation (Zod 4 + nestjs-zod)

> **Estándar del kit:** en código nuevo usa **Zod 4 + `nestjs-zod`** (`ZodValidationPipe` + `createZodDto` + `.strict()`). Para crear y editar usuarios sigue el patrón canónico único en `nestjs-security-hardening/SKILL.md` (sección 9) y `nestjs-security-hardening/examples/api/`.

## Setup global (RECOMENDADO)

```typescript
// app.module.ts — registrar como APP_PIPE para que aplique también en tests e2e
import { Module } from "@nestjs/common";
import { APP_PIPE } from "@nestjs/core";
import { ZodValidationPipe } from "nestjs-zod";

@Module({
  providers: [{ provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
```

## Dependencias

```bash
pnpm add zod nestjs-zod
```

## Schemas y DTOs estrictos por operación

- Define un schema separado por operación (nunca reutilices el schema de creación con `.partial()` si contiene campos inmutables o sensibles).
- Agrega **`.strict()`** siempre: cualquier propiedad no declarada (`role`, `status`, `isActive`, `tenantId`, `permissions`) devuelve **400 Bad Request**.
- Para usuarios (`CreateUserSchema`, `UpdateUserSchema` y su prueba de mass assignment), usa directamente `skills/nestjs-security-hardening/SKILL.md` (sección 9).

```typescript
import { z } from "zod";
import { createZodDto } from "nestjs-zod";

export const AddressSchema = z
  .object({
    street: z.string().trim().min(2).max(120),
    city: z.string().trim().min(2).max(80),
    country: z.string().length(2),
  })
  .strict();

export const CreateCustomerSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    email: z.email().trim().toLowerCase().max(255),
    phone: z.string().regex(/^\+1(809|829|849)\d{7}$/).optional(),
    address: AddressSchema,
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  })
  .strict();

export class CreateCustomerDto extends createZodDto(CreateCustomerSchema) {}
```

## Arrays de objetos

```typescript
export const BulkCreateCustomersSchema = z
  .object({
    items: z.array(CreateCustomerSchema).min(1).max(100),
  })
  .strict();

export class BulkCreateCustomersDto extends createZodDto(
  BulkCreateCustomersSchema,
) {}
```

## Composición segura de schemas

```typescript
// Solo picks explícitos — nunca incluir campos privilegiados ni passwordHash
export const UpdateCustomerSchema = CreateCustomerSchema.pick({
  name: true,
  phone: true,
  address: true,
})
  .partial()
  .strict();

export class UpdateCustomerDto extends createZodDto(UpdateCustomerSchema) {}
```

## Validación manual (fuera de pipe)

```typescript
const parsed = CreateCustomerSchema.safeParse(rawInput);
if (!parsed.success) {
  throw new BadRequestException(parsed.error.flatten());
}
const input = parsed.data;
```

## Validaciones personalizadas (`.refine` / `.superRefine`)

```typescript
export const PasswordSchema = z
  .string()
  .min(12, "Mínimo 12 caracteres")
  .max(128, "Máximo 128 caracteres")
  .refine(
    (v) => /[A-Z]/.test(v) && /[a-z]/.test(v) && /\d/.test(v),
    "Debe contener mayúscula, minúscula y número",
  );
```

## Respuestas seguras y equivalencias para migrar desde `class-validator` / `class-transformer`

En proyectos legados que migran a Zod 4 + `nestjs-zod`:

| Patrón legado (`class-validator` / `class-transformer`) | Equivalente en Zod 4 + Prisma 7 |
| ------------------------------------------------------- | ------------------------------- |
| Grupos de validación (`groups: ["create"]` / `["update"]`) | Schemas separados por operación (`CreateXSchema`, `UpdateXSchema`) con `.strict()` o `z.discriminatedUnion(...)` |
| `@Exclude()` + `ClassSerializerInterceptor` | `select` explícito en Prisma (`USER_PUBLIC_SELECT`) + DTO/Mapper de salida; jamás depender de ocultar campos en la entidad completa |
| `@Expose()` en respuesta | Schema de salida Zod o tipo explícito devuelto por el Mapper (`Pick`/objeto literal) |
| `@Transform(({ value }) => ...)` | `.trim()`, `.toLowerCase()` o `.transform(...)` en el schema Zod |
| `@Type(() => Number)` / `@Type(() => Date)` | `z.coerce.number()` / `z.coerce.date()` (o `z.iso.datetime()` en Zod 4) |

Ver el patrón canónico completo de usuarios en `skills/nestjs-security-hardening/SKILL.md` §9.
