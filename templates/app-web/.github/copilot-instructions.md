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
- `pnpm setup:local`, después de `pnpm install`, deja listo el entorno local en
  Windows, Linux y Mac: crea `.env` desde `.env.example` con claves aleatorias y
  puertos libres (si ya existe, no lo toca ni lo muestra), inicia PostgreSQL y
  Redis con Docker y aplica las migraciones. Se puede repetir sin perder datos.
- `pnpm dev` inicia la web y la API. Los puertos salen solo de `.env`: el de la
  web, de `WEB_ORIGIN`; el de la API, de `PORT`. En local no definas
  `NEXT_PUBLIC_API_URL`: se calcula a partir de `PORT`.
- `pnpm admin:create` crea el primer administrador. Lo ejecuta una persona en su
  terminal: pide correo, nombre y contraseña (sin mostrarla) y no acepta
  argumentos. No asciende cuentas existentes ni funciona si ya hay un
  administrador. No lo expongas por HTTP.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` son obligatorios.
  Los scripts cargan `.env` por dentro: no lo leas ni cargues sus variables en
  el shell. `pnpm test` usa el PostgreSQL y el Redis locales con bases aparte
  (`<base>_test`, que crea y migra si hace falta, y la 15 de Redis). Con `DATABASE_URL` en el
  proceso, como en la CI, usa esa base sin migrarla y exige `NODE_ENV=test` y un
  nombre que incluya `test`. No vacía Redis ni modifica `.env` ni datos ajenos.
- `pnpm ci:verify` repite la CI en local. Sin Gitleaks avisa y sigue; en la CI
  es obligatorio.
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
  y límite absoluto de 7 días desde que se entra; rotar no lo alarga.
- Renovación: solo en el navegador, con `sessionClient`
  (`apps/web/app/session-browser.ts`), que coordina las pestañas con Web Locks.
  No llames a `POST /auth/refresh` desde otro sitio: dos renovaciones a la vez
  cuentan como reuso y cierran la sesión. En el navegador, las peticiones
  privadas van con `sessionClient.request(ruta, userId)`, con el usuario para
  el que se pintó la página: si otra pestaña cambió de cuenta, no se repiten. En componentes de servidor usa
  `getServerSession` y, si pide renovar, devuelve `<SessionRenewal />`
  (ejemplo: `apps/web/app/cuenta/page.tsx`).
- El servidor de la web solo ve la sesión si web y API comparten host (en local
  ya es así; en producción, sirve la API bajo el mismo dominio con un proxy
  inverso). Con hosts distintos, las páginas de servidor no confirman la sesión.
- El límite de inicio de sesión es de 5 intentos por cuenta+IP y 50 por cuenta
  en 15 minutos; además admite 30 intentos por IP. Refresh admite 30 intentos
  por IP en la misma ventana. Las direcciones IPv6 cuentan por red /64 y las
  IPv4 mapeadas (`::ffff:a.b.c.d`), como IPv4.
- Navegador conocido: al entrar, la API guarda una cookie aleatoria `HttpOnly`
  de 30 días (en Redis, solo su hash, ligado a la cuenta). Con ella valen
  límites propios (5 intentos por marca y cuenta, 30 por cuenta+IP) en lugar de
  los anteriores, así que los fallos de terceros no dejan fuera al dueño. No da
  acceso: la contraseña sigue siendo obligatoria. Límite conocido: desde un
  navegador nuevo o sin cookies, un ataque en curso sí bloquea al dueño; evitarlo
  pide recuperación por correo. Si añades cambio o reset de contraseña, invalida
  también las marcas de esa cuenta.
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
- No guardes secretos en el repo. `.env` es local y está ignorado;
  `pnpm setup:local` genera sus credenciales.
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
