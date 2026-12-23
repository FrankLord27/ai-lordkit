#!/usr/bin/env bash
source "$(dirname "$0")/../aislar.sh" || exit 1
# Prueba supply-guard y compat/supply-guard-adapter.sh con el payload real de cada CLI:
# Claude Code, Codex CLI, Antigravity CLI (agy) y GitHub Copilot CLI.
# Cubre: paquete limpio pasa, malicioso simulado (MAL-*) se bloquea, reciente (<7 días) pide
# confirmación (o bloquea en Codex, que no soporta ask en PreToolUse), sin red avisa y deja pasar,
# comando que no instala nada no se toca, monorepo/registro privado sin filtrar nombres,
# entrada mal formada no deja ninguna CLI inutilizable y ejecución desde ~/.local/share/ai-lordkit.
# Uso: ./tests/agentes/test-supply-guard.sh  (sale con 1 si algo falla)

set -u
KIT="$(cd "$(dirname "$0")/../.." && pwd)"
SG="$KIT/hooks/supply-guard.sh"
AD="$KIT/compat/supply-guard-adapter.sh"
FX="$KIT/tests/brechas/guard"

case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) jq() { command jq "$@" | tr -d '\r'; return "${PIPESTATUS[0]}"; } ;; esac

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export HOME="$tmp/home"
mkdir -p "$HOME" "$tmp/bin" "$tmp/proj/apps/web" "$tmp/proj/packages/utils"
if command -v cygpath >/dev/null 2>&1; then
  export USERPROFILE
  USERPROFILE="$(cygpath -w "$HOME")"
fi

# Gestores simulados deterministas (sin acceso a red ni al npmrc del usuario)
cat > "$tmp/bin/pnpm" <<'SH'
#!/bin/sh
case "$3" in
  registry|npmRegistryServer) echo https://registry.npmjs.org/ ;;
  registries) echo '{}' ;;
  @empresa:registry|@nuevo:registry) if [ -f .npmrc ]; then echo https://private.invalid; else echo undefined; fi ;;
  *) echo undefined ;;
esac
SH
chmod +x "$tmp/bin/pnpm"
for tool in npm yarn bun; do cp "$tmp/bin/pnpm" "$tmp/bin/$tool"; done
export PATH="$tmp/bin:$PATH"

export AI_LORDKIT_SUPPLY_GUARD=1
export SUPPLY_GUARD_FIXTURES="$FX"
SUPPLY_GUARD_NOW=$(date -u -d '2026-10-27T00:00:00Z' +%s 2>/dev/null || date -u -j -f '%Y-%m-%dT%H:%M:%SZ' '2026-10-27T00:00:00Z' +%s)
export SUPPLY_GUARD_NOW

# Payloads reales según documentación y versiones instaladas de cada CLI
payload_claude() {
  jq -cn --arg c "$1" --arg d "$2" \
    '{session_id:"s1",cwd:$d,hook_event_name:"PreToolUse",permission_mode:"default",tool_name:"Bash",tool_input:{command:$c}}'
}
payload_codex() {
  jq -cn --arg c "$1" --arg d "$2" \
    '{session_id:"s1",turn_id:"t1",transcript_path:null,cwd:$d,hook_event_name:"PreToolUse",model:"gpt-5.4",permission_mode:"default",tool_name:"Bash",tool_use_id:"u1",tool_input:{command:$c}}'
}
payload_antigravity() {
  jq -cn --arg c "$1" --arg d "$2" \
    '{conversationId:"c1",workspacePaths:[$d],hookEventName:"PreToolUse",cwd:$d,stepIdx:1,toolCall:{id:"toolu_01",name:"run_command",args:{CommandLine:$c}}}'
}
payload_copilot() {
  local args
  args=$(jq -cn --arg c "$1" '{command:$c}')
  jq -cn --arg a "$args" --arg d "$2" \
    '{sessionId:"s1",timestamp:1761523200000,cwd:$d,toolName:"bash",toolArgs:$a}'
}
payload_copilot_ps() {
  jq -cn --arg c "$1" --arg d "$2" \
    '{sessionId:"s1",timestamp:1761523200000,cwd:$d,toolName:"powershell",toolArgs:{command:$c}}'
}

