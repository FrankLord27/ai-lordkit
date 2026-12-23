# NestJS — Custom Decorators

**Fuente:** https://docs.nestjs.com/custom-decorators

## Crear decorador de parámetro (User decorator)

```typescript
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export const CurrentUser = createParamDecorator(
  (data: unknown, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);

// Uso en controller:
@Get('profile')
getProfile(@CurrentUser() user: User) {
  return user;
}
```

## Decorador con parámetro

```typescript
export const CurrentUser = createParamDecorator(
  (field: string | undefined, ctx: ExecutionContext) => {
    const request = ctx.switchToHttp().getRequest();
    const user = request.user;
    return field ? user?.[field] : user;
  },
);

// Uso:
@Get('profile')
getProfile(@CurrentUser() user: User) {}            // objeto completo

@Get('name')
getName(@CurrentUser('name') name: string) {}      // solo el campo name
```

## Decorador con Pipes

```typescript
import { ZodValidationPipe } from 'nestjs-zod';

@Get()
async findOne(@User(ZodValidationPipe) userEntity: UserDto) {}
```

## SetMetadata, Reflector y composición de decoradores de auth/roles

- **Decoradores y `RolesGuard` fail-closed (probados en CI):** usa `nestjs-security-hardening/examples/api/src/common/auth.decorators.ts` (`@Public`, `@AuthenticatedOnly`, `@Roles`) y `nestjs-security-hardening/examples/api/src/common/roles.guard.ts` (sincronizado en `nestjs-security-hardening/SKILL.md` §6–§7).
- **Composición con `applyDecorators`:** si compones `@Auth(...roles)` con `applyDecorators`, adjunta `AuthenticatedOnly()` cuando `roles.length === 0` para que no choque con `RolesGuard` fail-closed; para controladores compuestos usa guards globales (`APP_GUARD`) en lugar de repetir `@UseGuards`. Ver [NestJS Custom Decorators](https://docs.nestjs.com/custom-decorators#decorator-composition).
