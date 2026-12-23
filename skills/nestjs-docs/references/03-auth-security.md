# NestJS — Autenticación y Seguridad

> **Regla de fuente única (ejemplos ejecutados y compilados en CI):** no dupliques implementaciones parciales de autenticación, rotación de sesiones ni RBAC. Usa las piezas probadas e instaladas en `nestjs-security-hardening/examples/api/` y sincronizadas en `nestjs-security-hardening/SKILL.md`:

## 1. Stack y dependencias

- **Hashing de contraseñas:** `argon2` (`argon2id`, estándar del kit; ver `nestjs-security-hardening/examples/api/src/common/password.ts`).
- **JWT + Passport:** `@nestjs/passport`, `@nestjs/jwt`, `passport`, `passport-jwt` fijando siempre `algorithms: ["HS256"]` (o el algoritmo asimétrico elegido) y `secretOrKey` desde `ConfigService.getOrThrow("JWT_ACCESS_SECRET")`. Ver [NestJS Authentication](https://docs.nestjs.com/security/authentication).
- **Rate limiting y cabeceras:** `@nestjs/throttler` (`skills/nestjs-docs/references/24-rate-limiting.md`) y `helmet` (`skills/nestjs-docs/references/16-security-web.md`).

```bash
pnpm add @nestjs/passport @nestjs/jwt passport passport-jwt argon2 @nestjs/throttler helmet
pnpm add -D @types/passport-jwt
```

---

## 2. Registro, Login y Creación de Usuarios

- **Patrón canónico ejecutado en CI:** valida entrada con Zod 4 `.strict()` por operación (`nestjs-security-hardening/examples/api/src/users/user.schemas.ts`), asigna cada campo explícitamente en `UsersService` (`nestjs-security-hardening/examples/api/src/users/users.service.ts`) dentro de `withTenant()` y proyecta únicamente campos públicos (`USER_PUBLIC_SELECT`, nunca `passwordHash`). Ver `nestjs-security-hardening/SKILL.md` §9.
- **Anti-enumeración:** en login devuelve siempre el mismo error (`401 Unauthorized`) y compara contra un hash dummy `argon2id` cuando el email no existe ([OWASP Authentication Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)).
- **Resolución de tenant:** en rutas públicas (`/auth/login`, `/auth/register`), deriva `tenantId` de host/subdominio o invitación firmada, nunca de un campo arbitrario editable del body.

---

## 3. Refresh Tokens (opacos + SHA-256 + Lua atómico)

- **Nunca** firmes un refresh token con el mismo secreto del access token ni hagas `GET` + `DEL` separados en Redis.
- Usa la implementación probada contra Redis 7 real en CI: `nestjs-security-hardening/examples/api/src/auth/refresh-token.service.ts` (sincronizada en `nestjs-security-hardening/SKILL.md` §8) sobre un Redis standalone dedicado con `maxmemory-policy noeviction` y AOF activo. Ver [OWASP Session Management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

---

## 4. Guards JWT y RBAC Fail-Closed

- **Regla deny-by-default:** registra `JwtAuthGuard` y `RolesGuard` globalmente con `APP_GUARD` (con `JwtAuthGuard` antes que `ThrottlerGuard` y `RolesGuard`). Toda ruta debe declarar `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`; si falta, `RolesGuard` responde `403 Forbidden`.
- **Implementación probada en CI:** `nestjs-security-hardening/examples/api/src/common/roles.guard.ts` y `nestjs-security-hardening/examples/api/src/common/auth.decorators.ts` (sincronizado en `nestjs-security-hardening/SKILL.md` §6–§7). Ver [NestJS Guards](https://docs.nestjs.com/guards) y [NestJS Authorization](https://docs.nestjs.com/security/authorization).

---

## 5. Rate Limiting, Helmet y CORS

- Configura contadores separados por IP y por usuario (`skills/nestjs-docs/references/24-rate-limiting.md` y `skills/blindar/references/chequeos.md` §2).
- Activa `helmet()`, desactiva `x-powered-by` y usa una lista blanca estricta de orígenes en `enableCors` (`skills/nestjs-docs/references/16-security-web.md`).

---

## 6. DTOs de autenticación (Zod 4 + `nestjs-zod`)

Define schemas `.strict()` independientes por operación (`RegisterSchema`, `LoginSchema`) y usa `createZodDto` con `APP_PIPE` → `ZodValidationPipe`. Ver `skills/nestjs-security-hardening/SKILL.md` §9 y [Zod v4 Documentation](https://zod.dev/).
