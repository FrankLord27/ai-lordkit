---
name: nestjs-security-hardening
description: "Seguridad de backend NestJS con código probado. Úsala al crear o revisar un backend y al tocar auth, sesiones, permisos, validación, multi-tenant, cifrado, archivos, rate limit o logs."
---

# NestJS Security Hardening

Objetivo: que todo backend NestJS salga con una base de seguridad **igual o superior a Laravel de fábrica**, más lo que Laravel no impone: denegar por defecto, validar el entorno al arrancar, aislar tenants, rotar refresh con detección de reuso y ocultar datos en logs.

Stack: NestJS 11 + Express, TypeScript strict, Prisma 7 + PostgreSQL, Redis y Zod con `nestjs-zod` (nunca class-validator en código nuevo). Con otro ORM o Fastify, adapta los equivalentes sin bajar el nivel.

**Nunca bajes un control para "que funcione".** Si algo choca, explica el riesgo y propón la alternativa segura.

## Modos de uso

1. **Proyecto nuevo:** lee las cinco referencias y aplica las secciones en orden.
2. **Módulo nuevo:** secciones 6 a 10, y 11 si hay varios tenants.
3. **Revisión:** recorre el checklist y reporta cada punto como OK / FALTA / RIESGO, con archivo y línea. Abre la referencia del punto antes de darlo por bueno.

## Índice: lee la referencia antes de escribir código de ese tema

| Secciones | Tema | Archivo |
|---|---|---|
| 1, 2, 3, 15, 16 | Entorno validado, bootstrap, errores, logs y auditoría, operación, dependencias, mapa Laravel → NestJS | `references/arranque-y-operacion.md` |
| 4, 5, 12, 13, 14 | Rate limiting, CSRF, cifrado, URLs firmadas, archivos | `references/web-y-archivos.md` |
| 6, 7, 8 | Regla única de auth, orden de guards, `RolesGuard`, IDOR, contraseñas, sesiones, refresh, reset | `references/auth.md` |
| 9, 10 | Patrón canónico de usuarios, mass assignment, inyección SQL | `references/validacion-usuarios.md` |
| 11 | `withTenant`, RLS y permisos de PostgreSQL | `references/multi-tenant.md` |

Cuando otra guía diga `nestjs-security-hardening` §N, busca aquí el archivo de esa sección. El código de `examples/` se compila y prueba en CI: cópialo de ahí, no lo reescribas.

## Regla única de autenticación (resumen; manda `references/auth.md`)

- **Web, por defecto:** sesión guardada en el servidor (Redis con `noeviction` y AOF) y cookie `HttpOnly`, `Secure`, `SameSite=Strict`. Identificador opaco de 256 bits guardado como hash SHA-256, rotación al entrar y al cambiar privilegios, 15 min de acceso, 24 h de inactividad y 7 días como máximo. Referencia ejecutable: `templates/app-web/apps/api/src/auth/`.
- **JWT, solo con app móvil o varios servicios que validan por su cuenta:** acceso ≤ 15 min con algoritmo fijado y refresh opaco rotado en Redis con detección de reutilización.
- **Siempre:** rol, estado y `tenantId` nunca vienen del cliente. Toda ruta declara `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`; si falta, `RolesGuard` responde 403.
- **Orden de guards:** web `OriginGuard` → `SessionGuard` → `ThrottlerGuard` → `RolesGuard`; JWT `JwtAuthGuard` → `ThrottlerGuard` → `RolesGuard`.
- **Nunca** copies `DemoAuthGuard` ni la ruta `undeclared-policy` de `examples/` a una aplicación real: existen solo para las pruebas.

## Checklist de revisión

Reportar cada punto como OK / FALTA / RIESGO:

1. Entorno validado con Zod; app no arranca con secretos débiles.
2. Helmet, `x-powered-by` desactivado, límite de body, `trust proxy` correcto.
3. CORS con lista blanca; nunca `*` con credenciales.
4. `ZodValidationPipe` global; schemas de entrada `.strict()`; cero DTOs nuevos con class-validator.
5. Filtro global que oculta errores 500.
6. Throttler global + límite estricto en endpoints de auth.
7. Guard de autenticación global (`SessionGuard` en web; `JwtAuthGuard` solo en móvil/varios servicios) + `RolesGuard` fail-closed; cada `@Public()` está justificado.
8. Chequeo de dueño y tenant en todo acceso por id (sin IDOR); rol, estado y tenant nunca vienen del cliente.
9. argon2id; login resistente a timing; mensajes genéricos.
10. En web: sesión guardada en servidor (ID opaco aleatorio en hash SHA-256, rotación al entrar y al cambiar privilegios, caducidad por inactividad y absoluta, cierre de una y de todas las sesiones, cookie `HttpOnly`/`Secure`/`SameSite`). En móvil/servicios (JWT): access ≤ 15 min + refresh opaco rotado en Redis con detección de reuso.
11. Defensa CSRF por `Origin` (`OriginGuard`) + `SameSite` en toda auth por cookies.
12. Sin `$queryRawUnsafe` ni SQL concatenado.
13. Sin mass assignment; respuestas con `select` explícito.
14. RLS activo en tablas multi-tenant; usuario de BD sin superusuario.
15. Datos sensibles cifrados con AES-256-GCM.
16. Archivos validados por tamaño y tipo real, nombres UUID, almacenamiento privado.
17. Logs con redacción; auditoría de acciones sensibles.
18. `pnpm audit --prod` limpio.
