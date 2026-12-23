# Criterios "no parece IA"

Miden **falta de intención**, no un estilo prohibido, ni quién la hizo. Cristal, transiciones,
degradado o sombra **no son señal por sí solos**: lo son cuando no tienen función, estorban la
lectura o están en todo. Recetas y límites en [efectos.md](efectos.md).

## Señales detectables (cada una se cuenta; 0 es la meta)

1. Tema oscuro con acento neón que nadie pidió.
2. Cristal sin función ni legibilidad (en todo, apilado, con texto bajo 4.5:1); degradados, brillos o
   manchas de color de adorno, también las puestas solo para que el cristal se note; movimiento que
   no comunica nada o hace esperar.
3. Tres tarjetas iguales con un número grande y una etiqueta, repitiendo la lista.
4. Tarjeta dentro de tarjeta (un marco de cristal con su hoja opaca para los datos no cuenta).
5. Etiquetas pequeñas en mayúsculas espaciadas sobre los títulos (cuéntalas: con dos es patrón).
6. Emojis como iconos, o un icono en cada título.
7. Texto de relleno: "Lorem", "Item 1", "Potencia tu negocio", cifras redondas inventadas.
8. Radio, borde, sombra y espaciado idénticos en todo: nada pesa más por su forma.
9. Componentes de fábrica sin adaptar (el tema por defecto de la librería).
10. La acción principal no se distingue, o los datos quedan bajo el primer pantallazo.
11. Pastillas de color en datos que no son un estado (una forma de pago, un porcentaje de adorno).
12. Un dibujo, saludo o gráfico que ocupa sitio y no ayuda a decidir ni a hacer nada.
13. Lo que pide acción (caja sin cerrar, existencias agotadas) relegado a una tarjeta secundaria.

## Estéticas por defecto: se reconocen por la combinación

| Combinación | Piezas |
|---|---|
| "tecnológica" | oscuro o blanco + morado o índigo, degradado, brillos |
| "editorial cálida" | fondo crema + titulares con serifa + acento terracota + borde de color a la izquierda del panel + etiquetas en mayúsculas espaciadas |

**Ninguna pieza es mala por sí sola.** Una serifa, un crema o un terracota pueden ser justo lo del
negocio. Lo genérico es usarlas juntas sin un motivo de ese negocio escrito en `DESIGN.md`
("cálido", "elegante" o "legible" no lo son). Salir de una no es pasarse a otra receta: cambiar
crema y terracota por gris y verde sin motivo es lo mismo con otro color.

## Cinco preguntas, respondidas mirando las capturas

| Pregunta | Para aprobar |
|---|---|
| 1. **A ciegas:** ¿de qué negocio es? | Acierta el oficio y señala en la captura qué lo delata |
| 2. ¿Se entiende en 5 segundos qué es y qué hago? | Sí |
| 3. ¿Cada sección tiene motivo? | Sí, el de la ficha |
| 4. ¿El contenido es real? | Sí |
| 5. ¿Se nota el rasgo propio de DESIGN.md? | Sí |

La 1 se contesta con `ciega-360.png` y `ciega-1440.png`, que `ui-check` saca con nombres y textos
tapados, y **antes** de que el revisor vea nada más ([cómo](revision-otra-ia.md)). "Podría ser de
muchos" no aprueba: el rasgo propio está en el color o en el texto y tiene que estar en la forma.
Las demás citan la captura que las sostiene; "más o menos" es que no aprueba.
