#!/usr/bin/env node
// check-skills.mjs — comprueba que skills, agents, commands y modos carguen en las cuatro CLIs.
//
// Uso: node scripts/check-skills.mjs [--root DIR]
//
//   yaml          Copilot descarta la skill entera si el encabezado no es YAML válido.
//   nombre        `name` debe coincidir con la carpeta (skill) o el archivo (agent).
//   descripcion   Copilot descarta la skill si la descripción pasa de 1.024 caracteres.
//   tamano        Codex corta el SKILL.md a partir de 8.000 bytes, sin avisar.
//   enlace        Un archivo de la propia skill que se nombra debe existir.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const i = process.argv.indexOf('--root');
const root = i > 0 ? path.resolve(process.argv[i + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MAX_DESC = 1024;
const MAX_BYTES = 8000;
// atajo: skills que ya pasaban del límite. El techo impide que crezcan; al partir una, se borra su línea.
const TECHO = {
  'backend-quality-gate': 13800,
  'desarrollo-por-etapas': 11100,
  'elegir-metodo': 8400,
  'erp-saas-core': 16300,
  graphify: 37700,
  'memory-bank-context': 12400,
  microservicios: 11100,
  'prompt-master': 27200,
};

const errores = [];
const falla = (regla, file, msg) => errores.push(`[${regla}] ${path.relative(root, file).replaceAll('\\', '/')}: ${msg}`);

// atajo: subconjunto estricto de YAML (claves, mapas y listas por sangría, textos en una línea y bloques | >).
// Rechaza de más, nunca de menos; si hace falta más YAML, usar una biblioteca.
function escalar(v) {
  if (v.startsWith('"')) {
    const m = v.match(/^("(?:[^"\\]|\\.)*")(?:\s+#.*)?$/);
    if (!m) throw new Error('comillas dobles sin cerrar o con texto detrás');
    try { return JSON.parse(m[1]); } catch { throw new Error('escape no válido entre comillas dobles'); }
  }
  if (v.startsWith("'")) {
    const m = v.match(/^'((?:[^']|'')*)'(?:\s+#.*)?$/);
    if (!m) throw new Error('comillas simples sin cerrar o con texto detrás');
    return m[1].replaceAll("''", "'");
  }
  if (/^\[.*\]$/.test(v) || v === '{}') return v;
  if (/^[[\]{},&*!|>%@`#]/.test(v) || /^[-?:](\s|$)/.test(v)) throw new Error(`"${v[0]}" al inicio necesita comillas`);
  if (/:(\s|$)/.test(v)) throw new Error('": " dentro de un texto sin comillas');
  if (/\s#/.test(v)) throw new Error('" #" corta un texto sin comillas');
  return v;
}

function encabezado(texto) {
  const lineas = texto.split(/\r?\n/);
  if (lineas[0] !== '---') throw new Error('falta "---" en la primera línea');
  const fin = lineas.indexOf('---', 1);
  if (fin < 0) throw new Error('falta el "---" de cierre');
  const datos = {};
  const niveles = [{ sangria: 0, claves: new Set() }];
  let abre = false; // la línea anterior era "clave:" sin valor y admite hijos
  for (let n = 1; n < fin; n++) {
    const linea = lineas[n];
    if (!linea.trim() || /^\s*#/.test(linea)) continue;
    try {
      if (/^\s*\t/.test(linea)) throw new Error('tabulador en la sangría');
      const sangria = linea.match(/^ */)[0].length;
      let nivel = niveles.at(-1);
      if (sangria > nivel.sangria) {
        if (!abre) throw new Error('sangría inesperada');
        niveles.push((nivel = { sangria, claves: new Set() }));
      }
      while (sangria < nivel.sangria) { niveles.pop(); nivel = niveles.at(-1); }
      if (sangria !== nivel.sangria) throw new Error('sangría que no coincide con ningún nivel');
      abre = false;
      const cuerpo = linea.trim();
      const item = cuerpo.match(/^-\s+(.+)$/);
      if (item) { escalar(item[1]); continue; }
      const m = cuerpo.match(/^([A-Za-z_][\w.-]*):(?:\s+(.*))?$/);
      if (!m) throw new Error('se esperaba "clave: valor"');
      const [, clave, valor = ''] = m;
      if (nivel.claves.has(clave)) throw new Error(`clave repetida: ${clave}`);
      nivel.claves.add(clave);
      let v = '';
      if (/^[|>][+-]?$/.test(valor)) {
        const partes = [];
        while (n + 1 < fin && (!lineas[n + 1].trim() || lineas[n + 1].match(/^ */)[0].length > sangria)) partes.push(lineas[++n].trim());
        v = partes.join(valor[0] === '|' ? '\n' : ' ').trim();
      } else if (valor) v = escalar(valor);
      else abre = true;
      if (sangria === 0) datos[clave] = v;
    } catch (e) {
      throw new Error(`línea ${n + 1}: ${e.message}`);
    }
  }
  return datos;
}

function revisa(file, nombre, exigeNombre) {
  const texto = fs.readFileSync(file, 'utf8');
  let d;
  try { d = encabezado(texto); } catch (e) { falla('yaml', file, e.message); return; }
  if (exigeNombre && !d.name) falla('nombre', file, 'falta name');
  else if (exigeNombre && d.name !== nombre) falla('nombre', file, `name es "${d.name}" y debería ser "${nombre}"`);
  if (!d.description) falla('descripcion', file, 'falta description');
  else if ([...d.description].length > MAX_DESC) falla('descripcion', file, `${[...d.description].length} caracteres; máximo ${MAX_DESC}`);
}

const lista = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []);
function markdown(dir) {
  return lista(dir).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'examples' || e.name === 'templates') return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? markdown(p) : e.name.endsWith('.md') ? [p] : [];
  });
}

// Enlaces [x](ruta) y rutas `references/x.md`, `scripts/x`… fuera de los bloques de código.
function enlaces(file, skill) {
  let bloque = false;
  fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((linea, n) => {
    if (/^\s*(```|~~~)/.test(linea)) { bloque = !bloque; return; }
    if (bloque) return;
    const rutas = [...linea.matchAll(/\]\(<?([^)\s>]+)>?\)/g)].map((m) => m[1]).filter((r) => !/^([a-z][\w+.-]*:|#|\/)/i.test(r) && /\.\w+(#.*)?$/.test(r));
    for (const m of linea.matchAll(/`((?:references|scripts|assets|examples|templates)\/[\w./-]+\.\w+)(?:#[^`]*)?`/g)) rutas.push(m[1]);
    // Guías numeradas citadas solo por nombre (`05-x.md`), aunque sean de otra skill
    for (const m of linea.matchAll(/`(\d\d-[\w-]+\.md)`/g)) if (!guias.has(m[1])) falla('enlace', file, `línea ${n + 1}: no existe ${m[1]}`);
    for (const r of rutas) {
      const ruta = r.replace(/#.*$/, '');
      if (![path.dirname(file), skill, root].some((base) => fs.existsSync(path.join(base, ruta)))) falla('enlace', file, `línea ${n + 1}: no existe ${ruta}`);
    }
  });
}

let total = 0;
const guias = new Set(markdown(path.join(root, 'skills')).map((f) => path.basename(f)));
const skills = lista(path.join(root, 'skills')).filter((e) => e.isDirectory()).map((e) => e.name);
for (const s of skills) {
  const dir = path.join(root, 'skills', s);
  const file = path.join(dir, 'SKILL.md');
  if (!fs.existsSync(file)) { falla('nombre', dir, 'falta SKILL.md'); continue; }
  total++;
  revisa(file, s, true);
  const bytes = fs.statSync(file).size;
  const max = TECHO[s] ?? MAX_BYTES;
  if (bytes > max) falla('tamano', file, `${bytes} bytes; máximo ${max}. Mueve el detalle a references/`);
  else if (TECHO[s] && bytes <= MAX_BYTES) falla('tamano', file, 'ya cabe en 8.000 bytes: quita su línea de TECHO');
  for (const md of markdown(dir)) enlaces(md, dir);
}
for (const [dir, exige] of [['agents', true], ['commands', false], ['output-styles', false]]) {
  for (const e of lista(path.join(root, dir))) {
    if (!e.name.endsWith('.md')) continue;
    total++;
    revisa(path.join(root, dir, e.name), e.name.slice(0, -3), exige);
  }
}

if (!skills.length) { console.error(`✗ check-skills: no hay skills en ${root}`); process.exit(2); }
if (errores.length) { console.error(errores.join('\n')); console.error(`✗ check-skills: ${errores.length} problema(s).`); process.exit(1); }
console.log(`✓ check-skills: ${skills.length} skills y ${total - skills.length} agents, comandos y modos cargan en las cuatro CLIs.`);
