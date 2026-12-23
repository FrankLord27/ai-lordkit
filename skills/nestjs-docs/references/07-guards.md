# NestJS — Guards

**Fuente oficial:** https://docs.nestjs.com/guards

## Concepto

Un Guard es una clase `@Injectable()` que implementa `CanActivate` para decidir si una request puede ejecutar el route handler (autenticación/autorización). Se ejecuta **después** de Middleware y **antes** de Interceptors y Pipes.

|                               | Middleware         | Guard                     |
| ----------------------------- | ------------------ | ------------------------- |
| Sabe qué handler se ejecutará | ❌                 | ✅ (via ExecutionContext) |
| Acceso a metadata del handler | ❌                 | ✅ (via Reflector)        |
| Detiene la request            | Solo con res.end() | Excepción o `false`       |

## Reglas obligatorias del kit (implementación probada en CI)

- **Registro global con DI (`APP_GUARD`):** registra `JwtAuthGuard` antes que `ThrottlerGuard` y `RolesGuard` en `AppModule` (`tests/ejemplos/api/src/app.module.ts`) para que apliquen en producción y E2E.
- **Auth deny-by-default:** verifica JWT con `algorithms: ['HS256']`, `ignoreExpiration: false` y `JWT_ACCESS_SECRET` vía `ConfigService.getOrThrow`; solo permite omitir auth cuando la ruta declara explícitamente `@Public()`.
- **RBAC fail-closed:** toda ruta debe declarar `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`; si falta metadato de autorización, `RolesGuard` lanza `403 ForbiddenException`.
- **`401` vs `403`:** retornar `false` en un Guard lanza `403 ForbiddenException`; para falta de token o token inválido lanza explícitamente `401 UnauthorizedException`.
- **Fuente única compilada y ejecutada en CI:** `tests/ejemplos/api/src/common/auth.decorators.ts` y `tests/ejemplos/api/src/common/guards.ts` (sincronizados en `skills/nestjs-security-hardening/SKILL.md` §6–§7). Ver también [NestJS Guards](https://docs.nestjs.com/guards) y [NestJS Execution Context](https://docs.nestjs.com/fundamentals/execution-context).
