# Revisión por otra IA (paso 5)

"Otra IA" es un modelo de **otra familia** (otro proveedor) que el que construyó. Sonnet revisando
a Opus, o Claude dentro de Copilot o de Antigravity revisando a Claude Code, **no cuenta**: lo que
importa es el modelo, no el programa.

## Dos encargos separados

**1. A ciegas**, desde una carpeta vacía que solo tenga `ciega-360.png` y `ciega-1440.png` (si ve el
proyecto, ya sabe la respuesta): *"Mira `ciega-360.png` y `ciega-1440.png`. Los textos están
tapados. ¿De qué negocio es esta pantalla? Di uno, el que más creas, y qué ves que lo delata. Si
podría ser de muchos, dilo."*

**2. Revisión**, desde el proyecto: *"Revisa sin editar. Lee `<ficha>`, `DESIGN.md`,
`criterios-no-generico.md` y las capturas de `<carpeta>`. Cuenta las señales, responde las preguntas
2 a 5 citando la captura y lista los 5 problemas más graves."*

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
- Capturas: docs/revisiones/<pagina>/ciega-360.png, docs/revisiones/<pagina>/datos-360.png
- Veredicto: <aprobada | no aprobada>

## Prueba a ciegas
<respuesta literal>

## Respuestas
<preguntas 2 a 5 y problemas, literal: al menos 5 líneas>
```

`node ~/.claude/skills/ui-ux-polish/scripts/ui-check.mjs --review docs/revisiones/<pagina>.md`
dice `APROBADA` (0), `NO APROBADA` (1) o `PENDIENTE` (3): sin archivo, incompleto o del mismo
proveedor. El script no puede saber si las respuestas son verdaderas: el dueño las lee.

**Si no hay otra IA disponible** (no está instalada, sin sesión, sin cupo), queda
`Revisión por otra IA: PENDIENTE (<motivo>)`. **Nunca "aprobada"**: se dice así al dueño y en el PR.
