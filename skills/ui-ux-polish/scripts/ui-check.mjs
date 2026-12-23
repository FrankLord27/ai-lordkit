#!/usr/bin/env node
// Comprobación de interfaz: cada estado en 3 anchos, con capturas, axe y mediciones.
// Uso (desde el proyecto, que aporta las dependencias):
//   pnpm add -D @playwright/test@1.66.0 @axe-core/playwright@4.14.1
//   node ~/.claude/skills/ui-ux-polish/scripts/ui-check.mjs ui-check.json [--out dir] [--channel chrome]
// ui-check.json: { "url": "http://localhost:3000/citas",
//   "states": { "datos": "", "cargando": "?state=cargando", "vacio": "…", "error": "…" },
//   "omit": { "vacio": "por qué no aplica" } }
// La acción principal de la pantalla se marca con data-primary-action.
// FALLA = comprobado. AVISO = no se puede medir con seguridad: se revisa a mano.
// Códigos de salida: 0 aprobado sin avisos; 1 hay fallos; 2 no se pudo correr; 3 sin fallos pero con
// avisos: queda PENDIENTE hasta revisarlos, no es un aprobado.
// No mide el contraste del anillo de foco: solo que algo cambie al enfocar. Se mira a mano.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const WIDTHS = [360, 768, 1440];
const HEIGHT = 800;
const REQUIRED_STATES = ['datos', 'cargando', 'vacio', 'error'];
const MAX_TAB = 40;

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

export function evaluate(m, width, state) {
  const out = [];
  const add = (rule, detail, level = 'fallo') => out.push({ rule, detail, width, state, level });
  if (m.overflow > 0) add('desborde', `scroll horizontal de ${m.overflow}px`);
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
  for (const name of m.clipped ?? []) add('recortado', `${name}: se sale de la pantalla y no hay scroll para verlo`);
  for (const name of m.truncated ?? []) add('recorte-interno', `${name}: texto cortado por su caja o la de un contenedor`, 'aviso');
  for (const name of m.noFocus ?? []) add('foco', `${name}: se ve igual con y sin foco`);
  for (const name of m.clickable ?? []) add('clicable', `${name}: parece clicable y no es un botón ni un enlace`, 'aviso');
  for (const p of m.placeholders ?? []) add('placeholder', `${p.name}: ${p.ratio.toFixed(2)}:1 (mínimo 4.5:1)`, 'aviso');
  if (m.focusCut) add('foco-sin-recorrer', `el recorrido con Tab se cortó a los ${m.focusCut} controles`, 'aviso');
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

export function verdict(failures, warnings) {
  if (failures) return { code: 1, line: `NO APROBADO: ${failures} fallo(s), ${warnings} aviso(s)` };
  if (warnings) return { code: 3, line: `PENDIENTE: 0 fallos, ${warnings} aviso(s) por revisar a mano (no es un aprobado)` };
  return { code: 0, line: 'APROBADO: 0 fallos, 0 avisos' };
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
function measure() {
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
  const meaningful = (el) => el.matches(controls) || [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const clipped = [];
  const truncated = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || !meaningful(el)) continue;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    // lo que está del todo fuera suele ser un panel escondido: solo cuenta lo que asoma a medias
    if (r.left < window.innerWidth && r.right > window.innerWidth + 1 && !scrollsX(el)) clipped.push(label(el));
    else if (/hidden|clip/.test(s.overflowX) && s.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1
      && !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) truncated.push(label(el));
    else if (cutByParent(el, r)) truncated.push(label(el));
  }
  // puede haber una por tamaño de pantalla: cuentan las visibles
  // lo que queda detrás de un panel modal (aria-hidden o inert) no compite
  const primaries = [...document.querySelectorAll('[data-primary-action]')]
    .filter((el) => visible(el) && !el.closest('[aria-hidden="true"],[inert]'));
  return {
    overflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    targets,
    fields,
    placeholders,
    clickable,
    clipped,
    truncated,
    hasForm: !!document.querySelector('form'),
    text: document.body.innerText.replace(/\s+/g, ' ').trim(),
    primary: primaries[0]
      ? { found: true, count: primaries.length, bottom: Math.round(primaries[0].getBoundingClientRect().bottom + window.scrollY) }
      : { found: false, count: 0 },
    height: window.innerHeight,
  };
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

function flag(args, name, fallback) {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
}

async function main(args) {
  const file = args[0];
  if (!file) throw new Error('Uso: ui-check.mjs <ui-check.json> [--out dir] [--channel chrome]');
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
  let hasForm = false;
  try {
    for (const [state, suffix] of Object.entries(config.states)) {
      for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: HEIGHT }, reducedMotion: 'reduce' });
        const page = await context.newPage();
        const response = await page.goto(base + suffix, { waitUntil: 'load', timeout: 30_000 });
        if (response && !response.ok() && state !== 'error') throw new Error(`${base + suffix} respondió ${response.status()}`);
        // con un servidor de desarrollo la red nunca queda quieta: se espera lo razonable y se sigue
        await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
        const modal = await page.locator('[role=dialog]:visible,[role=alertdialog]:visible,dialog[open]').count();
        const image = await page.screenshot({ path: join(out, `${state}-${width}.png`), fullPage: !modal, animations: 'disabled', caret: 'hide' });
        const m = await page.evaluate(measure);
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
        const focus = await invisibleFocus(page);
        m.noFocus = focus.found;
        m.focusCut = focus.cut ? MAX_TAB : 0;
        results.push(...evaluate(m, width, state));
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  results.push(...compareStates(config, shots, hasForm));
  const failures = results.filter((r) => r.level === 'fallo');
  const warnings = results.filter((r) => r.level === 'aviso');
  writeFileSync(join(out, 'informe.json'), JSON.stringify({ url: base, omit: config.omit ?? {}, failures, warnings }, null, 2));
  for (const r of results) console.log(`${r.level === 'fallo' ? 'FALLA' : 'AVISO'} [${r.state} ${r.width}] ${r.rule}: ${r.detail}`);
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
