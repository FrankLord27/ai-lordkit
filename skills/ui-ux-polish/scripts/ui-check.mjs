#!/usr/bin/env node
// Comprobación de interfaz: cada estado en 3 anchos, con capturas, axe y mediciones.
// Uso (desde el proyecto, que aporta las dependencias):
//   pnpm add -D @playwright/test@1.66.0 @axe-core/playwright@4.14.1
//   node ~/.claude/skills/ui-ux-polish/scripts/ui-check.mjs ui-check.json [--out dir] [--channel chrome]
// ui-check.json: { "url": "http://localhost:3000/citas",
//   "states": { "datos": "", "cargando": "?state=cargando", "vacio": "…", "error": "…" },
//   "omit": { "vacio": "por qué no aplica" } }
// La acción principal de la pantalla se marca con data-primary-action.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const WIDTHS = [360, 768, 1440];
const HEIGHT = 800;
const REQUIRED_STATES = ['datos', 'cargando', 'vacio', 'error'];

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
  const fails = [];
  const add = (rule, detail) => fails.push({ rule, detail, width, state });
  if (m.overflow > 0) add('desborde', `scroll horizontal de ${m.overflow}px`);
  // En pantallas táctiles el kit pide 44px; en escritorio, el mínimo de WCAG 2.2 AA (24px).
  const min = width <= 768 ? 44 : 24;
  for (const t of m.targets) {
    if (t.w < min || t.h < min) add('objetivo-tactil', `${t.name}: ${t.w}×${t.h}px (mínimo ${min})`);
  }
  for (const f of m.fields) {
    if (f.ratio < 3) add('borde-campo', `${f.name}: ${f.ratio.toFixed(2)}:1 (mínimo 3:1, WCAG 1.4.11)`);
  }
  if (state === 'datos') {
    if (!m.primary.found) add('accion-principal', 'no hay ningún elemento con data-primary-action');
    else if (m.primary.bottom > m.height) add('accion-principal', `queda bajo el primer pantallazo (${m.primary.bottom}px > ${m.height}px)`);
  }
  for (const v of m.axe) add('axe', `${v.id} (${v.impact}) en ${v.nodes} elemento(s)`);
  return fails;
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
  const fields = [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]),select,textarea')]
    .filter(visible)
    .map((el) => {
      const s = getComputedStyle(el);
      const outside = backdrop(el.parentElement);
      const inside = rgba(s.backgroundColor, outside);
      const bordered = parseFloat(s.borderBottomWidth) > 0 && s.borderBottomStyle !== 'none';
      return { name: label(el), outside, inside, border: bordered ? rgba(s.borderBottomColor, outside) : outside };
    });
  // puede haber una por tamaño de pantalla: cuenta la primera visible
  const primary = [...document.querySelectorAll('[data-primary-action]')].find(visible);
  return {
    overflow: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    targets,
    fields,
    primary: primary
      ? { found: true, bottom: Math.round(primary.getBoundingClientRect().bottom + window.scrollY) }
      : { found: false },
    height: window.innerHeight,
  };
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
  const failures = [];
  try {
    for (const [state, suffix] of Object.entries(config.states)) {
      for (const width of WIDTHS) {
        const context = await browser.newContext({ viewport: { width, height: HEIGHT }, reducedMotion: 'reduce' });
        const page = await context.newPage();
        const response = await page.goto(base + suffix, { waitUntil: 'load', timeout: 30_000 });
        if (response && !response.ok() && state !== 'error') throw new Error(`${base + suffix} respondió ${response.status()}`);
        // con un servidor de desarrollo la red nunca queda quieta: se espera lo razonable y se sigue
        await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
        await page.screenshot({ path: join(out, `${state}-${width}.png`), fullPage: true });
        const m = await page.evaluate(measure);
        m.fields = m.fields.map((f) => ({
          name: f.name,
          ratio: Math.max(contrast(f.border, f.outside), contrast(f.inside, f.outside)),
        }));
        const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
        m.axe = axe.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
        failures.push(...evaluate(m, width, state));
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  writeFileSync(join(out, 'informe.json'), JSON.stringify({ url: base, omit: config.omit ?? {}, failures }, null, 2));
  for (const f of failures) console.log(`FALLA [${f.state} ${f.width}] ${f.rule}: ${f.detail}`);
  console.log(`${failures.length} fallo(s). Capturas e informe en ${out}`);
  process.exitCode = failures.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}
