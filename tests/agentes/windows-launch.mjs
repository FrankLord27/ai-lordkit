// Lanza los comandos de hook registrados como lo hace cada CLI en Windows (ver test-windows-hooks.sh).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const { KIT_HOME: home, KIT_BIN: bin, KIT_JQ: jqDir, KIT_GIT: git, KIT_FIXTURES: fixtures } = process.env;
const json = (...p) => JSON.parse(readFileSync(join(home, ...p), 'utf8'));
const cwd = join(home, 'proj');

// PATH de un usuario normal: sin usr\bin ni mingw64 de Git.
const gitRoot = git.replace(/\\$/, '').toLowerCase();
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
const dirs = (process.env.PATH ?? process.env.Path).split(';')
  .filter((d) => d && !d.toLowerCase().startsWith(gitRoot));
Object.assign(env, {
  Path: [bin, ...(jqDir.toLowerCase().startsWith(gitRoot) ? [] : [jqDir]), dirname(process.execPath), ...dirs].join(';'),
  HOME: home, USERPROFILE: home, SUPPLY_GUARD_FIXTURES: fixtures, SUPPLY_GUARD_NOW: '1793059200',
});

const verbatim = { windowsVerbatimArguments: true };
const ps = (exe) => [`${exe}`, (c) => spawn(exe, ['-NoProfile', '-Command', c])];
const cmdRaw = ['cmd /C "…" (Codex)', (c) => spawn('cmd.exe', ['/C', `"${c}"`], verbatim)];
const cmdPlain = ['cmd /c …', (c) => spawn('cmd.exe', ['/c', c], verbatim)];
const cmdEscaped = ['cmd /c (argumento escapado)', (c) => spawn('cmd.exe', ['/c', c])];
const cmdShell = ['cmd /d /s /c "…"', (c) => spawn('cmd.exe', ['/d', '/s', '/c', `"${c}"`], verbatim)];
let input = '';
function spawn(exe, args, extra = {}) {
  return spawnSync(exe, args, { input, cwd, env, encoding: 'utf8', timeout: 90000, ...extra });
}

const payload = {
  claude: (c) => ({ cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: c } }),
  codex: (c) => ({ cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: c } }),
  antigravity: (c) => ({ cwd, toolCall: { name: 'run_command', args: { CommandLine: c } } }),
  copilot: (c) => ({ cwd, toolName: 'powershell', toolArgs: { command: c } }),
};
const cases = {
  guard: [['ls', false], [`cat .${'env'}`, true]],
  supply: [['pnpm add left-pad', false], ['pnpm add evil-pkg@1.0.0', true]],
};

const codex = json('.codex', 'hooks.json').hooks.PreToolUse.flatMap((g) => g.hooks);
const agy = json('.gemini', 'config', 'hooks.json');
const copilot = json('.copilot', 'hooks', 'ai-lordkit.json').hooks.preToolUse;
const claude = json('.claude', 'settings.json').hooks.PreToolUse.flatMap((g) => g.hooks);
const bash = join(git, 'bin', 'bash.exe');
// Delante hay hooks ajenos: el del kit se busca por su script, no por posición.
const codexCmd = (script) => codex.map((h) => h.commandWindows).find((c) => c?.includes(`/${script} `)) ?? '';

const targets = [
  ['codex', 'guard', codexCmd('guard-adapter.sh'), [ps('powershell.exe'), ps('pwsh.exe'), cmdRaw]],
  ['codex', 'supply', codexCmd('supply-guard-adapter.sh'), [ps('powershell.exe'), ps('pwsh.exe'), cmdRaw]],
  ['antigravity', 'guard', agy['ai-lordkit-guard'].PreToolUse[0].hooks[0].command,
    [cmdPlain, cmdShell, cmdEscaped, ps('pwsh.exe')]],
  ['antigravity', 'supply', agy['ai-lordkit-supply-guard'].PreToolUse[0].hooks[0].command,
    [cmdPlain, cmdShell, cmdEscaped, ps('pwsh.exe')]],
  ['copilot', 'guard', copilot[0].powershell, [ps('pwsh.exe'), ps('powershell.exe'), cmdPlain]],
  ['copilot', 'supply', copilot[1].powershell, [ps('pwsh.exe'), ps('powershell.exe'), cmdPlain]],
  // Claude Code corre el comando de settings.json con Git Bash.
  ['claude', 'guard', claude[0].command, [['bash -c', (c) => spawn(bash, ['-c', c])]]],
  ['claude', 'supply', claude[1].command, [['bash -c', (c) => spawn(bash, ['-c', c])]]],
];

let failed = 0;
for (const [cli, hook, command] of targets) {
  if (!command) { console.log(`FALLA ${cli} ${hook}: no hay comando registrado`); process.exit(1); }
  if (cli !== 'claude' && /usr\\bin\\bash/i.test(command)) {
    failed++;
    console.log(`FALLA ${cli} ${hook}: se registró usr\\bin\\bash.exe en vez del de Git Bash: ${command}`);
  }
}
for (const [cli, hook, command, launchers] of targets) {
  console.log(`# ${cli} ${hook}: ${command}`);
  // También con usr\bin\bash.exe, que no prepara PATH: los scripts deben apañarse solos.
  const bare = command.replace(/(?<!\\usr)\\bin\\bash\.exe/i, '\\usr\\bin\\bash.exe');
  for (const variant of new Set([command, bare])) {
    for (const [name, launch] of launchers) {
      for (const [shellCommand, mustBlock] of cases[hook]) {
        input = JSON.stringify(payload[cli](shellCommand));
        const r = launch(variant);
        const out = r.stdout ?? '';
        const denied = /"(permissionDecision|decision)":\s*"deny"/.test(out);
        // Codex bajo PowerShell pierde el exit 2: allí solo vale el JSON.
        const blocked = denied || (cli === 'claude' && r.status === 2);
        const clean = r.status === 0 && !/"(permissionDecision|decision)"/.test(out) && !/not (found|recognized)/i.test(r.stderr);
        const ok = mustBlock ? blocked : clean;
        if (!ok) failed++;
        const label = `${cli} ${hook} [${name}${variant === command ? '' : ', usr\\bin'}] ${mustBlock ? 'bloquea' : 'deja pasar'}`;
        console.log(ok ? `ok   ${label}` : `FALLA ${label} (status=${r.status} ${r.error ?? ''}\n  stdout=${out.slice(0, 300)}\n  stderr=${(r.stderr ?? '').slice(0, 500)})`);
      }
    }
  }
}
console.log(failed ? `windows-launch: ${failed} fallos` : 'windows-launch: los comandos registrados bloquean y dejan pasar');
process.exit(failed ? 1 : 0);
