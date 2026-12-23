// Una carga que falla a mitad del recorrido no puede acabar en aprobado. Necesita navegador:
// UI_CHECK_DEPS=<carpeta con las dependencias> node tests/interfaz/respuestas.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
const good = readFileSync(here('./fixtures/buena.html'), 'utf8');
const wide = readFileSync(here('./fixtures/ancho-320.html'), 'utf8');
const failed = good.replace('<h1>Citas</h1>', '<h1>No se pudieron cargar las citas</h1>');
const down = good.replace('<h1>Citas</h1>', '<h1>Servicio caído</h1>');
// el aviso cambia de referencia en cada carga y esconde una parte en móvil: sigue siendo el mismo
const alert = (n) => good.replace('</h1>', `</h1><style>@media (max-width:600px){.largo{display:none}}</style><div role="alert">No se pudieron cargar<span class="largo"> las citas de hoy</span>. Referencia ${n}a7</div>`);
const unmarked = good.replace('</h1>', '</h1><p>No se pudieron cargar las citas</p>');
const section = (inside) => good.replace('</h1>', `</h1><section><h2>Hoy</h2>${inside}</section>`);
const swapped = failed.replace('</body>', "<script>addEventListener('resize', () => { document.querySelector('h1').textContent = 'Servicio caído'; });</script></body>");

// Por estado se abren tres páginas (360, 768 y 1440), después las dos del recorrido y al final las que
// confirman un fallo. `status` recibe el número de carga; el cuerpo es siempre una página completa.
const cases = {
  sano: { status: () => 200, code: 0, says: /^APROBADO/m },
  recorrido: { status: (n) => (n === 5 ? 503 : 200), code: 2, says: /respondió 503/ },
  confirmacion: { body: wide, status: (n) => (n > 5 ? 503 : 200), code: 2, says: /respondió 503/ },
  // el estado "error" puede responder con error, pero siempre con el mismo y con la misma interfaz
  'error-esperado': { error: () => [500, failed], code: 0, says: /^APROBADO/m },
  'error-con-aviso': { error: (n) => [200, alert(n)], code: 0, says: /^APROBADO/m },
  'error-en-seccion': { body: section('<p>Ocho citas</p>'), error: () => [500, section('<h3>No se pudieron cargar las citas</h3>')], code: 0, says: /^APROBADO/m },
  'error-otro-codigo': { error: (n) => (n > 2 ? [503, n > 3 ? down : failed] : [500, failed]), code: 2, says: /respondió 503/ },
  'error-sustituido': { error: (n) => [503, n > 3 ? down : failed], code: 2, says: /ya no se ve la interfaz de error/ },
  'error-al-cambiar-ancho': { error: () => [503, swapped], code: 2, says: /ya no se ve la interfaz de error/ },
  'error-sin-marcar': { error: () => [500, unmarked], code: 2, says: /no se reconoce la interfaz de error/ },
};

const loads = new Map();
const server = createServer((req, res) => {
  const { pathname, search } = new URL(req.url, 'http://x');
  const test = cases[pathname.slice(1)];
  if (!test) return res.writeHead(404).end();
  const n = (loads.get(req.url) ?? 0) + 1;
  loads.set(req.url, n);
  const [status, body] = search ? test.error(n) : [test.status?.(n) ?? 200, test.body ?? good];
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
  return res.end(body);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const dir = mkdtempSync(join(tmpdir(), 'ui-check-respuestas-'));

async function check([name, test]) {
  const config = join(dir, `${name}.json`);
  const omit = Object.fromEntries(['cargando', 'vacio', 'formerror', ...(test.error ? [] : ['error'])].map((s) => [s, 'página de prueba']));
  const states = { datos: '', ...(test.error && { error: '?error' }) };
  writeFileSync(config, JSON.stringify({ url: `http://127.0.0.1:${server.address().port}/${name}`, states, omit }));
  const run = spawn(process.execPath, [here('../../skills/ui-ux-polish/scripts/ui-check.mjs'), config, '--out', join(dir, name), '--channel', 'chrome'], { cwd: process.env.UI_CHECK_DEPS });
  let log = '';
  for (const stream of [run.stdout, run.stderr]) stream.on('data', (chunk) => { log += chunk; });
  const code = await new Promise((done) => run.on('close', done));
  const passed = code === test.code && test.says.test(log);
  console.log(`${passed ? 'ok  ' : 'FALLA'} ${name}: sale ${code}, se espera ${test.code}${passed ? '' : `\n${log}`}`);
  return passed;
}

try {
  const results = [];
  const list = Object.entries(cases);
  while (list.length) results.push(...await Promise.all(list.splice(0, 3).map(check)));
  assert.ok(results.every(Boolean), 'hay respuestas mal tratadas');
} finally {
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
