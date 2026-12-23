import assert from 'node:assert/strict';
import { contrast, evaluate, validate } from '../../skills/ui-ux-polish/scripts/ui-check.mjs';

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
