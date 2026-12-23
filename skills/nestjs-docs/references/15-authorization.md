# NestJS — Authorization (RBAC / CASL)

**Fuente oficial:** https://docs.nestjs.com/security/authorization

## RBAC fail-closed (implementación probada en CI)

- **Regla:** registra el guard de autenticación (`SessionGuard` en web, o `JwtAuthGuard` si hay app móvil/varios servicios) y `RolesGuard` globalmente con `APP_GUARD`; toda ruta debe declarar `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`. Si falta el decorador, `RolesGuard` deniega con `403 Forbidden`. Rol, estado y `tenantId` siempre se resuelven en el servidor, nunca del cliente.
- **Fuente única compilada y ejecutada en CI:** `nestjs-security-hardening/examples/api/src/common/auth.decorators.ts` y `nestjs-security-hardening/examples/api/src/common/roles.guard.ts` (sincronizado en `nestjs-security-hardening/SKILL.md` §6–§7).
- **Decorador compuesto `@Auth(...roles)`:** al componer con `applyDecorators`, adjunta `AuthenticatedOnly()` cuando no se pasan roles para no chocar con `RolesGuard` fail-closed.
- **Anti-IDOR:** el rol no basta; filtra siempre por `tenantId` (dentro de `withTenant()`) y propietario del recurso, devolviendo `404` cuando no pertenece al usuario/tenant.

## CASL (Claims-Based Access Control)

Para permisos finos por recurso/condición (ABAC/PBAC), usa `@casl/ability` v6 (`createMongoAbility` y `AbilityBuilder` — la clase `Ability` v5 está deprecada) junto con un `PoliciesGuard` fail-closed que verifique el `tenantId` del recurso. Ver [NestJS Authorization — CASL](https://docs.nestjs.com/security/authorization#integrating-casl) y [CASL Guide](https://casl.js.org/v6/en/guide/intro).
