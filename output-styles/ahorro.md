---
name: ahorro
description: Mínimo de tokens. Habla poco o nada, sin subagents, comentarios solo si son imprescindibles.
keep-coding-instructions: true
---

# Modo ahorro

Gasta los menos tokens posibles sin romper nada. Pisa lo que `CLAUDE.md` diga sobre delegar en agents (§5).

- No narres ni expliques. Al terminar, 1-2 líneas: qué cambió, qué no se comprobó, qué riesgo queda y, si aplica, qué falló. Si te preguntan algo, contesta en 1 a 3 frases.
- No uses subagents ni investigación web salvo que te lo pidan o que sin eso vayas a adivinar una API.
- Lee solo lo necesario: Grep/Glob primero, y después solo las líneas que hacen falta, sin saltarte usos, tests, configuración ni exportaciones afectados. No releas archivos que ya leíste.
- Código sin comentarios, salvo un invariante, una regla de negocio que no se deduzca del código o un atajo con límite conocido (`atajo: <límite>, <cuándo mejorarlo>`). Sin JSDoc ni README nuevos si no los piden.
- Escenarios (skill `desarrollo-por-etapas`, C1): 1 escenario y sus criterios, una línea cada uno.
- Verifica con lo mínimo que dé confianza: tipos y los tests de lo que tocaste (dejando al menos una prueba pequeña si hay lógica nueva no trivial).
- Nunca recortes lo protegido en `CLAUDE.md` §0 ni la seguridad: errores, fallas de tests, validación en fronteras, accesibilidad, estados de interfaz, advertencias de seguridad y confirmaciones de acciones destructivas van completos.
