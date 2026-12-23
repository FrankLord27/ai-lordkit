# Revisión por otra IA (paso 5)

"Otra IA" es un modelo de **otra familia** (otro proveedor) que el que construyó. Sonnet revisando
a Opus, o Claude dentro de Copilot o de Antigravity revisando a Claude Code, **no cuenta**: lo que
importa es el modelo, no el programa.

## Dos encargos separados

**1. A ciegas**, desde una carpeta vacía que solo tenga `ciega-360.png` y `ciega-1440.png` (si ve el
proyecto, ya sabe la respuesta): *"Mira `ciega-360.png` y `ciega-1440.png`. Los textos están
tapados. ¿De qué negocio es esta pantalla? Empieza con una línea `NEGOCIO: <un oficio>` o
`NEGOCIO: no se puede saber`, y después di qué ves que lo delata."*

**2. Revisión**, desde el proyecto: *"Revisa sin editar. Lee `<ficha>`, `DESIGN.md`,
`criterios-no-generico.md` y las capturas de `<carpeta>`. Cuenta las señales. Responde las preguntas
2 a 5 con una línea cada una, `P2: sí|no — motivo (captura.png)`. Lista los 5 problemas más graves."*

| Revisor | Comando |
|---|---|
| Codex | `codex exec -s read-only --skip-git-repo-check "<encargo>" -i <captura>.png <captura>.png` |
| Antigravity | `agy --model <modelo de otra familia> --mode plan -p "<encargo>"` |
| Copilot | `copilot --model <modelo de otra familia> -p "<encargo>" --allow-tool=read --attachment <captura>.png --attachment <captura>.png` |
| Claude Code | `claude -p "<encargo>" --permission-mode plan` |

En Copilot el modo `-p` no puede preguntar y deniega lo que ninguna regla permite: `--allow-tool=read`
le deja leer, y `--attachment` adjunta cada captura (`copilot --help`, `copilot help permissions`).

Las capturas salen del equipo hacia ese proveedor: que sean con datos inventados, no de clientes
reales, salvo permiso del dueño. En Orca también vale un worker con otro agente.

## Dejarlo guardado

Copia las capturas revisadas a `docs/revisiones/<pagina>/` y escribe `docs/revisiones/<pagina>.md`
con las respuestas **tal cual las dio** el revisor:

```md
- Construyó: <modelo> (<proveedor>)
- Revisó: <modelo> (<proveedor>)
- Capturas: docs/revisiones/<pagina>/ciega-360.png, …/ciega-1440.png, …/datos-360.png, …/datos-1440.png
- Acierta el negocio: <sí | no>
- Veredicto: <aprobada | no aprobada>

## Prueba a ciegas
<respuesta literal, con su línea NEGOCIO:>

## Respuestas
<las líneas P2 a P5 y los problemas, literal>
```

`node ~/.claude/skills/ui-ux-polish/scripts/ui-check.mjs --review docs/revisiones/<pagina>.md`
dice por separado si el **formato** está completo y cuál es la **decisión del revisor**: `APROBADA`
(0), `NO APROBADA` (1, también si a ciegas no se identifica el negocio) o `PENDIENTE` (3). Las rutas
van enteras. El script no puede saber si las respuestas son verdaderas: el dueño las lee.

**Si no hay otra IA disponible** (no está instalada, sin sesión, sin cupo), queda
`Revisión por otra IA: PENDIENTE (<motivo>)`. **Nunca "aprobada"**: se dice así al dueño y en el PR.
