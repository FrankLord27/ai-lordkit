import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkReview, compareStates, containerSides, contrast, errorGuard, evaluate, evaluateLayout, groupWidths, isPngFile, justifications, open, sweepViews, validate, verdict, widthLimits } from '../../skills/ui-ux-polish/scripts/ui-check.mjs';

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

// puntos de corte: los dos lados exactos de cada uno, se escriba como se escriba
const widths = (...queries) => sweepViews(queries).map((v) => v.width);
const fixed = [320, 390, 1920];
assert.deepEqual(widths(), fixed);
for (const q of ['(min-width: 640px)', '(width >= 40rem)', '(max-width: 639px)', '(max-width: 639.98px)', '(width < 40em)', '(40rem <= width)', '(639px < width)', 'not all and (min-width: 640px)']) {
  assert.deepEqual(widths(q), [320, 390, 639, 640, 1920], q);
}
assert.deepEqual(widths('(40rem <= width < 60rem)'), [320, 390, 639, 640, 959, 960, 1920]);
assert.deepEqual(widths('(min-width: 768px)'), [320, 390, 767, 1920]); // 768 ya se mira entero
assert.deepEqual(widths('(min-width: 200px)', '(max-height: 500px)', '(min-device-width: 700px)', '(prefers-reduced-motion: reduce)'), fixed);
assert.deepEqual(widthLimits('(min-inline-size: 30rem)'), [{ value: 30, unit: 'rem', strict: false }]);
const side = (size, query, rem = 16) => Object.values(containerSides([{ id: 0, size, em: 20, rem, queries: [query] }]));
assert.deepEqual([side(479, '(width >= 30rem)'), side(480, '(width >= 30rem)')], [[false], [true]]);
assert.deepEqual([side(480, '(max-width: 480px)'), side(480.5, '(max-width: 480px)')], [[false], [true]]);
assert.deepEqual(side(400, '(min-width: 20em)'), [true]); // em, el del contenedor

// ninguna carga se mide si responde con error o no responde
const visit = (response, accepts) => open({
  newPage: async () => ({ on() {}, goto: async () => response, waitForLoadState: async () => {} }),
}, 'http://x/', new Map(), accepts);
const answer = (status) => ({ ok: () => status < 300, status: () => status });
await visit(answer(200));
await assert.rejects(visit(answer(503)), /respondió 503/);
await assert.rejects(visit(null, () => true), /no dio respuesta/);
const { accepts } = errorGuard(new Set());
await visit(answer(500), accepts);
await visit(answer(500), accepts);
await assert.rejects(visit(answer(503), accepts), /respondió 503/);
await assert.rejects(visit(answer(200), accepts), /respondió 200/);

// el mismo culpable en varios anchos es una sola línea, con el detalle del peor
const wide = (overflow, width) => evaluateLayout({ overflow, culprits: ['div.fila'] }, width, 'datos');
const [group, ...rest] = groupWidths([...wide(12, 390), ...wide(40, 320), ...wide(5, '844x390')]);
assert.deepEqual([rest.length, group.widths, group.width], [0, [320, 390, '844x390'], 320]);
assert.match(group.detail, /40px; lo causa div\.fila/);
const lap = (kind) => evaluateLayout({ overflow: 0, overlaps: [{ a: 'p', b: 'h1', kind }] }, 390, 'datos')[0].level;
assert.deepEqual([lap('flujo'), lap('cabecera'), lap('capa')], ['fallo', 'fallo', 'aviso']);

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

// contraste sobre cristal: solo se justifica con ambos extremos medidos (>= 4.5:1)
assert.ok(justifications('- ui-check contraste: barra de cristal, 7.8:1 sobre oscuro y 17.8:1 sobre claro').contraste);
assert.ok(justifications('- ui-check contraste: barra de cristal, claro 5,2:1 y negro 6,1:1').contraste);
assert.equal(justifications('- ui-check contraste: se ve bien sobre el cristal').contraste, undefined);
assert.equal(justifications('- ui-check contraste: 6.5:1 sobre blanco').contraste, undefined);
assert.equal(justifications('- ui-check contraste: 3.2:1 sobre oscuro y 12:1 sobre claro').contraste, undefined);
assert.equal(justifications('- ui-check contraste: 25:1 sobre claro y 6:1 sobre oscuro').contraste, undefined);

