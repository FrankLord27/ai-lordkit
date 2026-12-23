# Código mínimo y alcance — guía de referencia

Ampliación de `CLAUDE.md` §0. Léela cuando necesites decidir si crear código nuevo, elegir una
dependencia, corregir un fallo con varios usos o resolver dudas frente a UI, AI-TDD o comentarios.

> Regla central: **simple en la solución, nunca en la lectura.** La solución más corta que
> resuelve el problema completo gana, pero solo después de entender todo lo que el cambio toca.

---

## 1. Primero entender (alcance real)

Antes de editar:

1. Lee el código afectado completo, no solo las líneas del diff que imaginas.
2. Enumera todo lo que el cambio debe alcanzar: **llamadores (usos), tests, fixtures,
   configuración y exportaciones**.
3. Identifica qué puede romper al usuario: datos que se perderían o expondrían, contratos que
   cambiarían o flujos que dejarían de funcionar.

**Relación con `CLAUDE.md` §7 (Tokens) y modo `ahorro`:** usar Grep/Glob sirve para localizar los
archivos afectados sin recorrer `node_modules` ni carpetas ajenas, nunca para saltarse la lectura
de llamadores, tests o exportaciones que dependen del cambio.

---

## 2. Orden antes de escribir

Toma la **primera opción** que resuelva el problema completo sin sacrificar los límites de la
sección 7:

1. **¿Hace falta?** Omite opciones, banderas, configuraciones y flexibilidad que nadie pidió;
   si algo queda fuera de alcance, nómbralo en una línea.
2. **¿Ya existe en el proyecto?** Reutiliza el componente, helper, hook, servicio o patrón de la
   casa siguiendo su misma convención.
3. **Biblioteca estándar o función de la plataforma**, **salvo que el proyecto tenga la suya**:
   un componente de la casa (`components/ui/*`, shadcn/ui adaptado a `DESIGN.md` o el sistema
   SCSS/BEM existente) gana siempre al control HTML nativo.
4. **Dependencia ya instalada** en `package.json`. **Nunca** añadas una dependencia nueva para
   pocas líneas de código (y cuando sí sea necesaria, respeta `minimumReleaseAge` y supply chain).
5. **Una línea legible** que otra persona entienda de un vistazo (un one-liner críptico no es
   código simple).
6. **El mínimo que funcione**, respetando las capas y convenciones del repo (sin wrappers,
   abstracciones ni conversiones de tipo especulativas).

### Ejemplos concretos

- **Selector de fecha en Next.js cuando ya existe `components/ui/input.tsx`:**
  - ❌ Instalar `react-datepicker` para un campo simple de fecha.
  - ❌ Escribir `<input type="date" className="border p-2" />` saltándose el componente `Input`
    del proyecto y sus estilos/accesibilidad.
  - ✅ Usar el `Input` existente (`<Input type="date" ... />`) junto con `Label`, validación Zod y
    mensajes de error accesibles (`aria-invalid`, `aria-describedby`).
- **Formatear moneda o fechas:**
  - ❌ Instalar `moment` o `numeral` para formatear un monto.
  - ✅ Reutilizar el helper de formato del proyecto si existe; si no, `Intl.NumberFormat` /
    `Intl.DateTimeFormat` de la plataforma.

---

## 3. Fallos en causa común e integridad al mover o unir código

- **Antes de corregir un fallo**, busca todos los usos de la función, componente o constante que
  tocas (`grep` / Grep). Corrige la causa raíz **una sola vez en el código común** en lugar de
  parchear solo el llamador donde se reportó el síntoma.
- **Diferencia con "bugs ajenos" (`CLAUDE.md` §0):** todos los usos afectados por la **misma
  causa** entran en el alcance del arreglo. En cambio, código muerto o bugs no relacionados que
  encuentres al leer se reportan sin mezclarlos en el diff.
- **Al mover, extraer o unificar código**, conserva intactos su **manejo de errores**, su
  **validación en fronteras** y su comportamiento en casos borde. Simplificar nunca significa
  tragar excepciones ni quitar validaciones.
- **Entre dos opciones igual de cortas**, elige la que maneja bien los casos borde.

---

## 4. Prueba mínima vs. AI-TDD y puertas de calidad

Esta regla fija un **piso mínimo**, nunca un techo:

| Tipo de cambio | Requisito mínimo |
| --- | --- |
| Cambio trivial (copy, estilo puntual sin lógica, renombrado mecánico) | No requiere prueba nueva; verifica que lo existente sigue en verde. |
| Lógica nueva no trivial (rama, bucle, parser, cálculo, util puro) | **Al menos una prueba pequeña** que ejercite la lógica y sus casos borde. |
| Dinero, efectos en BD, estado multi-tenant, seguridad | **Manda `CLAUDE.md` §8 (AI-TDD)**: contratos → test rojo primero → implementación → suite completa. |
| Bloques de `desarrollo-por-etapas` o módulos de `backend-quality-gate` | **Mandan sus puertas de calidad** (escenarios, integración, e2e, `/blindar`). |

En resumen: los utils puros con lógica no trivial sí dejan al menos una prueba pequeña (aunque §8 no
exija el ciclo rojo-primero completo), y donde AI-TDD o las puertas de calidad aplican, **no se
rebajan**.

---

## 5. Marca de atajos (`atajo:`) y comentarios

- Comenta solo el *por qué* que el código no expresa por sí mismo, en una línea.
- Todo atajo deliberado con un límite conocido se marca con el prefijo **`atajo:`** en español,
  indicando **el límite** y **cuándo mejorarlo**:

```ts
// atajo: paginación por offset sobre catálogo chico (<5k filas); pasar a cursor al superar 50k
const items = await prisma.product.findMany({ skip, take, select: ... });
```

```sh
# atajo: carga el listado completo en memoria (<1000 líneas); pasar a streaming si crece el archivo
```

- **Cuándo usar `atajo:` vs. `TODO`/`FIXME`:**
  - `atajo:` documenta una decisión deliberada y acotada que hoy funciona dentro de un límite
    explícito; es válido sin número de issue si declara tanto el límite como la condición de mejora.
  - `TODO`/`FIXME` señala trabajo incompleto o deuda abierta y requiere issue o resolución antes
    del merge.
- No uses `atajo:` para justificar recortes en seguridad, validación, pérdida de datos o
  accesibilidad (sección 7).

---

## 6. Cierre honesto (dentro de `CLAUDE.md` §1)

Dentro de las 1-2 frases de cierre que ya pide §1, indica siempre:

1. Qué cambió.
2. **Qué no se comprobó** (por ejemplo, entorno sin Docker, flujo móvil o pruebas e2e no corridas).
3. **Qué riesgo queda** para el usuario (si no hay ninguno relevante, dilo en dos palabras).

Nunca cierres con "debería funcionar".

---

## 7. Qué nunca se recorta (y encaje con interfaz y seguridad)

Ninguna búsqueda de simplicidad permite recortar:

- **Validación en fronteras** (esquemas Zod estrictos, DTOs con `nestjs-zod`, validación de
  variables de entorno y parámetros externos).
- **Manejo de errores que evita perder datos** (transacciones, rollbacks, errores explícitos en vez
  de fallos silenciosos).
- **Seguridad** (autenticación, autorización fail-closed, aislamiento multi-tenant, protección de
  secretos y supply chain).
- **Accesibilidad** (HTML semántico, `<label>`, `aria-invalid`, `aria-describedby`, foco visible,
  teclado y objetivos táctiles).
- **Estados de interfaz**: cargando (`Skeleton`), vacío (con acción), error (con reintento) y error
  de formulario.
- **Nada que el usuario pidió explícitamente.**

**Encaje con `ui-ux-polish`:** "código mínimo" no salta la ficha de página, `DESIGN.md`, `ui-check`
ni la revisión por otra IA cuando la tabla "Qué pasos tocan" de `ui-ux-polish` los exige. Tampoco
reemplaza componentes del proyecto por controles nativos sin envolver.

---

## 8. Crédito y licencia (material de terceros)

Las reglas de este documento y la ampliación de `CLAUDE.md` §0 adaptan e integran ideas de
**Ponytail** ([DietrichGebert/ponytail](https://github.com/DietrichGebert/ponytail),
`skills/ponytail/SKILL.md` en el commit `c01848810e995f356b91dfcf5d1d24fa8c5dda67`) a las normas,
el flujo y los estándares de `ai-lordkit`. No se instala su complemento, ni sus hooks ni sus
comandos.

```text
MIT License

Copyright (c) 2026 DietrichGebert

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
