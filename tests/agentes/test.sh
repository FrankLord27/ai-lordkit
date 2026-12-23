#!/usr/bin/env bash
source "$(dirname "$0")/../aislar.sh" || exit 1
# Prueba `install.sh agentes` en un HOME de mentira que ya trae config de Orca en Codex,
# Antigravity, Copilot CLI y OpenCode: fusiona sin borrar, no duplica al repetir, no toca
# credenciales, y uninstall quita solo lo del kit. No necesita los agentes instalados.
# Uso: ./tests/agentes/test.sh  (sale con 1 si algo falla)
set -u
KIT="$(cd "$(dirname "$0")/../.." && pwd)"
H="$(mktemp -d)"; trap 'rm -rf "$H"' EXIT
fail=0
JQDIR="$(dirname "$(command -v jq)"):$(dirname "$(command -v git)")"
check() { if eval "$2"; then echo "ok   $1"; else echo "FALLA $1"; fail=1; fi; }
run() { HOME="$H" XDG_CONFIG_HOME="$H/.config" CLAUDE_YES=1 CLAUDE_PRIVATE_DIR="$H/sin-capa" PATH="/usr/bin:/bin:$JQDIR" \
          bash "$KIT/install.sh" "$@" >"$H/log" 2>&1 || { echo "--- install.sh $* falló:"; cat "$H/log"; fail=1; }; }