run_cli() { # $1 cli, $2 raw_payload → sets LAST_RC, LAST_OUT, LAST_ERR
  local cli="$1" raw="$2" outf="$tmp/out" errf="$tmp/err"
  : > "$outf"; : > "$errf"
  case "$cli" in
    claude)      printf '%s' "$raw" | bash "$SG" >"$outf" 2>"$errf"; LAST_RC=$? ;;
    codex)       printf '%s' "$raw" | bash "$SG" --codex >"$outf" 2>"$errf"; LAST_RC=$? ;;
    antigravity) printf '%s' "$raw" | bash "$AD" antigravity >"$outf" 2>"$errf"; LAST_RC=$? ;;
    copilot)     printf '%s' "$raw" | bash "$AD" copilot >"$outf" 2>"$errf"; LAST_RC=$? ;;
  esac
  LAST_OUT="$(cat "$outf")"
  LAST_ERR="$(cat "$errf")"
}

fail=0
ok_msg() { echo "ok   $1"; }
bad_msg() { echo "FALLA $1 (rc=$LAST_RC, stdout=$LAST_OUT, stderr=$LAST_ERR)"; fail=1; }

assert_allow() { # $1 desc, $2 cli, $3 raw
  run_cli "$2" "$3"
  if [[ "$LAST_RC" -eq 0 && -z "$LAST_OUT" && -z "$LAST_ERR" ]]; then ok_msg "$1"; else bad_msg "$1"; fi
}

assert_block_mal() { # $1 desc, $2 cli, $3 raw
  run_cli "$2" "$3"
  case "$2" in
    claude|codex)
      if [[ "$LAST_RC" -eq 2 && "$LAST_ERR" == *"BLOQUEÓ"* && "$LAST_ERR" == *"MAL-"* ]]; then ok_msg "$1"; else bad_msg "$1"; fi ;;
    antigravity)
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '.decision == "deny" and (.reason | contains("BLOQUEÓ") and contains("MAL-"))' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
    copilot)
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '.permissionDecision == "deny" and (.permissionDecisionReason | contains("BLOQUEÓ") and contains("MAL-"))' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
  esac
}

assert_recent() { # $1 desc, $2 cli, $3 raw
  run_cli "$2" "$3"
  case "$2" in
    claude)
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '.hookSpecificOutput.permissionDecision == "ask" and (.hookSpecificOutput.permissionDecisionReason | contains("@nuevo/pkg@2.0.0"))' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
    codex)
      # Codex PreToolUse no admite ask (falla abierto); debe bloquear con deny y motivo claro
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '.hookSpecificOutput.permissionDecision == "deny" and (.hookSpecificOutput.permissionDecisionReason | contains("@nuevo/pkg@2.0.0"))' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
    antigravity)
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '.decision == "force_ask" and (.reason | contains("@nuevo/pkg@2.0.0"))' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
    copilot)
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '.permissionDecision == "ask" and (.permissionDecisionReason | contains("@nuevo/pkg@2.0.0"))' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
  esac
}

assert_offline_warn() { # $1 desc, $2 cli, $3 raw
  local saved="$SUPPLY_GUARD_FIXTURES"
  SUPPLY_GUARD_FIXTURES="$tmp/vacio"
  run_cli "$2" "$3"
  SUPPLY_GUARD_FIXTURES="$saved"
  case "$2" in
    claude|codex)
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '.systemMessage | contains("no se comprobó")' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
    antigravity)
      # Protojson estricto: sin decision (no auto-aprueba) y sin claves desconocidas
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '(has("decision") | not) and (.reason | contains("no se comprobó"))' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
    copilot)
      # Sin systemMessage en preToolUse: stdout vacío (no falla cerrado ni auto-aprueba) y aviso en stderr
      if [[ "$LAST_RC" -eq 0 && -z "$LAST_OUT" && "$LAST_ERR" == *"no se comprobó"* ]]; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
  esac
}

assert_external_warn() { # $1 desc, $2 cli, $3 raw
  run_cli "$2" "$3"
  case "$2" in
    claude|codex)
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '.systemMessage | contains("registro externo no verificado")' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
    antigravity)
      if [[ "$LAST_RC" -eq 0 ]] && jq -e '(has("decision") | not) and (.reason | contains("registro externo no verificado"))' <<<"$LAST_OUT" >/dev/null 2>&1; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
    copilot)
      if [[ "$LAST_RC" -eq 0 && -z "$LAST_OUT" && "$LAST_ERR" == *"registro externo no verificado"* ]]; then
        ok_msg "$1"
      else bad_msg "$1"; fi ;;
  esac
}

