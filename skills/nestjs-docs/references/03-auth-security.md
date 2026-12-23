# NestJS — Autenticación y Seguridad

> **Regla de fuente única (ejemplos ejecutados y compilados en CI):** no dupliques implementaciones parciales de autenticación, rotación de sesiones ni RBAC. Usa las piezas probadas e instaladas en `nestjs-security-hardening/examples/api/` y sincronizadas en `nestjs-security-hardening/SKILL.md`:

## 1. Stack y dependencias

> **Regla única de auth del kit (`nestjs-security-hardening` §5–§8):** en proyectos web usa **sesión guardada en el servidor** (Redis standalone `noeviction` + AOF) con cookie `HttpOnly`, `Secure` (`__Host-` en producción) y `SameSite=Strict`, ID opaco aleatorio guardado como hash SHA-256, rotación al entrar y al cambiar privilegios, caducidad por inactividad y absoluta, cierre de una y de todas las sesiones, y defensa CSRF por `Origin` (`OriginGuard`). Referencia ejecutable: `templates/app-web/apps/api/src/auth/`.
> Usa **JWT + Passport** **solo** cuando hay app móvil o varios servicios que deben validar por su cuenta, conservando refresh opaco rotado con detección de reutilización. Rol, estado y `tenantId` nunca vienen del cliente.

- **Hashing de contraseñas:** `argon2` (`argon2id`, estándar del kit; ver `nestjs-security-hardening/examples/api/src/common/password.ts`, o `crypto.argon2` nativo en Node 24).
- **Sesiones web (por defecto):** `ioredis` + `cookie-parser` + `OriginGuard` + `SessionGuard` (ver `templates/app-web/apps/api/src/auth/`).
- **JWT + Passport (solo app móvil o varios servicios):** `@nestjs/passport`, `@nestjs/jwt`, `passport`, `passport-jwt` fijando siempre `algorithms: ["HS256"]` (o el algoritmo asimétrico elegido) y `secretOrKey` desde `ConfigService.getOrThrow("JWT_ACCESS_SECRET")`. Ver [NestJS Authentication](https://docs.nestjs.com/security/authentication).
- **Rate limiting y cabeceras:** `@nestjs/throttler` (`skills/nestjs-docs/references/24-rate-limiting.md`) y `helmet` (`skills/nestjs-docs/references/16-security-web.md`).

```bash
# Base (web con sesiones en servidor)
pnpm add argon2 @nestjs/throttler helmet cookie-parser ioredis
pnpm add -D @types/cookie-parser

# Solo si hay app móvil o varios servicios que validan JWT por su cuenta
pnpm add @nestjs/passport @nestjs/jwt passport passport-jwt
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

## 4. Guards de autenticación y RBAC Fail-Closed

- **Regla deny-by-default:** registra los guards globalmente con `APP_GUARD`:
  - **Web (por defecto):** `OriginGuard` → `SessionGuard` (valida cookie opaca en servidor, comprueba estado activo y adjunta `{ userId, role, tenantId }`) → `ThrottlerGuard` → `RolesGuard`.
  - **Móvil o varios servicios (JWT):** `JwtAuthGuard` → `ThrottlerGuard` → `RolesGuard`.
  Toda ruta debe declarar `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`; si falta, `RolesGuard` responde `403 Forbidden`. Rol, estado y `tenantId` nunca vienen del cliente.
- **Implementación probada en CI:** `nestjs-security-hardening/examples/api/src/common/roles.guard.ts` y `nestjs-security-hardening/examples/api/src/common/auth.decorators.ts` (sincronizado en `nestjs-security-hardening/SKILL.md` §6–§7). Ver [NestJS Guards](https://docs.nestjs.com/guards) y [NestJS Authorization](https://docs.nestjs.com/security/authorization).

---

## 5. Rate Limiting, Helmet y CORS

- Configura contadores separados por IP y por usuario (`skills/nestjs-docs/references/24-rate-limiting.md` y `skills/blindar/references/chequeos.md` §2).
- Activa `helmet()`, desactiva `x-powered-by` y usa una lista blanca estricta de orígenes en `enableCors` (`skills/nestjs-docs/references/16-security-web.md`).

---

## 6. DTOs de autenticación (Zod 4 + `nestjs-zod`)

Define schemas `.strict()` independientes por operación (`RegisterSchema`, `LoginSchema`) y usa `createZodDto` con `APP_PIPE` → `ZodValidationPipe`. Ver `skills/nestjs-security-hardening/SKILL.md` §9 y [Zod v4 Documentation](https://zod.dev/).
