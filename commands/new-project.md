---
description: "Arranca un proyecto nuevo con el estándar fullstack: pregunta tipo, nombre y si lleva app móvil, y configura todo"
allowed-tools: Read, Write, Edit, Bash, Glob, Grep
---

# Comando: `/new-project`

Por defecto, todo proyecto nuevo usa la skill `fullstack` (Next.js 16 + Tailwind v4, NestJS 11, Prisma 7, PostgreSQL, Redis, Zod compartido). Si el usuario no sabe qué arquitectura o herramientas usar, o pide escoger, primero pasa por la skill `crear-app` (selector interactivo) y usa lo que escoja: no repitas aquí las preguntas que ya contestó.

## Paso 1 — Preguntar (en un solo mensaje)

```
1. Nombre del proyecto (kebab-case, ej. mi-erp-dgii):
2. Tipo:
   a. SaaS multi-tenant (helpdesk, CRM, ERP)
   b. Marketplace (proveedores + clientes + comisiones)
   c. POS / facturación
   d. Sitio público + admin
   e. API standalone
   f. Otro (describe en una línea)
3. ¿Lleva app móvil (Expo)? [s/N]
4. Si tiene pantallas (no es solo API): ¿a quién van dirigidas y hay marca o referencias visuales aprobadas? [describe / pendiente]
```

Modo no interactivo: `/new-project mi-app saas movil` salta las preguntas.

## Paso 2 — Copiar la plantilla ejecutable

La plantilla y su prueba viven en la carpeta del kit, no en `~/.claude` ni en la carpeta actual. Localízala:

```bash
for d in "$(cat ~/.claude/.lordkit-dir 2>/dev/null)" ~/.ai-lordkit; do
  if [ -x "$d/scripts/copiar-plantilla.sh" ]; then echo "$d"; break; fi
done
```

Abajo, `<kit>` es la ruta que imprime. Si no imprime nada, detente: pide al usuario que actualice el kit (`./install.sh update` desde su clon, o el comando de una línea del README) y no improvises la estructura a mano.

Para un proyecto web/fullstack, copia la plantilla con `<kit>/scripts/copiar-plantilla.sh <destino>`: deja fuera dependencias, compilados y archivos de entorno locales, y no toca un destino que ya tenga archivos (si falla por eso, pregunta antes de modificarlo). La plantilla ya implementa la regla de auth web del kit (sesión guardada en servidor en Redis con cookies `HttpOnly`/`Secure`/`SameSite`, `OriginGuard` y `RolesGuard` fail-closed). Conserva `AGENTS.md` como fuente única de las reglas: `CLAUDE.md` y `GEMINI.md` la incluyen; `pnpm prepare` regenera `.github/copilot-instructions.md` como copia literal.

No inventes una dirección visual. Antes de programar pantallas, invoca `ui-ux-polish` para acordar la ficha de página y completar `DESIGN.md` con el usuario.

## Paso 3 — Completar las reglas del proyecto

En `AGENTS.md`, agrega los datos del proyecto y las reglas de negocio bajo el título `# Reglas del proyecto`; conserva intactas las reglas comunes de la plantilla:

Añade a `AGENTS.md` este bloque para completar sus datos específicos:

```markdown
## Proyecto

- Nombre: <nombre>
- Tipo: <saas | marketplace | pos | public-admin | api | other>
- Arquitectura y herramientas: <lo de docs/METODO.md, o "estándar del kit">
- App móvil: <sí | no>
- Estándar: skill `fullstack`. Seguridad: skill `nestjs-security-hardening`.

## Reglas de negocio

<!-- Las reglas inviolables de ESTE proyecto (roles, comisiones, estados, tenant). -->
```

No reemplaces `CLAUDE.md`, `GEMINI.md` ni `.github/copilot-instructions.md`: los archivos de la plantilla incluyen o reproducen `AGENTS.md`. Si editas reglas comunes, hazlo en `AGENTS.md` y ejecuta `pnpm prepare` para regenerar la copia de Copilot. Si el destino contiene reglas propias que contradicen la plantilla, detente y pregunta antes de mezclarlas.

## Paso 4 — Instalar y verificar sin leer secretos

La plantilla ya fija las versiones en `pnpm-workspace.yaml`, Node en `.node-version`, pnpm en `package.json`, y conserva `minimumReleaseAge: 10080`. No cambies estas restricciones ni instales con npm/yarn.

1. Verifica que `node --version` sea `v24.24.0` o una versión posterior de Node 24 (Node 26 no sirve: la plantilla exige `<25`); si no, detente y muestra al usuario cómo tener el 24, que `<kit>/install.sh doctor` explica para su sistema.
2. Inicializa Git si el destino todavía no es un repositorio, instala con `pnpm install --frozen-lockfile` y no edites ni leas `.env` existentes. Si instalas antes de `git init`, ejecuta `pnpm prepare` después para activar `.githooks`.
3. Prepara lo local (variables de entorno, contenedores y migraciones) como indica el `AGENTS.md` del proyecto, que viene de la plantilla; no copies sus pasos aquí ni los improvises.
4. Ejecuta `pnpm lint`, `pnpm typecheck` y `pnpm build` desde el destino.
5. Ejecuta `node <kit>/tests/plantilla/test.mjs --source <ruta-absoluta-del-destino>`; sirve desde cualquier carpeta. Necesita Docker y el binario de Gitleaks en la variable `GITLEAKS_BIN`; si falta alguno, dile al usuario qué instalar y no des esta comprobación por hecha. El arnés copia el proyecto a un directorio limpio, usa `HOME` y configuración Docker temporales, levanta PostgreSQL/Redis aislados y ejecuta migraciones, pruebas de integración, escaneo de secretos y build. El arnés excluye `.env` y credenciales locales; nunca lo apuntes a un proyecto con datos que no deban copiarse.

Si cualquier comprobación falla, detente, conserva el registro del error y corrige antes de presentar el proyecto como terminado.

## Paso 5 — README

Invoca al agent `readme-writer` para el `README.md` inicial según el tipo.

## Paso 6 — Skills del proyecto

Anuncia qué skills aplican:

- Siempre → `fullstack` + `nestjs-security-hardening` + `memory-bank-context`
- Si el proyecto tiene pantallas → invoca `ui-ux-polish` antes de implementarlas; acuerda público, referencias aprobadas y ficha de página con el usuario, actualiza `DESIGN.md` con esa decisión y no inventes marca o estilo.
- Tipo saas, marketplace o con reglas financieras → `erp-saas-core`
- Tipo pos → `erp-saas-core` + `skills-bundle`
- App móvil → además, el plugin oficial de Expo y auth JWT de acceso corto + refresh opaco rotado en Redis (`nestjs-security-hardening` §6 y §8). Si el plugin no está instalado, dile al usuario que lo instale desde `/plugin` antes de tocar la app.

## Paso 7 — Resumen

```
✓ Proyecto <nombre> configurado:
  Tipo:       <descripción>
  App móvil:  <sí | no>
  AGENTS.md:  actualizado con datos y reglas del proyecto
  README:     generado por readme-writer
  Skills:     <lista>
```

Después del resumen, sigue con la skill `elegir-metodo` (si `crear-app` ya escribió `docs/METODO.md`, léelo y no preguntes de nuevo) y arranca el Bloque 0 de `desarrollo-por-etapas`.
