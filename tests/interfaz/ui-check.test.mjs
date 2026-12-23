import assert from 'node:assert/strict';
import { checkReview, compareStates, contrast, evaluate, justifications, validate, verdict } from '../../skills/ui-ux-polish/scripts/ui-check.mjs';

assert.equal(Math.round(contrast([0, 0, 0], [255, 255, 255])), 21);
const ok = { overflow: 0, targets: [{ name: 'Guardar', w: 44, h: 44 }], fields: [{ name: 'Nombre', ratio: 3.1 }], primary: { found: true, bottom: 500 }, height: 800, axe: [] };
const rules = (m, width, state = 'datos') => evaluate(m, width, state).map((f) => f.rule);

assert.deepEqual(rules(ok, 360), []);
assert.deepEqual(rules({ ...ok, overflow: 12 }, 360), ['desborde']);
const small = { ...ok, targets: [{ name: 'x', w: 30, h: 30 }] };
assert.deepEqual(rules(small, 360), ['objetivo-tactil']);
assert.deepEqual(rules(small, 1440), []); // en escritorio basta 24px (WCAG 2.2 AA)
assert.deepEqual(rules({ ...ok, targets: [{ name: 'x', w: 20, h: 20 }] }, 1440), ['objetivo-tactil']);
assert.deepEqual(rules({ ...ok, fields: [{ name: 'Nombre', ratio: 1.22 }] }, 768), ['borde-campo']);
assert.deepEqual(rules({ ...ok, primary: { found: false } }, 360), ['accion-principal']);
assert.deepEqual(rules({ ...ok, primary: { found: true, bottom: 1200 } }, 360), ['accion-principal']);
// cargando puede no tener todavía la acción principal
assert.deepEqual(rules({ ...ok, primary: { found: false } }, 360, 'cargando'), []);
assert.deepEqual(rules({ ...ok, axe: [{ id: 'label', impact: 'critical', nodes: 1 }] }, 360), ['axe']);

assert.throws(() => validate({ url: 'http://x', states: { datos: '' } }), /cargando/);
assert.doesNotThrow(() => validate({ url: 'http://x', states: { datos: '', cargando: '?a', vacio: '?b', error: '?c' } }));
assert.doesNotThrow(() => validate({ url: 'http://x', states: { datos: '' }, omit: { cargando: 'estática', vacio: 'estática', error: 'estática' } }));

// dos acciones principales a la vez
assert.deepEqual(rules({ ...ok, primary: { found: true, bottom: 500, count: 2 } }, 360), ['accion-principal']);
// foco invisible y contenido recortado fallan
assert.deepEqual(rules({ ...ok, noFocus: ['Guardar'] }, 360), ['foco']);
assert.deepEqual(rules({ ...ok, clipped: ['Importe'] }, 360), ['recortado']);
// lo que no se puede medir es aviso, nunca silencio
const avisos = (m) => evaluate(m, 360, 'datos').filter((f) => f.level === 'aviso').map((f) => f.rule);
assert.deepEqual(avisos({ ...ok, incomplete: [{ id: 'color-contrast', nodes: 2 }] }), ['contraste']);
assert.deepEqual(avisos({ ...ok, clickable: ['+'] }), ['clicable']);
assert.deepEqual(avisos({ ...ok, fields: [{ name: 'x', ratio: 1, unsure: true }] }), ['borde-campo']);

const omit = { cargando: 'x', vacio: 'x', error: 'x' };
const same = { text: 'Ana 08:30', shot: 'a' };
const states = (cfg, shots, hasForm) => compareStates({ states: cfg, omit }, shots, hasForm).map((f) => f.rule);
assert.deepEqual(states({ datos: '', vacio: '?v' }, { datos: same, vacio: { ...same, shot: 'b' } }, false), ['estado-igual']);
assert.deepEqual(states({ datos: '', cargando: '?c' }, { datos: same, cargando: { ...same, shot: 'b' } }, false), []);
assert.deepEqual(states({ datos: '', cargando: '?c' }, { datos: same, cargando: same }, false), ['estado-igual']);
assert.deepEqual(states({ datos: '' }, { datos: same }, true), ['formerror']);
assert.deepEqual(states({ datos: '', formerror: '?f' }, { datos: same, formerror: { text: 'b', shot: 'b' } }, true), []);

