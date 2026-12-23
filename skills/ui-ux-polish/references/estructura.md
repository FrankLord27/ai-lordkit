# Estructura que aguanta cualquier ancho (pasos 1, 3 y 5)

La jerarquía, la acción principal única, los objetivos táctiles y el contraste ya están en `SKILL.md`.
Aquí va lo que hace que una pantalla no se rompa al estrecharla, traducirla o llenarla de datos reales.
Los números valen solo si `DESIGN.md` no trae su propia escala.

## En la ficha (paso 1)

- **Agrupa con espacio.** Primero espacio, luego una superficie de fondo y, si no alcanza (tablas,
  listas largas), una línea. Entre grupos, al menos el doble que dentro: `gap-2` dentro, `gap-6` fuera.
- **El orden de la ficha es el del código.** Lo que identifica va primero; datos secundarios y acciones,
  después. Si en móvil algo va antes, va antes en el DOM: `order-*`, `flex-row-reverse` y colocar en la
  rejilla cambian lo que se ve, no lo que recorren el teclado y el lector de pantalla.
- **Lo escondido se anuncia.** Una fila que se desliza deja asomar 16–32 px del siguiente elemento; lo
  plegado dice qué hay ("Ver 12 citas más", no "Más"); un texto cortado que hace falta tiene cómo leerse
  entero con teclado y con el dedo (`title` no sirve).
- **Contenido real largo:** un nombre de 40 caracteres, un correo sin espacios y un botón un 40 % más largo.

## Al construir (paso 3)

| Caso | Tailwind v4 |
|---|---|
| Icono, avatar o casilla junto a un texto | `shrink-0` en el que no debe encogerse (en su envoltorio, si lo tiene) |
| Texto dentro de `flex` | `min-w-0` en ese hijo; sin él, `truncate` y `wrap-break-word` no hacen nada |
| Columna que lleva una tabla o un texto largo | `grid-cols-[14rem_minmax(0,1fr)]`, no `1fr` (`grid-cols-2` ya lo trae) |
| Caja con texto | `min-h-*` y `max-w-*`, nunca alto fijo; fila de botones con `flex-wrap` |
| Panel de alto completo | `h-dvh`, no `h-screen`: la barra del navegador móvil tapa el final |
| Diálogo alto | `max-h-dvh`, cuerpo con `overflow-y-auto` y acciones fuera de ese cuerpo |
| Ancho completo | `w-full`, no `w-screen`: `100vw` cuenta la barra de scroll. `ui-check` no lo ve |
| Cabecera fija o `sticky` | `scroll-pt-*` con su alto en `html` (o en el contenedor que se desplaza); si hay barra abajo, `scroll-pb-*` |
| Botón pegado al borde en móvil | margen de 16 px y `pb-[calc(1rem+env(safe-area-inset-bottom))]`, con `viewportFit: "cover"` en `export const viewport` de Next |
| Tabla que no cabe | contenedor propio con `overflow-x-auto`, `tabIndex={0}`, `role="region"` y nombre |

**Cambia cuando deja de caber, no en una medida de catálogo.** Lo que se reutiliza en sitios de distinto
ancho responde a su contenedor: `@container` en el padre y `@md:grid-cols-2` dentro. Un contenedor no se
estira con su contenido: en un hijo `flex` sin ancho queda en cero, dale `w-full` o `flex-1`.

```tsx
<li className="flex items-center gap-3">
  <Avatar className="shrink-0" />
  <div className="min-w-0 flex-1">
    <p className="truncate font-medium">{patient.name}</p>
    <p className="wrap-break-word text-sm">{patient.email}</p>
  </div>
  <Button className="shrink-0">Confirmar</Button>
</li>
```

## Cuando un ancho falla (paso 5)

Una pantalla va más apretada justo al pasar un punto de corte y más vacía justo antes del siguiente. Por
eso `ui-check` prueba los dos lados de cada uno, 320, 390, 1920 y el móvil acostado (844×390).

**Busca el arreglo en la restricción**, en el componente que la causa: dejar que el texto salte de línea,
`min-w-0`, apilar lo que iba al lado, dar su propio scroll a la tabla o mover el punto de corte a donde
deja de caber. Si hace falta otro diseño (tabla que pasa a tarjetas, menú que pasa a cajón), se consulta.

**Esto tapa el fallo y no vale:** `overflow-x-hidden` en la página o en un envoltorio, `hidden` en algo que
no cupo, encoger la letra, `zoom` o `scale-*`, `maximum-scale=1`, o un punto de corte nuevo con la medida
de un teléfono.

**Lo que el script no juzga y hay que mirar** en un ancho apretado y en 1920: etiquetas de botón en dos
líneas, columnas de una palabra por línea, una tarjeta sola en la última fila, una etiqueta lejos de su
valor, media pantalla vacía, una imagen deformada. Tampoco ve un fallo en mitad de un tramo sin punto de
corte, ni lo que hay detrás de un clic: abre el menú y los diálogos a 320 y a 390.

## Crédito y licencia (material de terceros)

Adapta ideas de **better-layout** y **viewport-audit**, de
[jakubkrehel/skills](https://github.com/jakubkrehel/skills) (commit
`2c72762dbc0c87b787ee4ec3e8c9de2579e57c5a`), a los 5 pasos y a Tailwind v4. No se instalan esas skills.
El recorrido de anchos de `scripts/ui-check.mjs` parte de la misma idea, con código propio.

```text
MIT License

Copyright (c) 2026 Jakub Krehel

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
