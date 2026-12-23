#!/usr/bin/env node
// Comprobación de interfaz: cada estado en 3 anchos, con capturas, axe y mediciones, y un recorrido
// rápido (desborde, recortes y solapes) por 320, 390, 1920, móvil horizontal y los dos lados de cada
// punto de corte que la página usa: @media, matchMedia y @container.
// Uso (desde el proyecto, que aporta las dependencias):
//   pnpm add -D @playwright/test@1.66.0 @axe-core/playwright@4.14.1
//   node ~/.claude/skills/ui-ux-polish/scripts/ui-check.mjs ui-check.json [--out dir] [--channel chrome]
// ui-check.json: { "url": "http://localhost:3000/citas",
//   "states": { "datos": "", "cargando": "?state=cargando", "vacio": "…", "error": "…" },
//   "omit": { "vacio": "por qué no aplica" } }
// La acción principal de la pantalla se marca con data-primary-action.
// FALLA = comprobado. AVISO = no se puede medir con seguridad: se revisa a mano.
// Los avisos de estilo (STYLE_RULES) se cierran corrigiéndolos o con su motivo en DESIGN.md (junto a
// ui-check.json, o en "design"), una línea por regla: "- ui-check borde-lateral: <motivo del negocio>".
// El aviso "contraste" (axe incompleto sobre cristal o degradado) también se cierra en DESIGN.md
// con ambas mediciones (>= 4.5:1): "- ui-check contraste: <superficie>, <X>:1 sobre claro y <Y>:1 sobre oscuro".
// El elemento del primer dato se puede marcar con data-first-data.
// Además: ui-check.mjs --review docs/revisiones/<pagina>.md  (comprueba la revisión guardada)
// Códigos de salida: 0 aprobado sin avisos; 1 hay fallos; 2 no se pudo correr; 3 sin fallos pero con
// avisos: queda PENDIENTE hasta revisarlos, no es un aprobado.
// No mide el contraste del anillo de foco: solo que algo cambie al enfocar. Se mira a mano.
// No ve: puntos de corte escritos como window.innerWidth o con calc(), iframes, shadow DOM ni la barra
// de scroll clásica de Windows (Chrome sin cabeza la esconde: por eso 100vw no falla aquí).
// El recorrido por los puntos de corte y la búsqueda del cruce de cada contenedor parten de la idea de
// viewport-audit, de Jakub Krehel (MIT; aviso completo en references/estructura.md).
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const WIDTHS = [360, 768, 1440];
const HEIGHT = 800;
const REQUIRED_STATES = ['datos', 'cargando', 'vacio', 'error'];
const MAX_TAB = 40;
const MAX_FIRST_DATA = 500; // px a 360×800: más abajo, casi toda la pantalla es preámbulo
export const STYLE_RULES = ['etiquetas-mayusculas', 'estetica-por-defecto', 'borde-lateral', 'fuente-sin-cargar', 'primer-dato'];

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

export function validate(config) {
  if (!config.url || !config.states) throw new Error('Faltan "url" y "states" en la configuración');
  const missing = REQUIRED_STATES.filter((s) => !(s in config.states) && !config.omit?.[s]);
  if (missing.length) {
    throw new Error(`Faltan estados: ${missing.join(', ')}. Agrégalos en "states" o justifícalos en "omit".`);
  }
}

// Lo que se mira en todos los anchos. `who` identifica al culpable para agrupar el mismo fallo entre anchos.
export function evaluateLayout(m, width, state) {
  const out = [];
  const add = (rule, who, detail, level = 'fallo', size = 0) => out.push({ rule, who, detail, width, state, level, size });
  if (m.overflow > 0) {
    const names = m.culprits ?? [];
    add('desborde', names[0] ?? '', `scroll horizontal de ${m.overflow}px${names.length ? `; lo causa ${names.join(', ')}` : ''}`, 'fallo', m.overflow);
  }
  for (const name of m.clipped ?? []) add('recortado', name, `${name}: se sale de la pantalla y no hay scroll para verlo`);
  for (const name of m.truncated ?? []) add('recorte-interno', name, `${name}: texto cortado por su caja o la de un contenedor`, 'aviso');
  for (const o of m.overlaps ?? []) {
    const who = `${o.a} ↔ ${o.b}`;
    if (o.kind === 'cabecera') add('solape', who, `${who}: la cabecera fija lo tapa y no se puede destapar`);
    else if (o.kind === 'capa') add('solape', who, `${who}: se pisan y uno va con position absolute; mirar si es a propósito`, 'aviso');
    else add('solape', who, `${who}: se pisan`);
  }
  return out;
}

// El mismo fallo en varios anchos es una línea con todos ellos y el detalle del peor.
export function groupWidths(results) {
  const groups = new Map();
  const out = [];
  for (const r of results) {
    if (r.who === undefined) {
      out.push(r);
      continue;
    }
    const key = [r.state, r.rule, r.level, r.who].join('|');
    const seen = groups.get(key);
    if (!seen) {
      const first = { ...r, widths: [r.width] };
      groups.set(key, first);
      out.push(first);
      continue;
    }
    if (!seen.widths.includes(r.width)) seen.widths.push(r.width);
    if (r.size > seen.size) Object.assign(seen, { detail: r.detail, size: r.size, width: r.width });
  }
  for (const g of groups.values()) g.widths.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  return out;
}

// Límites de ancho de una consulta (@media o @container). `strict`: el lado ancho empieza después
// del valor (max-width: 639px → 640) y no en él (min-width: 640px → 640).
export function widthLimits(query) {
  const out = [];
  const add = (n, unit, strict) => out.push({ value: Number(n), unit, strict });
  const num = String.raw`(\d*\.?\d+)(px|rem|em)`;
  const axis = '(?:width|inline-size)';
  for (const [, side, n, unit] of query.matchAll(new RegExp(`(?<![\\w-])(min|max)-${axis}\\s*:\\s*${num}`, 'g'))) add(n, unit, side === 'max');
  for (const [, op, n, unit] of query.matchAll(new RegExp(`(?<![\\w-])${axis}\\s*([<>]=?)\\s*${num}`, 'g'))) add(n, unit, op === '<=' || op === '>');
  for (const [, n, unit, op] of query.matchAll(new RegExp(`${num}\\s*([<>]=?)\\s*${axis}(?![\\w-])`, 'g'))) add(n, unit, op === '<' || op === '>=');
  return out;
}

// Ventanas del recorrido. En @media, em y rem valen siempre 16px, diga lo que diga la raíz.
export function sweepViews(queries) {
  const widths = new Set([320, 390, 1920]);
  for (const { value, unit, strict } of queries.flatMap(widthLimits)) {
    const px = unit === 'px' ? value : value * 16;
    const edge = strict ? Math.floor(px) + 1 : Math.ceil(px);
    for (const w of [edge - 1, edge]) if (w >= 320 && w <= 3840) widths.add(w);
  }
  return [...widths].filter((w) => !WIDTHS.includes(w)).sort((a, b) => a - b).map(view);
}

const LANDSCAPE = { width: 844, height: 390, label: '844x390' };
const view = (width) => ({ width, height: width < 768 ? 844 : width < 1024 ? 1024 : width < 1920 ? 800 : 1080, label: width });

