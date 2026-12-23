# Reglas del proyecto

Este archivo es la única fuente de reglas. Codex y los agentes compatibles de
GitHub Copilot lo descubren de forma nativa; Claude y Gemini lo incluyen desde
sus archivos nativos. `.github/copilot-instructions.md` se genera como copia
literal para las superficies de Copilot que solo leen ese archivo.

## Stack y comandos

- Node 24 LTS, pnpm fijado en `package.json`, versiones de paquetes en el
  catálogo de `pnpm-workspace.yaml`.
- Next.js App Router, Tailwind CSS v4, NestJS, Prisma 7, PostgreSQL, Redis,
  Zod 4 y `nestjs-zod`.
- `pnpm dev` inicia la web y la API; PostgreSQL y Redis se inician con
  `docker compose up -d`.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` son obligatorios.
  Las pruebas de integración necesitan `NODE_ENV=test`, una base PostgreSQL de
  pruebas cuyo nombre incluya `test` (p. ej. `app_test`) y Redis; no vacían
  Redis ni modifican archivos `.env` ni datos ajenos. Desde un proyecto recién
  creado (tras copiar `.env.example` a `.env`, definir `POSTGRES_PASSWORD`,
  `REDIS_PASSWORD`, `DATABASE_URL` y `REDIS_URL`, e iniciar `docker compose up -d`):
  1. Carga las variables de `.env` en tu shell y deriva la URL de pruebas:
     `set -a && . ./.env && set +a && TEST_DATABASE_URL="${DATABASE_URL%/*}/app_test"`
  2. Crea la base de pruebas:
     `docker compose exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" app_test'`
  3. Migra la base de pruebas:
     `DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate`
  4. Ejecuta la suite de pruebas:
     `NODE_ENV=test DATABASE_URL="$TEST_DATABASE_URL" pnpm test`
- Para instalar los hooks, `pnpm install` configura `.githooks` en el repo Git.
  Si instalas dependencias antes de `git init`, ejecuta `pnpm prepare` después.

## Límites de seguridad

- Denegar por defecto. Cada ruta privada declara roles con `@Roles(...)`;
  `RolesGuard` rechaza rutas privadas sin una política explícita. No añadas
  endpoints públicos sin documentar su acceso.
- Los esquemas Zod son estrictos y la única fuente de verdad para entradas;
  todo `@Body()` usa un DTO creado con `createZodDto` de `nestjs-zod`.
  Nunca aceptes del cliente rol, estado, activación, empresa ni permisos.
- No pases el cuerpo ni spreads derivados del cliente a `prisma.*.create()` o
  `prisma.*.update()`; construye cada campo permitido de forma explícita.
- Asigna los campos privilegiados en el servidor y selecciona explícitamente
  los campos de respuesta; nunca devuelvas hashes, contraseñas, cookies ni
  tokens en JSON.
- El registro síncrono responde con un `409` genérico si el correo ya existe,
  pero el código HTTP aún permite enumerarlo frente a un correo nuevo. Mantén
  los límites de intentos; si se necesita una respuesta uniforme, incorpora
  confirmación por correo antes de cambiar el comportamiento.
- Contraseñas con Argon2id de `node:crypto`; acceso opaco de 15 minutos y
  refresh opaco rotado en Redis, con detección de reuso, cierre y revocación
  de todas las sesiones si la cuenta se desactiva.
- Plazos (`apps/api/src/auth/session-limits.ts`): acceso 15 min, inactividad 24 h
  y límite absoluto de 7 días desde que se entra; rotar no lo alarga. El cliente
  renueva con `POST /auth/refresh` cuando el acceso caduca.
- El límite de inicio de sesión es de 5 intentos por cuenta+IP y 50 por cuenta
  en 15 minutos; además admite 30 intentos por IP. Refresh admite 30 intentos
  por IP en la misma ventana.
