# NestJS — Authentication (Sesiones web en servidor y JWT para móvil/servicios)

**Fuente oficial:** https://docs.nestjs.com/security/authentication

> **Estándar del kit (`nestjs-security-hardening` §5–§8):** los proyectos **web** usan **sesión guardada en el servidor** (Redis) con cookie `HttpOnly`, `Secure` y `SameSite`, identificador opaco aleatorio guardado como hash SHA-256, rotación al entrar y al cambiar privilegios, caducidad por inactividad y absoluta, cierre de una y de todas las sesiones, y defensa CSRF por `Origin` (referencia ejecutable: `templates/app-web/apps/api/src/auth/`).
> **Esta guía de JWT aplica solo cuando hay app móvil o varios servicios que deben validar por su cuenta**, conservando refresh opaco rotado con detección de reutilización. Rol, estado y `tenantId` nunca vienen del cliente.

## Instalación (solo para casos JWT: app móvil o varios servicios)

```bash
pnpm add @nestjs/jwt @nestjs/passport passport passport-jwt argon2
pnpm add -D @types/passport-jwt
```

## Reglas y piezas canónicas (verificadas en CI)

- **Hashing de contraseñas:** usa `argon2id` (`nestjs-security-hardening/examples/api/src/common/password.ts`) y verifica contra un hash dummy en login para mitigar enumeración y timing attacks.
- **Access tokens (JWT, solo móvil/varios servicios):** firma con `JWT_ACCESS_SECRET` validado al arrancar (`ConfigService.getOrThrow`), vida máxima `15m`, fijando explícitamente `algorithms: ['HS256']` (o algoritmo asimétrico) y `ignoreExpiration: false` tanto en `JwtService.verifyAsync` como en `JwtStrategy`.
- **Guards globales deny-by-default:** en web registra `OriginGuard` → `SessionGuard` → `ThrottlerGuard` → `RolesGuard`; con JWT registra `JwtAuthGuard` → `ThrottlerGuard` → `RolesGuard` como `APP_GUARD` en `AppModule` exigiendo `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)` en cada ruta (`nestjs-security-hardening/examples/api/src/common/roles.guard.ts` y `nestjs-security-hardening/examples/api/src/common/auth.decorators.ts`).
- **Creación/edición de usuarios:** sigue el patrón canónico único de `nestjs-security-hardening/examples/api/src/users/` (Zod 4 `.strict()`, asignación explícita, `withTenant()`, `USER_PUBLIC_SELECT` sin `passwordHash`), sincronizado en `nestjs-security-hardening/SKILL.md` §9.
- **Refresh tokens (opacos + SHA-256 + rotación atómica):** jamás uses `bcrypt` sobre JWT (trunca a 72 bytes). Usa `RefreshTokenService` (`nestjs-security-hardening/examples/api/src/auth/refresh-token.service.ts`, sincronizado en `nestjs-security-hardening/SKILL.md` §8) sobre un Redis standalone dedicado con `maxmemory-policy noeviction` y persistencia AOF. Ver [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
