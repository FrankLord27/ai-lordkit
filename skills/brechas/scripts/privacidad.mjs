// Compartido por el informe y el hook. Nunca incluir el contenido de npmrc en la salida.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const ignorar = new Set(['node_modules', 'dist', 'build', 'coverage']);
export function privados(dir) {
  const propios = new Set();
  const registros = new Set();
  function registro(file) {
    if (!existsSync(file)) return;
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = /^\s*(?:(@[^:\s]+):)?registry\s*=\s*(.*)$/i.exec(line);
      if (m && !/^https:\/\/registry\.npmjs\.org\/?\s*$/i.test(m[2])) registros.add(m[1] || '*');
    }
  }
  function visitar(base) {
    for (const e of readdirSync(base, {withFileTypes:true})) {
      const f = join(base, e.name);
      if (e.isDirectory() && !e.name.startsWith('.') && !ignorar.has(e.name)) visitar(f);
      if (e.name === '.npmrc') registro(f);
      if (e.name === 'package.json' && e.isFile()) {
        try { propios.add(JSON.parse(readFileSync(f, 'utf8')).name); } catch { /* manifest inválido */ }
      }
    }
  }
  registro(process.env.npm_config_userconfig || process.env.NPM_CONFIG_USERCONFIG || join(homedir(), '.npmrc'));
  let root = resolve(dir);
  for (let d = root; d !== dirname(d); d = dirname(d)) {
    registro(join(d, '.npmrc'));
    if (existsSync(join(d, 'pnpm-workspace.yaml')) || existsSync(join(d, 'package-lock.json'))) root = d;
    if (existsSync(join(d, '.git'))) break;
  }
  if (root === dirname(root) || root === homedir()) throw new Error('Selecciona una carpeta de proyecto');
  visitar(root);
  return n => propios.has(n) || registros.has('*') || registros.has(n.split('/')[0]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const privado = privados(process.argv[2]);
  for (const spec of process.argv.slice(3)) {
    const name = spec.replace(/([^@])@.*$/, '$1');
    if (privado(name)) console.log(name);
  }
}
