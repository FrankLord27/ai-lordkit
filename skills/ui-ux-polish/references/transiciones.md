# Transiciones de interfaz (referencia local de transitions.dev)

El instalador de `ai-lordkit` descarga la biblioteca gratuita de `transitions.dev` en:

`~/.local/share/transitions-dev/`

La ruta es la misma en Claude Code, Codex, Antigravity y GitHub Copilot CLI, y sobrevive a reinstalar o actualizar el kit. No se registra como skill independiente para no saltar `ui-ux-polish`.

## Cómo usarla

1. **Lee solo el archivo que haga falta.** Nunca cargues la carpeta entera ni su `SKILL.md` completo: abre únicamente la receta del caso concreto en `~/.local/share/transitions-dev/<archivo>`.
2. **Adapta a los tokens del proyecto.** Lleva colores, radios, bordes, duraciones y curvas al `@theme` y al `DESIGN.md` del proyecto; no mantengas dos escalas de tiempo en paralelo (cada receta trae sus propias variables `:root`; no hace falta abrir `_root.css`).
3. **Conserva el comentario de origen** de `transitions.dev` en cada fragmento que adoptes.
4. **Si la carpeta no está instalada** (instalación sin red o con `AI_LORDKIT_TRANSITIONS=0`), usa las recetas propias del kit en `references/efectos.md` (CSS/Tailwind v4 y `motion/react`).

## Qué archivo leer según el caso

| Caso de interfaz | Archivo en `~/.local/share/transitions-dev/` | Notas de aplicación |
|---|---|---|
| Esqueleto que pasa a contenido | `14-skeleton-reveal.md` | Las dos capas van en `absolute`: dale al contenedor el alto del contenido final (o apílalas con `grid`) para evitar saltos; mantener `aria-busy` y aviso de carga |
| Ventana o diálogo modal | `06-modal.md` | Entrada ligeramente más pausada que la salida; gestionar foco y cierre con `Escape` |
| Panel lateral o cajón que se muestra | `07-panel-reveal.md` | La receta sube en vertical: para un panel lateral cambia `translateY` por `translateX` desde su borde. Cerrado, ponle `inert` (con `opacity: 0` sigue recibiendo foco) y devuelve el foco al disparador |
| Menú desplegable desde un botón | `05-menu-dropdown.md` | Crece desde el punto del disparador (`transform-origin`); salida más corta que la entrada |
| Pestañas o selector segmentado | `16-tabs-sliding.md` | Indicador activo que se desliza entre opciones con foco de teclado intacto |
| Aviso flotante (toast) o pila de avisos | `22-toast.md` / `32-banner-stacking.md` | Anunciar con `role="status"` o `aria-live`; no tapar la acción principal |
| Botón cargando o cambio de estado | `04-text-states-swap.md`, `33-text-morph.md`, `09-icon-swap.md`, `10-success-check.md` | Usar `33-text-morph.md` si el texto comparte prefijo o sufijo («Guardar» → «Guardado»), `04-text-states-swap.md` si cambia del todo, `09-icon-swap.md` para alternar iconos |
| Fila que entra o sale de una lista o tabla | Ninguno: no hay receta para esto | Usa `motion/react` (`AnimatePresence`, `layout`) como en `references/efectos.md` |
| Bloque que se pliega o cambia de tamaño; reordenar arrastrando | `21-accordion.md`, `01-card-resize.md`, `37-to-do-reorder.md` | Acordeón (`21`), cambio de tamaño (`01`); al reordenar (`37`) ofrece también una forma con teclado |
| Número o importe que cambia | `36-number-subtle-change.md` / `34-text-swap-soft.md` | Cambio discreto en paneles de métricas, totales o filtros de periodo |
| Error de campo en formulario | `12-error-state-shake.md` | Siempre acompañado de mensaje en texto, `aria-invalid` y `aria-describedby` |
| Tooltip, insignia, checkbox, interruptor o limpiar búsqueda | `17-tooltip.md`, `03-notification-badge.md`, `25-checkbox-check.md`, `27-toggle.md`, `13-input-clear-dissolve.md` | Aplicar solo cuando refuerza la respuesta directa del control |
| Gráfico de dona o deslizador con paradas fijas | `35-donut-chart.md`, `38-magnetic-slider.md` | En el deslizador, quitar el rebote en pantallas de trabajo |
| Cambio entre vistas contiguas o estados de IA | `08-page-side-by-side.md`, `28-thinking-states.md`, `29-reasoning-stream.md`, `30-streaming-text.md` | Útil para lista ↔ detalle, pasos contiguos o progreso de generación |

## Adorno: NO usar en pantallas de trabajo

Estas recetas son decorativas y distraen en formularios, tablas, POS, ERP y paneles operativos. No las uses en pantallas de trabajo (solo si el `DESIGN.md` pide un gesto puntual en una portada o momento de marketing):

- **Inclinar tarjetas en 3D con brillo al cursor** (`19-card-tilt.md`)
- **Botón con explosión de partículas** (`23-like-button.md`)
- **Contador giratorio tipo tambor o tragaperras** (`26-spinning-counter.md` y `02-number-pop-in.md`)
- **Rebote exagerado en grupo de avatares** (`11-avatar-group-hover.md`)
- **Aparición escalonada de líneas de texto** (`18-texts-reveal.md`), **matriz de puntos animada** (`31-matrix-loader.md`) y **flecha promocional** (`24-learn-more-hover.md`), **brillo en texto** (`15-shimmer-text.md`, salvo como único aviso de generación en curso) y **botón «+» que se transforma en menú** (`20-plus-menu-morph.md`)

## Reglas del kit que mandan siempre

Estas reglas prevalecen sobre cualquier fragmento externo:

- **`prefers-reduced-motion: reduce` obligatorio:** con movimiento reducido el cambio de estado sigue ocurriendo y se anuncia igual, pero sin desplazamiento, rebote ni desenfoque (`motion-reduce:transition-none`, `@media (prefers-reduced-motion: reduce)` y `useReducedMotion` en `motion/react`).
- **Sin `transition-all`:** declara siempre las propiedades concretas (`opacity`, `transform`, `translate`, `scale`). Evita animar propiedades que disparan layout salvo donde la receta lo justifica (por ejemplo, rejilla de acordeón).
- **Una sola escala de duraciones:** mantén coherencia en toda la app (típicamente 120–300 ms, salida más rápida que entrada) usando los tokens del proyecto.
- **Foco visible:** ninguna transición ni `overflow: hidden` puede recortar u ocultar `focus-visible:ring-*` (contraste ≥ 3:1).
- **Movimiento con propósito:** solo se anima lo que comunica causa, relación espacial, carga, confirmación o error; nunca movimiento continuo sin motivo.

## Licencia

La biblioteca descargada incluye su `LICENSE.txt` original (`https://transitions.dev/terms.html`). Es gratuita para usar y modificar en proyectos personales y comerciales propios, pero **no** permite redistribuir la colección. Si vas a incluir transiciones dentro de una **plantilla, tema, starter kit o UI kit que se vende o se regala**, revisa sus términos antes: ese caso exige un plan de pago y cumplir sus condiciones específicas.
