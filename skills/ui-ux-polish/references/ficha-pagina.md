# Paso 1 — Ficha de página (se aprueba antes de programar)

Una por pantalla nueva, en `docs/paginas/<nombre>.md`. Se llena en conversación, se muestra al
dueño y **no se escribe código hasta que diga que sí**. Solo en una ejecución no interactiva
(nadie puede contestar) se sigue, con las suposiciones marcadas como `(supuesto)`.

```md
# Página: <nombre>
- **Para quién:** <rol concreto, dónde está y con qué aparato>
- **Acción principal:** <una sola, con verbo>
- **Aprobada por el dueño:** pendiente | sí (fecha)

## Secciones, en orden visual (de lo más visible a lo menos)
| # | Sección | Motivo (qué decide o hace el usuario con ella) |
|---|---------|------------------------------------------------|

## Contenido real
<3 a 10 registros realistas del dominio, incluido el caso largo (nombre de 40+ caracteres),
textos de botones, encabezados y mensajes. Nada de "Lorem", "Item 1" ni cifras inventadas.>

## Estados
| Estado | Qué se ve | Qué puede hacer el usuario |
|---|---|---|
| datos · cargando · vacío · error · error de formulario · sin permiso | | |

## Móvil (360) · tableta (768) · escritorio (1440)
<qué cambia de sitio, qué se colapsa y dónde queda la acción principal en cada uno>
```

Regla: una sección sin motivo se borra. Tres tarjetas de cifras que repiten lo que la lista ya
muestra no tienen motivo.
