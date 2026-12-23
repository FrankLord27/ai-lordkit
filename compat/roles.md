## 5. Roles (en Claude Code son subagents)

Aquí no hay subagents de Claude Code. Cuando estas reglas nombren uno (`planner`, `explorer`, `backend-architect`, `frontend-specialist`, `qa-engineer`, `code-reviewer`, `security-auditor`, `git-workflow`, `debugger`, `perf-optimizer`, `db-migration-specialist`, `devops-engineer`, `readme-writer`), haz tú ese rol en la misma sesión, en este orden: planear → implementar → tests → revisión de código (+ revisión de seguridad si toca auth o datos sensibles) → git → PR.

- En 🔴 la revisión independiente es obligatoria. Sin otro agente o persona que revise, queda PENDIENTE.
- `schema.prisma` → `backend-architect`. Auth, sesiones o datos sensibles → `security-auditor` antes del merge.
- La revisión de código y la de seguridad pueden BLOQUEAR: si encuentras un problema grave, no commitees hasta corregirlo.
- **Prohibido** escribir IDs exactos de modelo en archivos de configuración.
- Los comandos `/new-project` y los modos (`completo`, `intermedio`, `ahorro`) son de Claude Code: aquí pide la tarea en lenguaje natural; el modo por defecto es `intermedio`.
