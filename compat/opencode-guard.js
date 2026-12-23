// ai-lordkit: guard de OpenCode. Antes de cada herramienta le pregunta a guard-adapter.sh
// (el mismo guard.sh de Claude Code) y, si bloquea, lanza un error: la llamada no corre.
// Lo instala ./install.sh agentes en ~/.config/opencode/plugins/ (se carga solo).
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

const ADAPTER = join(homedir(), ".local", "share", "ai-lordkit", "hooks", "guard-adapter.sh");

function check(tool, args, cwd) {
  if (!/^(run_command|bash|powershell|shell|read_file|view|read)$|grep|glob|search|find|list/i.test(tool)) return;
  const r = spawnSync("bash", [ADAPTER, "opencode"], {
    input: JSON.stringify({ tool, args, cwd: cwd || process.cwd() }),
    encoding: "utf8",
    timeout: 10000,
  });
  if (r.error || r.status !== 0) throw new Error(r.stderr?.trim() || "guard.sh bloqueó esta herramienta");
}

export const AiLordkitGuard = async (ctx) => {
  // API nueva (ctx.tool.hook) y API clásica ("tool.execute.before"): se registra en la que exista.
  if (ctx?.tool?.hook) {
    await ctx.tool.hook("execute.before", (event) => check(event.tool, event.input, ctx.directory));
    return {};
  }
  return {
    "tool.execute.before": async (input, output) => check(input.tool, output.args, ctx?.directory),
  };
};
