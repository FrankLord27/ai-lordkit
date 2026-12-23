#!/usr/bin/env bash
source "$(dirname "$0")/../aislar.sh" || exit 1
# Prueba instalación, actualización (idempotencia) y desinstalación de hooks en Codex,
# Antigravity y Copilot en Windows (Git Bash) sin requerir enlaces simbólicos.
# Uso: ./tests/agentes/test-windows-hooks.sh  (sale con 1 si algo falla)
set -u
KIT="$(cd "$(dirname "$0")/../.." && pwd)"
JQDIR="$(dirname "$(type -P jq)"):$(dirname "$(type -P git)")"
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) jq() { command jq "$@" | tr -d '\r'; return "${PIPESTATUS[0]}"; } ;; esac

H="$(mktemp -d)"; trap 'rm -rf "$H"' EXIT
fail=0
check() { if eval "$2"; then echo "ok   $1"; else echo "FALLA $1"; fail=1; fi; }
run() { HOME="$H" XDG_CONFIG_HOME="$H/.config" CLAUDE_YES=1 CLAUDE_PRIVATE_DIR="$H/sin-capa" PATH="/usr/bin:/bin:$JQDIR" \
          bash "$KIT/install.sh" "$@" >"$H/log" 2>&1 || { echo "--- install.sh $* falló:"; cat "$H/log"; fail=1; }; }

mkdir -p "$H/.codex" "$H/.gemini/antigravity-cli" "$H/.gemini/config" "$H/.copilot/hooks"
cat > "$H/.codex/hooks.json" <<'JSON'
{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"orca-pre","timeout":10}]}]}}
JSON
cat > "$H/.gemini/config/hooks.json" <<'JSON'
{"orca-status":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"orca-agy"}]}]}}
JSON
echo '{"version":1,"hooks":{"preToolUse":[{"type":"command","bash":"orca-copilot"}]}}' > "$H/.copilot/hooks/orca.json"
cp "$H/.codex/hooks.json" "$H/codex.antes"
cp "$H/.gemini/config/hooks.json" "$H/agy.antes"
cp "$H/.copilot/hooks/orca.json" "$H/orca.antes"

run agentes codex antigravity copilot
check "Codex: conserva Orca en índice 0"            '[[ $(jq -r ".hooks.PreToolUse[0].hooks[0].command" "$H/.codex/hooks.json") == orca-pre ]]'
check "Codex: agrega guard y supply-guard"          '[[ $(jq ".hooks.PreToolUse | length" "$H/.codex/hooks.json") == 3 ]]'
check "Codex: supply-guard tiene commandWindows"    'jq -e ".hooks.PreToolUse[2].hooks[0].commandWindows | contains(\"supply-guard-adapter.sh\") and endswith(\" codex\")" "$H/.codex/hooks.json" >/dev/null'
check "Codex: avisa aprobación de hooks"            'grep -q "Hooks need review" "$H/log"'
check "agy: conserva orca-status"                   '[[ $(jq -r ".\"orca-status\".PreToolUse[0].hooks[0].command" "$H/.gemini/config/hooks.json") == orca-agy ]]'
check "agy: agrega supply-guard invocando bash"     'jq -e ".\"ai-lordkit-supply-guard\".PreToolUse[0] | .matcher == \"run_command\" and (.hooks[0].command | contains(\"bash\") and contains(\"supply-guard-adapter.sh\") and endswith(\" antigravity\"))" "$H/.gemini/config/hooks.json" >/dev/null'
check "Copilot: orca.json intacto"                  'cmp -s "$H/.copilot/hooks/orca.json" "$H/orca.antes"'
check "Copilot: supply-guard con bash y powershell" 'jq -e ".hooks.preToolUse[1] | .matcher == \"bash|powershell\" and (.bash | contains(\"supply-guard-adapter.sh\")) and (.powershell | contains(\"supply-guard-adapter.sh\"))" "$H/.copilot/hooks/ai-lordkit.json" >/dev/null'
check "privacidad.mjs copiado en KIT_STATE/hooks"   '[[ -f "$H/.local/share/ai-lordkit/hooks/privacidad.mjs" ]]'

# Idempotente
cp "$H/.codex/hooks.json" "$H/codex.1"
cp "$H/.gemini/config/hooks.json" "$H/agy.1"
cp "$H/.copilot/hooks/ai-lordkit.json" "$H/copilot.1"
sleep 1; run agentes codex antigravity copilot
check "idempotente: Codex sin cambios ni duplicados"   'cmp -s "$H/.codex/hooks.json" "$H/codex.1"'
check "idempotente: Antigravity sin cambios"           'cmp -s "$H/.gemini/config/hooks.json" "$H/agy.1"'
check "idempotente: Copilot sin cambios"               'cmp -s "$H/.copilot/hooks/ai-lordkit.json" "$H/copilot.1"'

# Desinstalación limpia sin tocar Orca
run uninstall
check "uninstall: Codex vuelve al estado original"     '[[ $(jq -cS . "$H/.codex/hooks.json") == "$(jq -cS . "$H/codex.antes")" ]]'
check "uninstall: Antigravity vuelve al estado original" '[[ $(jq -cS . "$H/.gemini/config/hooks.json") == "$(jq -cS . "$H/agy.antes")" ]]'
check "uninstall: Copilot quita ai-lordkit y deja orca" '[[ ! -e "$H/.copilot/hooks/ai-lordkit.json" && -f "$H/.copilot/hooks/orca.json" ]]'
check "uninstall: limpia KIT_STATE"                    '[[ ! -d "$H/.local/share/ai-lordkit" ]]'

(( fail == 0 )) && echo "windows-hooks: Codex, Antigravity y Copilot pasan"
exit $fail
