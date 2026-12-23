#!/usr/bin/env bash
source "$(dirname "$0")/../aislar.sh" || exit 1
# Prueba compat/guard-adapter.sh con payloads de Antigravity, Copilot CLI y OpenCode.
# Uso: ./tests/agentes/test-adapter.sh  (sale con 1 si algo falla)
set -u
KIT="$(cd "$(dirname "$0")/../.." && pwd)"
A="$KIT/compat/guard-adapter.sh"
fail=0
# $1 nombre, $2 agente, $3 payload, $4 = deny|allow
t() {
  local out rc blocked=0
  out=$(printf '%s' "$3" | bash "$A" "$2" 2>&1); rc=$?
  case "$2" in
    antigravity) [[ "$out" == *'"decision":"deny"'* ]] && blocked=1 ;;
    copilot)     [[ "$out" == *'"permissionDecision":"deny"'* ]] && blocked=1 ;;
    *)           (( rc == 2 )) && blocked=1 ;;
  esac
  if [[ "$4" == deny && $blocked -eq 1 ]] || [[ "$4" == allow && $blocked -eq 0 && -z "$out" ]]; then
    echo "ok   $1"
  else
    echo "FALLA $1 (rc=$rc, salida: $out)"; fail=1
  fi
}
E='.env'; K='.ssh/id_ed25519'

t "agy: view_file AbsolutePath $E"            antigravity "{\"toolCall\":{\"name\":\"view_file\",\"args\":{\"AbsolutePath\":\"/tmp/x/$E\"}},\"cwd\":\"/tmp\"}" deny
t "agy: view_file AbsolutePath README.md"            antigravity "{\"toolCall\":{\"name\":\"view_file\",\"args\":{\"AbsolutePath\":\"/tmp/x/README.md\"}},\"cwd\":\"/tmp\"}" allow
t "agy: view_file de un $E"            antigravity "{\"toolCall\":{\"name\":\"view_file\",\"args\":{\"Path\":\"/tmp/x/$E\"}},\"cwd\":\"/tmp\"}" deny
t "agy: read_file de un $E"            antigravity "{\"toolCall\":{\"name\":\"read_file\",\"args\":{\"Path\":\"/tmp/x/$E\"}},\"cwd\":\"/tmp\"}" deny
t "agy: run_command cat $E.local"      antigravity "{\"toolCall\":{\"name\":\"run_command\",\"args\":{\"CommandLine\":\"cat $E.local\"}},\"cwd\":\"/tmp\"}" deny
t "agy: run_command ls"                antigravity '{"toolCall":{"name":"run_command","args":{"CommandLine":"ls -la"}},"cwd":"/tmp"}' allow
t "agy: read_file de $E.example"       antigravity "{\"toolCall\":{\"name\":\"read_file\",\"args\":{\"Path\":\"/tmp/x/$E.example\"}},\"cwd\":\"/tmp\"}" allow
t "agy: otra herramienta no se mira"   antigravity '{"toolCall":{"name":"write_file","args":{"Path":"/tmp/a"}},"cwd":"/tmp"}' allow
t "copilot: view de una llave (args en texto)" copilot "{\"toolName\":\"view\",\"toolArgs\":\"{\\\"path\\\":\\\"/home/u/$K\\\"}\",\"cwd\":\"/tmp\"}" deny
t "copilot: bash cat $E"               copilot "{\"toolName\":\"bash\",\"toolArgs\":{\"command\":\"cat $E\"},\"cwd\":\"/tmp\"}" deny
t "copilot: bash git status"           copilot '{"toolName":"bash","toolArgs":{"command":"git status"},"cwd":"/tmp"}' allow
t "opencode: read de un $E con espacios" opencode "{\"tool\":\"read\",\"args\":{\"filePath\":\"/a b/$E\"},\"cwd\":\"/tmp\"}" deny
t "opencode: bash echo"                opencode '{"tool":"bash","args":{"command":"echo hola"}}' allow
t "opencode: bash rm -rf ~"            opencode '{"tool":"bash","args":{"command":"rm -rf ~"},"cwd":"/tmp"}' deny
t "opencode: grep sobre un $E"         opencode "{\"tool\":\"grep\",\"args\":{\"pattern\":\"KEY\",\"path\":\"/p/$E\"}}" deny
t "copilot: glob en una carpeta normal" copilot '{"toolName":"glob","toolArgs":{"pattern":"*.ts","path":"/p/src"}}' allow
t "payload roto bloqueado"   copilot 'esto no es json' deny
t "args ilegibles" copilot '{"toolName":"bash","toolArgs":"{"}' deny
t "búsqueda sin ruta" opencode '{"tool":"grep","args":{"pattern":"hola"}}' allow

(( fail == 0 )) && echo "guard-adapter: Antigravity, Copilot y OpenCode pasan"
exit $fail
