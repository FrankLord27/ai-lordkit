# Cristal, transiciones y esqueletos (Tailwind v4)

Para una transición o un esqueleto, mira primero [transiciones.md](transiciones.md); si no hay
receta instalada para el caso, usa las de aquí.

Cristal y transiciones son recursos admitidos; los esqueletos, obligatorios en toda carga de datos.
El cristal es **una opción de estilo según el gusto del dueño del proyecto**: ni se impone ni se
quita por sistema. Se anota en `DESIGN.md` (Elevation & Depth y Motion) con dónde va y dónde no.

## Cristal

**Cuándo sí:** en lo que flota sobre otra cosa (navegación, barra superior, panel lateral, barra de
acción en móvil, diálogo, menú). Rinde más donde hay contenido que pasa por debajo.
**Cuándo no:** tablas, listas largas, formularios densos y cifras; cristal sobre cristal; una
superficie fija sin nada detrás (no se ve). Manchas de color puestas solo para que se note delatan
más que la falta de cristal: el fondo es parte de la dirección visual y se aprueba con ella.

**Capas:** fondo con color → cristal (marco) → dentro, hoja casi opaca para datos, sin desenfoque.

**Luz de fondo suave.** Dos o tres elipses muy grandes, de tonos vecinos al color base, sin manchas
concentradas en una esquina: apoyan al cristal sin llamar la atención. El acento se reserva para su
acción (vender, cobrar, confirmar) y no entra en el fondo. Si con esa luz el cristal se nota poco, no
subas el color: dale borde claro, contorno, sombra teñida, tinte y contenido que pase por debajo.

**Desenfoque solo donde pasa algo por detrás** (barra fija, barra de acción, menú, diálogo, aviso).
En un panel lateral o una cabecera quieta sobre fondo liso, borde, sombra y tinte se ven igual sin
él: usa esas clases sin `backdrop-filter`. Una hoja móvil que tapa una lista va opaca.

*Ejemplo comentado (un caso, no un valor por defecto):* en un mostrador de repuestos el dueño eligió
base azul, luces azules apenas perceptibles y amarillo solo en vender y cobrar. En otro proyecto se
vuelve a elegir.

```css
:root { --glass-alpha: 68%; }  /* --color-surface y --shadow-float salen de DESIGN.md, en @theme */

/* la superficie es opaca de base; solo se vuelve cristal si el navegador puede desenfocar */
@utility cristal {
  background-color: var(--color-surface);
  border: 1px solid color-mix(in oklab, white 55%, transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklab, white 60%, transparent), var(--shadow-float);
  @supports (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)) {
    background-color: color-mix(in srgb, var(--color-surface) var(--glass-alpha), transparent);
    -webkit-backdrop-filter: blur(10px) saturate(1.5);
    backdrop-filter: blur(10px) saturate(1.5);
  }
  @media (prefers-reduced-transparency: reduce) {
    background-color: var(--color-surface);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}
```

- `--shadow-float` va teñida con el color de marca, no en negro puro. En oscuro, el borde y el brillo
  bajan a ~14 %.
- `prefers-reduced-transparency` no lo cumplen todos los navegadores: en apps de uso diario ofrece
  además un ajuste «cristal ligero» (superficie opaca), que también sirve en equipos lentos.
- `backdrop-filter` crea un contexto nuevo: un `fixed` de dentro se posiciona contra el panel, y un
  hijo con desenfoque no ve lo que hay detrás del padre. Menús y diálogos, fuera (portal o `popover`).

**Contraste, en el peor caso.** Lo que pase por detrás puede ser cualquier color: compón la tinta del
cristal sobre negro y sobre blanco (`alfa × tinta + (1 − alfa) × fondo`, canal a canal en sRGB) y
mide contra los dos: texto 4.5:1, controles y foco 3:1. El desenfoque no cambia esos extremos. Si no
pasa, sube `--glass-alpha` u oscurece el texto; en claro suele quedar entre 60 y 75 %, en oscuro igual
o algo más. `axe` no lo decide (lo deja como aviso `contraste`): anota ambas mediciones en
`DESIGN.md` (`- ui-check contraste: <superficie>, <X>:1 sobre oscuro y <Y>:1 sobre claro`, ambos
≥ 4.5:1) para que salga como `JUSTIFICADO`. Nunca tapa un `FALLA` real de contraste de `axe`.

**Rendimiento:** pocas superficies, pequeñas y quietas; nunca una por fila. Mide con CPU limitada y
**sin GPU** (Chrome sin cabeza dibuja por software): a 1440, desenfocar menú lateral y panel tiraba
fotogramas; dejando el desenfoque solo donde pasa contenido y bajando de 16 a 10 px, dejaron de caer. Di qué mediste; si el equipo del negocio es modesto, el ajuste
ligero va de serie.

## Transiciones

Con sentido: cambio de pantalla, abrir y cerrar, añadir o quitar, cambio de una cifra, filtrar,
hover y pulsación. 120–300 ms, salida más corta que la entrada, solo `transform`/`translate`/`scale`
y `opacity`, interrumpibles (transición CSS o cancelar la anterior) y sin bloquear el clic.

```tsx
// En v4, translate-* y scale-* son propiedades propias: nómbralas (o usa transition-transform)
<button className="transition-[translate,scale,opacity] duration-150 ease-out hover:-translate-y-0.5 active:scale-97 motion-reduce:transition-none" />

// Entrada y salida de un popover o dialog nativo, sin JavaScript
<div popover="auto" className="opacity-0 translate-y-1 open:opacity-100 open:translate-y-0 starting:open:opacity-0 starting:open:translate-y-1 transition-[opacity,translate,display,overlay] transition-discrete duration-200 motion-reduce:transition-none" />
```

- Salida de algo que se desmonta o filas que se reordenan: `motion/react` (`AnimatePresence`,
  `layout`), con `useReducedMotion`.
- `element.animate()` no obedece `motion-reduce:`; comprueba `matchMedia` antes.
- Con movimiento reducido el cambio sigue ocurriendo y se anuncia; solo deja de moverse.

## Esqueletos

- La **forma exacta** del contenido: el mismo componente y las mismas clases de caja, con barras donde
  va el texto. Al llegar los datos nada salta (compáralo con las capturas `cargando` y `datos`).
- Lo que no depende de datos (título, buscador, navegación) se pinta real desde el principio.
- `motion-safe:animate-pulse`; contenedor con `aria-busy="true"` y el aviso «Cargando» en texto. Un
  esqueleto no lleva cifras ni frases como «0 ventas».
- En Next: `loading.tsx` o `<Suspense fallback={<FilasEsqueleto />}>`; con TanStack Query,
  `isPending`. Al recargar datos que ya se ven, no vuelvas al esqueleto.
- Junto a él van vacío (con la acción) y error (con reintento).
