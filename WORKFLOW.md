# Flujo para tareas 🟡 y 🔴

Las 🟢 van directo a construir y pasan solo los checks técnicos de la Fase 4.

## Fase 0: riesgo

- 🟢 **Bajo:** copy y retoques en una pantalla que ya existe, componentes sin estado.
- 🟡 **Medio:** CRUD, formularios, integraciones y toda pantalla nueva (ficha aprobada antes de programar: `ui-ux-polish`).
- 🔴 **Alto:** dinero, auth, multi-tenant, migraciones de schema, infraestructura, datos sensibles.

En 🔴 es obligatorio que otra persona o agente revise el trabajo (`security-auditor` o `code-reviewer`). Sin revisión independiente queda PENDIENTE, incluso en `ahorro`, modo directo o una CLI sin subagents.

## Fase 1: contexto

1. `AGENTS.md`/`CLAUDE.md` del repo, `docs/METODO.md` y `docs/ETAPAS.md` si existen.
2. `package.json`, configuración y un ejemplo del patrón que vas a repetir (controller, DTO, query o componente). El plan sale del código real, no de la memoria.
3. La skill que toca según la tabla de `CLAUDE.md` §2. De cada skill con `references/` lee solo las referencias de lo que vas a tocar.

## Fase 2: plan

Visible al usuario, en bullets: archivos, endpoints/componentes/migraciones, riesgos y tests. Con más de 3 archivos, espera confirmación.

| Decisión | Qué haces |
|---|---|
| Hay 2+ caminos válidos | Opciones en 1 línea, recomendación y pregunta |
| Es un detalle que se revierte fácil | Asumir y decirlo al final |
| El repo ya tiene convención | Seguirla sin preguntar |
| Una regla del repo choca con la skill | Decir el choque y preguntar |

## Fase 3: construir

- Solo lo del plan. Lo que habría que refactorizar se anota, no se toca.
- Dinero, permisos, efectos en BD o multi-tenant: test que falla primero (`CLAUDE.md` §8), con el runner que ya tenga el proyecto.
- Sin `any`, `console.log` olvidados ni secretos en el código.

## Fase 4: puerta (pasa o no pasa)

**Siempre**
- [ ] Tipos, linter, tests existentes y nuevos, y build de producción si aplica.
- [ ] Sin secretos en logs ni en respuestas de error.

**Si tocó backend**
- [ ] Toda entrada validada con Zod `.strict()`; autorización comprobada, no solo sesión.
- [ ] `tenantId` en cada query, middleware activo y sin fugas entre tenants.
- [ ] 🔴: checklist de `nestjs-security-hardening` sin FALTA ni RIESGO.

**Si cambió composición, componentes o estados de la UI** (un retoque de texto o color solo se mira)
- [ ] `ui-check.mjs` sale con 0 (con 3 hay avisos: PENDIENTE hasta revisarlos) y capturas miradas.
- [ ] Código repasado contra las guías web (`ui-ux-polish`, `guias-web.md`).
- [ ] Cinco preguntas "no parece IA" respondidas y revisión por un modelo de otra familia; sin él queda PENDIENTE, no aprobado.
- [ ] Teclado y foco probados a mano.

**Si cierra un bloque o módulo**
- [ ] `/blindar` sin críticos ni altos abiertos.

Si algo falla, no se entrega: se corrige y se repite la puerta; si el problema es de diseño, vuelve a la Fase 2.

## Fase 5: entrega

Qué se hizo, qué se asumió, qué quedó fuera o sin comprobar, cómo verificarlo y qué sigue. Commit solo si el usuario lo pide, por `git-workflow` (`CLAUDE.md` §6). Si el repo usa Memory Bank, actualiza `progress.md` y `activeContext.md`.