// revisión por otra IA: sin registro completo es "pendiente", nunca "aprobado"
const review = `- Construyó: Sonnet (Anthropic)
- Revisó: GPT (OpenAI)
- Capturas: r/ciega-360.png, r/ciega-1440.png, r/datos-360.png, r/datos-1440.png
- Acierta el negocio: sí
- Veredicto: aprobada

## Prueba a ciegas
NEGOCIO: taller mecánico
Columnas por puesto.

## Respuestas
P2: sí — se ve la acción (datos-360.png)
P3: sí — cada bloque decide algo (datos-1440.png)
P4: sí — placas reales (datos-1440.png)
P5: sí — los puestos (ciega-1440.png)
`;
const code = (text, exists = () => true) => checkReview(text, exists).code;
assert.equal(code(review), 0);
assert.match(checkReview(review, () => true).line, /^Formato: completo\nDecisión del revisor: aprobada/);
assert.equal(code(review.replace('Veredicto: aprobada', 'Veredicto: no aprobada')), 1);
assert.equal(code(review.replace('P3: sí', 'P3: no')), 1);
assert.equal(code(review.replace('Acierta el negocio: sí', 'Acierta el negocio: no')), 1);
assert.equal(code(review.replace('NEGOCIO: taller mecánico', 'NEGOCIO: podría ser de muchos')), 1);
assert.equal(code(review.replace('NEGOCIO: taller mecánico', 'NEGOCIO: varios negocios')), 1);
assert.equal(code(review.replace('NEGOCIO: taller mecánico', 'NEGOCIO: colegio con varios cursos')), 0);
assert.equal(code(review.replace('NEGOCIO: taller mecánico', 'NEGOCIO: taller con muchos puestos')), 0);
assert.equal(code(null), 3);
assert.equal(code(review.replace('GPT (OpenAI)', 'Opus (anthropic)')), 3);
// misma familia de modelo con distinto cliente tampoco cuenta
assert.equal(code(review.replace('Sonnet (Anthropic)', 'Claude Sonnet (Claude Code)').replace('GPT (OpenAI)', 'Claude Opus (Antigravity)')), 3);
assert.equal(code(review.replace('GPT (OpenAI)', 'Claude Haiku (Copilot)')), 3);
assert.equal(code(review.replace('Sonnet (Anthropic)', 'GPT-5 (Codex)').replace('GPT (OpenAI)', 'o3 (Copilot)')), 3);
assert.equal(code(review.replace('Sonnet (Anthropic)', 'Gemini 2.5 (Antigravity)').replace('GPT (OpenAI)', 'Gemini Flash (Google)')), 3);
// familia desconocida queda pendiente y lo dice
const unknown = checkReview(review.replace('Sonnet (Anthropic)', 'ModeloX (Desconocido)'), () => true);
assert.equal(unknown.code, 3);
assert.match(unknown.line, /familia/i);
assert.equal(code(review.replace('Sonnet (Anthropic)', 'Copilot (GitHub)')), 3);
assert.equal(code(review, () => false), 3);
assert.equal(code(review.replace('r/ciega-1440.png, ', '')), 3);
assert.equal(code(review.replace(', r/datos-360.png', '')), 3);
assert.equal(code(review.replace(' (datos-1440.png)\nP4', '\nP4')), 3);
assert.equal(code(review.replace('(datos-360.png)', '(otra.png)')), 3);
assert.equal(code(review.replace('NEGOCIO: taller mecánico\n', '')), 3);
assert.equal(code(review.replace('- Veredicto: aprobada\n', '')), 3);

// capturas reales: exige archivo no vacío con firma PNG
const pngDir = mkdtempSync(join(tmpdir(), 'ui-check-png-'));
try {
  const pngBytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 1)]);
  const files = ['ciega-360.png', 'ciega-1440.png', 'datos-360.png', 'datos-1440.png'];
  for (const f of files) writeFileSync(join(pngDir, f), pngBytes);
  const realReview = review.replace(/r\//g, `${pngDir}/`);
  assert.equal(checkReview(realReview, isPngFile).code, 0);
  writeFileSync(join(pngDir, 'ciega-360.png'), ''); // 0 bytes
  assert.equal(checkReview(realReview, isPngFile).code, 3);
  writeFileSync(join(pngDir, 'ciega-360.png'), 'no es un png pero tiene texto');
  assert.equal(checkReview(realReview, isPngFile).code, 3);
  rmSync(join(pngDir, 'ciega-360.png'));
  mkdirSync(join(pngDir, 'ciega-360.png')); // directorio con nombre .png
  assert.equal(checkReview(realReview, isPngFile).code, 3);
} finally {
  rmSync(pngDir, { recursive: true, force: true });
}
// el caso que pasaba: una sola captura tapada, "Podría ser de muchos." y respuestas sin citar
const weak = `- Construyó: a (A)
- Revisó: b (B)
- Capturas: inicial/ciega-360.png
- Veredicto: aprobada

## Prueba a ciegas
Podría ser de muchos.

## Respuestas
1
2
3
4
5
`;
assert.equal(code(weak), 3);
