#!/usr/bin/env bash
# Hook antes de cada herramienta para agentes que no hablan el formato de Claude Code.
# Traduce su payload al de Claude ({tool_name: "Bash", tool_input: {command}, cwd}) y le
# pregunta a guard.sh; si guard.sh bloquea (exit 2), responde "deny" como lo pide cada agente.
# Leer un archivo (read_file, view, read) o buscar en una ruta (grep, glob…) se traduce a
# `cat <ruta>`: así aplican las mismas reglas de .env y llaves que en la terminal.
# Una entrada ilegible se deniega para no perder la protección ante cambios de formato.

# Codex usa guard.sh directo, salvo en Windows (`codex`): PowerShell convierte su exit 2 en 1.
# Uso: guard-adapter.sh antigravity|copilot|opencode|codex   (el payload llega por stdin)
set -u
# Windows: si la CLI lanza bash.exe sin pasar por Git Bash, coreutils no está en PATH.
case "${OSTYPE:-}" in msys*|cygwin*) command -v dirname >/dev/null 2>&1 || PATH="/usr/bin:/bin:$PATH" ;; esac
agent="${1:-}"
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
guard="$dir/guard.sh"; [[ -x "$guard" ]] || guard="$dir/../hooks/guard.sh"   # instalado | dentro del kit
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) jq() { command jq "$@" | tr -d '\r'; return "${PIPESTATUS[0]}"; } ;; esac

deny() {
  case "$agent" in
    antigravity) jq -acn --arg r "$1" '{decision: "deny", reason: $r}' ;;
    codex)       jq -acn --arg r "$1" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}' ;;
    copilot)     jq -cn --arg r "$1" '{permissionDecision: "deny", permissionDecisionReason: $r}' ;;
    *)           echo "$1" >&2; exit 2 ;;
  esac
  exit 0
}
# Falla CERRADO, igual que guard.sh
command -v jq >/dev/null 2>&1 || { msg="guard: jq no está instalado y no puede validar"
  case "$agent" in
    antigravity) printf '{"decision":"deny","reason":"%s"}\n' "$msg" ;;
    codex)       printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}\n' "$msg" ;;
    copilot)     printf '{"permissionDecision":"deny","permissionDecisionReason":"%s"}\n' "$msg" ;;
    *)           echo "$msg" >&2; exit 2 ;;
  esac; exit 0; }

if [[ "$agent" == codex ]]; then
  out=$("$guard" --codex 2>&1); rc=$?
  case $rc in 0) [[ -z "$out" ]] || printf '%s\n' "$out" ;; 2) deny "$out" ;; *) deny "guard no disponible" ;; esac
  exit 0
fi
input=$(cat)
norm=$(jq -c --arg a "$agent" '
  . as $in
  | (if $a == "antigravity" then .toolCall.name elif $a == "copilot" then (.toolName // .tool_name) else .tool end) as $tool
  | select(($tool | test("^(run_command|bash|powershell|shell|read_file|view_file|view|read)$|grep|glob|search|find|list"; "i")))
  | def obj: if type == "string" then fromjson else (. // {}) end;
    (if $a == "antigravity" then [.toolCall.name, (.toolCall.args | obj)]
     elif $a == "copilot"   then [(.toolName // .tool_name), ((.toolArgs // .tool_input) | obj)]
     else [.tool, (.args | obj)] end) as [$n, $x]
  | if   ($n | IN("run_command", "bash", "powershell", "shell")) then {cmd: ($x.CommandLine // $x.command // "")}
    elif ($n | IN("read_file", "view_file", "view", "read"))                 then {path: ($x.AbsolutePath // $x.Path // $x.path // $x.filePath // $x.file_path // "")}
    # Búsquedas con ruta (grep/glob): si la ruta es un archivo de entorno o una llave, también se bloquea
    elif ($n | test("grep|glob|search|find|list"; "i"))          then {path: ($x.Path // $x.path // $x.SearchPath // $x.SearchDirectory // $x.DirectoryPath // $x.filePath // ".")}
    else empty end
  | . + {cwd: ($in.cwd // "")}' <<<"$input" 2>/dev/null) || deny "payload no válido"
[[ -n "$norm" ]] || exit 0

cmd=$(jq -r '.cmd // empty' <<<"$norm")
path=$(jq -r '.path // empty' <<<"$norm")
[[ -n "$path" ]] && cmd="cat $(printf '%q' "$path")"
[[ -n "$cmd" ]] || deny "falta comando o ruta"

reason=$(jq -cn --arg c "$cmd" --arg d "$(jq -r '.cwd' <<<"$norm")" '{tool_name: "Bash", tool_input: {command: $c}, cwd: $d}' \
  | "$guard" 2>&1 >/dev/null)
case $? in 0) ;; 2) deny "$reason" ;; *) deny "guard no disponible" ;; esac
exit 0
