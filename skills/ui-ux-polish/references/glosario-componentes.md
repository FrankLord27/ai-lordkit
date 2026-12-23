# Glosario de componentes (español · inglés)

`shadcn add <nombre>`: el nombre es el inglés en minúsculas con guiones (`alert-dialog`,
`native-select`), salvo estos: Toast → `sonner`; Segmented Control → `toggle-group`; Command Palette
→ `command`; Empty State → `empty`; Form → `field`; Modal → `dialog`;
Data Table → no es un componente, es la guía de `table` con TanStack Table.

Usa el nombre en inglés en el código y al pedirle algo a un agente. Nombres contrastados con los
patrones de [WAI-ARIA APG](https://www.w3.org/WAI/ARIA/apg/patterns/) y con shadcn/ui; donde APG
no define el patrón, dice "—". Ejemplos vivos: [component.gallery](https://component.gallery/).

| Inglés | Español | Úsalo cuando | No confundir con | APG |
|---|---|---|---|---|
| Button | Botón | se ejecuta una acción | Link: navega a otra parte | button |
| Link | Enlace | se va a otra página o ancla | Button | link |
| Switch | Interruptor | encender/apagar con efecto inmediato | Checkbox: se aplica al enviar. Toggle | switch |
| Toggle | Botón de dos posiciones | activar un formato o filtro (negrita, "solo míos"); usa `aria-pressed` | Switch | button |
| Checkbox | Casilla | varias opciones, o aceptar algo | Switch | checkbox |
| Radio Group | Botones de opción | una sola de 2 a 5, todas visibles | Select | radio |
| Native Select | Lista del sistema | lo mismo, en formularios simples y móvil (`<select>`) | Select | — |
| Input | Campo de texto | una línea de texto libre | Textarea | — |
| Textarea | Área de texto | texto de varias líneas | Input | — |
| Select | Lista de selección | una de 6 a 15 opciones fijas | Combobox, Dropdown Menu | combobox / listbox |
| Combobox | Selector con búsqueda | muchas opciones, se escribe para filtrar | Select | combobox |
| Dropdown Menu | Menú de acciones | acciones sobre algo | Select: elige un valor | menu-button |
| Date Picker | Selector de fecha | elegir día en calendario | Input `type="date"` (suele bastar en móvil) | — |
| Slider | Deslizador | valor aproximado en un rango | Input numérico: valor exacto | slider |
| Spinbutton | Contador (− / +) | cantidades pequeñas | Slider | spinbutton |
| File Upload | Carga de archivos | adjuntar | — | — |
| Label | Etiqueta de campo | siempre, en todo campo | Placeholder: no sustituye a la etiqueta | — |
| Form | Formulario | recoger y enviar datos | — | — |
| Dialog / Modal | Diálogo modal | tarea corta que bloquea la página | Drawer, Sheet, Popover | dialog-modal |
| Alert Dialog | Diálogo de confirmación | confirmar algo destructivo | Dialog: se puede cerrar sin decidir | alertdialog |
| Drawer | Cajón inferior | en móvil, acciones desde abajo arrastrando | Sheet | dialog-modal |
| Sheet | Panel lateral | detalle o edición sin salir de la lista | Sidebar: navegación fija | dialog-modal |
| Popover | Globo emergente | contenido interactivo anclado a un control | Tooltip | — |
| Tooltip | Ayuda flotante | texto corto al enfocar o pasar el ratón | Popover: admite controles | tooltip |
| Toast (`sonner`) | Aviso temporal | confirmar algo que ya pasó | Alert, Banner: se quedan | — (`role="status"`) |
| Alert | Aviso en línea | problema o dato importante junto a su contexto | Toast | alert |
| Banner | Franja de aviso | mensaje que afecta a toda la app. **No** le pongas `role="banner"`: ese rol es la cabecera del sitio | Alert | — |
| Badge | Distintivo | estado o conteo, no se pulsa | Chip | — |
| Chip / Tag | Ficha | filtro o valor que se quita | Badge | — |
| Card | Tarjeta | un objeto con varios datos y acciones | no es un marco para todo | — |
| Table | Tabla | comparar registros por columnas | Data Table / Data Grid | table |
| Data Table / Data Grid | Tabla interactiva | ordenar, filtrar o editar celdas | Table | grid (si las celdas se navegan) |
| List | Lista | registros en secuencia; en móvil, en vez de tabla | — | — |
| Tabs | Pestañas | vistas hermanas del mismo objeto | Segmented Control, navegación | tabs |
| Segmented Control (`toggle-group` controlado, `type="single"`, sin permitir valor vacío) | Control segmentado | cambiar modo de vista (día/semana): siempre queda uno elegido | Tabs. Si es un dato de formulario obligatorio, Radio Group | radio |
| Accordion | Acordeón | varias secciones que se abren | Collapsible: una sola | accordion |
| Collapsible / Disclosure | Desplegable | mostrar u ocultar un bloque | Accordion | disclosure |
| Breadcrumb | Migas de pan | jerarquía de 3 o más niveles | Stepper | breadcrumb |
| Pagination | Paginación | listas largas por páginas | Infinite Scroll | — |
| Sidebar (`sidebar`) | Barra lateral | navegación principal fija y plegable | Sheet | — (dentro, landmark `navigation`) |
| Navbar | Barra superior | navegación principal arriba: `<header>` + `<nav>` con enlaces, sin componente | Navigation Menu | — (landmarks `banner` y `navigation`) |
| Navigation Menu | Menú de navegación | enlaces del sitio con paneles que se despliegan | Dropdown Menu: acciones. Menubar | disclosure, no `menu` |
| Stepper | Pasos | proceso con orden obligatorio | Tabs, Breadcrumb | — |
| Skeleton | Esqueleto de carga | se conoce la forma del contenido | Spinner: no se conoce | — |
| Spinner | Indicador de carga | espera corta sin forma conocida | Progress | — |
| Progress | Barra de progreso | se sabe cuánto falta | Spinner, Meter | — |
| Meter | Medidor | valor dentro de un rango (cupo usado) | Progress | meter |
| Empty State | Estado vacío | no hay datos: explica y ofrece la acción | error | — |
| Avatar | Avatar | identificar a una persona | — | — |
| Command Palette | Paleta de comandos | buscar y ejecutar con el teclado | Combobox | combobox |
