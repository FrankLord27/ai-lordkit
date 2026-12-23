import assert from 'node:assert/strict';
import { compareStates, contrast, evaluate, validate, verdict } from '../../skills/ui-ux-polish/scripts/ui-check.mjs';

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
assert.match(verdict(0, 0).line, /^APROBADO/);
assert.equal(verdict(0, 2).code, 3);
assert.match(verdict(0, 2).line, /^PENDIENTE/);
assert.equal(verdict(1, 2).code, 1);
assert.match(verdict(1, 0).line, /^NO APROBADO/);
const corte = evaluate({ ...ok, focusCut: 40 }, 360, 'datos').find((r) => r.rule === 'foco-sin-recorrer');
assert.equal(corte?.level, 'aviso');