export function evaluate(m, width, state) {
  const out = [];
  const add = (rule, detail, level = 'fallo') => out.push({ rule, detail, width, state, level });
  out.push(...evaluateLayout(m, width, state));
  // En pantallas táctiles el kit pide 44px; en escritorio, el mínimo de WCAG 2.2 AA (24px).
  const min = width <= 768 ? 44 : 24;
  for (const t of m.targets) {
    if (t.w < min || t.h < min) add('objetivo-tactil', `${t.name}: ${t.w}×${t.h}px (mínimo ${min})`);
  }
  for (const f of m.fields) {
    if (f.ratio >= 3) continue;
    const detail = `${f.name}: ${f.ratio.toFixed(2)}:1 (mínimo 3:1, WCAG 1.4.11)`;
    add('borde-campo', f.unsure ? `${detail}; fondo o control propio, mirar la captura` : detail, f.unsure ? 'aviso' : 'fallo');
  }
  for (const name of m.noFocus ?? []) add('foco', `${name}: se ve igual con y sin foco`);
  for (const name of m.clickable ?? []) add('clicable', `${name}: parece clicable y no es un botón ni un enlace`, 'aviso');
  for (const p of m.placeholders ?? []) add('placeholder', `${p.name}: ${p.ratio.toFixed(2)}:1 (mínimo 4.5:1)`, 'aviso');
  if (m.focusCut) add('foco-sin-recorrer', `el recorrido con Tab se cortó a los ${m.focusCut} controles`, 'aviso');
  // el estilo se mira en "datos": los otros estados repetirían el mismo aviso
  if (state === 'datos' && m.style) {
    const { eyebrows, cream, serif, terracotta, sideBorders, missingFonts, firstData } = m.style;
    const list = (names) => names.slice(0, 3).map((n) => `"${n}"`).join(', ');
    const warn = (rule, detail) => add(rule, detail, 'aviso');
    if (eyebrows.length >= 2) warn('etiquetas-mayusculas', `${eyebrows.length} etiquetas pequeñas en mayúsculas sobre títulos: ${list(eyebrows)}`);
    if (cream && serif && terracotta) warn('estetica-por-defecto', 'fondo crema, titular con serifa y acento terracota a la vez');
    if (sideBorders.length) warn('borde-lateral', `${sideBorders.length} bloque(s) con borde lateral de acento: ${list(sideBorders)}`);
    if (missingFonts.length) warn('fuente-sin-cargar', `${list(missingFonts)} declarada(s) y no disponible(s): se ve la de reserva`);
    if (width === WIDTHS[0] && firstData && firstData.top > MAX_FIRST_DATA) {
      const how = firstData.marked ? '' : ' (estimado; márcalo con data-first-data)';
      warn('primer-dato', `en móvil el primer dato empieza a ${firstData.top}px (más de ${MAX_FIRST_DATA})${how}`);
    }
  }
  if (m.primary.count > 1) add('accion-principal', `${m.primary.count} acciones principales visibles a la vez`);
  if (state === 'datos') {
    if (!m.primary.found) add('accion-principal', 'no hay ningún elemento con data-primary-action');
    else if (m.primary.bottom > m.height) add('accion-principal', `queda bajo el primer pantallazo (${m.primary.bottom}px > ${m.height}px)`);
  }
  for (const v of m.axe) add('axe', `${v.id} (${v.impact}) en ${v.nodes} elemento(s)`);
  for (const v of m.incomplete ?? []) {
    const rule = v.id === 'color-contrast' ? 'contraste' : 'axe-incompleto';
    add(rule, `axe no pudo decidir ${v.id} en ${v.nodes} elemento(s)`, 'aviso');
  }
  return out;
}

const CONTRAST_LIGHT = /\b(blanco|claro|clara)\b/i;
const CONTRAST_DARK = /\b(negro|oscuro|oscura)\b/i;

function validContrastNote(text) {
  if (!CONTRAST_LIGHT.test(text) || !CONTRAST_DARK.test(text)) return false;
  const ratios = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*:\s*1\b/g)].map((m) => Number(m[1].replace(',', '.')));
  return ratios.length >= 2 && ratios.every((r) => r >= 4.5 && r <= 21);
}

export function justifications(designMd) {
  const rules = [...STYLE_RULES, 'contraste'].join('|');
  const line = new RegExp(`^\\s*[-*]\\s*ui-check\\s+\`?(${rules})\`?\\s*:\\s*(\\S.{14,})$`, 'gm');
  const out = {};
  for (const [, rule, raw] of designMd.matchAll(line)) {
    const note = raw.trim();
    if (rule === 'contraste' && !validContrastNote(note)) continue;
    out[rule] = note;
  }
  return out;
}

// Familias de modelo en un solo sitio: distinto cliente (Copilot, Antigravity, Claude Code) no
// convierte al mismo modelo en "otra IA". Si una familia no aparece aquí, queda PENDIENTE.
const MODEL_FAMILIES = [
  ['anthropic', /\b(anthropic|claude|opus|sonnet|haiku)\b/i],
  ['openai', /\b(openai|gpt|chatgpt|codex|o[134](?:-mini|-pro)?)\b/i],
  ['google', /\b(google|gemini)\b/i],
  ['meta', /\b(meta|llama)\b/i],
  ['deepseek', /\bdeepseek\b/i],
  ['qwen', /\b(alibaba|qwen)\b/i],
  ['moonshot', /\b(moonshot|kimi)\b/i],
  ['mistral', /\b(mistral|mixtral|codestral)\b/i],
  ['xai', /\b(xai|x\.ai|grok)\b/i],
];

