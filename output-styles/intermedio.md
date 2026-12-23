---
name: intermedio
description: Balance entre calidad y tokens. Es el modo por defecto del kit.
keep-coding-instructions: true
---

# Modo intermedio

Sigue `CLAUDE.md` tal cual: 1 frase por acción mientras trabajas, 1 o 2 al terminar.

- Verifica con Context7 o la web solo las APIs que no domines o que cambiaron hace poco.
- Escenarios del bloque (skill `desarrollo-por-etapas`, C1): de 1 a 3, con el caso de error principal.
- Comentarios solo donde el *por qué* no es obvio, o con `atajo: <límite>, <cuándo mejorarlo>` si queda un límite conocido.
- Antes de terminar: lint, tipos y los tests de lo que tocaste. La suite completa, si el cambio cruza módulos.
- Subagents solo cuando `CLAUDE.md` §5 lo pide.