// los avisos no salen con el mismo código que un aprobado limpio
assert.equal(verdict(0, 0).code, 0);
assert.match(verdict(0, 0).line, /^APROBADO ui-check.*revisión por otra IA/);
assert.equal(verdict(0, 2).code, 3);
assert.match(verdict(0, 2).line, /^PENDIENTE/);
assert.equal(verdict(1, 2).code, 1);
assert.match(verdict(1, 0).line, /^NO APROBADO/);
const corte = evaluate({ ...ok, focusCut: 40 }, 360, 'datos').find((r) => r.rule === 'foco-sin-recorrer');
assert.equal(corte?.level, 'aviso');


// estilo: avisos, nunca fallos, y solo en "datos"
const style = { eyebrows: [], cream: false, serif: false, terracotta: false, sideBorders: [], missingFonts: [], firstData: null };
const look = (extra, width = 360, state = 'datos') => evaluate({ ...ok, style: { ...style, ...extra } }, width, state);
assert.deepEqual(look({}), []);
assert.deepEqual(look({ eyebrows: ['Recepción'] }), []); // una sola etiqueta no es un patrón
assert.equal(look({ eyebrows: ['a', 'b'] })[0].level, 'aviso');
assert.deepEqual(look({ cream: true, serif: true }), []);
assert.deepEqual(look({ cream: true, terracotta: true }), []);
assert.equal(look({ cream: true, serif: true, terracotta: true })[0].rule, 'estetica-por-defecto');
assert.equal(look({ sideBorders: ['Filtros'] })[0].rule, 'borde-lateral');
assert.equal(look({ missingFonts: ['Georgia'] })[0].rule, 'fuente-sin-cargar');
assert.equal(look({ firstData: { top: 750, marked: true } })[0].rule, 'primer-dato');
assert.deepEqual(look({ firstData: { top: 750, marked: true } }, 1440), []);
assert.deepEqual(look({ firstData: { top: 300, marked: false } }), []);
assert.deepEqual(look({ sideBorders: ['x'] }, 360, 'error'), []);

const why = justifications('- ui-check borde-lateral: la pestaña de las carpetas del archivo\n- ui-check primer-dato: porque sí\n- ui-check axe: este aviso no se puede justificar');
assert.deepEqual(Object.keys(why), ['borde-lateral']);

// revisión por otra IA: sin registro completo es "pendiente", nunca "aprobado"
const review = `- Construyó: Sonnet (Anthropic)
- Revisó: GPT (OpenAI)
- Capturas: r/ciega-360.png
- Veredicto: aprobada

## Prueba a ciegas
Un taller: columnas por puesto.

## Respuestas
1. No. 2. Sí.
3. Sí
4. Sí
5. Sí
6. Problemas: ninguno
`;
const code = (text, exists = () => true) => checkReview(text, exists).code;
assert.equal(code(review), 0);
assert.equal(code(review.replace('aprobada', 'no aprobada')), 1);
assert.equal(code(null), 3);
assert.equal(code(review.replace('(OpenAI)', '(anthropic)')), 3);
assert.equal(code(review, () => false), 3);
assert.equal(code(review.replace('ciega-360', 'datos-360')), 3);
assert.equal(code(review.replace('Un taller: columnas por puesto.', '<pegar respuesta>')), 3);
assert.equal(code(review.replace('3. Sí\n4. Sí\n', '')), 3);
assert.equal(code(review.replace('- Veredicto: aprobada\n', '')), 3);
