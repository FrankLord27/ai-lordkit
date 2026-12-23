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

export function clasificador(cwd, gestor, registro = '') {
  cwd = resolve(cwd);
  const propios = new Set(), privados = new Set(), cache = new Map();
  let root = cwd;
  for (let d = cwd; d !== dirname(d) && d !== homedir(); d = dirname(d)) {
    if (['pnpm-workspace.yaml','yarn.lock','bun.lock','bun.lockb','package-lock.json'].some(f => existsSync(join(d,f)))) root = d;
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
      const value = execFileSync(cli,args,{cwd,encoding:'utf8',timeout:4000,stdio:['ignore','pipe','ignore'],
        env:{...process.env,COREPACK_ENABLE_NETWORK:'0',YARN_IGNORE_PATH:'1',npm_config_ignore_scripts:'true'}}).trim();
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
