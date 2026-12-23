# NestJS — Pipes

**Fuente:** https://docs.nestjs.com/pipes

## Concepto

Un Pipe es una clase `@Injectable()` que implementa `PipeTransform`. Se ejecuta ANTES del route handler y sirve para:

- **Transformación**: convertir datos de entrada (ej: string → number)
- **Validación**: evaluar datos; si son inválidos lanzar excepción

## Built-in Pipes (de @nestjs/common)

```typescript
ValidationPipe; // valida DTOs con class-validator
ParseIntPipe; // string → number (entero)
ParseFloatPipe; // string → number (float)
ParseBoolPipe; // string → boolean
ParseArrayPipe; // string → array
ParseUUIDPipe; // valida UUID
ParseEnumPipe; // valida enum
DefaultValuePipe; // valor por defecto si undefined/null
ParseFilePipe; // validación de archivos
ParseDatePipe; // string → Date
```

## Binding pipes en parámetros

```typescript
// Por clase (Nest instancia)
@Get(':id')
findOne(@Param('id', ParseIntPipe) id: number) {
  return this.catsService.findOne(id);
}

// Por instancia (configuración custom)
@Get(':id')
findOne(
  @Param('id', new ParseIntPipe({ errorHttpStatusCode: HttpStatus.NOT_ACCEPTABLE }))
  id: number,
) {}

// UUID
@Get(':uuid')
findOne(@Param('uuid', new ParseUUIDPipe()) uuid: string) {}

// Query param
@Get()
findAll(@Query('id', ParseIntPipe) id: number) {}
```

## ZodValidationPipe — Uso global (ESTÁNDAR DEL KIT)

> **Patrón canónico de usuarios:** ver `nestjs-security-hardening/SKILL.md` (sección 9) y `nestjs-security-hardening/examples/api/`. No usar `class-validator` ni `ValidationPipe` en código nuevo.

```typescript
// app.module.ts — aplicar globalmente con APP_PIPE
import { APP_PIPE } from "@nestjs/core";
import { ZodValidationPipe } from "nestjs-zod";

@Module({
  providers: [{ provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
```

## DTOs con Zod 4 + nestjs-zod

```typescript
import { z } from "zod";
import { createZodDto } from "nestjs-zod";

export const CreateCatSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    age: z.number().int().min(0).max(40),
    breed: z.string().trim().max(80).optional(),
  })
  .strict();

export class CreateCatDto extends createZodDto(CreateCatSchema) {}
```

## Validación de arrays

```typescript
export const CreateCatsBulkSchema = z
  .object({
    items: z.array(CreateCatSchema).min(1).max(100),
  })
  .strict();

export class CreateCatsBulkDto extends createZodDto(CreateCatsBulkSchema) {}

@Post()
createBulk(@Body() dto: CreateCatsBulkDto) {}
```

## Custom Pipe

```typescript
import { PipeTransform, Injectable, ArgumentMetadata, BadRequestException } from '@nestjs/common';

@Injectable()
export class ParsePositiveIntPipe implements PipeTransform<string, number> {
  transform(value: string, metadata: ArgumentMetadata): number {
    const val = parseInt(value, 10);
    if (isNaN(val) || val <= 0) {
      throw new BadRequestException(`"${value}" is not a positive integer`);
    }
    return val;
  }
}

// Uso:
@Get(':id')
findOne(@Param('id', ParsePositiveIntPipe) id: number) {}
```

## DefaultValuePipe

```typescript
@Get()
findAll(
  @Query('page', new DefaultValuePipe(1), ParseIntPipe) page: number,
  @Query('limit', new DefaultValuePipe(10), ParseIntPipe) limit: number,
) {}
```