# ── 1. Matriz por CLI: limpio, malicioso, reciente, sin red, no-instalación ──
for cli in claude codex antigravity copilot; do
  p_clean=$("payload_$cli" "pnpm add left-pad" "$tmp/proj")
  p_mal_pnpm=$("payload_$cli" "pnpm add evil-pkg@1.0.0" "$tmp/proj")
  p_mal_npm=$("payload_$cli" "npm install -w web evil-pkg@1.0.0" "$tmp/proj")
  p_mal_yarn=$("payload_$cli" "yarn add evil-pkg@1.0.0" "$tmp/proj")
  p_recent=$("payload_$cli" "npx -y @nuevo/pkg init" "$tmp/proj")
  p_noop=$("payload_$cli" "git commit -m 'docs: pnpm add evil-pkg'" "$tmp/proj")

  assert_allow        "$cli: paquete limpio pasa"               "$cli" "$p_clean"
  assert_block_mal    "$cli: malicioso con pnpm se bloquea"     "$cli" "$p_mal_pnpm"
  assert_block_mal    "$cli: malicioso con npm -w se bloquea"   "$cli" "$p_mal_npm"
  assert_block_mal    "$cli: malicioso con yarn se bloquea"     "$cli" "$p_mal_yarn"
  assert_recent       "$cli: paquete reciente (<7d)"            "$cli" "$p_recent"
  assert_offline_warn "$cli: sin red avisa y deja pasar"        "$cli" "$p_mal_pnpm"
  assert_allow        "$cli: comando que no instala no se toca" "$cli" "$p_noop"

  # Desactivado por variable
  AI_LORDKIT_SUPPLY_GUARD=0 assert_allow "$cli: apagado con AI_LORDKIT_SUPPLY_GUARD=0" "$cli" "$p_mal_pnpm"
  export AI_LORDKIT_SUPPLY_GUARD=1
done

# Copilot en Windows usa toolName="powershell" con toolArgs objeto
assert_block_mal "copilot (powershell): malicioso se bloquea" copilot "$(payload_copilot_ps "npm install evil-pkg@1.0.0" "$tmp/proj")"
assert_allow     "copilot (powershell): limpio pasa"          copilot "$(payload_copilot_ps "npm install left-pad" "$tmp/proj")"

# ── 2. Monorepo y registro privado (regresión PR 32 en los 4 CLIs, sin filtrar nombres/tokens) ──
echo '{"name":"evil-pkg"}' > "$tmp/proj/packages/utils/package.json"
printf '@nuevo:registry=https://privado.invalid\n//privado.invalid/:_authToken=secreto-prueba\n' > "$tmp/proj/.npmrc"
cat > "$tmp/bin/curl" <<'SH'
#!/bin/sh
echo "$*" >> "$CURL_LOG"
echo '{}'
SH
chmod +x "$tmp/bin/curl"
export CURL_LOG="$tmp/curl.log"
for cli in claude codex antigravity copilot; do
  : > "$CURL_LOG"
  p_priv=$("payload_$cli" "pnpm add evil-pkg @nuevo/pkg" "$tmp/proj")
  SUPPLY_GUARD_FIXTURES="" assert_external_warn "$cli: monorepo y scope privado avisan sin bloquear ni filtrar" "$cli" "$p_priv"
  if [[ -s "$CURL_LOG" ]]; then
    echo "FALLA $cli: consultó red con paquete/registro privado: $(cat "$CURL_LOG")"; fail=1
  else
    ok_msg "$cli: cero consultas de red para workspace y registro privado"
  fi
done
rm -f "$tmp/proj/packages/utils/package.json" "$tmp/proj/.npmrc" "$tmp/bin/curl" "$CURL_LOG"

# ── 3. Herramientas que no ejecutan shell no se tocan ──
assert_allow "claude: Read no se toca"        claude      '{"tool_name":"Read","tool_input":{"file_path":"/tmp/package.json"}}'
assert_allow "codex: apply_patch no se toca"  codex       '{"tool_name":"apply_patch","tool_input":{"patch":"*** Begin Patch"}}'
assert_allow "agy: read_file no se toca"      antigravity '{"toolCall":{"name":"read_file","args":{"Path":"/tmp/package.json"}},"cwd":"/tmp"}'
assert_allow "copilot: view no se toca"       copilot     '{"toolName":"view","toolArgs":{"path":"/tmp/package.json"},"cwd":"/tmp"}'
assert_allow "copilot: apply_patch no se toca" copilot    '{"toolName":"apply_patch","toolArgs":"*** Begin Patch","cwd":"/tmp"}'