- Las rutas mutadoras exigen `Origin` o `Referer` del origen web exacto.
- En desarrollo, Swagger puede enviar el origen propio de la API. Clientes sin
  `Origin`/`Referer` reciben 403; los clientes móviles o M2M necesitan un
  mecanismo de autenticación sin cookies y una política explícita, no una
  excepción global al guard.
- La generación opaca de sesión por usuario es aleatoria y cambia al revocar
  sesiones; la sesión y el bloqueo por intentos dependen de claves Redis no
  expulsadas. Configura Redis de sesiones con `maxmemory-policy noeviction`;
  la plantilla usa Redis standalone (los scripts Lua no son compatibles con
  Redis Cluster).
- No guardes secretos en el repo. `.env` es local y está ignorado; configura
  PostgreSQL y Redis con credenciales locales antes de iniciarlos.
- El escáner del hook es una heurística local rápida, no detecta todos los
  secretos; la CI ejecuta Gitleaks. Mantén límites de intentos en Redis.
- El proxy de confianza está desactivado por defecto. Si existe uno, configura
  `TRUSTED_PROXY` con sus IP/CIDR explícitas; no uses `*`, `true` ni nombres
  predefinidos.
- Mantén `WEB_ORIGIN` en un único origen exacto y `NEXT_PUBLIC_API_URL` en el
  origen HTTPS de la API para producción; el API no admite CORS abierto.
- Mantén CSP estricta con nonce en `apps/web/proxy.ts`; no uses `unsafe-inline`
  ni `unsafe-eval` en producción.
- No añadas dependencias ni scripts de instalación sin revisar edad mínima,
  licencia, mantenimiento y vulnerabilidades. No desactives `minimumReleaseAge`.
- No amplíes permisos de CI, no fijes actions por tag y no cambies protección
  de ramas sin confirmación explícita del dueño.
- Las reglas ESLint de entrada y Prisma detectan decoradores `@Body()` directos
  o importados con alias/namespace sin DTO Zod, y spreads/cuerpos sin forma
  literal en `create`, `update`, `upsert`, `updateMany` y `createMany`, también
  mediante alias simples de modelo y callbacks `$transaction`. Son una barrera
  heurística, no un análisis de flujo completo: no sustituyen esquemas estrictos
  ni la asignación explícita de campos permitidos en el servidor.

## Cambios de interfaz

`DESIGN.md` contiene la dirección visual acordada con el usuario. Mientras esté
pendiente, no inventes marca, paleta, tipografía ni estilo; conserva el HTML
semántico y la interfaz mínima. Los formularios deben mostrar errores accesibles
y el estado de envío.

## Código mínimo y alcance

- Lee primero el código afectado y enumera todo lo que el cambio debe alcanzar
  (usos, tests, configuración y exportaciones) y qué puede romper al usuario.
  Simple en la solución, nunca en la lectura.
- Sigue este orden antes de escribir y toma la primera opción que resuelva todo:
  ¿hace falta? → ya existe en el proyecto (componente, helper, servicio) →
  biblioteca estándar o función de la plataforma, salvo que el proyecto tenga
  la suya (un componente de la casa gana al control nativo) → dependencia ya
  instalada → una línea legible → el mínimo que funcione. Nunca añadas una
  dependencia nueva para pocas líneas.
- Al corregir un fallo, busca todos los usos de lo que tocas y arregla la causa
  una vez en el código común. El código que mueves o unes conserva su manejo de
  errores y su validación.
- Toda lógica nueva no trivial (rama, bucle, parser, dinero o seguridad) deja
  al menos una prueba pequeña, sin rebajar AI-TDD ni las puertas de calidad.
- Marca cualquier atajo con límite conocido con
  `atajo: <límite>, <cuándo mejorarlo>`.
- Al terminar, indica qué no se comprobó y qué riesgo queda.
- Nunca se recorta: validación en fronteras, errores que evitan perder datos,
  seguridad, accesibilidad, estados de carga, vacío y error de la interfaz, ni
  nada que el usuario pidió.
