# Librerías del stack: reglas cortas

Solo lo que decide el kit. La API de cada una, en Context7.

## TypeScript

- `strict` y `noUncheckedIndexedAccess`. `exactOptionalPropertyTypes` apagado: choca con los opcionales de Prisma.
- `any` prohibido: `unknown` y comprobar. `as Tipo` y `!`, solo con el motivo escrito al lado.
- Estados con unión discriminada: `{ status: 'ok'; data: T } | { status: 'error'; code: string }`. `satisfies` para validar una constante sin perder su tipo.
- **Nunca** `Partial<User>` como entrada: deja pasar `role`, `tenantId` y `passwordHash`. Los tipos de entrada salen de `z.infer`.

## React 19

- Server Component por defecto; `'use client'` en la hoja que necesita estado o eventos, no en la página.
- No copies props a estado ni calcules en `useEffect` lo que sale del render. Un efecto que se suscribe, se limpia.
- `key` estable, nunca el índice si la lista cambia. `useOptimistic` para respuesta inmediata, `useTransition` para no bloquear.
- `memo`, `useMemo` y `useCallback`, solo con un problema medido.
- **No uses `dangerouslySetInnerHTML`.** Si hay que mostrar HTML de una persona, pasa por DOMPurify con lista de etiquetas (`nestjs-security-hardening`, `web-y-archivos.md`).
- Una variable `NEXT_PUBLIC_*` o `EXPO_PUBLIC_*` es pública. Un módulo con secretos lleva `import 'server-only'`.

## TanStack Query 5

- Datos que cambian con lo que hace la persona → Query. Datos de carga inicial → Server Component. No pidas lo mismo en los dos.
- `queryKey` es un array con **todo** lo que cambia el resultado. `staleTime` escrito. Invalida por prefijo.
- `isPending` = aún no hay datos; `isFetching` = está pidiendo. `keepPreviousData` como `placeholderData` al paginar.
- `QueryClient` por petición en el servidor; compartido, mezcla datos de personas distintas. Al cerrar sesión o cambiar de empresa, `queryClient.clear()`.

## Zustand 5

- Solo estado de interfaz compartido entre componentes sin relación. Lo que viene de la API va en Query; lo que comparten padre e hijo, en props.
- `create<Store>()((set) => …)`, con doble paréntesis. Lee con selector; si devuelve un objeto nuevo, `useShallow`.
- **`persist` nunca guarda sesión, usuario, permisos ni tokens:** `localStorage` lo lee cualquier script. Solo preferencias, con `partialize` y `version`.
- En SSR, store por petición con `createStore` y contexto.

## Tailwind CSS 4

- La configuración va en CSS: `@import "tailwindcss"` y tokens en `@theme`. Sin `tailwind.config.js`; el plugin de PostCSS es `@tailwindcss/postcss`.
- Colores, tamaños y radios salen de los tokens de `DESIGN.md`; evita valores sueltos como `w-[437px]` y estilos en línea.
- `cn()` para clases condicionales. No construyas nombres (`bg-${color}-500`): no se generan.
- Mobile-first. Modo oscuro solo si `DESIGN.md` lo pide.
- Un proyecto con Sass y BEM conserva lo suyo: `references/legacy-sass-bem.md`.

## React Hook Form + Zod

`zodResolver` con el mismo schema de `packages/contracts` que usa la API. Etiqueta visible, error enlazado con `aria-describedby`, botón bloqueado mientras envía y nada escrito se pierde si falla. La API valida siempre otra vez.

## pnpm y dependencias

En `pnpm-workspace.yaml`:

```yaml
minimumReleaseAge: 10080 # 7 días: da tiempo a que se detecte un paquete malicioso
blockExoticSubdeps: true # las dependencias de tus dependencias no vienen de Git ni de URLs
trustPolicy: no-downgrade # falla si un paquete pierde su procedencia verificada
verifyStoreIntegrity: true
onlyBuiltDependencies: # únicos que pueden ejecutar scripts al instalar
  - prisma
  - '@prisma/engines'
```

- Añadir algo a `onlyBuiltDependencies` o saltarse `minimumReleaseAge` se consulta antes.
- `pnpm install --frozen-lockfile` en CI. `pnpm audit --prod --audit-level=high`: alto o crítico **bloquea** el despliegue; lo medio se corrige en la semana. Paquetes maliciosos y avisos: `/brechas`.
- Versiones compartidas en `catalog`. Nunca `npm` ni `yarn`.

## Docker

`references/cicd-docker.md` y `references/cicd-deployment.md`. En local, `compose.yaml` de la plantilla: puertos en `127.0.0.1` y contraseñas desde el entorno.
