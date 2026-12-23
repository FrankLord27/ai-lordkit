# Paso 2 — DESIGN.md del proyecto

Un `DESIGN.md` en la raíz de la app, con el formato
[google-labs-code/design.md](https://github.com/google-labs-code/design.md/blob/326ec860e51fce0241ce4d750df0fe880a374759/docs/spec.md)
(Apache-2.0, versión `alpha`): tokens en el front matter YAML y el porqué en prosa. Si ya hay marca,
se parte de ella. Antes de escribirlo pregunta, y **primero esto: "¿hay una app o pantalla, tuya o
ajena, que te guste?"**. Luego: para quién es, qué marca existe y qué estilo quiere (2 adjetivos y
1 que no quiere).

**Con referencia:** dice qué le gusta, no que esté terminada. Cuenta también en ella las señales de
`criterios-no-generico.md` y anota en el Overview principios (jerarquía, profundidad, densidad,
color, navegación) en tres columnas, **Conservar · Mejorar · Por qué**, y confírmalos con el dueño
antes de construir. No se copia su piel: con la misma referencia, dos negocios comparten calidad y
principios, no colores, letra ni composición.

**La paleta se elige mirando, no leyendo.** Es donde más se falla: no la fijes tú. El orden que
funciona: primero la composición, luego varias paletas sobre esa misma pantalla, el dueño elige
tocando un prototipo (no leyendo ni mirando capturas) y solo entonces se construye. Lo que elija vale
para ese proyecto: no pasa a ser la paleta por defecto del siguiente.

1. Propón **tres claramente distintas** (otra familia de color, no tres tonos de una idea), cada una
   con una línea de por qué encaja con ese negocio y un solo acento fuerte para la acción principal.
2. Muéstralas sobre **la misma pantalla**, con datos y su acción principal, en un HTML o en la app con
   un selector. El oscuro, si va, se diseña aparte: no se invierte el claro.
3. Mide el contraste de las tres antes de enseñarlas.
4. El dueño elige; solo entonces se escriben los `colors`. Anota lo que descartó y por qué.

Sin nadie que elija (ejecución no interactiva): una, marcada `(supuesto)`, y dilo.

```md
---
version: alpha
name: <producto>
colors:
  primary: "<hex>"        # motivo en la sección Colors
  on-primary: "<hex>"
  surface: "<hex>"
  on-surface: "<hex>"
  border-field: "<hex>"   # mínimo 3:1 contra surface (WCAG 1.4.11)
typography:
  body: { fontFamily: <fuente>, fontSize: 16px, fontWeight: 400, lineHeight: 1.5 }
  title: { fontFamily: <fuente>, fontSize: 28px, fontWeight: 600, lineHeight: 1.2 }
rounded: { md: 8px }
spacing: { sm: 8px, md: 16px, lg: 32px }
---

## Overview
Para quién es, en qué situación lo usa, qué debe sentir. **Rasgo propio:** <una sola decisión
visual o de interacción que se reconoce sin ver el logo y sale del oficio del usuario>.

## Colors
Cada color con su motivo y dónde SÍ se usa.

## Typography
## Layout
## Components

## Do's and Don'ts
Prohibiciones concretas de este producto (mínimo 5).
Opción obvia descartada: <lo primero que se te ocurrió> — por qué no sirve a este negocio.
Avisos de ui-check que se quedan, si los hay: "- ui-check <regla>: <motivo del negocio>".
Si hay cristal/degradado y `axe` deja `contraste` incompleto: "- ui-check contraste: <superficie>, <X>:1 sobre oscuro y <Y>:1 sobre claro" (ambos ≥ 4.5:1).
```

Se respeta el orden de secciones del formato (Overview, Colors, Typography, Layout,
Elevation & Depth, Shapes, Motion, Voice, Components, Do's and Don'ts); las que no apliquen se
omiten. Cada elección lleva motivo: "azul porque es profesional" no es un motivo.

Comprobar: `pnpm dlx @google/design.md@0.5.0 lint DESIGN.md` (revisa referencias rotas y contraste).

**Tema:** claro por defecto. Oscuro solo si DESIGN.md dice por qué (turno de noche, sala a
oscuras, el dueño lo pide).

**Quién da la dirección:** la skill `frontend-design` (anthropics/skills, plugin fijado por SHA) o,
sin plugins, `direccion-visual.md`. Se invoca **con la ficha**; su propuesta se escribe en este
formato. No se invoca otra vez después: desde aquí manda `DESIGN.md`.

**Parada:** muestra `DESIGN.md` (las elecciones y el rasgo propio, en pocas líneas) y espera a que
el dueño lo apruebe antes de construir.

**Llevarlo a Tailwind v4** (CSS-first, sin `tailwind.config`):

```css
@import "tailwindcss";
@theme {
  --color-primary: <colors.primary>;
  --font-sans: "<typography.body.fontFamily>", sans-serif;
}
```
