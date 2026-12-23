# Crítica sin plugins (paso 4)

Para cuando no está `impeccable`. `ui-check` se ejecuta **dos veces**: al terminar el paso 3, para
tener las capturas de esta crítica, y otra al final (paso 5), ya corregido. Se miran las capturas,
no el código, y se escribe una lista `problema → captura → arreglo`.

- **Primer vistazo:** ¿qué manda en la pantalla? ¿Es lo más importante para quien la usa?
- **¿Quedó plana?** ¿Se separan a simple vista el fondo, el contenido y lo que hay que hacer? Ser
  distinta de otra no basta si parece un borrador: faltan planos, peso o acabado (claro, oscuro, móvil).
- **Acción:** ¿hay una sola principal por vista y se distingue de las secundarias?
- **Jerarquía:** ¿lo pendiente pesa más que lo ya hecho o cancelado?
- **El texto dice lo que pasa:** si pone "por orden de llegada", ¿está ordenado así y no por hora?
  ¿Cuadran plurales, cifras, filtros y opciones con los datos de la lista?
- **Español:** solo la primera letra y los nombres propios en mayúscula ("Miércoles, 23 de
  diciembre"; `capitalize` en CSS produce "23 De Diciembre").
- **Acciones según el estado:** nada que no se pueda hacer ahí ("Limpiar filtros" sin filtros
  puestos, "Anterior" en la primera página).
- **Estados:** vacío y error, ¿dicen qué pasó y qué hacer? ¿La carga se ve, sin afirmar datos que aún
  no llegaron ("0 citas", "libre")?
- **Móvil:** ¿cuánto hay que bajar hasta el primer dato? Los filtros secundarios se pliegan. ¿Se
  puede cerrar todo lo que se abre? ¿Algo tapa lo que se consultaba?
- **Efectos:** ¿el cristal se lee sobre lo peor que puede pasar por detrás, va solo en lo que flota y
  cumple algo? ¿Las transiciones explican qué cambió sin hacer esperar? ¿El esqueleto tiene la forma
  de lo que llega, sin saltos? ([efectos.md](efectos.md))
- **Sobra:** quita un adorno o un texto y comprueba si se echa en falta.