function modelFamily(value) {
  const hits = MODEL_FAMILIES.filter(([, re]) => re.test(value)).map(([name]) => name);
  return hits.length === 1 ? hits[0] : null;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export function isPngFile(path) {
  try {
    const st = statSync(path);
    if (!st.isFile() || st.size <= PNG_SIG.length) return false;
    const fd = openSync(path, 'r');
    try {
      const head = Buffer.alloc(PNG_SIG.length);
      return readSync(fd, head, 0, PNG_SIG.length, 0) === PNG_SIG.length && head.equals(PNG_SIG);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

// La revisión por otra IA queda en un archivo. Se informan por separado el formato (lo que un script
// puede comprobar) y la decisión del revisor: un formato completo no es un aprobado.
const NOT_IDENTIFIED = /no se puede saber|no identificable|no lo s[ée]|no queda claro|podr[íi]a ser de (?:muchos|varios|cualquier)|(?:muchos|varios|cualquier)\s+(?:negocios?|oficios?|rubros?|sectores?|tipos?)|de cualquier|gen[ée]ric[oa]/i;

export function checkReview(text, exists = isPngFile) {
  const result = (code, format, decision) => ({
    code,
    line: `Formato: ${format}\nDecisión del revisor: ${decision}\n`
      + `Revisión por otra IA: ${{ 0: 'APROBADA', 1: 'NO APROBADA', 3: 'PENDIENTE' }[code]}`,
  });
  const pending = (why) => result(3, `incompleto (${why})`, 'no se evalúa');
  if (text === null) return pending('no hay archivo de revisión');
  const field = (name) => text.match(new RegExp(`^- ${name}:[ \\t]*(.+)$`, 'm'))?.[1].trim() ?? '';
  const makerRaw = field('Construyó');
  const reviewerRaw = field('Revisó');
  const maker = makerRaw.match(/\(([^()<>]+)\)$/)?.[1].trim();
  const reviewer = reviewerRaw.match(/\(([^()<>]+)\)$/)?.[1].trim();
  if (!maker || !reviewer) return pending('faltan "Construyó" o "Revisó" como "modelo (proveedor)"');
  const makerFamily = modelFamily(makerRaw);
  const reviewerFamily = modelFamily(reviewerRaw);
  if (!makerFamily || !reviewerFamily) {
    const unknown = [!makerFamily && `"${makerRaw}"`, !reviewerFamily && `"${reviewerRaw}"`].filter(Boolean).join(', ');
    return pending(`no se reconoce la familia de modelo en ${unknown}`);
  }
  if (makerFamily === reviewerFamily) return pending(`construyó y revisó la misma familia de modelo: ${makerFamily}`);
  const shots = field('Capturas').split(',').map((s) => s.trim()).filter(Boolean);
  const names = shots.map((s) => s.split('/').pop());
  const needed = ['ciega-360.png', 'ciega-1440.png', 'datos-360.png', 'datos-1440.png'];
  const absent = needed.filter((n) => !names.includes(n));
  if (absent.length) return pending(`faltan en "Capturas": ${absent.join(', ')}`);
  const lost = shots.filter((s) => !exists(s));
  if (lost.length) return pending(`no existen o no son PNG válidos las capturas: ${lost.join(', ')}`);
  const section = (title) => (text.split(new RegExp(`^## ${title}[ \\t]*$`, 'm'))[1] ?? '').split(/^## /m)[0];
  const guess = section('Prueba a ciegas').match(/^\W*NEGOCIO:[ \t]*([^<\n]+)$/m)?.[1].trim();
  if (!guess) return pending('la prueba a ciegas no trae la línea "NEGOCIO: …" del revisor');
  const hit = field('Acierta el negocio').toLowerCase();
  if (hit !== 'sí' && hit !== 'no') return pending('falta "- Acierta el negocio: sí" o "no"');
  const answers = [];
  for (const n of [2, 3, 4, 5]) {
    const line = section('Respuestas').match(new RegExp(`^\\W*P${n}\\b.*$`, 'm'))?.[0];
    const answer = line?.match(/^\W*P\d\W+(sí|no)(?![\p{L}])/iu)?.[1].toLowerCase();
    if (!answer) return pending(`falta la respuesta "P${n}: sí|no — motivo (captura.png)"`);
    const cited = line.match(/[\w-]+\.png/g) ?? [];
    if (!cited.some((c) => names.includes(c))) return pending(`P${n} no cita ninguna captura de "Capturas"`);
    answers.push(answer);
  }
  const verdictText = field('Veredicto').toLowerCase();
  if (verdictText !== 'aprobada' && verdictText !== 'no aprobada') return pending('"Veredicto" tiene que ser "aprobada" o "no aprobada"');
  const against = [];
  if (NOT_IDENTIFIED.test(guess) || hit === 'no') against.push('a ciegas no se identifica el negocio');
  if (answers.includes('no')) against.push('hay preguntas contestadas "no"');
  if (verdictText === 'no aprobada') against.push('el revisor no aprobó');
  return against.length
    ? result(1, 'completo', `no aprobada (${against.join('; ')})`)
    : result(0, 'completo', `aprobada por ${field('Revisó')}`);
}

export function verdict(failures, warnings) {
  if (failures) return { code: 1, line: `NO APROBADO: ${failures} fallo(s), ${warnings} aviso(s)` };
  if (warnings) return { code: 3, line: `PENDIENTE: 0 fallos, ${warnings} aviso(s) por revisar a mano (no es un aprobado)` };
  return { code: 0, line: 'APROBADO ui-check: 0 fallos, 0 avisos (la pantalla necesita además la revisión por otra IA)' };
}

// Comparaciones entre estados a un mismo ancho: un estado que no cambia nada no está implementado.
export function compareStates(config, shots, hasForm, width = WIDTHS[0]) {
  const out = [];
  const add = (rule, detail, state) => out.push({ rule, detail, width, state, level: 'fallo' });
  for (const [state, shot] of Object.entries(shots)) {
    if (state === 'datos' || !shots.datos) continue;
    // en vacío y error tiene que cambiar el texto; en cargando y formerror basta con la imagen
    const textual = state === 'vacio' || state === 'error';
    const same = textual ? shot.text === shots.datos.text : shot.text === shots.datos.text && shot.shot === shots.datos.shot;
    if (same) add('estado-igual', `"${state}" muestra lo mismo que "datos"`, state);
  }
  if (hasForm && !('formerror' in config.states) && !config.omit?.formerror) {
    add('formerror', 'hay un formulario: añade el estado "formerror" o justifícalo en "omit"', 'formerror');
  }
  return out;
}

// Corre dentro de la página. Los colores se pasan por un canvas porque Chrome
// devuelve oklch()/lab() tal cual en getComputedStyle.
async function measure() {
  await document.fonts.ready;
  const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgba = (css, base = [255, 255, 255]) => {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = `rgb(${base.join(',')})`;
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillStyle = css;
    ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const backdrop = (el) => {
    const chain = [];
    for (let e = el; e; e = e.parentElement) chain.unshift(getComputedStyle(e).backgroundColor);
    return chain.reduce((base, color) => rgba(color, base), [255, 255, 255]);
  };
  const visible = (el) => el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 1;
  const label = (el) =>
    (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || el.name || el.tagName).trim().slice(0, 40);

  const targets = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=tab],[role=menuitem]')]
    // un enlace dentro de un párrafo está exento (WCAG 2.5.8)
    .filter((el) => visible(el) && !(el.tagName === 'A' && getComputedStyle(el).display === 'inline'))
    .map((el) => {
      // en checkbox y radio también cuenta la etiqueta asociada
      const box = (/^(checkbox|radio)$/.test(el.type) && el.labels?.[0]) || el;
      const r = box.getBoundingClientRect();
      return { name: label(el), w: Math.round(r.width), h: Math.round(r.height) };
    });
  const colors = (css) => css.match(/(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^()]*\)/g) ?? [];
  const fields = [...document.querySelectorAll('input,select,textarea')]
    .filter((el) => !/^(hidden|submit|button|reset|image|checkbox|radio|range|file|color)$/.test(el.type) && visible(el))
    .map((el) => {
      const s = getComputedStyle(el);
      const outside = backdrop(el.parentElement);
      const inside = rgba(s.backgroundColor, outside);
      // el límite del campo puede ser cualquier lado del borde, un outline o un ring (box-shadow)
      const edges = [inside];
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        if (parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== 'none') edges.push(rgba(s[`border${side}Color`], outside));
      }
      if (parseFloat(s.outlineWidth) > 0 && s.outlineStyle !== 'none') edges.push(rgba(s.outlineColor, outside));
      if (s.boxShadow !== 'none') edges.push(...colors(s.boxShadow).map((c) => rgba(c, outside)));
      let unsure = false;
      for (let e = el; e; e = e.parentElement) if (getComputedStyle(e).backgroundImage !== 'none') unsure = true;
      return { name: label(el), outside, edges, unsure };
    });
  const placeholders = [...document.querySelectorAll('input[placeholder],textarea[placeholder]')].filter(visible).map((el) => {
    const bg = backdrop(el);
    return { name: label(el), fg: rgba(getComputedStyle(el, '::placeholder').color, bg), bg };
  });
  const controls = 'a[href],button,input,select,textarea,summary,label,[role=button],[role=tab],[role=menuitem]';
  const clickable = [...document.querySelectorAll('body *')]
    .filter((el) => visible(el) && !el.closest(controls)
      && (el.hasAttribute('onclick') || (getComputedStyle(el).cursor === 'pointer' && getComputedStyle(el.parentElement).cursor !== 'pointer')))
    .map(label);
  const meaningful = (el) => el.matches(controls) || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  // puede haber una por tamaño de pantalla: cuentan las visibles
  // lo que queda detrás de un panel modal (aria-hidden o inert) no compite
  const primaries = [...document.querySelectorAll('[data-primary-action]')]
    .filter((el) => visible(el) && !el.closest('[aria-hidden="true"],[inert]'));
  const hsl = ([r, g, b]) => {
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 510;
    const s = max === min ? 0 : (max - min) / 255 / (1 - Math.abs(2 * l - 1));
    const h = max === min ? 0 : max === r ? ((g - b) / (max - min)) * 60 : max === g ? 120 + ((b - r) / (max - min)) * 60 : 240 + ((r - g) / (max - min)) * 60;
    return { h: (h + 360) % 360, s, l };
  };
  const families = (el) => getComputedStyle(el).fontFamily.split(',').map((f) => f.trim().replace(/^["']|["']$/g, ''));
  const all = [...document.querySelectorAll('body *')].filter(visible);

  // etiqueta pequeña, en mayúsculas y espaciada, justo encima de un título
  const spaced = (el) => {
    const s = getComputedStyle(el);
    const text = el.innerText?.trim() ?? '';
    const caps = s.textTransform === 'uppercase' || (/\p{Lu}{3}/u.test(text) && text === text.toUpperCase());
    return caps && parseFloat(s.fontSize) <= 14 && parseFloat(s.letterSpacing) >= parseFloat(s.fontSize) * 0.04;
  };
  const titles = all.filter((el) => el.matches('h1,h2,h3,[role=heading]') || (parseFloat(getComputedStyle(el).fontSize) >= 20 && meaningful(el)));
  const eyebrows = all.filter((el) => {
    if (el.closest('th,thead,button,a,label,nav') || !/\p{L}{3}/u.test(el.textContent) || !spaced(el) || spaced(el.parentElement)) return false;
    const r = el.getBoundingClientRect();
    return titles.some((t) => {
      const b = t.getBoundingClientRect();
      return t !== el && !spaced(t) && b.top >= r.bottom - 4 && b.top <= r.bottom + 32 && b.left < r.right && b.right > r.left;
    });
  }).map(label);

  const heading = document.querySelector('h1') ?? document.querySelector('h2,[role=heading]');
  const paper = heading ? backdrop(heading) : backdrop(document.body);
  const cream = hsl(paper).l >= 0.88 && paper[0] >= paper[1] && paper[1] >= paper[2] && paper[0] - paper[2] >= 4 && paper[0] - paper[2] <= 45;
  const serifName = /georgia|times|garamond|playfair|fraunces|lora|merriweather|cormorant|newsreader|baskerville|crimson|spectral|literata|serif/i;
  const stack = heading ? families(heading) : [];
  const serif = !!stack.length && !/sans/i.test(stack[0]) && (serifName.test(stack[0]) || stack.some((f) => /^(ui-)?serif$/.test(f)));
  const isTerracotta = (css) => {
    const c = hsl(rgba(css, paper));
    return c.h >= 5 && c.h <= 28 && c.s >= 0.3 && c.s <= 0.8 && c.l >= 0.28 && c.l <= 0.65;
  };
  const terracotta = [...document.querySelectorAll('[data-primary-action],a[href],button,h1,h2')].filter(visible).some((el) => {
    const s = getComputedStyle(el);
    return isTerracotta(s.color) || isTerracotta(s.backgroundColor);
  });

  const sideBorders = all.filter((el) => {
    if (el.closest('nav,blockquote,[aria-current],[role=alert],[role=status]')) return false;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (r.width < 160 || r.height < 40) return false;
    return ['Left', 'Right'].some((side) => {
      const w = parseFloat(s[`border${side}Width`]);
      if (w < 3 || w <= parseFloat(s.borderTopWidth) || s[`border${side}Style`] === 'none') return false;
      const c = rgba(s[`border${side}Color`], backdrop(el.parentElement));
      return Math.max(...c) - Math.min(...c) >= 40;
    });
  }).map(label);

  const generic = /^(serif|sans-serif|monospace|cursive|fantasy|math|emoji|system-ui|ui-[a-z-]+|-apple-system|blinkmacsystemfont)$/i;
  const width = (font) => {
    ctx.font = `72px ${font}`;
    return ctx.measureText('mmmmwwiil10 AgQ').width;
  };
  const loaded = (name) => {
    const faces = [...document.fonts].filter((f) => f.family.replace(/^["']|["']$/g, '') === name);
    if (faces.length) return faces.some((f) => f.status === 'loaded');
    return ['monospace', 'serif'].some((base) => width(`"${name}", ${base}`) !== width(base));
  };
  const used = new Set([document.body, ...document.querySelectorAll('h1,h2,h3,p,button,input,td,li')].map((el) => families(el)[0]));
  const missingFonts = [...used].filter((name) => !generic.test(name) && !loaded(name));

  const marked = [...document.querySelectorAll('[data-first-data]')].find(visible);
  const first = marked ?? [...document.querySelectorAll('main tbody tr, main li, main article')].find((el) =>
    visible(el) && !el.closest('nav,header,footer') && (el.tagName === 'ARTICLE' || el.parentElement.children.length >= 3));
  const firstData = first ? { marked: !!marked, top: Math.round(first.getBoundingClientRect().top + window.scrollY) } : null;

  return {
    style: { eyebrows, cream, serif, terracotta, sideBorders, missingFonts, firstData },
    targets,
    fields,
    placeholders,
    clickable,
    hasForm: !!document.querySelector('form'),
    text: document.body.innerText.replace(/\s+/g, ' ').trim(),
    primary: primaries[0]
      ? { found: true, count: primaries.length, bottom: Math.round(primaries[0].getBoundingClientRect().bottom + window.scrollY) }
      : { found: false, count: 0 },
    height: window.innerHeight,
  };
}

// Corre dentro de la página, en todos los anchos: desborde (con culpable), recortes y solapes.
function measureLayout() {
  const controls = 'a[href],button,input,select,textarea,summary,[role=button],[role=tab],[role=menuitem]';
  const visible = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width > 1;
  const label = (el) =>
    (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || el.name || el.tagName).replace(/\s+/g, ' ').trim().slice(0, 40);
  const where = (el) => {
    const text = label(el);
    const css = el.localName + (el.id ? `#${el.id}` : '') + [...el.classList].slice(0, 2).map((c) => `.${c}`).join('');
    return text && text !== el.tagName ? `${css} "${text}"` : css;
  };
  const isRoot = (el) => !el || el === document.body || el === document.documentElement;
  const styles = new Map();
  const css = (el) => styles.get(el) ?? styles.set(el, getComputedStyle(el)).get(el);
  const up = function* (el) {
    for (let e = el; !isRoot(e); e = e.parentElement) yield e;
  };
  const scrollsX = (el) => {
    for (let e = el.parentElement; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(e).overflowX)) return true;
    }
    return false;
  };
  const cutByParent = (el, r) => {
    for (let e = el; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
      const s = getComputedStyle(e);
      // los puntos suspensivos son un recorte a propósito; con scroll se puede ver
      if (s.textOverflow === 'ellipsis' || /auto|scroll/.test(s.overflowX)) return false;
      if (e !== el && /hidden|clip/.test(s.overflowX)) {
        const box = e.getBoundingClientRect();
        if (r.left < box.right && r.right > box.right + 1) return true;
      }
    }
    return false;
  };
  const all = [...document.querySelectorAll('body *')].filter((el) => !el.ownerSVGElement && visible(el));
  const edge = window.innerWidth;
  const hasText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());

  const overflow = Math.max(0, document.documentElement.scrollWidth - edge);
  let culprits = [];
  if (overflow) {
    const out = all.filter((el) => el.getBoundingClientRect().right > edge + 0.5
      && ![...up(el.parentElement)].some((e) => css(e).overflowX !== 'visible'));
    // el más profundo es el que fuerza el ancho; los de fuera solo lo contienen
    const outside = new Set(out);
    const parents = new Set(out.flatMap((el) => [...up(el.parentElement)].filter((e) => outside.has(e))));
    culprits = out.filter((el) => !parents.has(el))
      .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right).slice(0, 3).map(where);
  }

  // Textos y controles con la parte que se ve de verdad, ya descontado lo que recorta un contenedor
  const cut = (r, b) => ({ left: Math.max(r.left, b.left), right: Math.min(r.right, b.right), top: Math.max(r.top, b.top), bottom: Math.min(r.bottom, b.bottom) });
  const shown = (el, rects) => {
    let list = rects;
    for (const e of up(el)) {
      const s = css(e);
      if (s.overflowX !== 'visible' || s.overflowY !== 'visible') list = list.map((r) => cut(r, e.getBoundingClientRect()));
      if (s.position === 'fixed') break;
    }
    return list.filter((r) => r.right - r.left > 2 && r.bottom - r.top > 2);
  };
  const layers = (el) => [...up(el)].filter((e) => /absolute|fixed|sticky/.test(css(e).position));
  const pulled = (el) => [el, el.parentElement].some((e) => ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(css(e)[`margin${side}`]) < 0));
  const texts = new Map();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const el = walker.currentNode.parentElement;
    if (!walker.currentNode.textContent.trim() || el.closest('script,style,noscript,template,svg,option,textarea,[aria-hidden=true],[inert]') || !visible(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    texts.set(el, [...(texts.get(el) ?? []), ...range.getClientRects()]);
  }

  const clipped = [];
  const truncated = [];
  for (const el of all) {
    if (!el.matches(`${controls},label`) && !hasText(el)) continue;
    const r = el.getBoundingClientRect();
    const s = css(el);
    // lo que está del todo fuera suele ser un panel escondido: solo cuenta lo que asoma a medias
    const half = (r.left < edge && r.right > edge + 1) || (r.left < -1 && r.right > 1);
    if (half && !scrollsX(el)) clipped.push(label(el));
    else if (/hidden|clip/.test(s.overflowX) && s.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1
      && !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) truncated.push(label(el));
    else if (cutByParent(el, r) || cutBelow(el)) truncated.push(label(el));
  }

  const items = [];
  for (const [el, rects] of texts) {
    // la caja de una línea es más alta que la letra: con el centro basta para saber si se pisan
    const ink = rects.map((r) => ({ left: r.left, right: r.right, top: r.top + r.height * 0.2, bottom: r.bottom - r.height * 0.2 }));
    items.push({ el, text: true, inControl: !!el.closest(controls), rects: shown(el, ink) });
  }
  for (const el of all) {
    if (el.matches(controls) && css(el).display !== 'inline' && !el.closest('[aria-hidden=true],[inert]')) {
      items.push({ el, text: false, rects: shown(el, [el.getBoundingClientRect()]) });
    }
  }
  const boxes = items.flatMap((item) => item.rects.map((r) => ({ item, r }))).sort((a, b) => a.r.top - b.r.top);
  const overlaps = new Map();
  const judge = (a, b, ra, rb) => {
    if (a.el === b.el || (!(a.text && b.text) && (a.el.contains(b.el) || b.el.contains(a.el)))) return null;
    if (a.text !== b.text && (a.text ? a : b).inControl) return null; // ya cuenta como control con control
    // un popover o un diálogo modal abiertos van en la capa superior: tapar lo de debajo es su función
    const top = (el) => el.closest(':popover-open,:modal');
    if (top(a.el) !== top(b.el)) return null;
    const [la, lb] = [layers(a.el), layers(b.el)];
    const own = [...la.filter((e) => !lb.includes(e)), ...lb.filter((e) => !la.includes(e))];
    const floating = own.filter((e) => /fixed|sticky/.test(css(e).position));
    if (floating.length) {
      // el contenido pasa por debajo de lo fijo; solo es fallo si arriba del todo sigue tapado
      const bar = floating.find((e) => e.closest('header,nav,[role=banner]') && !e.closest('[role=dialog],dialog,[popover]'));
      const box = bar?.getBoundingClientRect();
      return bar && window.scrollY === 0 && box.top <= 0 && box.height < window.innerHeight / 2 ? 'cabecera' : null;
    }
    if (a.text && b.text) return own.length ? 'capa' : 'flujo';
    if (pulled(a.el) || pulled(b.el)) return null; // avatares apilados, grupos de botones
    if (!own.length) return 'flujo';
    if (a.text !== b.text) return null; // distintivo sobre un botón, etiqueta flotante
    const inside = (x, y) => x.left >= y.left - 1 && x.right <= y.right + 1 && x.top >= y.top - 1 && x.bottom <= y.bottom + 1;
    return inside(ra, rb) || inside(rb, ra) ? null : 'capa'; // botón dentro de un campo
  };
  for (let i = 0; i < boxes.length && overlaps.size < 10; i++) {
    for (let j = i + 1; j < boxes.length && boxes[j].r.top < boxes[i].r.bottom; j++) {
      const [x, y] = [boxes[i], boxes[j]];
      const o = cut(x.r, y.r);
      const min = x.item.text && y.item.text ? 2 : 4;
      if (o.right - o.left <= min || o.bottom - o.top <= min) continue;
      const kind = judge(x.item, y.item, x.r, y.r);
      const [a, b] = [where(x.item.el), where(y.item.el)].sort();
      if (kind && !overlaps.has(`${a}|${b}`)) overlaps.set(`${a}|${b}`, { a, b, kind });
    }
  }
  return { overflow, culprits, clipped: [...new Set(clipped)], truncated: [...new Set(truncated)], overlaps: [...overlaps.values()] };

  // texto que crece hacia abajo dentro de una caja de alto fijo que lo esconde
  function cutBelow(el) {
    const rects = texts.get(el);
    if (!rects) return false;
    for (const e of up(el)) {
      const s = css(e);
      if (/auto|scroll/.test(s.overflowY) || s.webkitLineClamp !== 'none' || s.textOverflow === 'ellipsis') return false;
      const box = e.getBoundingClientRect();
      if (/hidden|clip/.test(s.overflowY) && box.height >= 8 && box.width > 1) return rects.some((r) => (r.top + r.bottom) / 2 > box.bottom && r.left < box.right && r.right > box.left);
    }
    return false;
  }
}

// Corre dentro de la página. Devuelve las consultas de ancho cuyas reglas tocan algún elemento de esta
// pantalla (el CSS suele ser de toda la app) y guarda las de @container. Las hojas de otro origen no se
// pueden leer desde aquí: se devuelven en "blocked" y vuelven como texto en "extra".
function cssQueries(extra) {
  const media = new Set(window.__uiMedia ?? []);
  const containers = new Map();
  const blocked = [];
  const found = new Map();
  const matches = (selector) => {
    if (!found.has(selector)) {
      let hit = true;
      try {
        hit = !!document.querySelector(selector);
      } catch { /* un selector que no se entiende cuenta como usado */ }
      found.set(selector, hit);
    }
    return found.get(selector);
  };
  // :hover o ::before no se cumplen en reposo: se quitan para saber si el elemento existe
  const plain = (selector) => selector
    .replace(/(?<!\\)::[\w-]+(?:\([^()]*\))?/g, ':is(*)')
    .replace(/(?<!\\):(?:hover|active|focus(?:-visible|-within)?|visited|target|before|after|open|popover-open)(?![\w-])/g, ':is(*)');
  const use = (selector, conditions) => {
    if (!conditions.length || !matches(selector)) return;
    for (const c of conditions) {
      if (c.container === undefined) media.add(c.query);
      else containers.set(`${c.container}|${c.query}|${selector}`, { name: c.container, query: c.query, selector });
    }
  };
  const walk = (rules, parent, conditions) => {
    for (const rule of rules) {
      const kind = rule.constructor.name;
      if (kind === 'CSSStyleRule') {
        const own = plain(rule.selectorText);
        const selector = parent ? own.replace(/(?<!\\)&/g, `:is(${parent})`) : own;
        if (rule.style.length) use(selector, conditions);
        walk(rule.cssRules, selector, conditions);
      } else if (kind === 'CSSNestedDeclarations') use(parent, conditions);
      else if (kind === 'CSSMediaRule') walk(rule.cssRules, parent, [...conditions, { query: rule.conditionText }]);
      else if (kind === 'CSSContainerRule') walk(rule.cssRules, parent, [...conditions, { container: rule.containerName, query: rule.containerQuery }]);
      else if (kind === 'CSSImportRule') sheet(rule.styleSheet, [...conditions, ...(rule.media.length ? [{ query: rule.media.mediaText }] : [])]);
      else if (rule.cssRules) walk(rule.cssRules, parent, conditions);
    }
  };
  const sheet = (s, conditions = []) => {
    if (!s) return;
    let rules;
    try {
      rules = s.cssRules;
    } catch {
      if (s.href && extra[s.href] !== undefined) {
        const copy = new CSSStyleSheet();
        copy.replaceSync(extra[s.href]);
        rules = copy.cssRules;
      } else {
        if (s.href) blocked.push(s.href);
        return;
      }
    }
    walk(rules, '', conditions);
  };
  for (const s of [...document.styleSheets, ...document.adoptedStyleSheets]) sheet(s, s.media.length ? [{ query: s.media.mediaText }] : []);
  for (const source of document.querySelectorAll('picture source[media]')) media.add(source.media);
  window.__uiContainers = [...containers.values()];
  return { media: [...media], blocked, containers: containers.size };
}

// Corre dentro de la página: ancho útil de cada contenedor y las consultas que dependen de él.
function containerSizes() {
  window.__uiIds ??= new Map();
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const boxes = new Map();
  const info = new Map();
  const container = (el) => {
    if (!info.has(el)) {
      const s = getComputedStyle(el);
      info.set(el, /size/.test(s.containerType) ? s.containerName.split(' ') : null);
    }
    return info.get(el);
  };
  for (const { name, query, selector } of window.__uiContainers ?? []) {
    let hits = [];
    try {
      hits = document.querySelectorAll(selector);
    } catch { /* sin elementos no hay contenedor que medir */ }
    for (const el of hits) {
      let box = el.parentElement;
      while (box && !(container(box) && (!name || container(box).includes(name)))) box = box.parentElement;
      if (!box?.checkVisibility()) continue;
      if (!boxes.has(box)) {
        const s = getComputedStyle(box);
        const extras = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce((sum, k) => sum + parseFloat(s[k]), 0);
        if (!window.__uiIds.has(box)) window.__uiIds.set(box, window.__uiIds.size);
        boxes.set(box, {
          id: window.__uiIds.get(box),
          size: parseFloat(s.width) - (s.boxSizing === 'border-box' ? extras : 0),
          em: parseFloat(s.fontSize),
          rem,
          queries: new Set(),
        });
      }
      boxes.get(box).queries.add(query);
    }
  }
  return [...boxes.values()].map((b) => ({ ...b, queries: [...b.queries] }));
}

// Tapa nombres y textos con barras del mismo color: lo que queda es lo que distingue al negocio sin leer.
function redact() {
  const style = document.createElement('style');
  style.textContent = '*::before,*::after,::placeholder{color:transparent!important}::-webkit-datetime-edit{opacity:0}'
    + 'input,select,textarea{color:transparent!important}img,svg text{visibility:hidden}';
  document.head.append(style);
  const nodes = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const colors = nodes.map((n) => getComputedStyle(n.parentElement).color);
  nodes.forEach((node, i) => {
    if (!node.textContent.trim() || node.parentElement.closest('script,style,svg,option,select,textarea')) return;
    const bar = document.createElement('span');
    bar.style.cssText = `all:unset;color:transparent;background:linear-gradient(transparent 22%,${colors[i]} 22% 78%,transparent 78%)`;
    node.replaceWith(bar);
    bar.append(node);
  });
}

// Recorre la página con Tab y compara cada control con y sin foco, píxel a píxel.
async function invisibleFocus(page) {
  const seen = new Set();
  const found = [];
  let cut = false;
  // un mismo control puede pedir varios Tab (fecha, hora): se para tras 20 seguidos sin nada nuevo
  for (let i = 0, idle = 0; idle < 20; i++, idle++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate((n) => {
      const el = document.activeElement;
      if (!el || el === document.body || el.shadowRoot || el.tagName === 'IFRAME') return null;
      el.dataset.uiFocus ??= String(n);
      el.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = el.getBoundingClientRect();
      const x = Math.max(0, r.left - 8);
      const y = Math.max(0, r.top - 8);
      const width = Math.min(window.innerWidth, r.right + 8) - x;
      const height = Math.min(window.innerHeight, r.bottom + 8) - y;
      const name = (el.getAttribute('aria-label') || el.labels?.[0]?.textContent || el.textContent || el.name || el.tagName).trim().slice(0, 40);
      return width > 1 && height > 1 ? { id: el.dataset.uiFocus, name, clip: { x, y, width, height } } : null;
    }, i);
    if (!info || seen.has(info.id)) continue;
    if (seen.size === MAX_TAB) {
      cut = true;
      break;
    }
    idle = 0;
    seen.add(info.id);
    const shot = () => page.screenshot({ clip: info.clip, animations: 'disabled', caret: 'hide' });
    const focused = await shot();
    await page.evaluate(() => document.activeElement.blur());
    const blurred = await shot();
    await page.evaluate((id) => document.querySelector(`[data-ui-focus="${id}"]`)?.focus(), info.id);
    if (focused.equals(blurred)) found.push(info.name);
  }
  return { found, cut };
}

// Lados de cada límite en los que está cada contenedor: si cambia entre dos anchos, hay un cruce en medio.
export function containerSides(boxes) {
  const out = {};
  for (const b of boxes) {
    for (const q of b.queries) {
      for (const { value, unit, strict } of widthLimits(q)) {
        const px = value * (unit === 'px' ? 1 : b[unit]);
        out[`${b.id}|${px}|${strict}`] = strict ? b.size > px : b.size >= px;
      }
    }
  }
  return out;
}

// Toda carga pasa por aquí: una respuesta con error, o ninguna, corta la comprobación (código 2) en vez de
// medir la página de error como si fuera la pantalla.
export async function open(context, url, sheets, accepts = (status, ok) => ok) {
  const page = await context.newPage();
  // Se guarda el CSS que el navegador cargó de verdad: volver a pedir (o leer del disco) las direcciones
  // que dicta la página dejaría que ella eligiera qué archivo o qué servidor interno se lee.
  page.on('response', (response) => {
    if (response.request().resourceType() !== 'stylesheet' || !response.ok()) return;
    const text = response.text().catch(() => undefined);
    for (let r = response.request(); r; r = r.redirectedFrom()) sheets.set(r.url(), text);
  });
  const response = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
  if (!response) throw new Error(`${url} no dio respuesta`);
  if (!accepts(response.status(), response.ok())) throw new Error(`${url} respondió ${response.status()}`);
  // con un servidor de desarrollo la red nunca queda quieta: se espera lo razonable y se sigue
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
  return { page };
}

// El estado "error" puede responder con error, pero todas sus cargas tienen que dar el mismo código que la
// primera y enseñar la misma interfaz. Así una caída del servidor no pasa por la pantalla de error.
export function errorGuard(known) {
  let first;
  let expected;
  // sin las palabras con cifras (hora, referencia), que cambian en cada carga
  const read = async (page) => {
    const found = await page.evaluate(() => ['[role=alert]', 'h1,h2,h3,h4,h5,h6,[role=heading]']
      .map((selector) => [...document.querySelectorAll(selector)].map((el) => el.textContent)));
    return found.map((texts) => texts.map((t) => t.split(/\s+/).filter((w) => w && !/\d/.test(w)).join(' ')).filter(Boolean));
  };
  // al cambiar de ancho la página puede tardar un momento en volver a pintarse
  const until = async (page, test) => {
    for (let i = 0; i < 8; i++) {
      const result = test(await read(page));
      if (result) return result;
      await page.waitForTimeout(250);
    }
    return null;
  };
  return {
    accepts: (status) => status === (first ??= status),
    async check(page, label) {
      if (!expected) {
        // manda el aviso; un título solo vale si no sale también en "datos"
        expected = await until(page, (found) => found.map((texts) => texts.filter((t) => !known.has(t))).find((texts) => texts.length));
        if (!expected) throw new Error('no se reconoce la interfaz de error: ponle role="alert" al mensaje, o un título que no salga en "datos"');
      } else if (!await until(page, (found) => found.flat().some((t) => expected.includes(t)))) {
        throw new Error(`en "error" a ${label} ya no se ve la interfaz de error del principio ("${expected[0]}")`);
      }
    },
    read,
  };
}

// El navegador no deja leer las hojas de otro origen: se le pasan como texto solo esas.
async function readQueries(page, sheets) {
  const found = await page.evaluate(cssQueries, {});
  const extra = {};
  for (const href of found.blocked) {
    const text = await sheets.get(href);
    if (text !== undefined) extra[href] = text;
  }
  return Object.keys(extra).length ? page.evaluate(cssQueries, extra) : found;
}

// Recorre los anchos cambiando el tamaño de una página ya cargada (recargar en cada uno sería mucho más
// lento) y confirma lo que encuentre con una carga nueva a ese ancho.
async function sweep(browser, url, state, queries, sheets, guard) {
  const views = sweepViews(queries);
  const seen = new Set(WIDTHS);
  const options = (v) => ({ viewport: { width: v.width, height: v.height }, reducedMotion: 'reduce' });
  const inspect = async (page, v) => {
    await guard?.check(page, v.label);
    return evaluateLayout(await page.evaluate(measureLayout), v.label, state);
  };

  // `from` y `to`: tramo en el que se busca dónde cruza cada contenedor su límite
  const run = async (list, from, to) => {
    const context = await browser.newContext(options(list[0]));
    try {
      const { page } = await open(context, url, sheets, guard?.accepts);
      await page.evaluate(async () => {
        const still = new CSSStyleSheet();
        still.replaceSync('*,*::before,*::after{transition-duration:0s!important;transition-delay:0s!important;animation-duration:0s!important;animation-delay:0s!important}');
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, still];
        await document.fonts.ready;
      });
      const { containers } = await readQueries(page, sheets);
      const resize = async (v) => {
        await page.setViewportSize({ width: v.width, height: v.height });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      };
      const found = [];
      const done = new Set(WIDTHS); // esos ya se miran enteros
      const look = async (v) => {
        if (done.has(v.label)) return;
        done.add(v.label);
        seen.add(v.label);
        await resize(v);
        let results = await inspect(page, v);
        if (results.length) {
          // un gráfico puede tardar en recolocarse: solo cuenta lo que sigue ahí
          await page.waitForTimeout(250);
          results = await inspect(page, v);
        }
        found.push(...results);
      };
      for (const v of list) await look(v);
      if (containers) {
        const sides = new Map();
        const at = async (width) => {
          if (!sides.has(width)) {
            await resize(view(width));
            sides.set(width, containerSides(await page.evaluate(containerSizes)));
          }
          return sides.get(width);
        };
        const grid = Array.from({ length: Math.ceil((to - from) / 80) }, (_, i) => from + i * 80);
        const stops = [...new Set([...grid, to, ...list.filter((v) => v !== LANDSCAPE).map((v) => v.width)])].sort((a, b) => a - b);
        for (let i = 1; i < stops.length; i++) {
          const [a, b] = [await at(stops[i - 1]), await at(stops[i])];
          for (const key of Object.keys(b).filter((k) => k in a && a[k] !== b[k])) {
            let [lo, hi] = [stops[i - 1], stops[i]];
            while (hi - lo > 1) {
              const mid = (lo + hi) >> 1;
              if ((await at(mid))[key] === a[key]) lo = mid;
              else hi = mid;
            }
            await look(view(lo));
            await look(view(hi));
          }
        }
      }
      return found;
    } finally {
      await context.close();
    }
  };

  // dos cargas, móvil y escritorio: hay código que decide por el ancho solo al montar
  const phone = views.filter((v) => v.width < 768);
  const wide = [...views.filter((v) => v.width >= 768), LANDSCAPE];
  const found = (await Promise.all([run(phone, 320, 767), run(wide, 768, 1920)])).flat();

  const groups = groupWidths(found);
  const fresh = new Map();
  for (const g of groups) {
    if (!fresh.has(g.width)) {
      const v = g.width === LANDSCAPE.label ? LANDSCAPE : view(g.width);
      const context = await browser.newContext(options(v));
      const { page } = await open(context, url, sheets, guard?.accepts);
      fresh.set(g.width, await inspect(page, v));
      await context.close();
    }
    const same = fresh.get(g.width).some((r) => r.rule === g.rule && (r.rule === 'desborde' || r.who === g.who));
    if (same) continue;
    for (const r of found.filter((f) => f.rule === g.rule && f.who === g.who && f.level === g.level)) {
      Object.assign(r, { level: 'aviso', detail: `${r.detail} (solo al cambiar el ancho sin recargar, como al girar el móvil)` });
    }
  }
  return { found, seen: [...seen] };
}

function flag(args, name, fallback) {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
}

async function main(args) {
  const file = args[0];
  if (!file) throw new Error('Uso: ui-check.mjs <ui-check.json> [--out dir] [--channel chrome] | --review <revision.md>');
  if (file === '--review') {
    const path = args[1] ?? '';
    const { code, line } = checkReview(existsSync(path) ? readFileSync(path, 'utf8') : null, isPngFile);
    console.log(line);
    process.exitCode = code;
    return;
  }
  const config = JSON.parse(readFileSync(file, 'utf8'));
  validate(config);
  // las dependencias son del proyecto que se comprueba, no del kit
  const require = createRequire(join(process.cwd(), 'package.json'));
  const { chromium } = require('@playwright/test');
  const { default: AxeBuilder } = require('@axe-core/playwright');

  const base = config.url.startsWith('file://./')
    ? pathToFileURL(resolve(dirname(file), config.url.slice('file://./'.length))).href
    : config.url;
  const out = resolve(flag(args, '--out', 'ui-check-report'));
  mkdirSync(out, { recursive: true });
  const channel = flag(args, '--channel');
  const browser = await chromium.launch(channel ? { channel } : {});
  const results = [];
  const shots = {};
  const known = new Set();
  const sheets = new Map();
  const sweeps = [];
  const widths = new Set();
  let hasForm = false;
  try {
    // "datos" va primero: sus textos no sirven para reconocer la interfaz de error
    const states = Object.entries(config.states).sort(([a], [b]) => (b === 'datos') - (a === 'datos'));
    for (const [state, suffix] of states) {
      const queries = new Set();
      const guard = state === 'error' ? errorGuard(known) : undefined;
      for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: HEIGHT }, reducedMotion: 'reduce' });
        // los puntos de corte que decide el código (useIsMobile de shadcn) no están en el CSS
        await context.addInitScript(() => {
          window.__uiMedia = [];
          const native = window.matchMedia.bind(window);
          window.matchMedia = (query) => {
            window.__uiMedia.push(String(query));
            return native(query);
          };
        });
        const { page } = await open(context, base + suffix, sheets, guard?.accepts);
        await guard?.check(page, width);
        if (state === 'datos') for (const text of (await errorGuard(known).read(page)).flat()) known.add(text);
        const css = await readQueries(page, sheets);
        for (const q of css.media) queries.add(q);
        if (width === WIDTHS[0]) {
          for (const href of css.blocked) results.push({ rule: 'css-sin-leer', detail: `${href}: no se pudo leer; sus puntos de corte no se probaron`, width, state, level: 'aviso' });
        }
        const modal = await page.locator('[role=dialog]:visible,[role=alertdialog]:visible,dialog[open]').count();
        const image = await page.screenshot({ path: join(out, `${state}-${width}.png`), fullPage: !modal, animations: 'disabled', caret: 'hide' });
        const m = { ...await page.evaluate(measure), ...await page.evaluate(measureLayout) };
        m.fields = m.fields.map((f) => ({
          name: f.name,
          unsure: f.unsure,
          ratio: Math.max(...f.edges.map((edge) => contrast(edge, f.outside))),
        }));
        m.placeholders = m.placeholders.map((p) => ({ name: p.name, ratio: contrast(p.fg, p.bg) })).filter((p) => p.ratio < 4.5);
        const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        const summary = (list) => list.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
        m.axe = summary(axe.violations);
        m.incomplete = summary(axe.incomplete);
        hasForm ||= m.hasForm;
        if (width === WIDTHS[0]) shots[state] = { text: m.text, shot: image.toString('base64') };
        await page.evaluate(() => {
          window.__uiScrolls = [
            { el: window, top: window.scrollY, left: window.scrollX },
            ...[...document.querySelectorAll('*')]
              .filter((el) => el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
              .map((el) => ({ el, top: el.scrollTop, left: el.scrollLeft })),
          ];
        });
        const focus = await invisibleFocus(page);
        m.noFocus = focus.found;
        m.focusCut = focus.cut ? MAX_TAB : 0;
        results.push(...evaluate(m, width, state));
        if (state === 'datos' && width !== 768) {
          // sin el anillo de foco y volviendo arriba lo que haya desplazado el recorrido con Tab
          await page.evaluate(async () => {
            document.activeElement?.blur();
            for (const { el, top, left } of window.__uiScrolls ?? []) {
              if (el === window) window.scrollTo({ top, left, behavior: 'instant' });
              else el.scrollTo({ top, left, behavior: 'instant' });
            }
            window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          });
          await page.evaluate(redact);
          await page.screenshot({ path: join(out, `ciega-${width}.png`), fullPage: true, animations: 'disabled', caret: 'hide' });
        }
        await context.close();
      }
      // va en paralelo con el siguiente estado: casi no alarga la comprobación
      const task = sweep(browser, base + suffix, state, [...queries], sheets, guard);
      task.catch(() => {}); // el error sale en el await de abajo
      sweeps.push(task);
    }
    for (const { found, seen } of await Promise.all(sweeps)) {
      results.push(...found);
      for (const w of seen) widths.add(w);
    }
  } finally {
    await browser.close();
  }
  results.push(...compareStates(config, shots, hasForm));
  results.splice(0, results.length, ...groupWidths(results).map(({ who, size, ...r }) => r));
  const design = resolve(dirname(file), config.design ?? 'DESIGN.md');
  const reasons = existsSync(design) ? justifications(readFileSync(design, 'utf8')) : {};
  for (const r of results) if (r.level === 'aviso' && reasons[r.rule]) Object.assign(r, { level: 'justificado', reason: reasons[r.rule] });
  const failures = results.filter((r) => r.level === 'fallo');
  const warnings = results.filter((r) => r.level === 'aviso');
  const justified = results.filter((r) => r.level === 'justificado');
  const tested = [...widths].sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  writeFileSync(join(out, 'informe.json'), JSON.stringify({ url: base, omit: config.omit ?? {}, widths: tested, failures, warnings, justified }, null, 2));
  const tag = { fallo: 'FALLA', aviso: 'AVISO', justificado: 'JUSTIFICADO' };
  for (const r of results) console.log(`${tag[r.level]} [${r.state} ${(r.widths ?? [r.width]).join(', ')}] ${r.rule}: ${r.detail}${r.reason ? ` — DESIGN.md: ${r.reason}` : ''}`);
  console.log(`Anchos probados: ${tested.join(', ')}`);
  const { code, line } = verdict(failures.length, warnings.length);
  console.log(`${line}. Capturas e informe en ${out}`);
  process.exitCode = code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
