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
| 1. Estructura | ficha de página **aprobada por el dueño** | la plantilla de ficha | [references/ficha-pagina.md](references/ficha-pagina.md) y [references/estructura.md](references/estructura.md) |
| 2. Estilo | primero, **¿hay una pantalla que te guste?** (qué conservar y qué mejorar); luego `DESIGN.md` con motivos, rasgo propio, opción obvia descartada y prohibiciones, **aprobado por el dueño** | `frontend-design` (sin plugins: [references/direccion-visual.md](references/direccion-visual.md)) | [references/design-md.md](references/design-md.md) |
| 3. Construcción | componentes adaptados a DESIGN.md | shadcn/ui 4.24.1 | [references/glosario-componentes.md](references/glosario-componentes.md) |
| 4. Crítica | lista de problemas, corregidos | `impeccable` (`critique`; sin plugins: [references/critica.md](references/critica.md)) | [references/impeccable-binario.md](references/impeccable-binario.md) |
| 5. Comprobación | `ui-check.mjs` en verde + [guías web](references/guias-web.md) + [revisión por otra IA](references/revision-otra-ia.md) guardada | `scripts/ui-check.mjs` | [references/criterios-no-generico.md](references/criterios-no-generico.md) |

**Paradas:** al acabar el paso 1 y el paso 2 te detienes hasta que el dueño diga que sí. Solo en una
ejecución **no interactiva** (nadie puede contestar: `claude -p`, `codex exec`, CI) se sigue,
marcando `(supuesto)` en la ficha y en DESIGN.md y diciéndolo en el resumen.

**Qué pasos tocan:**

| Caso | Pasos |
|---|---|
| Pantalla o página nueva | 1 → 5, completos |
| Cambia la composición, un componente o un estado de una pantalla que ya existe | 3 → 5 (si no hay DESIGN.md, primero el paso 2) |
| Retoque de texto, color o espaciado | mirar la pantalla a 360 y 1440; sin crítica, `ui-check` ni otra IA |

**Fuera de Claude Code** no hay plugins: los pasos 2, 4 y 5 usan las guías de la tabla. Si usas la guía en vez del plugin, dilo en el resumen.

Solo cuando el pedido es eso (y no reemplazan ningún paso): animación → `emil-design-eng`,
`improve-animations`, `animation-performance`.

## Paso 3 — Construcción

```bash
pnpm dlx shadcn@4.24.1 init -b radix -p nova   # con Next, next.config y Tailwind v4 ya instalados
pnpm dlx shadcn@4.24.1 add button input label  # solo lo que la ficha usa
```

Lee lo que agrega antes de commitear (`minimumReleaseAge` exige pnpm 10.16+ en `packageManager`). Sus botones y campos miden 32 px: súbelos a 44 (`h-11`).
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
  desplazarse en 360, 768 y 1440.
- **En móvil, los datos primero:** el primer registro (márcalo con `data-first-data`) se ve sin
  apenas bajar; filtros secundarios plegados y alta en un Sheet u otra ruta.
- **Que aguante cualquier ancho:** `min-w-0` y `shrink-0`, `h-dvh`, `scroll-pt-*` con cabecera fija, sin
  altos fijos en textos ([references/estructura.md](references/estructura.md)).
- **La letra declarada se carga de verdad** (`next/font` o `@font-face`), no se confía en que esté
  instalada. Fechas en español sin `capitalize`.
- **Objetivos táctiles:** 44×44 px hasta 768; nunca menos de 24×24.
- **Contraste:** texto AA (4.5:1; 3:1 si es grande); borde de campos y foco, 3:1.
- **Formularios:** `<label>` siempre; error junto al campo, enlazado con `aria-describedby` y
  `aria-invalid`, en texto y no solo en color.
- **Estados:** datos, cargando (Skeleton con la forma final), vacío (con la acción), error (con
  reintento) y error de formulario.
- **Teclado y foco:** `focus-visible:ring-*` en todo lo interactivo; nunca `outline-none` sin reemplazo.
- **Cristal, transiciones y esqueletos:** admitidos, con las recetas de
  [references/efectos.md](references/efectos.md) (capas, contraste, alternativas, rendimiento).
- **Movimiento:** solo el que comunica algo, con `motion-safe:` o `motion-reduce:`. Entrada, hover y foco en CSS;
  `motion/react` únicamente para salida, layout o gestos. Sin `transition-all`.

## Paso 5 — Comprobación

```bash
pnpm add -D @playwright/test@1.66.0 @axe-core/playwright@4.14.1
pnpm dev   # en otra terminal
node ~/.claude/skills/ui-ux-polish/scripts/ui-check.mjs ui-check.json
```

`ui-check.json` en la raíz de la app (`--channel chrome` usa el Chrome del sistema; sin él,
`pnpm exec playwright install chromium`). Se corre **dos veces**: antes de la crítica y al final.

```json
{
  "url": "http://localhost:3000/citas",
  "states": { "datos": "", "cargando": "?state=cargando", "vacio": "?state=vacio",
              "error": "?state=error", "formerror": "?state=formerror" },
  "omit": {}
}
```

Cómo forzar cada estado es cosa del proyecto (parámetro solo en desarrollo, o fixtures). El script
revisa cada estado a 360, 768 y 1440: axe, objetivos táctiles, borde de campos, foco visible, scroll
y contenido recortado, acción principal (una sola) y que cada estado muestre algo distinto; con
formulario exige `formerror`. El mensaje del estado `error` lleva `role="alert"` o un título propio:
así el script sabe que mira esa pantalla y no una caída. Además busca desborde, recortes y solapes a 320, 390, 1920, móvil
horizontal y los dos lados de cada punto de corte (también `@container`), y dice ancho y culpable: se
arregla la causa, [sin taparla](references/estructura.md). También deja `ciega-*.png` para la prueba a ciegas. El código de salida y la última línea dicen cómo quedó: `0` aprobado sin avisos, `1` hay fallos,
`2` no se pudo correr, `3` sin fallos pero **con avisos: está PENDIENTE**, no aprobado.

- **FALLA:** comprobado; así no se entrega.
- **AVISO:** no se puede medir con seguridad (contraste sobre degradado o imagen, placeholder, algo
  que parece clicable sin ser control): se mira a mano y se dice el resultado. Los de estilo
  (`etiquetas-mayusculas`, `estetica-por-defecto`, `borde-lateral`, `fuente-sin-cargar`,
  `primer-dato`) se cierran corrigiéndolos o con su motivo en `DESIGN.md`
  (`- ui-check <regla>: <motivo>`), y salen como `JUSTIFICADO`; el aviso `contraste` (cristal o
  degradado sin decidir por axe) se cierra anotando en `DESIGN.md` las dos mediciones sobre fondo
  claro y oscuro (ambas ≥ 4.5:1) y nunca tapa un `FALLA` real de `axe`.

No mide el contraste del anillo de foco (solo que algo cambie al enfocar), el orden del foco, el
teclado completo ni el lector de pantalla: eso se prueba a mano.

Después, el código contra las [guías web](references/guias-web.md) (`web-design-guidelines`, o su
lista si no hay plugins). Al final revisa **otra IA**, primero a ciegas, y se guarda en `docs/revisiones/`
([cómo](references/revision-otra-ia.md)). Sin ese archivo completo la pantalla está **pendiente**,
nunca aprobada.

## Salida

Ficha (si era pantalla nueva), rutas de las capturas, resultado de `ui-check`, de las guías web y de
`--review`, y lo que quedó sin comprobar.
