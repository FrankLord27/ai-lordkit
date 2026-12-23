# Revisión por otra IA (paso 5)

"Otra IA" es un modelo de **otra familia** (otro proveedor) que el que construyó. Sonnet revisando
a Opus, o Claude dentro de Copilot o de Antigravity revisando a Claude Code, **no cuenta**: lo que
importa es el modelo, no el programa.

Encargo (igual en todos): *"Revisa sin editar. Lee `<ficha>`, `DESIGN.md`,
`references/criterios-no-generico.md` y las capturas de `<carpeta>`. Cuenta las señales y responde
las cinco preguntas citando la captura. Lista los 5 problemas más graves."*

| Revisor | Comando (desde el proyecto) |
|---|---|
| Codex | `codex exec -s read-only "<encargo>" -i <captura>.png <captura>.png` |
| Antigravity | `agy --model <modelo de otra familia> --mode plan -p "<encargo>"` |
| Copilot | `copilot --model <modelo de otra familia> -p "<encargo>" --allow-tool=read --attachment <captura>.png --attachment <captura>.png` |
| Claude Code | `claude -p "<encargo>" --permission-mode plan` |

En Copilot el modo `-p` no puede preguntar y deniega lo que ninguna regla permite: `--allow-tool=read`
le deja leer la ficha y `DESIGN.md`, y `--attachment` adjunta cada captura (`copilot --help`,
`copilot help permissions`).

Las capturas salen del equipo hacia ese proveedor: que sean con datos inventados, no de clientes
reales, salvo permiso del dueño. En Orca también vale un worker con otro agente.

**Si no hay otra IA disponible** (no está instalada, sin sesión, sin cupo), se escribe
`Revisión por otra IA: PENDIENTE (<motivo>)`. Una pantalla con la revisión pendiente **no está
aprobada**: se dice así al dueño y en el PR.
