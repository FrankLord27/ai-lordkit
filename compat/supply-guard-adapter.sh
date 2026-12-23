#!/usr/bin/env bash
# Adaptador PreToolUse/preToolUse para reutilizar hooks/supply-guard.sh en todas las CLIs.
# Traduce el payload de cada CLI al formato de Claude Code ({tool_name: "Bash", tool_input: {command}, cwd}),
# delega TODA la lógica de comprobación a supply-guard.sh y traduce la respuesta al contrato de cada CLI.
# Una entrada mal formada sale con 0 y sin salida para no dejar ninguna CLI inutilizable
# (en particular Copilot CLI, donde preToolUse con salida distinta de 0 falla cerrado).
#
# Uso: supply-guard-adapter.sh claude|codex|antigravity|copilot   (el payload llega por stdin)

set -u
[[ "${AI_LORDKIT_SUPPLY_GUARD:-1}" == 1 ]] || exit 0
# Windows: si la CLI lanza bash.exe sin pasar por Git Bash, coreutils no está en PATH.
case "${OSTYPE:-}" in msys*|cygwin*) command -v dirname >/dev/null 2>&1 || PATH="/usr/bin:/bin:$PATH" ;; esac
agent="${1:-}"
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
guard="$dir/supply-guard.sh"
[[ -x "$guard" ]] || guard="$dir/../hooks/supply-guard.sh"
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) jq() { command jq "$@" | tr -d '\r'; return "${PIPESTATUS[0]}"; } ;; esac

case "$agent" in
  claude) exec "$guard" ;;
  codex)
    # Solo para Windows: PowerShell convierte el exit 2 en 1 y Codex dejaría pasar el comando,
    # así que el bloqueo va como JSON con exit 0 (también documentado por Codex).
    err=$(mktemp 2>/dev/null) || err=/dev/null
    out=$("$guard" --codex 2>"$err"); rc=$?
    if (( rc != 0 )); then
      motivo=$(cat "$err" 2>/dev/null); motivo="${motivo:-supply-guard no pudo completar la comprobación.}"
      if command -v jq >/dev/null 2>&1; then
        jq -acn --arg r "$motivo" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'
      else echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"supply-guard bloqueado"}}'; fi
    elif [[ -n "$out" ]]; then printf '%s\n' "$out"; fi
    [[ "$err" == /dev/null ]] || rm -f "$err"
    exit 0 ;;
  antigravity|copilot) ;;
  *) exit 0 ;;
esac

emit_ask() {
  case "$agent" in
    antigravity) jq -acn --arg r "$1" '{decision: "force_ask", reason: $r}' ;;
    copilot)     jq -acn --arg r "$1" '{permissionDecision: "ask", permissionDecisionReason: $r}' ;;
  esac
  exit 0
}

emit_deny() {
  case "$agent" in
    antigravity) jq -acn --arg r "$1" '{decision: "deny", reason: $r}' ;;
    copilot)     jq -acn --arg r "$1" '{permissionDecision: "deny", permissionDecisionReason: $r}' ;;
  esac
  exit 0
}

if ! command -v jq >/dev/null 2>&1; then
  msg="No se pudo determinar el registro porque falta jq. Confirma la procedencia del paquete."
  case "$agent" in
    antigravity) printf '{"decision":"force_ask","reason":"%s"}\n' "$msg" ;;
    copilot)     printf '{"permissionDecision":"ask","permissionDecisionReason":"%s"}\n' "$msg" ;;
  esac
  exit 0
fi

input=$(cat)
[[ -n "$input" ]] || exit 0

norm=$(jq -c --arg a "$agent" '
  def obj:
    if type == "string" then (try fromjson catch null)
    elif type == "object" then .
    else null end;
  select(type == "object")
  | . as $in
  | (if $a == "antigravity" then (.toolCall | objects | .name | strings)
     else ((.toolName // .tool_name) | strings) end) as $tool
  | select($tool | test("^(run_command|bash|powershell|shell)$"; "i"))
  | (if $a == "antigravity" then (.toolCall | objects | .args | obj)
     else ((.toolArgs // .tool_input) | obj) end) as $args
  | select($args | type == "object")
  | (($args.CommandLine // $args.command) | strings) as $cmd
  | select($cmd != "")
  | {cmd: $cmd, cwd: (($in.cwd | strings) // "")}
' <<<"$input" 2>/dev/null) || exit 0

[[ -n "$norm" ]] || exit 0

cmd=$(jq -r '.cmd' <<<"$norm" 2>/dev/null) || exit 0
cwd=$(jq -r '.cwd' <<<"$norm" 2>/dev/null) || cwd=""
[[ -n "$cmd" ]] || exit 0

if [[ ! -x "$guard" ]]; then
  emit_ask "supply-guard no está disponible; verifica el paquete antes de instalarlo."
fi

out=$(jq -cn --arg c "$cmd" --arg d "$cwd" '{tool_name: "Bash", tool_input: {command: $c}, cwd: $d}' \
  | "$guard" 2>&1)
rc=$?

if (( rc == 2 )); then
  emit_deny "${out:-supply-guard BLOQUEÓ este comando por paquete malicioso.}"
fi

if (( rc != 0 )); then
  emit_ask "supply-guard no pudo completar la comprobación; verifica el paquete antes de instalarlo."
fi

[[ -n "$out" ]] || exit 0

decision=$(jq -r '(.hookSpecificOutput | objects | .permissionDecision | strings) // empty' <<<"$out" 2>/dev/null) || decision=""
reason=$(jq -r '(.hookSpecificOutput | objects | .permissionDecisionReason | strings) // empty' <<<"$out" 2>/dev/null) || reason=""
sysmsg=$(jq -r '(.systemMessage | strings) // empty' <<<"$out" 2>/dev/null) || sysmsg=""

case "$decision" in
  deny) emit_deny "${reason:-supply-guard BLOQUEÓ este comando.}" ;;
  ask)  emit_ask "${reason:-supply-guard: confirma la procedencia del paquete.}" ;;
esac

if [[ -n "$sysmsg" ]]; then
  case "$agent" in
    # Antigravity PreToolUse usa protojson estricto (sin systemMessage); omitir decision conserva el flujo normal sin auto-aprobar.
    antigravity) jq -acn --arg r "$sysmsg" '{reason: $r}' ;;
    # Copilot preToolUse no tiene systemMessage; stderr informa sin fallar cerrado ni auto-aprobar.
    copilot)     printf '%s\n' "$sysmsg" >&2 ;;
  esac
fi

exit 0