n_kit=$(ls -d "$KIT"/skills/*/ | wc -l | tr -d ' ')
G="$H/.local/share/ai-lordkit/hooks/guard.sh"
SG="$H/.local/share/ai-lordkit/hooks/supply-guard.sh"
SGA="$H/.local/share/ai-lordkit/hooks/supply-guard-adapter.sh"

# ── Lo que ya hay en la máquina (Orca + credenciales + cosas tuyas) ──
mkdir -p "$H/.codex" "$H/.gemini/antigravity-cli" "$H/.gemini/config/skills" "$H/.copilot/hooks" \
         "$H/.config/opencode/plugins" "$H/.agents/skills/orca-cli" "$H/.agents/skills/mia"
echo 'secreto' > "$H/.codex/auth.json"; echo 'secreto' > "$H/.gemini/oauth_creds.json"
cat > "$H/.codex/hooks.json" <<'JSON'
{"hooks":{"PreToolUse":[{"hooks":[{"type":"command","command":"orca-pre","timeout":10}]}],
          "Stop":[{"hooks":[{"type":"command","command":"orca-stop"}]}]}}
JSON
printf '[hooks.state."%s/.codex/hooks.json:pre_tool_use:0:0"]\nenabled = true\ntrusted_hash = "sha256:x"\n\n[projects."/x"]\ntrust_level = "trusted"\n' "$H" > "$H/.codex/config.toml"
chmod 600 "$H/.codex/config.toml"
echo '# Mis reglas de Codex' > "$H/.codex/AGENTS.md"
cat > "$H/.gemini/config/hooks.json" <<'JSON'
{"orca-status":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"orca-agy"}]}]}}
JSON
: > "$H/.gemini/config/mcp_config.json"    # vacío, como lo deja Antigravity recién instalado
ln -s ../../../.agents/skills/orca-cli "$H/.gemini/config/skills/orca-cli"
echo '{"version":1,"hooks":{"preToolUse":[{"type":"command","bash":"orca-copilot"}]}}' > "$H/.copilot/hooks/orca.json"
echo '{"mcpServers":{"mio":{"type":"http","url":"https://ejemplo.invalid/mcp"}}}' > "$H/.copilot/mcp-config.json"
echo 'orca' > "$H/.config/opencode/plugins/orca-opencode-status.js"
echo 'orca' > "$H/.agents/skills/orca-cli/SKILL.md"; echo 'mía' > "$H/.agents/skills/mia/SKILL.md"
cp -R "$H" "$H.antes" 2>/dev/null; trap 'rm -rf "$H" "$H.antes"' EXIT

ln -s "$H/.agents/skills/mia" "$H/.gemini/config/skills/blindar"
printf '\n[hooks.state."%s/.codex/hooks.json:pre_tool_use:1:0"]\nenabled = false\n' "$H" >> "$H/.codex/config.toml"
run agentes
check "no crea ~/.claude"                         '[[ ! -e $H/.claude ]]'
check "Codex: reglas generadas"                   'grep -q "Instrucciones globales para Codex" "$H/.codex/AGENTS.md"'
check "Codex: conserva tus reglas"                'grep -q "Mis reglas de Codex" "$H/.codex/AGENTS.md"'
check "reglas sin lo exclusivo de Claude"         '! grep -qE "claude --kimi|output-style|Equipo de agents" "$H/.codex/AGENTS.md"'
check "reglas generadas: sesión web y sin regla vieja" 'grep -q "sesión guardada en el servidor" "$H/.codex/AGENTS.md" && "$KIT/scripts/check-normas-auth.sh" "$H/.codex/AGENTS.md" "$H/.gemini/GEMINI.md" "$H/.copilot/copilot-instructions.md" "$H/.config/opencode/AGENTS.md" >/dev/null'
check "Codex: hook de Orca intacto y primero"     '[[ $(jq -r ".hooks.PreToolUse[0].hooks[0].command" "$H/.codex/hooks.json") == orca-pre ]]'
check "Codex: guard en posición 1 de PreToolUse"  '[[ $(jq -r ".hooks.PreToolUse[1].hooks[0].command" "$H/.codex/hooks.json") == "$G --codex" ]]'
check "Codex: supply-guard al final PreToolUse"   '[[ $(jq -r ".hooks.PreToolUse[2].hooks[0].command" "$H/.codex/hooks.json") == "$SG --codex" ]]'
check "Codex: Stop de Orca intacto"               '[[ $(jq -r ".hooks.Stop[0].hooks[0].command" "$H/.codex/hooks.json") == orca-stop ]]'
check "Codex: Context7 en config.toml"            'grep -qx "\[mcp_servers.context7\]" "$H/.codex/config.toml"'
check "Codex: config.toml conserva lo tuyo"       'grep -q "trust_level = \"trusted\"" "$H/.codex/config.toml" && grep -q "trusted_hash" "$H/.codex/config.toml"'
check "Codex: config.toml sigue siendo 600"       '[[ $(stat -c %a "$H/.codex/config.toml" 2>/dev/null || stat -f %Lp "$H/.codex/config.toml") == 600 ]]'
check "Codex: avisa que hay que aprobar el hook"  'grep -q "Hooks need review" "$H/log"'
check "agy: reglas en GEMINI.md"                  'grep -q "Instrucciones globales para Antigravity" "$H/.gemini/GEMINI.md"'
check "agy: grupo de Orca intacto"                '[[ $(jq -r ".\"orca-status\".PreToolUse[0].hooks[0].command" "$H/.gemini/config/hooks.json") == orca-agy ]]'
check "agy: guard propio"                         'jq -e ".\"ai-lordkit-guard\".PreToolUse[0].hooks[0].command | endswith(\"guard-adapter.sh antigravity\")" "$H/.gemini/config/hooks.json" >/dev/null'
check "agy: supply-guard propio"                  'jq -e ".\"ai-lordkit-supply-guard\".PreToolUse[0] | .matcher == \"run_command\" and (.hooks[0].command | endswith(\"supply-guard-adapter.sh antigravity\"))" "$H/.gemini/config/hooks.json" >/dev/null'
check "agy: Context7 en mcp_config.json vacío"    '[[ $(jq -r .mcpServers.context7.serverUrl "$H/.gemini/config/mcp_config.json") == https://mcp.context7.com/mcp ]]'
check "agy: skills enlazadas"                     '[[ -L $H/.gemini/config/skills/fullstack && -f $H/.gemini/config/skills/fullstack/SKILL.md ]]'
check "agy: enlace de Orca intacto"               '[[ $(readlink "$H/.gemini/config/skills/orca-cli") == ../../../.agents/skills/orca-cli ]]'
check "Copilot: reglas"                           'grep -q "Instrucciones globales para GitHub Copilot CLI" "$H/.copilot/copilot-instructions.md"'
check "Copilot: orca.json intacto"                'cmp -s "$H/.copilot/hooks/orca.json" "$H.antes/.copilot/hooks/orca.json"'
check "Copilot: guard en su propio archivo"       'jq -e ".hooks.preToolUse[0].bash | endswith(\"guard-adapter.sh copilot\")" "$H/.copilot/hooks/ai-lordkit.json" >/dev/null'
check "Copilot: supply-guard en su propio archivo" 'jq -e ".hooks.preToolUse[1] | .matcher == \"bash|powershell\" and (.bash | endswith(\"supply-guard-adapter.sh copilot\"))" "$H/.copilot/hooks/ai-lordkit.json" >/dev/null'
check "Copilot: Context7 sin perder tu MCP"       '[[ $(jq -r ".mcpServers | keys | join(\",\")" "$H/.copilot/mcp-config.json") == context7,mio ]]'
check "OpenCode: reglas"                          'grep -q "Instrucciones globales para OpenCode" "$H/.config/opencode/AGENTS.md"'
check "OpenCode: plugin guard y el de Orca"       '[[ -f $H/.config/opencode/plugins/ai-lordkit-guard.js && -f $H/.config/opencode/plugins/orca-opencode-status.js ]]'
check "skills del kit en ~/.agents/skills"        '[[ $(wc -l < "$H/.local/share/ai-lordkit/skills.txt" | tr -d " ") == "$n_kit" && -f $H/.agents/skills/fullstack/SKILL.md ]]'
check "skills: rutas a ~/.agents/skills"          '! grep -rq --include="*.md" "~/.claude/skills/" "$H/.agents/skills" "$H/.local/share/ai-lordkit/WORKFLOW.md" && [[ -z $(find "$H/.agents/skills" -name "*.kit-bak") ]]'
check "skills de Orca y tuyas intactas"           '[[ $(cat "$H/.agents/skills/orca-cli/SKILL.md") == orca && $(cat "$H/.agents/skills/mia/SKILL.md") == mía ]]'
check "credenciales intactas"                     '[[ $(cat "$H/.codex/auth.json") == secreto && $(cat "$H/.gemini/oauth_creds.json") == secreto ]]'
check "backup previo"                             'ls "$H"/.claude-backups/*/codex/hooks.json "$H"/.claude-backups/*/antigravity/hooks.json >/dev/null 2>&1'
check "el guard instalado bloquea un .env"        'printf "{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"cat .e""nv\"}}" | bash "$G" 2>/dev/null; [[ $? -eq 2 ]]'
check "supply-guard y privacidad.mjs instalados"  '[[ -x "$SG" && -x "$SGA" && -f "$H/.local/share/ai-lordkit/hooks/privacidad.mjs" ]]'

# ── Idempotente: correrlo otra vez no cambia nada ──
for f in .codex/AGENTS.md .codex/hooks.json .codex/config.toml .gemini/GEMINI.md .gemini/config/hooks.json \
         .gemini/config/mcp_config.json .copilot/mcp-config.json .copilot/copilot-instructions.md .copilot/hooks/ai-lordkit.json .config/opencode/AGENTS.md; do
  cp "$H/$f" "$H/$(tr / _ <<<"$f").1"
done
# Migrar en su lugar hooks instalados sin --codex y comprobar que no se duplican.
jq --arg g "$G" --arg s "$SG" '.hooks.PreToolUse[1].hooks[0].command=$g | .hooks.PreToolUse[2].hooks[0].command=$s' "$H/.codex/hooks.json" > "$H/old"
mv "$H/old" "$H/.codex/hooks.json"
sleep 1; run agentes
check "sin avisos propios" '! grep -q "skills/fullstack ya existe" "$H/log"'
mkdir -p "$H/sin-capa/skills/cliente.v2"
same=1
for f in .codex/AGENTS.md .codex/hooks.json .codex/config.toml .gemini/GEMINI.md .gemini/config/hooks.json \
         .gemini/config/mcp_config.json .copilot/mcp-config.json .copilot/copilot-instructions.md .copilot/hooks/ai-lordkit.json .config/opencode/AGENTS.md; do
  cmp -s "$H/$f" "$H/$(tr / _ <<<"$f").1" || { echo "  cambió: $f"; same=0; }
done
check "dos veces = mismo resultado"               '(( same ))'
check "Codex: sin duplicados en PreToolUse"       '[[ $(jq ".hooks.PreToolUse | length" "$H/.codex/hooks.json") == 3 ]]'
check "un solo bloque del kit"                    '[[ $(grep -c "ai-lordkit:inicio" "$H/.codex/AGENTS.md") == 1 ]]'

# ── Solo uno: los demás no se tocan ──
rm "$H/.config/opencode/AGENTS.md"; run agentes codex
check "agentes codex no toca OpenCode"            '[[ ! -e $H/.config/opencode/AGENTS.md ]]'

# ── Un agente no instalado se salta ──
mv "$H/.copilot" "$H/copilot-fuera"; rm -rf "$H/.gemini/antigravity-cli"; run agentes antigravity copilot
check "sin carpeta no se instala Copilot"         '[[ ! -e $H/.copilot ]] && grep -q "copilot no está instalado" "$H/log"'
mv "$H/copilot-fuera" "$H/.copilot"; mkdir -p "$H/.gemini/antigravity-cli"

# ── uninstall: quita lo del kit y deja lo de Orca ──
run uninstall
check "uninstall: tus reglas de Codex se quedan"  '[[ $(cat "$H/.codex/AGENTS.md") == "# Mis reglas de Codex" ]]'
check "uninstall: hooks de Codex como antes"      '[[ $(jq -cS . "$H/.codex/hooks.json") == "$(jq -cS . "$H.antes/.codex/hooks.json")" ]]'
check "uninstall: hooks de agy como antes"        '[[ $(jq -cS . "$H/.gemini/config/hooks.json") == "$(jq -cS . "$H.antes/.gemini/config/hooks.json")" ]]'
check "uninstall: sin GEMINI.md del kit"          '[[ ! -e $H/.gemini/GEMINI.md ]]'
check "uninstall: quita guard de Copilot y OpenCode" '[[ ! -e $H/.copilot/hooks/ai-lordkit.json && ! -e $H/.config/opencode/plugins/ai-lordkit-guard.js && -f $H/.copilot/hooks/orca.json ]]'
check "uninstall: quita skills y enlaces del kit" '[[ ! -e $H/.agents/skills/fullstack && ! -L $H/.gemini/config/skills/fullstack && -d $H/.agents/skills/orca-cli && -d $H/.agents/skills/mia ]]'

check "enlace ajeno" '[[ $(readlink "$H/.gemini/config/skills/blindar") == "$H/.agents/skills/mia" ]]'
(( fail == 0 )) && echo "install.sh agentes: Codex, Antigravity, Copilot y OpenCode pasan"
exit $fail
