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

- **Registro global con DI (`APP_GUARD`) en producción:** en web (estándar por defecto), registra `OriginGuard` → `SessionGuard` (antes que el throttler para que exista la identidad verificada) → `ThrottlerGuard` → `RolesGuard`; solo si hay app móvil o varios servicios con JWT, usa `JwtAuthGuard` en lugar de `SessionGuard` (`nestjs-security-hardening` §5–§7).
- **Auth deny-by-default:** en web, `SessionGuard` valida la cookie opaca contra Redis y comprueba estado/rol/tenant en el servidor (referencia: `templates/app-web/apps/api/src/auth/session.guard.ts`); con JWT (móvil/servicios), verifica `algorithms: ['HS256']` (o asimétrico), `ignoreExpiration: false` y `JWT_ACCESS_SECRET` vía `ConfigService.getOrThrow`. Solo permite omitir auth cuando la ruta declara explícitamente `@Public()`. Rol, estado y `tenantId` nunca vienen del cliente.
- **RBAC fail-closed:** toda ruta debe declarar `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`; si falta metadato de autorización, `RolesGuard` lanza `403 ForbiddenException`.
- **`401` vs `403`:** retornar `false` en un Guard lanza `403 ForbiddenException`; para falta de token o token inválido lanza explícitamente `401 UnauthorizedException`.
- **Fuente única compilada y ejecutada en CI:** `nestjs-security-hardening/examples/api/src/common/auth.decorators.ts` y `nestjs-security-hardening/examples/api/src/common/roles.guard.ts` (sincronizado en `nestjs-security-hardening/SKILL.md` §6–§7). **Nota sobre el arnés de demo:** `nestjs-security-hardening/examples/api/src/app.module.ts` y `demo-auth.guard.ts` usan `DemoAuthGuard` (`x-test-user`, sin `JwtAuthGuard` ni `ThrottlerGuard`) solo para pruebas E2E autocontenidas; en producción sustitúyelo siempre por la cadena real indicada arriba. Ver [NestJS Guards](https://docs.nestjs.com/guards) y [NestJS Execution Context](https://docs.nestjs.com/fundamentals/execution-context).
