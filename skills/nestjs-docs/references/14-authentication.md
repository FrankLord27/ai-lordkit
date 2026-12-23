# NestJS — Authentication (JWT)

**Fuente oficial:** https://docs.nestjs.com/security/authentication

## Instalación

```bash
pnpm add @nestjs/jwt @nestjs/passport passport passport-jwt argon2
pnpm add -D @types/passport-jwt
```

## Reglas y piezas canónicas (verificadas en CI)

- **Hashing de contraseñas:** usa `argon2id` (`nestjs-security-hardening/examples/api/src/common/password.ts`) y verifica contra un hash dummy en login para mitigar enumeración y timing attacks.
- **Access tokens (JWT):** firma con `JWT_ACCESS_SECRET` validado al arrancar (`ConfigService.getOrThrow`), vida máxima `15m`, fijando explícitamente `algorithms: ['HS256']` (o algoritmo asimétrico) y `ignoreExpiration: false` tanto en `JwtService.verifyAsync` como en `JwtStrategy`.
- **Guards globales deny-by-default:** registra `JwtAuthGuard`, `ThrottlerGuard` y `RolesGuard` como `APP_GUARD` en `AppModule` exigiendo `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)` en cada ruta (`nestjs-security-hardening/examples/api/src/common/roles.guard.ts` y `nestjs-security-hardening/examples/api/src/common/auth.decorators.ts`).
- **Creación/edición de usuarios:** sigue el patrón canónico único de `nestjs-security-hardening/examples/api/src/users/` (Zod 4 `.strict()`, asignación explícita, `withTenant()`, `USER_PUBLIC_SELECT` sin `passwordHash`), sincronizado en `nestjs-security-hardening/SKILL.md` §9.
- **Refresh tokens (opacos + SHA-256 + rotación atómica):** jamás uses `bcrypt` sobre JWT (trunca a 72 bytes). Usa `RefreshTokenService` (`nestjs-security-hardening/examples/api/src/auth/refresh-token.service.ts`, sincronizado en `nestjs-security-hardening/SKILL.md` §8) sobre un Redis standalone dedicado con `maxmemory-policy noeviction` y persistencia AOF. Ver [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).