# ── 4. Entradas mal formadas nunca dejan inutilizable ninguna CLI (exit 0, sin salida) ──
for cli in claude codex antigravity copilot; do
  assert_allow "$cli: entrada no-JSON"                "$cli" 'esto no es json'
  assert_allow "$cli: entrada vacía"                  "$cli" ''
  assert_allow "$cli: objeto vacío"                   "$cli" '{}'
  assert_allow "$cli: arreglo JSON"                   "$cli" '["Bash"]'
  assert_allow "$cli: tool_input/args con tipo malo"  "$cli" '{"tool_name":"Bash","tool_input":123,"toolCall":null,"toolName":"bash","toolArgs":123}'
  assert_allow "$cli: toolArgs JSON truncado"         "$cli" '{"toolName":"bash","toolArgs":"{","toolCall":{"name":"run_command","args":"{"}}'
  assert_allow "$cli: comando no-string"              "$cli" '{"tool_name":"Bash","tool_input":{"command":42},"toolCall":{"name":"run_command","args":{"CommandLine":42}},"toolName":"bash","toolArgs":{"command":42}}'
done

# ── 5. Tiempo agotado: la CLI mata el hook y deja pasar; el script responde antes ──
# Cada llamada va bajo un límite externo que imita el timeout de la CLI.
con_limite() { # $1 segundos, $2 cli, $3 raw
  local lim="$1" cli="$2"
  local -a c=(bash "$SG")
  [[ "$cli" == codex ]] && c=(bash "$SG" --codex)
  [[ "$cli" == antigravity || "$cli" == copilot ]] && c=(bash "$AD" "$cli")
  if command -v timeout >/dev/null 2>&1; then c=(timeout "$lim" "${c[@]}"); fi
  printf '%s' "$3" | "${c[@]}" >"$tmp/out" 2>"$tmp/err"; LAST_RC=$?
  LAST_OUT="$(cat "$tmp/out")"; LAST_ERR="$(cat "$tmp/err")"
}
decision() { jq -r '.decision // .permissionDecision // .hookSpecificOutput.permissionDecision // empty' <<<"$LAST_OUT" 2>/dev/null; }
esperada() { case "$1" in codex) echo deny ;; antigravity) echo force_ask ;; *) echo ask ;; esac; }
assert_sin_revisar() { # $1 desc, $2 cli, $3 nombre que debe aparecer
  if [[ "$LAST_RC" -eq 0 && "$(decision)" == "$(esperada "$2")" && "$LAST_OUT" == *"sin revisar"*"$3"* ]]; then ok_msg "$1"; else bad_msg "$1"; fi
}

# curl colgado de verdad (no responde): se acaba el presupuesto
printf '#!/bin/sh\nsleep 30\nexit 28\n' > "$tmp/bin/curl"; chmod +x "$tmp/bin/curl"
for cli in claude codex antigravity copilot; do
  SUPPLY_GUARD_FIXTURES="" AI_LORDKIT_SUPPLY_BUDGET=4 con_limite 20 "$cli" "$("payload_$cli" "pnpm add left-pad otro evil-pkg@1.0.0" "$tmp/proj")"
  assert_sin_revisar "$cli: red colgada no deja pasar y nombra lo no revisado" "$cli" evil-pkg
done
# curl corta por su propio -m (código 28): es "sin revisar"; otro fallo de red solo avisa
printf '#!/bin/sh\nexit 28\n' > "$tmp/bin/curl"
SUPPLY_GUARD_FIXTURES="" con_limite 20 codex "$(payload_codex "pnpm add evil-pkg@1.0.0" "$tmp/proj")"
assert_sin_revisar "codex: consulta que agota su tiempo se deniega" codex evil-pkg
printf '#!/bin/sh\nexit 7\n' > "$tmp/bin/curl"
SUPPLY_GUARD_FIXTURES="" con_limite 20 claude "$(payload_claude "pnpm add evil-pkg@1.0.0" "$tmp/proj")"
if [[ "$LAST_RC" -eq 0 && "$LAST_OUT" == *"no se comprobó"* && -z "$(decision)" ]]; then ok_msg "sin red (conexión rechazada) avisa y deja pasar"; else bad_msg "sin red (conexión rechazada) avisa y deja pasar"; fi

