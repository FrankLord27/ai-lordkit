# Reglas del proyecto

Esta es la única fuente de instrucciones del proyecto. `CLAUDE.md`, `GEMINI.md`
y `.github/copilot-instructions.md` solo apuntan a este archivo.

## Stack y comandos

- Node 24 LTS, pnpm fijado en `package.json`, versiones de paquetes en el
  catálogo de `pnpm-workspace.yaml`.
- Next.js App Router, Tailwind CSS v4, NestJS, Prisma 7, PostgreSQL, Redis,
  Zod 4 y `nestjs-zod`.
- `pnpm dev` inicia la web y la API; PostgreSQL y Redis se inician con
  `docker compose up -d`.
- `pnpm lint`, `pnpm typecheck`, `pnpm test` y `pnpm build` son obligatorios.
  Las pruebas de integración necesitan PostgreSQL y Redis locales.
- Para instalar los hooks, `pnpm install` configura `.githooks` en el repo Git.

## Límites de seguridad

- Denegar por defecto. No añadas endpoints públicos sin documentar su acceso.
- Los esquemas Zod son estrictos y la única fuente de verdad para entradas.
  Nunca aceptes del cliente rol, estado, activación, empresa ni permisos.
- Asigna los campos privilegiados en el servidor y selecciona explícitamente
  los campos de respuesta; nunca devuelvas hashes, contraseñas, cookies ni
  tokens en JSON.
- No guardes secretos en el repo. `.env` es local y está ignorado; configura
  PostgreSQL y Redis con credenciales locales antes de iniciarlos.
- Mantén límites de intentos en Redis. No confíes en `X-Forwarded-For` sin una
  lista de proxies de confianza; en producción fija `TRUSTED_PROXY` a las
  direcciones/CIDR exactas del proxy y no a `*` o `true`.
- Mantén `WEB_ORIGIN` en un único origen exacto y `NEXT_PUBLIC_API_URL` en el
  origen HTTPS de la API para producción; el API no admite CORS abierto.
- Mantén CSP estricta con nonce en `apps/web/proxy.ts`; no uses `unsafe-inline`
  ni `unsafe-eval` en producción.
- No añadas dependencias ni scripts de instalación sin revisar edad mínima,
  licencia, mantenimiento y vulnerabilidades. No desactives `minimumReleaseAge`.
- No amplíes permisos de CI, no fijes actions por tag y no cambies protección
  de ramas sin confirmación explícita del dueño.

## Cambios de interfaz

`DESIGN.md` está reservado para una propuesta de diseño aprobada en otro cambio.
No inventes marca, paleta, tipografía ni estilo; conserva el HTML semántico y la
interfaz mínima existente hasta recibir esas directrices.
