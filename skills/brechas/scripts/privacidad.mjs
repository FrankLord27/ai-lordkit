// Solo se consultan claves de registro, nunca se imprime la configuración del gestor.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

export function publico(url) {
  try {
    const u = new URL(url);
    return ['https://registry.npmjs.org', 'https://registry.yarnpkg.com'].includes(u.origin);
  } catch { return false; }
}

// Yarn Classic hereda registros incluso por encima de la raíz del proyecto.
// Filtrar en origen: solo salen el ámbito y el origen, nunca tokens ni rutas.
function registrosSuperiores(cwd) {
  const externos = new Set();
  for (let dir = cwd; ; dir = dirname(dir)) {
    const file = join(dir, '.npmrc');
    if (existsSync(file)) {
      const registros = execFileSync('awk', [String.raw`
        /^[[:space:]]*(@[^:[:space:]]+:)?registry[[:space:]]*=/ {
          key=$0; sub(/^[[:space:]]*/, "", key); sub(/:?registry[[:space:]]*=.*/, "", key)
          sub(/^[^=]*=[[:space:]]*["']?/, "")
          if (match($0, /^https?:\/\/[a-zA-Z0-9.-]+(:[0-9]+)?([\/"'[:space:]]|$)/))
            print key, substr($0,1,RLENGTH)
          else print key, "-"
        }`, file], {encoding:'utf8', stdio:['ignore','pipe','ignore']});
      for (const line of registros.split('\n')) {
        if (!line) continue;
        const [scope,url] = line.split(' ');
        if (!publico(url.replace(/["']$/, ''))) externos.add(scope);
      }
    }
    if (dir === dirname(dir)) break;
  }
  return externos;
}

export function clasificador(cwd, gestor, registro = '') {
  cwd = resolve(cwd);
  const propios = new Set(), privados = new Set(), cache = new Map();
  let root = cwd, externos;
  for (let d = cwd; d !== dirname(d) && d !== homedir(); d = dirname(d)) {
    if (['pnpm-workspace.yaml','yarn.lock','bun.lock','bun.lockb','package-lock.json'].some(f => existsSync(join(d,f)))) root = d;
    if (gestor === 'npm' || gestor === 'yarn') {
      try {
        if (JSON.parse(readFileSync(join(d,'package.json'),'utf8')).workspaces) root = d;
      } catch { /* sin manifiesto de workspace */ }
    }
    if (existsSync(join(d,'.git'))) break;
  }
  function visitar(dir) {
    let archivos;
    try { archivos = readdirSync(dir, {withFileTypes:true}); } catch { return; }
    for (const e of archivos) {
      const f = join(dir,e.name);
      if (e.isDirectory() && !e.name.startsWith('.') && !['node_modules','dist','build','coverage'].includes(e.name)) visitar(f);
      if (e.name === 'package.json' && e.isFile()) {
        try { propios.add(JSON.parse(readFileSync(f,'utf8')).name); } catch { /* manifiesto ilegible */ }
      }
    }
  }
  if (root !== homedir() && root !== dirname(root)) visitar(root);
  let incierto = false;
  for (const dir of new Set([root,cwd])) {
    const lock = join(dir,'package-lock.json');
    if (existsSync(lock)) {
      try {
        for (const [ruta,p] of Object.entries(JSON.parse(readFileSync(lock,'utf8')).packages ?? {})) {
          if (p.resolved && !publico(p.resolved)) privados.add(p.name || ruta.split('node_modules/').pop());
        }
      } catch { incierto = true; }
    }
    const pnpm = join(dir,'pnpm-lock.yaml');
    if (existsSync(pnpm)) {
      try {
        let nombre;
        for (const line of readFileSync(pnpm,'utf8').split('\n')) {
          const m = /^  ['"]?\/?((?:@[^/]+\/)?[^@/\s]+)[@/]/.exec(line);
          if (m) nombre = m[1];
          const tar = /tarball:\s*['"]?([^\s,'"}]+)/.exec(line);
          if (tar && !publico(tar[1])) privados.add(nombre);
        }
      } catch { incierto = true; }
    }
  }
  function get(key, cli = gestor) {
    const id = cli + ":" + key;
    if (!cache.has(id)) {
      const args = cli === 'bun' ? ['pm','config','get',key] : ['config','get',key];
      if (key === 'registries') args.push('--json');
      // npm config get falla con ENOWORKSPACES desde un paquete hijo.
      // En Windows, npm/pnpm/yarn son .cmd o shims de Git Bash que execFileSync no ejecuta directo.
      const opts = {cwd:cli === 'npm' ? root : cwd,encoding:'utf8',timeout:4000,stdio:['ignore','pipe','ignore'],
        env:{...process.env,COREPACK_ENABLE_NETWORK:'0',YARN_IGNORE_PATH:'1',npm_config_ignore_scripts:'true'}};
      const value = (process.platform === 'win32'
        ? execFileSync('sh',['-c','exec "$@"','_',cli,...args],opts)
        : execFileSync(cli,args,opts)).trim();
      cache.set(id, value.replace(/^["']|["']$/g,''));
    }
    return cache.get(id);
  }
  return name => {
    if (propios.has(name) || privados.has(name)) return 'privado';
    if (incierto || !['npm','pnpm','yarn','bun'].includes(gestor)) return 'desconocido';
    const scope = name.startsWith('@') ? name.split('/')[0] : '';
    try {
      const env = process.env.npm_config_registry || process.env.NPM_CONFIG_REGISTRY;
      const override = registro || env;
      if (override && !publico(override)) return /^https?:/.test(override) ? 'externo' : 'desconocido';
      let url;
      if (gestor === 'pnpm') {
        const raw = get('registries');
        const regs = raw && raw !== 'undefined' ? JSON.parse(raw) : {};
        url = regs[scope] || Object.keys(regs).find(k => regs[k]?.scopes?.includes(scope)) || regs.default;
      }
      const berry = gestor === 'yarn' && get('npmRegistryServer') !== 'undefined';
      if (gestor === 'npm' || (gestor === 'yarn' && !berry)) {
        externos ??= registrosSuperiores(cwd);
        if (externos.has('') || externos.has(scope)) return 'externo';
      }
      if (scope && !url) {
        url = get(berry ? 'npmScopes["'+scope.slice(1)+'"].npmRegistryServer' : scope+':registry');
        if (['undefined','null',''].includes(url)) url = null;
      }
      url ||= get(berry ? 'npmRegistryServer' : 'registry');
      if (!/^https?:\/\//.test(url)) return 'desconocido';
      if (!publico(url)) return 'externo';
      // Yarn Classic puede instalar desde .npmrc aunque anuncie el registro público.
      if (gestor === 'yarn' && !berry) {
        const npmScope = scope && get(scope + ':registry', 'npm');
        const npmUrl = !npmScope || ['undefined','null'].includes(npmScope) ? get('registry', 'npm') : npmScope;
        if (!/^https?:\/\//.test(npmUrl)) return 'desconocido';
        if (!publico(npmUrl)) return 'externo';
      }
      return 'publico';
    } catch { return 'desconocido'; }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const decidir = clasificador(...process.argv.slice(2,5));
  for (const spec of process.argv.slice(5)) {
    const name = spec.replace(/([^@])@.*$/, '$1');
    console.log(decidir(name), name);
  }
}
