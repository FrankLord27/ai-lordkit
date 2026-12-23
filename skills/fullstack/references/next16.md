# Next.js 16 — Cambios importantes vs Next.js 15

> Fuente: blog y guía de upgrade oficiales de Vercel (nextjs.org/blog/next-16, nextjs.org/docs/app/guides/upgrading/version-16). Este archivo manda sobre el espejo de docs v15.

## Breaking changes (invalidan patrones de Next 15)

### 1. Request APIs solo asíncronas — ELIMINADO el acceso síncrono

En 15 estaba deprecado con warning; en 16 **no compila/falla en runtime**.

```tsx
// ❌ Next 15 (ya no funciona en 16)
export default function Page({ params }: { params: { id: string } }) {
  const { id } = params;
}

// ✅ Next 16
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
}
```

Aplica a: `params` y `searchParams` (page/layout/route/generateMetadata), `cookies()`, `headers()`, `draftMode()`. En Client Components, `params` se consume con `use(params)`.

### 2. Turbopack es el bundler por defecto (dev Y build)

- `next dev` y `next build` usan Turbopack sin flags. Elimina `--turbopack`/`--turbo` de los scripts.
- **Si hay config custom de webpack en `next.config.ts`, `next build` FALLA a propósito** para evitar builds mal configurados. Opciones: migrar la config a Turbopack (`turbopack` ahora es clave top-level de `nextConfig`, ya no `experimental.turbopack`) o escape temporal con `next build --webpack`.
- Números oficiales: ~87% dev startup más rápido, ~75% Fast Refresh más rápido, ~2.5x build de producción.

### 3. React 19.2 mínimo obligatorio

`react` y `react-dom` deben ser `^19.2.0`. Actualízalos en el mismo PR del upgrade.

### 4. `middleware.ts` → `proxy.ts` (Next 16.0+)

El archivo `middleware.ts` se renombra a `proxy.ts` y la función exportada también cambia de nombre:

```ts
// proxy.ts
export function proxy(request: NextRequest) { … }
```

`proxy` corre en el runtime de Node.js; la opción `runtime` no se admite y da error (quien dependa de Edge sigue en `middleware.ts`, que está deprecado).

## Novedades que conviene adoptar

- **`"use cache"` / Cache Components**: caching explícito y componible a nivel de función/componente — el modelo de caching implícito de fetch queda como legado. Para lógica nueva de cache, preferir `"use cache"` cuando el proyecto lo tenga habilitado.
- **`turbopack` top-level en `next.config.ts`** para aliases/reglas de loader.
- Mejoras de PPR (Partial Prerendering) y streaming.

## Checklist de upgrade 15 → 16 (por proyecto)

- [ ] `pnpm add next@16 react@^19.2.0 react-dom@^19.2.0` (+ types)
- [ ] Codemod oficial: `npx @next/codemod@latest upgrade latest`
- [ ] Buscar TODOS los usos síncronos: `grep -rn "params\." src/app | grep -v await` y tipos `params: {` sin `Promise<`
- [ ] Quitar `--turbopack` de scripts en package.json
- [ ] Revisar config webpack custom → migrar a `turbopack` top-level o `--webpack` temporal
- [ ] Renombrar `middleware.ts` → `proxy.ts`
- [ ] Correr build + suite E2E completa antes de mergear

## Proyectos que siguen en v15

Antes de tocar el frontend, revisa la versión de `next` en el `package.json` del proyecto. Si sigue en v15, no introduzcas patrones de v16 hasta hacer el upgrade con el checklist de arriba.


## Reglas del kit

- App Router siempre; Pages Router está prohibido en proyectos nuevos.
- Server Component por defecto. `loading.tsx` y `<Suspense>` con esqueleto del **mismo tamaño** que el contenido; `error.tsx` por segmento (`references/errores.md`).
- Server Action = endpoint público: valida con Zod y comprueba sesión y permisos dentro, aunque la página ya lo haya hecho. `proxy.ts` sirve para redirigir, no es el control de acceso.
- `fetch` no se cachea por defecto. Nunca caches datos privados sin incluir a la persona o el tenant en la clave.
- `revalidateTag(tag, 'max')`: en la 16 el segundo argumento es obligatorio.

## Rendimiento

| Medida | Objetivo | Qué la arregla |
|---|---|---|
| LCP | ≤ 2,5 s | Contenido principal en el servidor; `next/image` con `preload` en la imagen principal (`priority` está obsoleto) y `sizes` siempre |
| CLS | ≤ 0,1 | Ancho y alto en imágenes, `next/font`, esqueletos con el tamaño final |
| INP | ≤ 200 ms | Menos JavaScript: `'use client'` en las hojas, `next/dynamic` para mapas, gráficos y editores |

- `ssr: false` solo se admite dentro de un Client Component.
- `images.remotePatterns` con dominio y ruta exactos; un comodín deja usar tu servidor como proxy de imágenes.
- Mide con Lighthouse en móvil y con el analizador de paquetes antes de optimizar.