# Muchos paquetes con red lenta (1 s por consulta) y el malicioso al final: en serie serían >70 s
cat > "$tmp/bin/curl" <<'SH'
#!/bin/sh
sleep 1
case "$*" in
  *api.osv.dev*evil-pkg*) echo '{"vulns":[{"id":"MAL-2026-0001"}]}' ;;
  *api.osv.dev*) echo '{}' ;;
  *dist-tags*) echo '{"latest":"1.0.0"}' ;;
  *) echo '{"publishedAt":"2020-01-01T00:00:00Z"}' ;;
esac
SH
muchos=$(printf 'limpio%s ' 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24)
clis_muchos="claude codex antigravity copilot"
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) clis_muchos=copilot ;; esac
for cli in $clis_muchos; do
  SUPPLY_GUARD_FIXTURES="" AI_LORDKIT_SUPPLY_BUDGET=50 con_limite 60 "$cli" "$("payload_$cli" "pnpm add $muchos evil-pkg" "$tmp/proj")"
  if [[ "$LAST_OUT$LAST_ERR" == *"BLOQUE"*"evil-pkg@1.0.0 (MAL-"* ]]; then ok_msg "$cli: 25 paquetes, el malicioso al final se bloquea"; else bad_msg "$cli: 25 paquetes, el malicioso al final se bloquea"; fi
done
rm -f "$tmp/bin/curl"

# ── 6. Subshell, sh -c y corepack ──
for c in "(cd apps/web && pnpm add evil-pkg@1.0.0)" "bash -lc 'pnpm add evil-pkg@1.0.0'" \
         "sh -c \"cd apps/web && pnpm add evil-pkg@1.0.0\"" "corepack pnpm add evil-pkg@1.0.0" "corepack pnpm@10.1.0 add evil-pkg@1.0.0"; do
  assert_block_mal "claude: $c" claude "$(payload_claude "$c" "$tmp/proj")"
done
# El cd de dentro no se arrastra fuera (si se arrastrara, se leería otro .npmrc)
printf '@nuevo:registry=https://privado.invalid\n' > "$tmp/proj/apps/web/.npmrc"
for c in "(cd apps/web && ls) && npx -y @nuevo/pkg init" "bash -c 'cd apps/web && ls' && npx -y @nuevo/pkg init"; do
  assert_recent "claude: $c" claude "$(payload_claude "$c" "$tmp/proj")"
done
assert_external_warn "claude: dentro del subshell sí aplica su .npmrc" claude "$(payload_claude "(cd apps/web && pnpm add @nuevo/pkg)" "$tmp/proj")"
rm -f "$tmp/proj/apps/web/.npmrc"

# ── 7. Adaptador también delega claude y codex, y funciona instalado en ~/.local/share/ai-lordkit ──
mkdir -p "$HOME/.local/share/ai-lordkit/hooks"
cp "$SG" "$HOME/.local/share/ai-lordkit/hooks/supply-guard.sh"
cp "$AD" "$HOME/.local/share/ai-lordkit/hooks/supply-guard-adapter.sh"
cp "$KIT/skills/brechas/scripts/privacidad.mjs" "$HOME/.local/share/ai-lordkit/hooks/privacidad.mjs"
chmod +x "$HOME/.local/share/ai-lordkit/hooks/supply-guard.sh" "$HOME/.local/share/ai-lordkit/hooks/supply-guard-adapter.sh"

SG="$HOME/.local/share/ai-lordkit/hooks/supply-guard.sh"
AD="$HOME/.local/share/ai-lordkit/hooks/supply-guard-adapter.sh"
for cli in claude codex antigravity copilot; do
  assert_block_mal "$cli instalado en ~/.local/share/ai-lordkit bloquea MAL-*" "$cli" "$("payload_$cli" "pnpm add evil-pkg@1.0.0" "$tmp/proj")"
  assert_allow     "$cli instalado en ~/.local/share/ai-lordkit deja pasar limpio" "$cli" "$("payload_$cli" "pnpm add left-pad" "$tmp/proj")"
done

(( fail == 0 )) && echo "supply-guard: Claude, Codex, Antigravity y Copilot pasan"
exit $fail
