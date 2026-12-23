---
name: ui-ux-polish
description: >
  Puerta de entrada de TODO trabajo de interfaz en el stack fullstack (Next.js 16 App Router
  + React 19 + TypeScript strict + Tailwind CSS v4): cárgala PRIMERO, antes que frontend-design,
  impeccable, emil-design-eng o web-design-guidelines. Fija los 5 pasos de una interfaz con
  criterio (ficha, DESIGN.md, shadcn/ui, crítica, comprobación) y los criterios "no parece IA".
  Úsala SIEMPRE que se cree una pantalla nueva o el usuario diga que algo "se ve plano", "muy
  básico", "soso", "genérico", "parece hecho por IA", "le falta diseño", o pida diseñar, pulir,
  rediseñar, auditar, criticar o animar una vista, formulario, dashboard o landing.
---

# Interfaz con criterio — fullstack (Tailwind v4)

## Los 5 pasos (en orden, una sola herramienta por paso)

| Paso | Qué sale | Herramienta | Guía |
|---|---|---|---|
| 1. Estructura | ficha de página **aprobada por el dueño** | la plantilla de ficha | [references/ficha-pagina.md](references/ficha-pagina.md) |
| 2. Estilo | `DESIGN.md` del proyecto, con motivos, un rasgo propio y prohibiciones | `frontend-design:frontend-design` | [references/design-md.md](references/design-md.md) |
| 3. Construcción | componentes adaptados a DESIGN.md | shadcn/ui 4.24.1 | [references/glosario-componentes.md](references/glosario-componentes.md) |
| 4. Crítica | lista de problemas, corregidos | `impeccable:impeccable` (`critique`) | — |
| 5. Comprobación | `ui-check.mjs` en verde + revisión por otra IA | `scripts/ui-check.mjs` | [references/criterios-no-generico.md](references/criterios-no-generico.md) |

**Qué pasos tocan:**

| Caso | Pasos |
|---|---|
| Pantalla o página nueva | 1 → 5, completos |
| Cambio visible en una pantalla que ya existe | 3 → 5 (si no hay DESIGN.md, primero `/impeccable document`) |
| Retoque de un componente (texto, espaciado, un estado) | 3 y 5 |

Si una skill o plugin no está instalado, dilo en el resumen y qué quedó sin hacer; no lo
sustituyas en silencio. No cargues otra skill de diseño para el mismo paso: `taste-skill` viene
apagada y solo se usa si el usuario la pide.

Solo cuando el pedido es eso (y no reemplazan ningún paso): animación → `emil-design-eng`,
`improve-animations`, `animation-performance`; guías de interfaz web → `web-design-guidelines`.

## Paso 3 — Construcción

```bash
pnpm dlx shadcn@4.24.1 init -b radix -p nova   # con Next, next.config y Tailwind v4 ya instalados
pnpm dlx shadcn@4.24.1 add button input label  # solo lo que la ficha usa
```

Lee lo que agrega antes de commitear. `minimumReleaseAge` solo rige con pnpm 10.16 o superior: fija esa versión en `packageManager`.
Sus botones y campos miden 32 px: súbelos a 44 (`h-11`).
El tema de fábrica **no se entrega**: pasa los tokens de DESIGN.md a las variables de shadcn
(`--primary`, `--radius`, `--border`, `--input`…). Ojo: el `--input` de fábrica es un gris casi
invisible sobre blanco; súbelo hasta 3:1.

## Reglas duras del stack

Ganan sobre lo que diga cualquier skill de diseño. Las del `CLAUDE.md` del proyecto ganan sobre todas.

- Next.js 16 (App Router) + React 19 + TypeScript `strict`.
- **Proyectos nuevos: Tailwind CSS v4** (CSS-first, `@theme`). SCSS + BEM **solo donde ya exista**
  (`fullstack/references/legacy-sass-bem.md`): ahí los pasos 1, 2, 4 y 5 valen igual y en el 3 se
  usan sus componentes.
- Server Components por defecto; `"use client"` solo con estado, eventos o Motion.
- Tokens en `@theme`, no valores sueltos como `[#1a1a1a]`.
- Tema claro por defecto; oscuro solo si DESIGN.md explica por qué.

## Al construir

- **Jerarquía:** una acción principal por pantalla, marcada con `data-primary-action` y visible sin
  desplazarse en 360, 768 y 1440. En móvil, el contenido que se consulta va antes que el formulario
  de alta (o este va en un Sheet o en otra ruta).
- **Objetivos táctiles:** 44×44 px hasta 768; nunca menos de 24×24.
- **Contraste:** texto AA (4.5:1; 3:1 si es grande); borde de campos y foco, 3:1.
- **Formularios:** `<label>` siempre; error junto al campo, enlazado con `aria-describedby` y
  `aria-invalid`, en texto y no solo en color.
- **Estados:** datos, cargando (Skeleton con la forma final), vacío (con la acción), error (con
  reintento) y error de formulario.
- **Teclado y foco:** `focus-visible:ring-*` en todo lo interactivo; nunca `outline-none` sin reemplazo.
- **Movimiento:** solo el que comunica algo, con `motion-safe:`. Entrada, hover y foco en CSS;
  `motion/react` únicamente para salida, layout o gestos. Sin `transition-all`.

## Paso 5 — Comprobación

```bash
pnpm add -D @playwright/test@1.66.0 @axe-core/playwright@4.14.1
pnpm dev   # en otra terminal
node ~/.claude/skills/ui-ux-polish/scripts/ui-check.mjs ui-check.json
```

`ui-check.json` en la raíz de la app (`--channel chrome` usa el Chrome del sistema; sin él,
`pnpm exec playwright install chromium`):

```json
{
  "url": "http://localhost:3000/citas",
  "states": { "datos": "", "cargando": "?state=cargando", "vacio": "?state=vacio",
              "error": "?state=error", "formerror": "?state=formerror" },
  "omit": {}
}
```

Cómo forzar cada estado es cosa del proyecto (parámetro solo en desarrollo, o fixtures). El script
revisa cada estado a 360, 768 y 1440: axe, objetivos táctiles, borde de campos, scroll horizontal y
posición de la acción principal; deja capturas e `informe.json`. Sale con 1 si algo falla: no se
entrega así. No mide foco, teclado ni lector de pantalla: eso se prueba a mano.

Después, **revisa otra IA distinta de la que construyó** (Codex, Gemini u otra; si solo hay Claude,
otro modelo en un contexto nuevo): recibe ficha, DESIGN.md, capturas y los criterios, responde las
cinco preguntas y no edita. Anota en el resumen qué IA revisó.

## Salida

Ficha (si era pantalla nueva), rutas de las capturas, resultado de `ui-check`, quién revisó y lo que
quedó sin comprobar.
