#!/usr/bin/env bash
# ai-lordkit/install.sh — v2 (ai-lordkit)
# Instalación, actualización y mantenimiento de Claude Code.
#
# Uso:
#   ./install.sh              → TODO (máquina formateada): verify + deps + clean(seguro) + install
#                               + restore + harden + graphify + doctor
#   ./install.sh deps         → instala pre-requisitos (git, gh, jq, Node 24, pnpm, uv)
#   ./install.sh update       → aplica el bundle a ~/.claude SIN reinstalar Claude (con backup)
#                               + a Codex, Antigravity, Copilot CLI y OpenCode si están instalados
#   ./install.sh agentes [codex|antigravity|copilot|opencode…]
#                             → solo los otros agentes (reglas, skills, Context7, guard); no toca ~/.claude
#   ./install.sh rollback     → vuelve a la config de antes del último update (o: rollback <carpeta>)
#   ./install.sh uninstall    → quita lo que puso el kit (con backup; no toca credenciales ni historial)
#   ./install.sh restore      → igual que update pero pensado para post-instalación
#   ./install.sh backup       → guarda agentes, comandos y skills privados y muestra diferencias locales
#   ./install.sh sync         → alias de backup, sin commit ni push
#   ./install.sh private-init → crea tu capa privada en ~/ai-lordkit-private desde la plantilla
#   ./install.sh scan         → revisa el bundle buscando tokens, datos personales y términos privados
#   ./install.sh clean        → mueve ~/.claude a un backup y borra binarios (NO destruye datos)
#   ./install.sh install      → solo descarga e instala Claude Code
#   ./install.sh harden       → endurece pnpm (supply chain) y verifica Node 24
#   ./install.sh graphify     → instala graphify (grafo de conocimiento del código)
#   ./install.sh mcp          → registra los servidores MCP de mcp/servers.json (+ los de tu capa privada)
#   ./install.sh plugins      → registra los marketplaces e instala los plugins de settings.json
#   ./install.sh verify       → verifica integridad del bundle
#   ./install.sh doctor       → diagnostica pre-requisitos (git, gh, pnpm, node, jq, uv, docker)
#
# Tras formatear: 1) restaura esta carpeta  2) ./install.sh  3) abre 'claude' y haz login.
#
# Bundle en $SCRIPT_DIR (público, sin nada personal):
#   CLAUDE.md  settings.json  agents/  commands/  output-styles/  skills/  hooks/  bin/  mcp/
#
# Capa privada en $CLAUDE_PRIVATE_DIR (por defecto ~/ai-lordkit-private, tu repo privado):
#   CLAUDE.md  settings.json  agents/  commands/  skills/  mcp.json  private-terms.txt
#   Se aplica ENCIMA del bundle. backup/sync solo escriben en privado.
#
# Principios v2 (por qué cambió):
#   - clean NUNCA hace rm -rf de ~/.claude: lo MUEVE a ~/.claude-backups/ (credenciales,
#     historial y proyectos se recuperan en restore). El v1 borraba las credenciales.
#   - Las skills van a ~/.claude/skills/ (nativo). Se eliminó el plugin job-skills.
#   - Sin listas hardcodeadas de agents/skills: el bundle se verifica dinámicamente.
#   - Sin IDs de modelo hardcodeados: agents y settings usan aliases (opus/sonnet/haiku).

set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Windows (Git Bash): jq.exe termina las líneas en CRLF; se quita el \r para que `read` y las comparaciones no fallen.
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) jq() { command jq "$@" | tr -d '\r'; return "${PIPESTATUS[0]}"; } ;; esac
CLAUDE_DIR="$HOME/.claude"
CLAUDE_BIN="$HOME/.local/bin/claude"
CLAUDE_SHARE="$HOME/.local/share/claude"
BACKUP_ROOT="$HOME/.claude-backups"
TS="$(date +%Y%m%d-%H%M%S)"
BACKUP_DIR="$BACKUP_ROOT/$TS"
OS="$(uname -s)"
# Sugerencia de instalación según el sistema (para mensajes de doctor)
# Windows nativo = Git Bash (MSYS2). Claude Code lo usa como shell en Windows.
IS_WIN=0
case "$OS" in MINGW*|MSYS*|CYGWIN*) IS_WIN=1 ;; esac
if (( IS_WIN )); then PKG_HINT="winget install"
elif [[ "$OS" == Darwin ]]; then PKG_HINT="brew install"
else PKG_HINT="sudo apt install"; fi
PRIVATE_DIR="${CLAUDE_PRIVATE_DIR:-$HOME/ai-lordkit-private}"
# Línea que separa, dentro de ~/.claude/CLAUDE.md, la parte pública de la privada.
PRIVATE_MARK="<!-- capa-privada: todo lo de abajo viene de \$CLAUDE_PRIVATE_DIR/CLAUDE.md, no lo edites aquí -->"
SCANNER="$SCRIPT_DIR/scripts/scan-leaks.sh"

# Datos de usuario que clean/restore deben preservar siempre
USER_DATA=( .credentials.json kimi.key history.jsonl projects sessions plans tasks todos file-history )

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'
BLUE='\033[0;34m'; BOLD='\033[1m'; NC='\033[0m'
ok()   { echo -e "${GREEN}[✓]${NC} $*"; }
warn() { echo -e "${YELLOW}[!]${NC} $*"; }
err()  { echo -e "${RED}[✗]${NC} $*" >&2; }
step() { echo -e "\n${BOLD}${BLUE}▶ $*${NC}"; }

# ─── verify: integridad del bundle (dinámico, sin listas hardcodeadas) ───────
do_verify() {
  step "Verificando integridad del bundle"
  local errors=0

  for f in CLAUDE.md WORKFLOW.md settings.json bin/claude-kimi bin/shell-init.sh \
           compat/roles.md compat/guard-adapter.sh compat/supply-guard-adapter.sh compat/opencode-guard.js; do
    if [[ -f "$SCRIPT_DIR/$f" ]]; then ok "$f presente"; else err "FALTA: $f"; errors=$((errors+1)); fi
  done
  for f in compat/guard-adapter.sh compat/supply-guard-adapter.sh; do
    if [[ -x "$SCRIPT_DIR/$f" ]]; then ok "$f ejecutable"; else err "FALTA permiso ejecutable: $f"; errors=$((errors+1)); fi
  done

  if command -v jq &>/dev/null && [[ -f "$SCRIPT_DIR/settings.json" ]]; then
    if jq . "$SCRIPT_DIR/settings.json" >/dev/null 2>&1; then
      ok "settings.json es JSON válido"
    else
      err "settings.json NO es JSON válido"; errors=$((errors+1))
    fi
  fi

  local n
  n=$(ls "$SCRIPT_DIR/agents/"*.md 2>/dev/null | wc -l)
  if (( n >= 9 )); then ok "agents: $n archivos"; else err "agents: solo $n (se esperan ≥9)"; errors=$((errors+1)); fi

  n=$(ls -d "$SCRIPT_DIR/skills/"*/ 2>/dev/null | wc -l)
  ok "skills: $n carpetas"
  local expected
  for expected in backend-quality-gate blindar brechas crear-app desarrollo-por-etapas elegir-metodo erp-saas-core fullstack graphify http-query-docs mapa-bloque mem-search microservicios nestjs-security-hardening testing-actions ui-ux-polish; do
    [[ -f "$SCRIPT_DIR/skills/$expected/SKILL.md" ]] || { err "falta skills/$expected/SKILL.md"; errors=$((errors+1)); }
  done
  local s missing=0
  for s in "$SCRIPT_DIR/skills/"*/; do
    [[ -f "$s/SKILL.md" ]] || { warn "skill sin SKILL.md: $(basename "$s")"; missing=$((missing+1)); }
  done
  (( missing == 0 )) && ok "todas las skills tienen SKILL.md"

  # Memoria entre sesiones = auto-memory nativa + skill mem-search (busca en el historial)
  local ms="$SCRIPT_DIR/skills/mem-search/scripts/mem-search.sh"
  if [[ -x "$ms" ]] && bash -n "$ms"; then
    ok "mem-search ejecutable"
  else
    err "skills/mem-search/scripts/mem-search.sh falta, no es ejecutable o tiene errores de sintaxis"; errors=$((errors+1))
  fi

  # /brechas: reporte de avisos de seguridad de las dependencias (Node, sin dependencias)
  if [[ -x "$SCRIPT_DIR/skills/brechas/scripts/brechas.mjs" ]]; then
    ok "brechas ejecutable"
  else
    err "skills/brechas/scripts/brechas.mjs falta o no es ejecutable"; errors=$((errors+1))
  fi

  # transitions-dev: instalador externo fijado por commit y huella SHA-256
  if [[ -x "$SCRIPT_DIR/scripts/transitions-dev.sh" ]] && bash -n "$SCRIPT_DIR/scripts/transitions-dev.sh" \
     && "$SCRIPT_DIR/scripts/transitions-dev.sh" verify; then
    :
  else
    err "scripts/transitions-dev.sh falta, no es ejecutable o tiene commit/huella inválidos"; errors=$((errors+1))
  fi

  n=$(ls "$SCRIPT_DIR/commands/"*.md 2>/dev/null | wc -l)
  (( n >= 1 )) && ok "commands: $n" || warn "sin commands (opcional)"

  # Modos: cada output style conserva las instrucciones de código de Claude Code
  local m
  for m in completo intermedio ahorro; do
    if grep -qx 'keep-coding-instructions: true' "$SCRIPT_DIR/output-styles/$m.md" 2>/dev/null; then
      ok "modo $m"
    else
      err "output-styles/$m.md falta o no tiene keep-coding-instructions: true"; errors=$((errors+1))
    fi
  done

  local h
  for h in guard.sh supply-guard.sh format.sh notify.sh statusline.sh; do
    if [[ -x "$SCRIPT_DIR/hooks/$h" ]]; then
      ok "hooks/$h presente y ejecutable"
    else
      err "FALTA hooks/$h ejecutable"; errors=$((errors+1))
    fi
  done
  if command -v jq &>/dev/null && [[ -x "$SCRIPT_DIR/hooks/test-guard.sh" ]]; then
    if "$SCRIPT_DIR/hooks/test-guard.sh" >/dev/null 2>&1; then
      ok "guard.sh pasa sus tests"
    else
      err "guard.sh FALLA sus tests — corre: ./hooks/test-guard.sh"; errors=$((errors+1))
    fi
  fi

  if [[ -f "$SCRIPT_DIR/.credentials.json" ]]; then
    warn "Hay credenciales DENTRO del bundle — muévelas fuera: no deben vivir en Descargas"
  fi

  if [[ -x "$SCANNER" ]]; then
    if "$SCANNER"; then
      ok "bundle sin tokens ni datos personales"
    else
      err "El bundle tiene datos que no deben ser públicos (ver arriba)"; errors=$((errors+1))
    fi
  fi

  if grep -rEq 'claude-(opus|sonnet|haiku|fable)-?[0-9]' "$SCRIPT_DIR/agents/" 2>/dev/null; then
    warn "Hay IDs de modelo hardcodeados en agents/ — deben usar aliases (opus/sonnet/haiku)"
  else
    ok "agents sin IDs de modelo hardcodeados"
  fi

  verify_plugins || errors=$((errors+1))

  echo ""
  if (( errors > 0 )); then err "Verificación FALLÓ: $errors errores"; return 1; fi
  ok "Bundle íntegro"
}

# ─── plugins de settings.json: coherencia del bundle + qué cargó en esta máquina ─
verify_plugins() {
  command -v jq &>/dev/null || return 0
  local f="$SCRIPT_DIR/settings.json" bad=0 dup id
  jq -e . "$f" >/dev/null 2>&1 || return 0   # el JSON inválido ya se reportó arriba

  # 1. Cada plugin habilitado viene de un marketplace declarado en extraKnownMarketplaces
  while read -r id; do
    err "plugin $id: su marketplace no está en extraKnownMarketplaces"; bad=1
  done < <(jq -r '(.extraKnownMarketplaces // {} | keys) as $m
    | .enabledPlugins // {} | to_entries[] | select(.value == true) | .key
    | select((split("@")[1]) as $k | $m | index($k) | not)' "$f")

  # 2. Sin duplicados: el mismo plugin en dos marketplaces, o un plugin que repite
  #    una skill del bundle o un servidor de mcp/servers.json
  dup="$(jq -r '.enabledPlugins // {} | to_entries[] | select(.value == true) | .key | split("@")[0]' "$f" | sort | uniq -d)"
  [[ -n "$dup" ]] && { err "plugins duplicados en dos marketplaces: $(tr '\n' ' ' <<<"$dup")"; bad=1; }
  while read -r id; do
    [[ -d "$SCRIPT_DIR/skills/$id" ]] && { err "plugin $id repite la skill skills/$id del bundle: deja uno"; bad=1; }
    if [[ -f "$SCRIPT_DIR/mcp/servers.json" ]] && jq -e --arg n "$id" '.mcpServers | has($n)' "$SCRIPT_DIR/mcp/servers.json" >/dev/null; then
      err "plugin $id repite el servidor MCP $id de mcp/servers.json: deja uno"; bad=1
    fi
  done < <(jq -r '.enabledPlugins // {} | to_entries[] | select(.value == true) | .key | split("@")[0]' "$f")
  (( bad == 0 )) && ok "plugins de settings.json: marketplaces declarados y sin duplicados"

  # 3. En esta máquina: ¿cargaron? Solo avisa, porque verify corre antes de instalarlos.
  if command -v claude &>/dev/null && [[ -f "$CLAUDE_DIR/settings.json" ]]; then
    local list want missing=() broken=() total=0
    list="$(claude plugin list --json 2>/dev/null || echo '[]')"
    while read -r want; do
      total=$((total+1))
      if ! jq -e --arg id "$want" 'any(.[]; .id == $id and .enabled == true)' <<<"$list" >/dev/null; then
        missing+=("$want")
      elif jq -e --arg id "$want" 'any(.[]; .id == $id and ((.errors // []) | length) > 0)' <<<"$list" >/dev/null; then
        broken+=("$want")
      fi
    done < <(plugins_activos)
    if (( ${#missing[@]} == 0 && ${#broken[@]} == 0 )); then
      ok "plugins cargados en esta máquina: $total/$total"
    else
      if (( ${#missing[@]} == total )); then
        warn "plugins: ninguno de los $total instalado todavía → ./install.sh plugins"
      elif (( ${#missing[@]} )); then
        warn "plugins sin instalar o apagados (${#missing[@]}/$total): ${missing[*]} → ./install.sh plugins"
      fi
      (( ${#broken[@]} )) && warn "plugins con errores de carga: ${broken[*]} → claude plugin list"
    fi
  fi
  return $bad
}

# Backup y sync solo escriben en la capa privada. Revisar el bundle por separado.
has_link() {
  local path="$1" root="$2"
  while [[ "$path" != "$root" && "$path" == "$root/"* ]]; do
    [[ ! -L "$path" ]] || return 0
    path="${path%/*}"
  done
  return 1
}

# La sección que `graphify install` añade a CLAUDE.md: de "# graphify" al siguiente título o al marcador privado.
# $1 = archivo, $2 = 1 para sacar solo la sección, 0 para sacar todo lo demás
seccion_graphify() {
  awk -v m="$PRIVATE_MARK" -v solo="$2" '
    /^```/ { f = !f }
    !f && (/^# / || $0 == m) { g = ($0 == "# graphify") }
    solo == (g ? 1 : 0)' "$1"
}

# Plugins activos en el kit y la capa privada, menos los que apagaste en esta máquina
plugins_activos() {
  local live="$CLAUDE_DIR/settings.json"
  [[ -f "$live" ]] || live=/dev/null
  merged_settings | jq -r --argjson live "$(jq -c '.enabledPlugins // {}' "$live" | grep . || echo '{}')" \
    '.enabledPlugins // {} | to_entries[] | .key as $k | select((if $live | has($k) then $live[$k] else .value end) == true) | .key'
}

# El kit exige Node >=24.24 <25: ni uno más viejo ni uno más nuevo.
aviso_node() {
  local v como
  if ! command -v node >/dev/null; then warn "node NO instalado — corre: ./install.sh deps"; return 0; fi
  v="$(node --version)"
  if [[ "$v" =~ ^v24\.([0-9]+)\. ]] && (( BASH_REMATCH[1] >= 24 )); then ok "node: $v"; return 0; fi
  if [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then como="nvm install 24 && nvm alias default 24"
  elif command -v fnm >/dev/null; then como="fnm install 24 && fnm default 24"
  elif command -v volta >/dev/null || [[ -d "$HOME/.volta/bin" ]]; then como="volta install node@24"
  elif [[ "$OS" == Darwin ]]; then como="brew install node@24 && brew link --overwrite --force node@24"
  elif [[ "$OS" == MINGW* || "$OS" == MSYS* ]]; then como="winget install --id OpenJS.NodeJS.24 -e"
  else como="instala nvm (https://github.com/nvm-sh/nvm) y corre: nvm install 24"
  fi
  warn "node $v — las herramientas del kit exigen Node 24 (>=24.24 <25); con otro, pnpm install falla"
  echo "      para tener el 24: $como"
}

# El instalador añade un salto antes y otro después del marcador.
review_claude() {
  local live="$CLAUDE_DIR/CLAUDE.md" private="$PRIVATE_DIR/CLAUDE.md" line tmp public
  [[ -f "$live" && ! -L "$live" && -f "$SCRIPT_DIR/CLAUDE.md" ]] || return 0
  line=$(awk -v m="$PRIVATE_MARK" '$0==m {print NR; exit}' "$live")
  public=$live
  if [[ -n "$line" ]]; then
    if [[ "$1" == backup && -d "$PRIVATE_DIR" && ! -L "$private" ]]; then
      tmp=$(mktemp "$PRIVATE_DIR/.claude.XXXXXX")
      awk -v n="$line" 'NR>n && !(NR==n+1 && $0=="")' "$live" > "$tmp"
      mv "$tmp" "$private"
    fi
    public=$(mktemp)
    awk -v n="$line" 'NR<n && !(NR==n-1 && $0=="")' "$live" > "$public"
  elif [[ -s "$private" ]]; then
    warn "CLAUDE.md sin marcador privado. Se omite el diff por seguridad."
    return 0
  fi
  tmp=$(mktemp)
  # Se conserva al actualizar: no cuenta como diferencia. El $(...) quita su línea en blanco previa.
  printf '%s\n' "$(seccion_graphify "$public" 0)" > "$tmp"
  if [[ "$public" != "$live" ]]; then rm -f "$public"; fi
  public=$tmp
  if ! cmp -s "$SCRIPT_DIR/CLAUDE.md" "$public"; then
    if [[ "$1" == update ]]; then warn "Se reemplazará CLAUDE.md. Copia: $BACKUP_DIR/CLAUDE.md"; fi
    diff -u "$SCRIPT_DIR/CLAUDE.md" "$public" || [[ $? == 1 ]] || return 1
  fi
  if [[ "$public" != "$live" ]]; then rm -f "$public"; fi
}

warn_skill_files() {
  local s f rel
  for s in "$SCRIPT_DIR/skills/"*/; do
    s=${s%/}; s="$CLAUDE_DIR/skills/${s##*/}"
    [[ -d "$s" && ! -L "$s" && ! -e "$PRIVATE_DIR/skills/${s##*/}" ]] || continue
    while IFS= read -r -d '' f; do
      rel=${f#"$CLAUDE_DIR/"}
      [[ ! -e "$SCRIPT_DIR/$rel" ]] || continue
      if [[ -e "$SCRIPT_DIR/.git" ]] && git -C "$SCRIPT_DIR" check-ignore -q --no-index -- "$rel"; then continue; fi
      if [[ "$1" == update ]]; then
        warn "Se reemplazará $rel. Copia: $BACKUP_DIR/$rel"
      else
        warn "Archivo local sin guardar: $rel. Update lo reemplazará tras crear una copia."
      fi
    done < <(find "$s" \( -name node_modules -o -name __pycache__ -o -name .git \) -prune -o -type f -print0)
  done
}

do_backup() {
  local d f rel base dst list old intactas=" "
  [[ -d "$CLAUDE_DIR" ]] || { warn "No existe ~/.claude"; return 0; }
  # Una skill retirada que nadie tocó no es tuya: no va a la capa privada
  while read -r old; do
    if skill_intacta "$CLAUDE_DIR/skills/$old" "$old"; then intactas+="$old "; fi
  done < <(skills_retiradas)
  list=$(mktemp)
  for d in agents commands skills; do
    [[ -d "$CLAUDE_DIR/$d" && ! -L "$CLAUDE_DIR/$d" ]] || continue
    find "$CLAUDE_DIR/$d" \( -name node_modules -o -name __pycache__ -o -name .git \) -prune -o \( -type f -o -type l \) -print0 > "$list"
    while IFS= read -r -d '' f; do
      rel=${f#"$CLAUDE_DIR/"}
      case "$rel" in agents/*/*|commands/*/*) continue ;; agents/*.md|commands/*.md|skills/*/*) ;; *) continue ;; esac
      base=${rel#*/}; base="$d/${base%%/*}"
      dst="$PRIVATE_DIR/$rel"
      if [[ "$d" == skills && "$intactas" == *" ${base#*/} "* && ! -e "$PRIVATE_DIR/$base" ]]; then continue; fi
      if [[ -L "$f" ]] || has_link "$dst" "$PRIVATE_DIR"; then
        warn "Enlace omitido: $rel"; continue
      fi
      if [[ -e "$SCRIPT_DIR/$base" && ! -e "$PRIVATE_DIR/$base" ]]; then continue; fi
      if [[ -e "$SCRIPT_DIR/.git" ]] && git -C "$SCRIPT_DIR" check-ignore -q --no-index -- "$rel"; then continue; fi
      if [[ ! -d "$PRIVATE_DIR" ]]; then warn "Sin capa privada, omitido: $rel"; continue; fi
      mkdir -p "$(dirname "$dst")"
      cp "$f" "$dst"
    done < "$list"
  done
  rm -f "$list"
  review_claude backup
  warn_skill_files backup
  # Mostrar únicamente diferencias en rutas instaladas desde el kit.
  for d in agents commands skills hooks output-styles WORKFLOW.md; do
    [[ -e "$SCRIPT_DIR/$d" ]] || continue
    while IFS= read -r -d '' f; do
      rel=${f#"$SCRIPT_DIR/"}
      base=${rel#*/}; base="$d/${base%%/*}"
      dst="$CLAUDE_DIR/$rel"
      has_link "$dst" "$CLAUDE_DIR" && continue
      [[ -f "$dst" ]] || continue
      [[ ! -e "$PRIVATE_DIR/$rel" && ! -e "$PRIVATE_DIR/$base" && ! -L "$PRIVATE_DIR/$base" ]] || continue
      if [[ -f "$CLAUDE_DIR/.lordkit-files/$rel" ]] && ! cmp -s "$f" "$CLAUDE_DIR/.lordkit-files/$rel"; then
        warn "Origen local o anterior, omitido: $rel"; continue
      fi
      diff -u "$f" "$dst" || [[ $? == 1 ]] || return 1
    done < <(find "$SCRIPT_DIR/$d" \( -name node_modules -o -name __pycache__ \) -prune -o -type f -print0)
  done
  ok "Bundle intacto. Revisa el diff local, aplica solo los cambios públicos en una rama nueva y abre un PR."
}

# ─── clean: mueve ~/.claude a backup (reversible), borra binarios ────────────
do_clean() {
  step "Limpieza segura de Claude Code"
  # Máquina limpia: no hay nada que mover ni borrar, así que no hace falta preguntar
  # (y `all` funciona sin terminal, por ejemplo con curl | bash en CI).
  if [[ ! -e "$CLAUDE_DIR" && ! -e "$CLAUDE_BIN" && ! -e "$CLAUDE_SHARE" ]]; then
    ok "Nada que limpiar (sin ~/.claude ni binario previo)"
    return 0
  fi
  echo -e "  ~/.claude se MOVERÁ a: ${YELLOW}$BACKUP_DIR/claude-dir${NC} (nada se destruye)"
  echo -e "  Se eliminarán binarios: ${RED}$CLAUDE_BIN${NC}, ${RED}$CLAUDE_SHARE${NC}"
  echo ""

  if [[ "${CLAUDE_YES:-0}" == "1" ]]; then
    REPLY="s"; echo "  → auto-confirmado (CLAUDE_YES=1)"
  else
    REPLY=""; read -r -p "  ¿Confirmar? [s/N] " REPLY < /dev/tty || true; echo ""
  fi
  [[ "$REPLY" =~ ^[SsYy] ]] || { err "Cancelado"; exit 1; }

  if [[ -d "$CLAUDE_DIR" ]]; then
    mkdir -p "$BACKUP_DIR"
    mv "$CLAUDE_DIR" "$BACKUP_DIR/claude-dir" && ok "~/.claude movido a $BACKUP_DIR/claude-dir"
    echo "$BACKUP_DIR/claude-dir" > "$BACKUP_ROOT/.last-claude-dir"
  else
    warn "~/.claude no existía"
  fi
  rm -f "$CLAUDE_BIN" 2>/dev/null && ok "binario eliminado" || warn "binario no existía"
  rm -rf "$CLAUDE_SHARE" 2>/dev/null && ok "~/.local/share/claude eliminado" || true
}

# ─── install: instalador oficial ─────────────────────────────────────────────
do_install() {
  step "Instalación de Claude Code (instalador oficial)"
  if (( IS_WIN )); then
    powershell.exe -NoProfile -NonInteractive -Command ' $ErrorActionPreference = "Stop"; irm https://claude.ai/install.ps1 | iex ' || return 1
  else
    curl -fsSL https://claude.ai/install.sh | bash || return 1
  fi
  export PATH="$HOME/.local/bin:$PATH"; hash -r 2>/dev/null || true
  if [[ -x "$HOME/.local/bin/claude" ]]; then
    ok "Claude Code instalado: $("$HOME/.local/bin/claude" --version 2>/dev/null || echo ok)"
  else
    err "Instalación no verificable"; exit 1
  fi
}

# ─── deps en Windows (Git Bash): winget, sin sudo ───────────────────────────
# winget instala en el PATH de Windows; Git Bash lo ve en una terminal NUEVA.
WIN_NEEDS_RESTART=0
win_install() { # $1 = comando a comprobar, $2 = id de winget
  command -v "$1" >/dev/null && return 0
  warn "Instalando $1 vía winget ($2)"
  winget install --id "$2" -e --silent --accept-package-agreements --accept-source-agreements \
    || { warn "winget no pudo instalar $2 — instálalo a mano y reabre la terminal"; return 1; }
  WIN_NEEDS_RESTART=1
}

do_deps_windows() {
  command -v git >/dev/null && ok "git presente" || { err "Falta Git for Windows: https://git-scm.com/download/win"; return 1; }
  if ! command -v winget >/dev/null; then
    err "Falta winget (App Installer de Microsoft Store). Instala a mano jq, gh, Node 24 LTS y uv, y reabre la terminal."
    return 1
  fi

  win_install jq jqlang.jq  || true
  win_install gh GitHub.cli || true
  local nv=0
  command -v node >/dev/null && nv=$(node --version | sed 's/v//' | cut -d. -f1)
  if (( nv < 24 )); then
    warn "Instalando Node 24 LTS (OpenJS.NodeJS.24)"
    if winget install --id OpenJS.NodeJS.24 -e --silent --accept-package-agreements --accept-source-agreements; then
      WIN_NEEDS_RESTART=1
    else
      warn "Instala Node 24 LTS a mano: https://nodejs.org"
    fi
  fi
  if ! command -v uv >/dev/null; then
    warn "Instalando uv (instalador oficial de Astral)"
    if powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex"; then
      WIN_NEEDS_RESTART=1
    else
      warn "uv no se instaló: https://docs.astral.sh/uv/getting-started/installation/"
    fi
  fi

  # pnpm vía corepack (viene con Node); en Windows no hace falta sudo
  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  if command -v node >/dev/null && ! command -v pnpm >/dev/null; then
    # Sin admin: `corepack enable` a secas escribe en C:\Program Files\nodejs y da EPERM.
    mkdir -p "$HOME/.local/bin"
    corepack enable --install-directory "$HOME/.local/bin" pnpm 2>/dev/null || npm install -g pnpm >/dev/null 2>&1 || true
    export PATH="$HOME/.local/bin:$PATH"
  fi
  if command -v pnpm >/dev/null; then ok "pnpm: $(pnpm --version 2>/dev/null)"
  else warn "pnpm pendiente: tras reabrir la terminal corre 'corepack enable pnpm'"; fi

  command -v docker >/dev/null && ok "docker presente" \
    || warn "docker NO instalado (PostgreSQL/Redis/MinIO locales): https://docs.docker.com/desktop/setup/install/windows-install/"
  if command -v gh >/dev/null && ! gh auth status &>/dev/null; then warn "gh sin autenticar — ejecuta después: gh auth login"; fi

  if (( WIN_NEEDS_RESTART )); then
    warn "Se instalaron programas nuevos: cierra y abre Git Bash y vuelve a correr: ./install.sh deps"
  fi
  return 0
}

# ─── deps: bootstrap de máquina recién formateada ────────────────────────────
do_deps() {
  step "Bootstrap de dependencias del sistema"

  if (( IS_WIN )); then do_deps_windows; return $?; fi

  # macOS: Homebrew (sin sudo). Linux: apt (con sudo). Otros: a mano.
  if [[ "$OS" == Darwin ]] && ! command -v brew >/dev/null; then
    err "Falta Homebrew. Instálalo desde https://brew.sh y vuelve a correr: ./install.sh deps"
    return 1
  fi

  local pkgs=()
  command -v git  >/dev/null || pkgs+=(git)
  command -v gh   >/dev/null || pkgs+=(gh)
  command -v jq   >/dev/null || pkgs+=(jq)
  command -v curl >/dev/null || pkgs+=(curl)
  if (( ${#pkgs[@]} )); then
    if [[ "$OS" == Darwin ]]; then
      warn "Instalando vía brew: ${pkgs[*]}"
      brew install "${pkgs[@]}"
    elif command -v apt-get >/dev/null; then
      warn "Instalando vía apt (requiere sudo): ${pkgs[*]}"
      sudo apt-get update -qq && sudo apt-get install -y "${pkgs[@]}"
    else
      warn "Sin apt ni brew — instala manualmente: ${pkgs[*]}"
    fi
  else
    ok "git, gh, jq, curl presentes"
  fi

  # Si ya hay un gestor de versiones de Node (nvm, fnm, volta), se carga antes de mirar:
  # un script no interactivo no lee .zshrc, y sin esto se instalaría un segundo Node de sistema.
  if ! command -v node >/dev/null; then
    if [[ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]]; then
      # shellcheck disable=SC1091
      . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1 || true
      nvm use default >/dev/null 2>&1 || true
    elif command -v fnm >/dev/null; then
      eval "$(fnm env 2>/dev/null)" || true
    elif [[ -d "$HOME/.volta/bin" ]]; then
      export PATH="$HOME/.volta/bin:$PATH"
    fi
    hash -r 2>/dev/null || true
  fi

  # Node 24 LTS: brew en macOS, NodeSource oficial en Linux con apt
  local nv=0
  command -v node >/dev/null && nv=$(node --version | sed 's/v//' | cut -d. -f1)
  if (( nv < 24 )); then
    if [[ "$OS" == Darwin ]]; then
      warn "Instalando Node 24 LTS (brew node@24)"
      brew install node@24 && brew link --overwrite --force node@24
    elif command -v apt-get >/dev/null; then
      warn "Instalando Node 24 LTS (NodeSource, requiere sudo)"
      curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs
    else
      warn "Instala Node 24 LTS a mano (https://nodejs.org) y vuelve a correr: ./install.sh deps"
    fi
    hash -r 2>/dev/null || true
  fi
  aviso_node

  # pnpm vía corepack (viene con Node). Si Node es de sistema (/usr), el symlink necesita sudo.
  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
  if ! command -v pnpm >/dev/null; then
    corepack enable pnpm 2>/dev/null || true
    command -v pnpm >/dev/null || sudo env COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack enable pnpm 2>/dev/null || true
    command -v pnpm >/dev/null || sudo npm install -g pnpm >/dev/null 2>&1 || npm install -g pnpm >/dev/null 2>&1 || true
  fi
  if command -v pnpm >/dev/null; then
    ok "pnpm: $(pnpm --version 2>/dev/null)"
  else
    err "pnpm NO se pudo instalar — instálalo a mano: sudo corepack enable pnpm"
  fi

  # uv (necesario para graphify)
  if ! command -v uv >/dev/null; then
    warn "Instalando uv (instalador oficial de Astral)"
    curl -LsSf https://astral.sh/uv/install.sh | sh
    export PATH="$HOME/.local/bin:$PATH"
  fi
  ok "uv: $(uv --version 2>/dev/null || echo 'reabre la terminal')"

  command -v docker >/dev/null && ok "docker presente" \
    || warn "docker NO instalado (necesario para PostgreSQL/Redis/MinIO locales): https://docs.docker.com/engine/install/"

  if command -v gh >/dev/null && ! gh auth status &>/dev/null; then
    warn "gh sin autenticar — ejecuta después: gh auth login"
  fi
}

# ─── apply_config: aplica el bundle a ~/.claude (núcleo de restore/update) ───
# ¿El archivo es idéntico a una versión que el kit publicó antes de llevar registro?
publicado() { # $1 = archivo, $2 = ruta en el kit (agents/x.md)
  [[ ! -e "$CLAUDE_DIR/.lordkit-files/$2" && ! -L "$CLAUDE_DIR/.lordkit-files/$2" ]] || return 1
  local h
  h=$({ sha256sum < "$1" 2>/dev/null || shasum -a 256 < "$1"; } | cut -d' ' -f1)
  [[ -n "$h" ]] && grep -qxF "$h  $2" "$SCRIPT_DIR/compat/publicados.sha256"
}

# Skills que el kit retiró: solo se quitan si siguen tal como se publicaron.
skills_retiradas() {
  [[ -f "$SCRIPT_DIR/compat/skills-retiradas.sha256" ]] || return 0
  awk '{print $2}' "$SCRIPT_DIR/compat/skills-retiradas.sha256" | sort -u
}

# Huella del árbol publicado completo (también la variante con rutas de ~/.agents).
# Una baja, un archivo nuevo, un enlace o un fallo de lectura impiden la retirada.
skill_intacta() (
  set -o pipefail
  [[ -d "$1" && ! -L "$1" && -f "$1/SKILL.md" ]] || return 1
  cd "$1" || return 1
  local h f
  h=$(find . ! -type d -print | LC_ALL=C sort |
    while IFS= read -r f; do
      [[ -f "$f" && ! -L "$f" ]] || exit 1
      sha256sum "$f" 2>/dev/null || shasum -a 256 "$f" || exit 1
    done | { sha256sum 2>/dev/null || shasum -a 256; } | cut -d' ' -f1) || return 1
  grep -qxF "$h  $2" "$SCRIPT_DIR/compat/skills-retiradas.sha256"
)

apply_config() {
  mkdir -p "$CLAUDE_DIR/agents" "$CLAUDE_DIR/commands" "$CLAUDE_DIR/output-styles" "$CLAUDE_DIR/skills" "$CLAUDE_DIR/hooks"

  local graphify=""
  if [[ -f "$CLAUDE_DIR/CLAUDE.md" ]]; then graphify="$(seccion_graphify "$CLAUDE_DIR/CLAUDE.md" 1)"; fi
  for f in CLAUDE.md WORKFLOW.md; do
    cp "$SCRIPT_DIR/$f" "$CLAUDE_DIR/$f" && ok "$f instalado"
  done

  local d target
  for d in agents commands; do
    for f in "$SCRIPT_DIR/$d/"*.md; do
      target="$CLAUDE_DIR/$d/${f##*/}"
      [[ -f "$f" && ! -L "$target" ]] || continue
      if [[ -f "$target" ]] && ! cmp -s "$target" "$f" && ! cmp -s "$target" "$CLAUDE_DIR/.lordkit-files/$d/${f##*/}" \
         && ! cmp -s "$target" "$PRIVATE_DIR/$d/${f##*/}" && ! publicado "$target" "$d/${f##*/}"; then
        warn "Conservo $target: lo editaste. La versión del kit está en $f"; continue
      fi
      mkdir -p "$CLAUDE_DIR/.lordkit-files/$d"
      cp "$f" "$target"
      cp "$f" "$CLAUDE_DIR/.lordkit-files/$d/"
    done
  done

  # /new-project copia la plantilla y corre su prueba desde aquí, sea cual sea la carpeta actual
  rm -f "$CLAUDE_DIR/.lordkit-dir" && (set -C; printf '%s\n' "$SCRIPT_DIR" > "$CLAUDE_DIR/.lordkit-dir")

  # Modos de trabajo (completo | intermedio | ahorro): `claude --modo X` o `/output-style X`
  if ls "$SCRIPT_DIR/output-styles/"*.md &>/dev/null; then
    cp "$SCRIPT_DIR/output-styles/"*.md "$CLAUDE_DIR/output-styles/" \
      && ok "modos: $(ls "$SCRIPT_DIR/output-styles/" | sed 's/\.md$//' | tr '\n' ' ')"
  fi

  if [[ -d "$SCRIPT_DIR/hooks" ]]; then
    for f in "$SCRIPT_DIR/hooks/"*; do
      if [[ -L "$CLAUDE_DIR/hooks/${f##*/}" ]]; then
        warn "Hook enlazado, no se sobrescribe: ${f##*/}"; continue
      fi
      cp "$f" "$CLAUDE_DIR/hooks/"
      chmod 700 "$CLAUDE_DIR/hooks/${f##*/}"
    done
    ok "hooks copiados salvo enlaces"
  fi

  # Migración (antes de copiar, para no instalar dependencias de algo que se va a borrar):
  # copias viejas que ahora vienen de plugins oficiales (Expo/EAS, Auth0, skill-creator) o que
  # se unificaron en `fullstack`. Lista cerrada: nunca toca una skill tuya con nombre parecido.
  local old
  for old in auth0 skill-creator fullstack-standard fullstack-v2 fullstack-v3 \
             eas-app-stores eas-hosting eas-observe eas-simulator eas-update eas-update-insights eas-workflows \
             expo-animation expo-app-clip expo-brownfield expo-data-fetching expo-design-system expo-dev-client \
             expo-dom expo-examples expo-module expo-native-ui expo-overview expo-project-structure expo-router \
             expo-skill-feedback expo-tailwind-setup expo-ui expo-upgrade expo-web-to-native; do
    [[ -d "$CLAUDE_DIR/skills/$old" && ! -d "$SCRIPT_DIR/skills/$old" ]] || continue
    rm -rf "${CLAUDE_DIR:?}/skills/$old" && warn "copia vieja borrada: $old (ahora viene de un plugin o de fullstack)"
  done

  while read -r old; do
    [[ -d "$CLAUDE_DIR/skills/$old" && ! -d "$SCRIPT_DIR/skills/$old" && ! -d "$PRIVATE_DIR/skills/$old" ]] || continue
    if skill_intacta "$CLAUDE_DIR/skills/$old" "$old"; then
      rm -rf "${CLAUDE_DIR:?}/skills/$old" && warn "skill retirada del kit: $old"
    else
      warn "Conservo ~/.claude/skills/$old: el kit la retiró, pero tiene cambios tuyos"
    fi
  done < <(skills_retiradas)

  # Skills → ~/.claude/skills/ (nativo). Cada skill del bundle reemplaza a su versión vieja.
  local s name n_kit=0
  for s in "$SCRIPT_DIR/skills/"*/; do
    name="$(basename "$s")"
    [[ ! -L "$CLAUDE_DIR/skills/$name" ]] || continue
    rm -rf "$CLAUDE_DIR/skills/$name"
    cp -r "$s" "$CLAUDE_DIR/skills/$name"
    n_kit=$((n_kit+1))
  done
  ok "skills del kit instaladas en ~/.claude/skills/ ($n_kit)"

  install_skill_deps "$CLAUDE_DIR/skills/"*/scripts/package.json

  # Migración: elimina el viejo plugin job-skills (las skills ya son nativas)
  if [[ -d "$CLAUDE_DIR/plugins/cache/local/job-skills" ]]; then
    rm -rf "$CLAUDE_DIR/plugins/cache/local/job-skills"
    rm -f "$CLAUDE_DIR/plugins/installed_plugins.json"
    warn "Plugin obsoleto job-skills eliminado (migrado a ~/.claude/skills/)"
  fi

  # Migración: el espejo local de docs (docs/ai-context) se reemplazó por el MCP Context7
  if [[ -L "$CLAUDE_DIR/docs" ]]; then
    rm -f "$CLAUDE_DIR/docs" && warn "Enlace viejo ~/.claude/docs eliminado (ahora se usa Context7)"
  fi

  # Launcher claude-kimi (Claude Code sobre modelos Kimi). La API key NO viaja en
  # el bundle: vive en ~/.claude/kimi.key (chmod 600, gitignored) o en $KIMI_API_KEY.
  if [[ -f "$SCRIPT_DIR/bin/claude-kimi" ]]; then
    mkdir -p "$HOME/.local/bin"
    install -m 755 "$SCRIPT_DIR/bin/claude-kimi" "$HOME/.local/bin/claude-kimi"
    if [[ -f "$CLAUDE_DIR/kimi.key" ]]; then
      chmod 600 "$CLAUDE_DIR/kimi.key"
      ok "claude-kimi instalado (key en ~/.claude/kimi.key)"
    else
      ok "claude-kimi instalado"
      warn "Falta la key: printf '%s' 'sk-kimi-...' > ~/.claude/kimi.key && chmod 600 ~/.claude/kimi.key"
    fi
  fi

  # shell-init: define la función `claude` para que `claude --kimi` use el otro backend
  if [[ -f "$SCRIPT_DIR/bin/shell-init.sh" ]]; then
    cp "$SCRIPT_DIR/bin/shell-init.sh" "$CLAUDE_DIR/shell-init.sh"
    local rc
    # Un Mac nuevo no trae ~/.zshrc: sin él, `claude --kimi` y el PATH no quedarían listos.
    case "$(basename "${SHELL:-}")" in
      zsh)  [[ -f "$HOME/.zshrc" ]]  || { touch "$HOME/.zshrc"  && ok "creado ~/.zshrc"; } ;;
      bash) [[ -f "$HOME/.bashrc" ]] || { touch "$HOME/.bashrc" && ok "creado ~/.bashrc"; } ;;
    esac
    for rc in "$HOME/.zshrc" "$HOME/.bashrc"; do
      [[ -f "$rc" ]] || continue
      grep -q 'claude/shell-init.sh' "$rc" && continue
      cat >> "$rc" <<'RC'

# Claude Code: `claude` = Anthropic, `claude --kimi` = backend Kimi.
# NO exportes ANTHROPIC_BASE_URL ni ANTHROPIC_API_KEY globalmente: rompe el login oficial.
[ -f "$HOME/.claude/shell-init.sh" ] && . "$HOME/.claude/shell-init.sh"
RC
      ok "shell-init enlazado en $(basename "$rc")"
    done
    ok "shell-init instalado (claude --kimi)"
  fi

  apply_private
  # Si la capa privada ya la trae (backup la guarda ahí), no se repite
  if [[ -n "$graphify" ]] && ! grep -qx '# graphify' "$CLAUDE_DIR/CLAUDE.md"; then
    printf '\n%s\n' "$graphify" >> "$CLAUDE_DIR/CLAUDE.md"
    ok "sección de graphify conservada en CLAUDE.md"
  fi
  write_settings
}

# Skills con motor propio (scripts/package.json, p. ej. mapa-bloque): dependencias fijadas por lockfile
install_skill_deps() { # $@ = rutas a scripts/package.json
  local pj sk
  for pj in "$@"; do
    [[ -f "$pj" ]] || continue
    sk="$(basename "$(dirname "$(dirname "$pj")")")"
    if ! command -v pnpm &>/dev/null; then
      warn "sin pnpm: la skill $sk necesita 'pnpm install' en $(dirname "$pj")"
    elif (cd "$(dirname "$pj")" && pnpm install --frozen-lockfile --prod --ignore-scripts --silent); then
      ok "dependencias de la skill $sk instaladas"
    else
      warn "no pude instalar las dependencias de la skill $sk (corre 'pnpm install' en $(dirname "$pj"))"
    fi
  done
}

# Registro de lo que realmente añadimos. Quitar solo esas entradas antes
# de actualizar también retira permisos obsoletos sin perder ajustes locales.
write_settings() {
  local live="$CLAUDE_DIR/settings.json" state="$CLAUDE_DIR/.lordkit-settings.json" tmp
  command -v jq >/dev/null || { err "jq obligatorio para conservar la configuración"; return 1; }
  tmp=$(mktemp -d "$CLAUDE_DIR/.settings.XXXXXX")
  if [[ -f "$live" ]]; then cp "$live" "$tmp/live"; else echo '{}' > "$tmp/live"; fi
  if [[ -f "$state" ]]; then cp "$state" "$tmp/old"; else echo '{}' > "$tmp/old"; fi
  if [[ "${1:-}" == remove ]]; then echo '{}' > "$tmp/new"; else merged_settings > "$tmp/new"; fi
  if [[ -f "$PRIVATE_DIR/settings.json" ]]; then cp "$PRIVATE_DIR/settings.json" "$tmp/private"; else echo '{}' > "$tmp/private"; fi
  jq -es -f "$SCRIPT_DIR/scripts/settings.jq" "$tmp/live" "$tmp/old" "$tmp/new" "$tmp/private" > "$tmp/result" || {
    rm -rf "$tmp"; err "Configuración inválida, se conserva el archivo original"; return 1;
  }
  jq .live "$tmp/result" > "$tmp/settings"
  jq .owned "$tmp/result" > "$tmp/state"
  mv "$tmp/result" "$CLAUDE_DIR/.lordkit-pending"
  mv "$tmp/settings" "$live"
  mv "$tmp/state" "$state"
  rm -f "$CLAUDE_DIR/.lordkit-pending"
  rm -rf "$tmp"
  if [[ "${1:-}" == remove ]]; then rm -f "$state"; fi
  ok "settings.json actualizado"
  # `if` con remove: al desinstalar no hay plugins del kit que comentar
  if [[ "${1:-}" != remove ]]; then
    local distintos
    distintos="$(merged_settings | jq -r --slurpfile l "$live" '.enabledPlugins // {} | to_entries[]
      | $l[0].enabledPlugins[.key] as $v | select($v != null and $v != .value)
      | "\(.key | split("@")[0]) (\(if $v then "encendido" else "apagado" end))"' | paste -sd, - | sed 's/,/, /g')"
    if [[ -n "$distintos" ]]; then ok "plugins que siguen como los tenías, distinto del kit: $distintos"; fi
  fi
}

# ─── settings mezclados: público + privado (objetos se funden, arrays se suman) ─
merged_settings() {
  if [[ -f "$PRIVATE_DIR/settings.json" ]]; then
    jq -s 'def m($a; $b): reduce ($b | keys_unsorted[]) as $k ($a;
             if (.[$k] | type) == "object" and ($b[$k] | type) == "object" then .[$k] = m(.[$k]; $b[$k])
             elif (.[$k] | type) == "array" and ($b[$k] | type) == "array" then .[$k] = (.[$k] + ($b[$k] - .[$k]))
           else .[$k] = $b[$k] end);
           m(.[0]; .[1])' "$SCRIPT_DIR/settings.json" "$PRIVATE_DIR/settings.json"
  else
    cat "$SCRIPT_DIR/settings.json"
  fi
}

# ─── apply_private: capa privada ENCIMA del bundle público ───────────────────
apply_private() {
  if [[ ! -d "$PRIVATE_DIR" ]]; then
    warn "Sin capa privada en $PRIVATE_DIR (opcional). Para tus reglas y skills propias: ./install.sh private-init"
    return 0
  fi
  step "Aplicando capa privada: $PRIVATE_DIR"
  if [[ -s "$PRIVATE_DIR/CLAUDE.md" ]]; then
    printf '\n%s\n\n' "$PRIVATE_MARK" >> "$CLAUDE_DIR/CLAUDE.md"
    cat "$PRIVATE_DIR/CLAUDE.md" >> "$CLAUDE_DIR/CLAUDE.md"
    ok "CLAUDE.md privado agregado"
  fi
  [[ -f "$PRIVATE_DIR/settings.json" ]] && ok "settings.json privado: se mezcla al escribir settings.json"
  local d f s
  for d in agents commands; do
    for f in "$PRIVATE_DIR/$d/"*.md; do
      [[ -f "$f" && ! -L "$f" && ! -L "$CLAUDE_DIR/$d/${f##*/}" ]] || continue
      cp "$f" "$CLAUDE_DIR/$d/"
      mkdir -p "$CLAUDE_DIR/.lordkit-files/$d"
      cp "$f" "$CLAUDE_DIR/.lordkit-files/$d/"
    done
  done
  for s in "$PRIVATE_DIR/skills/"*/; do
    [[ -d "$s" ]] || continue
    rm -rf "$CLAUDE_DIR/skills/$(basename "$s")"
    cp -r "${s%/}" "$CLAUDE_DIR/skills/"
  done
  ok "agents, commands y skills privados copiados"
}

# ─── agentes: Codex, Antigravity, Copilot CLI y OpenCode ─────────────────────
# Cada uno recibe lo mismo que Claude donde su herramienta lo permite: reglas (generadas
# desde CLAUDE.md), skills del kit, Context7 y el guard. Solo se aplica a los instalados.
# Sus archivos ya traen config de otros (Orca): se FUSIONA sin borrar ni reordenar, con
# backup previo, y correrlo dos veces no duplica nada. Nunca toca credenciales
# (auth.json, oauth_creds.json, google_accounts.json…): no las lee ni las copia.
CODEX_DIR="${CODEX_HOME:-$HOME/.codex}"
GEMINI_DIR="$HOME/.gemini"
COPILOT_DIR="${COPILOT_HOME:-$HOME/.copilot}"
OPENCODE_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
AGENTS_SKILLS="$HOME/.agents/skills"
KIT_STATE="$HOME/.local/share/ai-lordkit"
KIT_BEGIN="<!-- ai-lordkit:inicio — generado desde el CLAUDE.md del kit; edítalo allí y corre ./install.sh agentes -->"
KIT_END="<!-- ai-lordkit:fin -->"
FOREIGN_SKILLS=" orca-cli orca-computer-use orchestration "   # de Orca: nunca se tocan
ALL_AGENTS=(codex antigravity copilot opencode)

has_agent() {
  case "$1" in
    codex)       command -v codex &>/dev/null || [[ -d "$CODEX_DIR" ]] ;;
    antigravity) command -v agy &>/dev/null || [[ -d "$GEMINI_DIR/antigravity-cli" ]] ;;
    # Solo la carpeta: VS Code instala un `copilot` que es un atajo, no el CLI
    copilot)     [[ -d "$COPILOT_DIR" ]] ;;
    opencode)    command -v opencode &>/dev/null || [[ -d "$OPENCODE_DIR" ]] ;;
    *) return 1 ;;
  esac
}

backup_agent_file() { # $1 agente, $2 archivo
  [[ -f "$2" ]] || return 0
  mkdir -p "$BACKUP_DIR/$1" && cp -p "$2" "$BACKUP_DIR/$1/"
}

# Reglas: CLAUDE.md sin lo que solo existe en Claude Code (equipo de subagents, modos,
# claude --kimi, memoria automática) + la capa privada. Sale por stdout.
render_rules() { # $1 = nombre del agente
  ROLES="$(cat "$SCRIPT_DIR/compat/roles.md")" awk -v name="$1" -v wf="~/.local/share/ai-lordkit/WORKFLOW.md" '
    NR == 1 && /^# / { print "# Instrucciones globales para " name " (ai-lordkit)"; next }
    /^- \*\*Modos\*\*/ { next }
    /memoria automática de Claude Code/ || /skill `mem-search`/ { next }
    /^## 5\. / { print ENVIRON["ROLES"]; print ""; skip = 1; next }
    skip && /^## / { skip = 0 }
    skip { next }
    { gsub(/~\/\.claude\/WORKFLOW\.md/, wf); gsub(/~\/\.claude\/skills\//, "~/.agents/skills/")
      gsub(/`Co-Authored-By: Claude`/, "`Co-Authored-By:` con el nombre de este agente"); print }
  ' "$SCRIPT_DIR/CLAUDE.md"
  if [[ -s "$PRIVATE_DIR/CLAUDE.md" ]]; then printf '\n'; cat "$PRIVATE_DIR/CLAUDE.md"; fi
}

# Escribe el bloque del kit entre marcadores: lo que tengas fuera de ellos se queda.
put_block() { # $1 archivo destino, $2 archivo con el contenido. Devuelve 1 si no cambió.
  local f="$1" body="$2" tmp="$1.kit-tmp"
  mkdir -p "$(dirname "$f")"
  if [[ -f "$f" ]] && grep -qxF "$KIT_BEGIN" "$f"; then
    awk -v b="$KIT_BEGIN" -v e="$KIT_END" -v body="$body" '
      $0 == b { print; while ((getline l < body) > 0) print l; skip = 1; next }
      $0 == e { skip = 0 }
      !skip { print }' "$f" > "$tmp"
  else
    { if [[ -s "$f" ]]; then cat "$f"; printf '\n'; fi
      echo "$KIT_BEGIN"; cat "$body"; echo "$KIT_END"; } > "$tmp"
  fi
  if [[ -f "$f" ]] && cmp -s "$tmp" "$f"; then rm -f "$tmp"; return 1; fi
  cat "$tmp" > "$f" && rm -f "$tmp"   # `>` sobre el archivo conserva sus permisos
}

drop_block() { # $1 archivo: quita el bloque del kit (y el archivo si queda vacío)
  [[ -f "$1" ]] && grep -qxF "$KIT_BEGIN" "$1" || return 0
  awk -v b="$KIT_BEGIN" -v e="$KIT_END" '$0 == b { skip = 1 } !skip { print } $0 == e { skip = 0 }' "$1" > "$1.kit-tmp"
  if grep -q '[^[:space:]]' "$1.kit-tmp"; then cat "$1.kit-tmp" > "$1"; else rm -f "$1"; fi
  rm -f "$1.kit-tmp"
}

# Fusiona un JSON con un filtro jq. No toca un archivo que no sea JSON válido y solo
# escribe si el contenido cambia. Devuelve 1 si no cambió, 2 si no pudo.
json_merge() { # $1 archivo, $2 filtro, resto: argumentos de jq (--arg…)
  local f="$1" filter="$2" cur='{}' new; shift 2
  if [[ -s "$f" ]]; then
    jq -e 'type == "object"' "$f" >/dev/null 2>&1 || { warn "$f no es JSON válido: no lo toco"; return 2; }
    cur="$(cat "$f")"
  fi
  new="$(jq "$@" "$filter" <<<"$cur")" || return 2
  if [[ -s "$f" ]] && [[ "$(jq -S . "$f")" == "$(jq -S . <<<"$new")" ]]; then return 1; fi
  mkdir -p "$(dirname "$f")" && printf '%s\n' "$new" > "$f"
}

# Servidores MCP remotos del kit (+ capa privada) que no piden variables: "nombre<TAB>url".
# Los que llevan ${VAR} (tokens) se saltan: se configuran a mano en cada agente.
kit_http_servers() {
  local file
  for file in "$SCRIPT_DIR/mcp/servers.json" "$PRIVATE_DIR/mcp.json"; do
    [[ -f "$file" ]] || continue
    jq -r '.mcpServers // {} | to_entries[]
      | select(.value.url and (.value | tostring | test("\\$\\{") | not)) | [.key, .value.url] | @tsv' "$file"
  done
}

say_change() { # $1 = código de json_merge/put_block, $2 = qué
  case "$1" in 0) ok "$2" ;; 1) ok "$2 (ya estaba)" ;; *) warn "$2: no se pudo" ;; esac
}

# Lo que comparten todos: guard.sh, supply-guard.sh + adaptadores, WORKFLOW.md y skills en ~/.agents/skills
install_agents_shared() {
  mkdir -p "$KIT_STATE/hooks" "$AGENTS_SKILLS"
  install -m 755 "$SCRIPT_DIR/hooks/guard.sh" "$KIT_STATE/hooks/guard.sh"
  install -m 755 "$SCRIPT_DIR/hooks/supply-guard.sh" "$KIT_STATE/hooks/supply-guard.sh"
  install -m 755 "$SCRIPT_DIR/compat/guard-adapter.sh" "$KIT_STATE/hooks/guard-adapter.sh"
  install -m 755 "$SCRIPT_DIR/compat/supply-guard-adapter.sh" "$KIT_STATE/hooks/supply-guard-adapter.sh"
  install -m 644 "$SCRIPT_DIR/skills/brechas/scripts/privacidad.mjs" "$KIT_STATE/hooks/privacidad.mjs"
  cp "$SCRIPT_DIR/WORKFLOW.md" "$KIT_STATE/WORKFLOW.md"
  ok "guard, supply-guard y WORKFLOW.md en ~/.local/share/ai-lordkit/"

  # Skills: copias (no enlaces al kit, que puede moverse). La lista de lo que es del kit
  # vive en skills.txt: una skill con el mismo nombre que no está ahí es tuya o de Orca y no se toca.
  local manifest="$KIT_STATE/skills.txt" s name dest new=() n=0
  touch "$manifest"
  in_new() { local x; for x in ${new[@]+"${new[@]}"}; do [[ "$x" == "$1" ]] && return 0; done; return 1; }
  for s in "$SCRIPT_DIR/skills/"*/ "$PRIVATE_DIR/skills/"*/; do
    [[ -d "$s" ]] || continue
    name="$(basename "$s")"; dest="$AGENTS_SKILLS/$name"
    if [[ "$FOREIGN_SKILLS" == *" $name "* ]]; then warn "skill $name es de Orca: no la toco"; continue; fi
    if [[ -e "$dest" || -L "$dest" ]] && ! grep -qxF "$name" "$manifest" && ! in_new "$name"; then
      warn "~/.agents/skills/$name ya existe y no es del kit: no la toco"; continue
    fi
    rm -rf "$dest" && cp -r "${s%/}" "$dest"
    # Las rutas a ~/.claude/skills/ de las guías apuntan a la copia compartida
    find "$dest" -name node_modules -prune -o -type f -name '*.md' -exec sed -i.kit-bak 's#~/\.claude/skills/#~/.agents/skills/#g' {} +
    find "$dest" -name '*.kit-bak' -exec rm -f {} +
    in_new "$name" || { new+=("$name"); n=$((n+1)); }
  done
  sed 's#~/\.claude/skills/#~/.agents/skills/#g' "$SCRIPT_DIR/WORKFLOW.md" > "$KIT_STATE/WORKFLOW.md"
  # Skills que el kit ya no trae: se quitan (solo las que puso el kit)
  while read -r name; do
    [[ -n "$name" ]] && ! in_new "$name" || continue
    [[ "$name" != . && "$name" != .. && "$name" != */* ]] || continue
    if skills_retiradas | grep -qxF -- "$name" && [[ -d "$AGENTS_SKILLS/$name" ]] && ! skill_intacta "$AGENTS_SKILLS/$name" "$name"; then
      warn "Conservo ~/.agents/skills/$name: el kit la retiró, pero tiene cambios tuyos"; continue
    fi
    rm -rf "${AGENTS_SKILLS:?}/$name" && warn "skill $name ya no está en el kit: quitada de ~/.agents/skills"
  done < "$manifest"
  printf '%s\n' ${new[@]+"${new[@]}"} > "$manifest"
  ok "skills del kit en ~/.agents/skills ($n)"
  local deps=()
  for name in ${new[@]+"${new[@]}"}; do deps+=("$AGENTS_SKILLS/$name/scripts/package.json"); done
  install_skill_deps ${deps[@]+"${deps[@]}"}
}

shell_path() {
  case "$1" in
    *[!a-zA-Z0-9_./-]*) printf "'%s'" "${1//\'/\'\\\'\'}" ;;
    *) printf '%s' "$1" ;;
  esac
}

ps_quote() {
  local q="'"
  printf "'%s'" "${1//$q/$q$q}"
}

# Comando de hook para Windows. Las CLI lo lanzan con cmd /c o PowerShell y cada una escapa las
# comillas a su manera, así que se usan rutas cortas 8.3 (sin espacios) y ninguna comilla.
# Si el disco no genera nombres cortos, se entrecomilla según el shell ($1 = ps|cmd).
win_hook_cmd() { # $1 ps|cmd, $2 script, resto = argumentos
  local shell="$1" b r s out arg largo
  command -v cygpath >/dev/null 2>&1 || { shift; printf 'bash %s' "$*"; return; }
  # bin\bash.exe de Git (pone coreutils en PATH), no el de WSL. Se arma sobre la raíz en formato
  # Windows: pasar por /bin/bash.exe lo llevaría a usr\bin, que Git monta ahí.
  r="$(cygpath -w /)"; largo="${r%\\}\\bin\\bash.exe"
  r="$(cygpath -w -s /)"; b="${r%\\}\\bin\\bash.exe"
  [[ -f "$b" ]] || { largo="$(cygpath -w "$(command -v bash)")"; b="$(cygpath -w -s "$(command -v bash)")"; }
  s="$(cygpath -m -s "$(dirname "$2")")/$(basename "$2")"
  shift 2
  if [[ "$b$s" =~ ^[A-Za-z0-9_:./\\~-]+$ ]]; then
    out="$b $s"
  elif [[ "$shell" == ps ]]; then
    out="& $(ps_quote "$largo") $(ps_quote "$s")"
  else
    out="call \"$largo\" \"$s\""
  fi
  for arg in "$@"; do out+=" $arg"; done
  printf '%s' "$out"
}

apply_codex() {
  step "Codex ($CODEX_DIR)"
  local f rc=0 cmd="$KIT_STATE/hooks/guard.sh" scmd="$KIT_STATE/hooks/supply-guard.sh" wcmd="" wscmd="" name url
  if (( IS_WIN )); then
    wcmd=$(win_hook_cmd ps "$KIT_STATE/hooks/guard-adapter.sh" codex)
    wscmd=$(win_hook_cmd ps "$KIT_STATE/hooks/supply-guard-adapter.sh" codex)
  fi
  cmd=$(shell_path "$cmd")
  scmd=$(shell_path "$scmd")
  for f in AGENTS.md hooks.json config.toml; do backup_agent_file codex "$CODEX_DIR/$f"; done
  render_rules "Codex" > "$KIT_STATE/rules.md"
  put_block "$CODEX_DIR/AGENTS.md" "$KIT_STATE/rules.md" || rc=$?; say_change $rc "reglas en ~/.codex/AGENTS.md"
  ok "skills: Codex lee ~/.agents/skills"

  # MCP: tabla [mcp_servers.<nombre>] al final de config.toml, solo si no existe
  f="$CODEX_DIR/config.toml"
  while IFS=$'\t' read -r name url; do
    if [[ -f "$f" ]] && grep -qE "^\[mcp_servers\.\"?$name\"?\]" "$f"; then ok "MCP $name (ya estaba)"; continue; fi
    [[ -s "$f" && -n "$(tail -c1 "$f")" ]] && echo >> "$f"
    printf '\n[mcp_servers.%s]\nurl = "%s"\n' "$name" "$url" >> "$f" && ok "MCP $name agregado a config.toml"
  done < <(kit_http_servers)

  # Guard y supply-guard: grupos PreToolUse al FINAL de hooks.json (Codex aprueba cada hook por su
  # posición y hash: insertar delante movería los de Orca o los del usuario y les quitaría la aprobación).
  rc=0
  json_merge "$CODEX_DIR/hooks.json" '
    ({type: "command", command: ($c+" --codex"), timeout: 10, statusMessage: "ai-lordkit guard"}
      + (if $wc != "" then {commandWindows: $wc} else {} end)) as $gh
    | ({type: "command", command: ($sc+" --codex"), timeout: 60, statusMessage: "ai-lordkit supply-guard"}
      + (if $wsc != "" then {commandWindows: $wsc} else {} end)) as $sh
    | {matcher: "Bash", hooks: [$gh]} as $g
    | {matcher: "Bash", hooks: [$sh]} as $sg
    | .hooks //= {} | .hooks.PreToolUse //= []
    | (.hooks.PreToolUse[].hooks[]? | select(.command == $c or .command == ($c+" --codex"))) |= $gh
    | (.hooks.PreToolUse[].hooks[]? | select(.command == $sc or .command == ($sc+" --codex"))) |= $sh
    | (if any(.hooks.PreToolUse[]; any(.hooks[]?; .command == ($c+" --codex")))
       then .
       else .hooks.PreToolUse += [$g] end)
    | (if any(.hooks.PreToolUse[]; any(.hooks[]?; .command == ($sc+" --codex")))
       then .
       else .hooks.PreToolUse += [$sg] end)' \
    --arg c "$cmd" --arg sc "$scmd" --arg wc "$wcmd" --arg wsc "$wscmd" || rc=$?
  say_change $rc "guard y supply-guard en ~/.codex/hooks.json (PreToolUse)"
  warn "Codex: verifica el estado real con /hooks y acepta Hooks need review si corresponde (guard y supply-guard)"
}

apply_antigravity() {
  step "Antigravity ($GEMINI_DIR)"
  local f rc=0 name url link gcmd sgcmd
  for f in GEMINI.md config/hooks.json config/mcp_config.json; do backup_agent_file antigravity "$GEMINI_DIR/$f"; done
  render_rules "Antigravity" > "$KIT_STATE/rules.md"
  put_block "$GEMINI_DIR/GEMINI.md" "$KIT_STATE/rules.md" || rc=$?; say_change $rc "reglas en ~/.gemini/GEMINI.md"
  (( $(wc -c < "$GEMINI_DIR/GEMINI.md") > 24000 )) && warn "GEMINI.md pasa de 24 000 bytes: Antigravity lo recorta (acorta tu capa privada)"

  # Skills: Antigravity lee ~/.gemini/config/skills; se enlaza cada skill del kit como hace Orca
  # (en Windows sin Developer Mode, Git Bash copia en vez de enlazar; se registra para desinstalar limpio).
  mkdir -p "$GEMINI_DIR/config/skills"
  local agy_copied="$KIT_STATE/agy-skills-copied.txt"
  touch "$agy_copied"
  while read -r name; do
    [[ -n "$name" ]] || continue
    link="$GEMINI_DIR/config/skills/$name"
    if [[ -L "$link" && "$(readlink "$link")" == "../../../.agents/skills/$name" ]]; then continue; fi
    if [[ ! -L "$link" && -d "$link" ]] && grep -qxF "$name" "$agy_copied"; then
      rm -rf "$link"
    fi
    if [[ ! -L "$link" && ! -e "$link" ]]; then
      (cd "$GEMINI_DIR/config/skills" && ln -sfn "../../../.agents/skills/$name" "$name")
      if [[ ! -L "$link" && -d "$link" ]] && ! grep -qxF "$name" "$agy_copied"; then
        printf '%s\n' "$name" >> "$agy_copied"
      fi
    else
      warn "~/.gemini/config/skills/$name ya existe y no es un enlace del kit: no lo toco"
    fi
  done < "$KIT_STATE/skills.txt"
  for link in "$GEMINI_DIR/config/skills/"*; do   # enlaces a skills que el kit quitó
    [[ -L "$link" && ! -e "$link" && "$(readlink "$link")" == ../../../.agents/skills/* ]] || continue
    grep -qxF "$(basename "$link")" "$KIT_STATE/skills.txt" || rm -f "$link"
  done
  ok "skills enlazadas en ~/.gemini/config/skills"

  while IFS=$'\t' read -r name url; do
    rc=0; json_merge "$GEMINI_DIR/config/mcp_config.json" '.mcpServers //= {} | .mcpServers[$n] //= {serverUrl: $u}' \
      --arg n "$name" --arg u "$url" || rc=$?
    say_change $rc "MCP $name en mcp_config.json"
  done < <(kit_http_servers)

  # Guard y supply-guard: grupos propios; el de Orca ("orca-status") y los del usuario no se tocan.
  # En Windows, Antigravity ejecuta hooks vía cmd /c, así que se invoca bash.exe explícitamente.
  if (( IS_WIN )); then
    gcmd=$(win_hook_cmd cmd "$KIT_STATE/hooks/guard-adapter.sh" antigravity)
    sgcmd=$(win_hook_cmd cmd "$KIT_STATE/hooks/supply-guard-adapter.sh" antigravity)
  else
    gcmd="$(shell_path "$KIT_STATE/hooks/guard-adapter.sh") antigravity"
    sgcmd="$(shell_path "$KIT_STATE/hooks/supply-guard-adapter.sh") antigravity"
  fi
  rc=0
  json_merge "$GEMINI_DIR/config/hooks.json" '
    .["ai-lordkit-guard"] = {PreToolUse: [{matcher: "*",
      hooks: [{type: "command", command: $g, timeout: 10}]}]}
    | .["ai-lordkit-supply-guard"] = {PreToolUse: [{matcher: "run_command",
      hooks: [{type: "command", command: $s, timeout: 60}]}]}' \
    --arg g "$gcmd" --arg s "$sgcmd" || rc=$?
  say_change $rc "guard y supply-guard en ~/.gemini/config/hooks.json (PreToolUse)"
}

apply_copilot() {
  step "GitHub Copilot CLI ($COPILOT_DIR)"
  local f rc=0 name url gcmd scmd wgcmd="" wscmd=""
  for f in copilot-instructions.md mcp-config.json hooks/ai-lordkit.json; do backup_agent_file copilot "$COPILOT_DIR/$f"; done
  render_rules "GitHub Copilot CLI" > "$KIT_STATE/rules.md"
  put_block "$COPILOT_DIR/copilot-instructions.md" "$KIT_STATE/rules.md" || rc=$?
  say_change $rc "reglas en ~/.copilot/copilot-instructions.md"
  ok "skills: Copilot CLI lee ~/.agents/skills"
  while IFS=$'\t' read -r name url; do
    rc=0; json_merge "$COPILOT_DIR/mcp-config.json" '.mcpServers //= {} | .mcpServers[$n] //= {type: "http", url: $u, tools: ["*"]}' \
      --arg n "$name" --arg u "$url" || rc=$?
    say_change $rc "MCP $name en mcp-config.json"
  done < <(kit_http_servers)
  # Guard y supply-guard: archivo propio en hooks/ (Copilot carga todos los .json de ahí; orca.json no se toca)
  gcmd="$(shell_path "$KIT_STATE/hooks/guard-adapter.sh") copilot"
  scmd="$(shell_path "$KIT_STATE/hooks/supply-guard-adapter.sh") copilot"
  if (( IS_WIN )); then
    wgcmd=$(win_hook_cmd ps "$KIT_STATE/hooks/guard-adapter.sh" copilot)
    wscmd=$(win_hook_cmd ps "$KIT_STATE/hooks/supply-guard-adapter.sh" copilot)
  fi
  rc=0
  json_merge "$COPILOT_DIR/hooks/ai-lordkit.json" '
    {version: 1, hooks: {preToolUse: [
      ({type: "command", bash: $g, timeoutSec: 10} + (if $wg != "" then {powershell: $wg} else {} end)),
      ({type: "command", bash: $s, matcher: "bash|powershell", timeoutSec: 60} + (if $ws != "" then {powershell: $ws} else {} end))
    ]}}' \
    --arg g "$gcmd" --arg s "$scmd" --arg wg "$wgcmd" --arg ws "$wscmd" || rc=$?
  say_change $rc "guard y supply-guard en ~/.copilot/hooks/ai-lordkit.json"
}

apply_opencode() {
  step "OpenCode ($OPENCODE_DIR)"
  local rc=0 p="$OPENCODE_DIR/plugins/ai-lordkit-guard.js"
  backup_agent_file opencode "$OPENCODE_DIR/AGENTS.md"
  render_rules "OpenCode" > "$KIT_STATE/rules.md"
  put_block "$OPENCODE_DIR/AGENTS.md" "$KIT_STATE/rules.md" || rc=$?; say_change $rc "reglas en ~/.config/opencode/AGENTS.md"
  ok "skills: OpenCode lee ~/.agents/skills"
  mkdir -p "$OPENCODE_DIR/plugins"
  if cmp -s "$SCRIPT_DIR/compat/opencode-guard.js" "$p"; then ok "guard en plugins/ai-lordkit-guard.js (ya estaba)"
  else cp "$SCRIPT_DIR/compat/opencode-guard.js" "$p" && ok "guard en plugins/ai-lordkit-guard.js (bash, read y búsquedas)"; fi
  # Su formato de MCP cambió entre versiones (mcp.<nombre> → mcp.servers.<nombre>): no se escribe a ciegas
  local name url
  while IFS=$'\t' read -r name url; do
    warn "MCP $name en OpenCode: agrégalo con 'opencode mcp add' ($url); el kit no edita opencode.json"
  done < <(kit_http_servers)
}

do_agentes() { # $@ = agentes a aplicar (por defecto, todos los instalados)
  step "Otros agentes: ${*:-${ALL_AGENTS[*]}}"
  command -v jq &>/dev/null || { warn "jq no instalado: no se aplican Codex, Antigravity, Copilot ni OpenCode"; return 0; }
  local a found=() list=("$@")
  (( ${#list[@]} )) || list=("${ALL_AGENTS[@]}")
  for a in "${list[@]}"; do
    case " ${ALL_AGENTS[*]} " in *" $a "*) ;; *) err "agente desconocido: $a (usa: ${ALL_AGENTS[*]})"; return 1 ;; esac
    if has_agent "$a"; then found+=("$a"); else ok "$a no está instalado: se salta"; fi
  done
  (( ${#found[@]} )) || return 0
  install_agents_shared
  for a in "${found[@]}"; do "apply_$a"; done
  rm -f "$KIT_STATE/rules.md"
  ok "Backup de lo que había en $BACKUP_DIR/<agente>/"
}

uninstall_agentes() {
  [[ -d "$KIT_STATE" ]] || return 0
  step "Quitando el kit de Codex, Antigravity, Copilot y OpenCode"
  local f name cmd scmd
  cmd=$(shell_path "$KIT_STATE/hooks/guard.sh")
  scmd=$(shell_path "$KIT_STATE/hooks/supply-guard.sh")
  for f in "$CODEX_DIR/AGENTS.md" "$GEMINI_DIR/GEMINI.md" "$COPILOT_DIR/copilot-instructions.md" "$OPENCODE_DIR/AGENTS.md"; do
    backup_agent_file "agentes/$(basename "$(dirname "$f")")" "$f"; drop_block "$f"
  done
  if [[ -f "$CODEX_DIR/hooks.json" ]]; then
    backup_agent_file codex "$CODEX_DIR/hooks.json"
    json_merge "$CODEX_DIR/hooks.json" 'if .hooks.PreToolUse then
        .hooks.PreToolUse |= map(.hooks |= map(select(.command != $c and .command != ($c+" --codex") and .command != $sc and .command != ($sc+" --codex"))) | select(.hooks != []))
        | if .hooks.PreToolUse == [] then del(.hooks.PreToolUse) else . end
      else . end' --arg c "$cmd" --arg sc "$scmd" || true
  fi
  if [[ -f "$GEMINI_DIR/config/hooks.json" ]]; then
    backup_agent_file antigravity "$GEMINI_DIR/config/hooks.json"
    json_merge "$GEMINI_DIR/config/hooks.json" 'del(.["ai-lordkit-guard"], .["ai-lordkit-supply-guard"])' || true
  fi
  rm -f "$COPILOT_DIR/hooks/ai-lordkit.json" "$OPENCODE_DIR/plugins/ai-lordkit-guard.js"
  if [[ -f "$KIT_STATE/skills.txt" ]]; then
    while read -r name; do
      [[ -n "$name" ]] || continue
      [[ "$name" != . && "$name" != .. && "$name" != */* ]] || continue
      rm -rf "${AGENTS_SKILLS:?}/$name"
      [[ -L "$GEMINI_DIR/config/skills/$name" && "$(readlink "$GEMINI_DIR/config/skills/$name")" == "../../../.agents/skills/$name" ]] && rm -f "$GEMINI_DIR/config/skills/$name"
      [[ ! -L "$GEMINI_DIR/config/skills/$name" && -d "$GEMINI_DIR/config/skills/$name" && -f "$KIT_STATE/agy-skills-copied.txt" ]] \
        && grep -qxF "$name" "$KIT_STATE/agy-skills-copied.txt" && rm -rf "${GEMINI_DIR:?}/config/skills/$name"
    done < "$KIT_STATE/skills.txt"
  fi
  rm -rf "$KIT_STATE"
  ok "reglas, guard y skills del kit quitados de los otros agentes (lo de Orca se queda)"
  echo "  Context7 sigue en sus configs (~/.codex/config.toml, ~/.gemini/config/mcp_config.json, ~/.copilot/mcp-config.json): bórralo a mano si no lo quieres."
}

# ─── restore: bundle → ~/.claude + recupera datos de usuario del último clean ─
do_restore() {
  step "Restaurando configuración desde el bundle"
  do_verify || { err "Bundle inválido — abortando"; exit 1; }
  mkdir -p "$CLAUDE_DIR"

  # Recupera credenciales/historial/proyectos del ~/.claude movido por clean
  local last=""
  [[ -f "$BACKUP_ROOT/.last-claude-dir" ]] && last="$(cat "$BACKUP_ROOT/.last-claude-dir")"
  if [[ -n "$last" && -d "$last" ]]; then
    step "Recuperando datos de usuario desde $last"
    local item
    for item in "${USER_DATA[@]}"; do
      if [[ -e "$last/$item" && ! -e "$CLAUDE_DIR/$item" ]]; then
        cp -r "$last/$item" "$CLAUDE_DIR/$item" && ok "recuperado: $item"
      fi
    done
  fi

  apply_config
  do_agentes
  do_transitions

  if [[ ! -f "$CLAUDE_DIR/.credentials.json" ]]; then
    warn "Sin credenciales (normal tras formatear): al abrir 'claude' por primera vez haz login"
  fi
}

# ─── update: backup ligero + aplica bundle (sin reinstalar Claude) ───────────
validate_settings() {
  local f pending="$CLAUDE_DIR/.lordkit-pending" tmp
  if [[ -f "$pending" ]]; then
    # Interrupción entre los dos mv. Recuperar solo si se publicó el nuevo settings.
    if [[ -f "$CLAUDE_DIR/settings.json" ]] && jq -es '.[0].live == .[1]' "$pending" "$CLAUDE_DIR/settings.json" >/dev/null; then
      tmp=$(mktemp "$CLAUDE_DIR/.owned.XXXXXX")
      jq -e '.owned | objects' "$pending" > "$tmp"
      mv "$tmp" "$CLAUDE_DIR/.lordkit-settings.json"
    fi
    rm -f "$pending"
  fi
  for f in "$CLAUDE_DIR/settings.json" "$CLAUDE_DIR/.lordkit-settings.json" "$PRIVATE_DIR/settings.json"; do
    [[ -f "$f" ]] || continue
    jq -es 'length == 1 and (.[0]|type=="object")' "$f" >/dev/null || { err "JSON inválido: $f"; return 1; }
  done
}

do_update() {
  validate_settings
  step "Actualización desde el bundle"
  [[ -d "$CLAUDE_DIR" ]] || { err "No existe ~/.claude. Ejecuta: ./install.sh"; exit 1; }
  do_verify || { err "Bundle inválido — abortando"; exit 1; }

  backup_config
  review_claude update
  warn_skill_files update
  apply_config
  do_agentes
  do_transitions
}

# ─── backup_config: copia lo que el kit toca (la usan update, rollback y uninstall) ─
backup_config() {
  step "Backup previo en $BACKUP_DIR"
  mkdir -p "$BACKUP_DIR"
  touch "$BACKUP_DIR/.v2"
  local f d
  for f in CLAUDE.md WORKFLOW.md settings.json .lordkit-settings.json shell-init.sh; do
    [[ -f "$CLAUDE_DIR/$f" ]] && cp "$CLAUDE_DIR/$f" "$BACKUP_DIR/"
  done
  for d in agents commands output-styles hooks skills .lordkit-files; do
    [[ -d "$CLAUDE_DIR/$d" ]] && cp -r "$CLAUDE_DIR/$d" "$BACKUP_DIR/$d"
  done
  ok "Backup listo"
}

confirm() { # $1 = pregunta. CLAUDE_YES=1 la contesta que sí.
  local reply=""
  if [[ "${CLAUDE_YES:-0}" == "1" ]]; then echo "  → auto-confirmado (CLAUDE_YES=1)"; return 0; fi
  read -r -p "  $1 [s/N] " reply < /dev/tty || true; echo ""
  [[ "$reply" =~ ^[SsYy] ]]
}

# ─── rollback: vuelve a la config que había antes del último update ──────────
# Usa el backup más reciente de update (o el que le pases). Antes respalda lo actual,
# así que un segundo rollback deshace el primero.
do_rollback() {
  step "Rollback de la configuración"
  local src="${1:-}" all d i
  if [[ -z "$src" ]]; then
    all=( "$BACKUP_ROOT"/*/ )
    for (( i=${#all[@]}-1; i>=0; i-- )); do
      d="${all[$i]%/}"
      [[ -f "$d/settings.json" || -f "$d/CLAUDE.md" ]] && { src="$d"; break; }
    done
  fi
  [[ -n "$src" && -d "$src" ]] || { err "No hay backups de update en $BACKUP_ROOT"; return 1; }
  echo -e "  Se restaurará: ${YELLOW}$src${NC} (CLAUDE.md, WORKFLOW.md, settings.json, agents, commands, output-styles, hooks, skills)"
  confirm "¿Confirmar?" || { err "Cancelado"; return 1; }
  backup_config
  local f
  for f in CLAUDE.md WORKFLOW.md settings.json .lordkit-settings.json shell-init.sh; do
    if [[ "$f" == shell-init.sh || "$f" == .lordkit-settings.json ]] && [[ ! -f "$src/.v2" && ! -f "$src/$f" ]]; then continue; fi
    if [[ -f "$src/$f" ]]; then cp "$src/$f" "$CLAUDE_DIR/$f"; else rm -f "$CLAUDE_DIR/$f"; fi
  done
  for d in agents commands output-styles hooks skills .lordkit-files; do
    rm -rf "${CLAUDE_DIR:?}/$d"
    [[ -d "$src/$d" ]] && cp -r "$src/$d" "$CLAUDE_DIR/$d"
  done
  ok "Configuración restaurada desde $src"
  ok "Lo que tenías justo antes quedó en $BACKUP_DIR (otro rollback lo devuelve)"
}

# ─── uninstall: quita lo que puso el kit, con backup ─────────────────────────
# No toca el binario de Claude, tus credenciales, el historial ni tus proyectos.
do_uninstall() {
  validate_settings
  step "Desinstalar ai-lordkit"
  [[ -d "$CLAUDE_DIR" ]] || { ok "No existe ~/.claude"; uninstall_agentes; uninstall_transitions; return 0; }
  echo "  Se quitan los agents, commands, modos, hooks y skills del kit, CLAUDE.md, WORKFLOW.md,"
  echo "  las claves que el kit pone en settings.json, claude-kimi y la línea de tu .zshrc/.bashrc."
  confirm "¿Confirmar? (todo queda en un backup)" || { err "Cancelado"; return 1; }
  backup_config

  local f name d
  for d in agents commands output-styles hooks; do
    for f in "$SCRIPT_DIR/$d/"*; do
      local target="$CLAUDE_DIR/$d/${f##*/}"
      [[ -f "$f" && ! -L "$target" ]] || continue
      if ! cmp -s "$f" "$target" && ! cmp -s "$CLAUDE_DIR/.lordkit-files/$d/${f##*/}" "$target" \
         && ! { [[ -f "$target" ]] && publicado "$target" "$d/${f##*/}"; }; then continue; fi
      rm -f "$target"
    done
  done
  for f in "$SCRIPT_DIR/skills/"*/; do
    name="$(basename "$f")"
    [[ ! -L "$CLAUDE_DIR/skills/$name" ]] || continue
    rm -rf "${CLAUDE_DIR:?}/skills/$name"
  done
  rm -rf "$CLAUDE_DIR/.lordkit-files" "$CLAUDE_DIR/.lordkit-dir"
  rm -f "$CLAUDE_DIR/CLAUDE.md" "$CLAUDE_DIR/WORKFLOW.md" "$CLAUDE_DIR/shell-init.sh" "$HOME/.local/bin/claude-kimi"
  ok "agents, commands, hooks, skills, CLAUDE.md y claude-kimi quitados"

  if [[ -f "$CLAUDE_DIR/settings.json" ]] && command -v jq &>/dev/null; then
    write_settings remove
  fi

  local rc
  for rc in "$HOME/.zshrc" "$HOME/.bashrc"; do
    [[ -f "$rc" ]] && grep -q 'claude/shell-init.sh' "$rc" || continue
    grep -vxF -e '# Claude Code: `claude` = Anthropic, `claude --kimi` = backend Kimi.' \
      -e '# NO exportes ANTHROPIC_BASE_URL ni ANTHROPIC_API_KEY globalmente: rompe el login oficial.' \
      -e '[ -f "$HOME/.claude/shell-init.sh" ] && . "$HOME/.claude/shell-init.sh"' "$rc" > "$rc.tmp" \
      && cat "$rc.tmp" > "$rc" && rm -f "$rc.tmp" && ok "quitado de $(basename "$rc")"
  done
  uninstall_agentes
  uninstall_transitions

  echo ""
  ok "Listo. Backup en $BACKUP_DIR (para volver: ./install.sh rollback)"
  echo "  Los plugins y servidores MCP siguen instalados. Para quitarlos:"
  if command -v jq &>/dev/null; then
    merged_settings | jq -r '.enabledPlugins // {} | to_entries[] | select(.value) | "    claude plugin uninstall \(.key)"'
    jq -r '.mcpServers | keys[] | "    claude mcp remove --scope user \(.)"' "$SCRIPT_DIR/mcp/servers.json"
  fi
  echo "  El kit descargado sigue en $SCRIPT_DIR: bórralo a mano si ya no lo quieres."
}

# ─── transitions-dev: biblioteca externa de transiciones (descargada al equipo) ─
do_transitions() {
  [[ -x "$SCRIPT_DIR/scripts/transitions-dev.sh" ]] || return 0
  "$SCRIPT_DIR/scripts/transitions-dev.sh" install \
    || warn "transitions-dev no se instaló; el resto del kit quedó instalado"
}

uninstall_transitions() {
  [[ -x "$SCRIPT_DIR/scripts/transitions-dev.sh" ]] || return 0
  "$SCRIPT_DIR/scripts/transitions-dev.sh" uninstall \
    || warn "transitions-dev no se pudo quitar: borra ~/.local/share/transitions-dev a mano"
}

# ─── harden: seguridad supply-chain de pnpm + Node 24 ────────────────────────
do_harden() {
  step "Endureciendo pnpm y verificando runtime"
  export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

  if ! command -v pnpm &>/dev/null; then
    err "pnpm no instalado. Instala con: corepack enable pnpm"; return 1
  fi

  local pv="$(pnpm --version | cut -d. -f1)"
  if (( pv < 10 )); then
    warn "pnpm $pv es viejo — los lifecycle scripts de dependencias NO están bloqueados. Actualiza a pnpm ≥10."
  else
    ok "pnpm $(pnpm --version): lifecycle scripts de dependencias bloqueados por defecto"
  fi

  # Cuarentena de 7 días para paquetes recién publicados (mitiga paquetes comprometidos)
  pnpm config set minimumReleaseAge 10080 && ok "minimumReleaseAge = 10080 min (7 días)"
  pnpm config set engine-strict true && ok "engine-strict = true (respeta engines.node)"

  aviso_node
}

# ─── graphify: memoria de código (knowledge graph) ───────────────────────────
do_graphify() {
  step "Instalando graphify (grafo de conocimiento del código)"

  if ! command -v uv &>/dev/null; then
    warn "uv no instalado — instálalo desde https://docs.astral.sh/uv/ y reejecuta: ./install.sh graphify"
    return 0
  fi

  uv tool install graphifyy==0.9.130 || return 1
  ok "graphify $(graphify --version 2>/dev/null | head -1)"
  graphify install --platform claude && ok "skill graphify registrada en ~/.claude/skills/"
  echo "  Uso: dentro de Claude Code escribe:  /graphify ."
}

# ─── mcp: registra los servidores de mcp/servers.json (+ mcp.json privado) ───
# Los ${VAR} se rellenan con tu entorno al instalar. Si falta una variable, ese
# servidor se salta. El valor queda solo en ~/.claude.json de esta máquina.
do_mcp() {
  step "Servidores MCP"
  command -v claude &>/dev/null || { warn "claude no está en PATH — reintenta: ./install.sh mcp"; return 0; }
  command -v jq &>/dev/null || { warn "jq no instalado — reintenta: ./install.sh mcp"; return 0; }
  local existing file name cfg missing
  existing="$(claude mcp list 2>/dev/null || true)"
  for file in "$SCRIPT_DIR/mcp/servers.json" "$PRIVATE_DIR/mcp.json"; do
    [[ -f "$file" ]] || continue
    while read -r name; do
      if grep -q "^$name:" <<<"$existing"; then ok "$name ya estaba"; continue; fi
      cfg="$(jq -c --arg n "$name" '.mcpServers[$n]' "$file")"
      missing="$({ grep -oE '\$\{[A-Za-z_][A-Za-z0-9_]*\}' <<<"$cfg" || true; } | tr -d '${}' | sort -u \
        | while read -r v; do [[ -n "${!v:-}" ]] || printf '%s ' "$v"; done)"
      if [[ -n "$missing" ]]; then
        warn "$name saltado: falta $missing(exporta la variable y corre ./install.sh mcp)"
        continue
      fi
      cfg="$(jq -c 'walk(if type == "string" then gsub("\\$\\{(?<v>[A-Za-z_][A-Za-z0-9_]*)\\}"; env[.v]) else . end)' <<<"$cfg")"
      claude mcp add-json --scope user "$name" "$cfg" >/dev/null && ok "$name agregado" || warn "No se pudo agregar $name"
    done < <(jq -r '.mcpServers | keys[]' "$file")
  done
}
do_context7() { do_mcp; }

# ─── plugins: marketplaces + plugins declarados en settings.json (+ capa privada) ─
# Claude Code registra extraKnownMarketplaces al abrir una sesión, pero `claude plugin`
# desde la terminal no: por eso se agregan aquí y luego se instala cada plugin habilitado.
do_plugins() {
  step "Plugins"
  command -v claude &>/dev/null || { warn "claude no está en PATH — reintenta: ./install.sh plugins"; return 0; }
  command -v jq &>/dev/null || { warn "jq no instalado — reintenta: ./install.sh plugins"; return 0; }
  local settings known installed name repo sparse id out
  settings="$(merged_settings)"
  known="$(claude plugin marketplace list --json 2>/dev/null | jq -r '.[].name' || true)"
  while IFS=$'\t' read -r name repo sparse; do
    # Ya registrado: se refresca, o los plugins nuevos de su catálogo no se encuentran al instalar
    if grep -qx "$name" <<<"$known"; then
      if claude plugin marketplace update "$name" >/dev/null 2>&1; then
        ok "marketplace $name actualizado"
      else
        warn "No se pudo actualizar el marketplace $name — reintenta: claude plugin marketplace update $name"
      fi
      continue
    fi
    # shellcheck disable=SC2086  # sparse: lista de carpetas separadas por espacio
    if claude plugin marketplace add "$repo" ${sparse:+--sparse $sparse} >/dev/null 2>&1; then
      ok "marketplace $name agregado ($repo)"
    else
      warn "No se pudo agregar el marketplace $name ($repo) — reintenta: claude plugin marketplace add $repo"
    fi
  done < <(jq -r '.extraKnownMarketplaces // {} | to_entries[]
    | select(.value.source.source == "github")
    | [.key, .value.source.repo, ((.value.source.sparsePaths // []) | join(" "))] | @tsv' <<<"$settings")
  # `marketplace add` reescribe la entrada en ~/.claude/settings.json sin autoUpdate ni
  # sparsePaths: se restauran las del bundle para que sigan actualizándose solas.
  if [[ -f "$CLAUDE_DIR/settings.json" ]]; then
    jq --argjson m "$(jq -c '.extraKnownMarketplaces // {}' <<<"$settings")" \
      '.extraKnownMarketplaces = ((.extraKnownMarketplaces // {}) + $m)' "$CLAUDE_DIR/settings.json" \
      > "$CLAUDE_DIR/settings.json.tmp" && mv "$CLAUDE_DIR/settings.json.tmp" "$CLAUDE_DIR/settings.json"
  fi

  installed="$(claude plugin list --json 2>/dev/null | jq -r '.[].id' || true)"
  while read -r id; do
    if grep -qx "$id" <<<"$installed"; then ok "$id ya estaba"; continue; fi
    # Se guarda el motivo: sin él, un fallo de red o de git no se distingue de uno del catálogo.
    if out="$(claude plugin install "$id" 2>&1)"; then
      ok "$id instalado"
    else
      warn "No se pudo instalar $id — reintenta: claude plugin install $id"
      out="$(grep -v '^[[:space:]]*$' <<<"$out" | tail -1)"
      [[ -n "$out" ]] && echo "      motivo: ${out:0:200}"
    fi
  done < <(plugins_activos)
}

# ─── private-init: crea la capa privada desde la plantilla ───────────────────
do_private_init() {
  step "Capa privada en $PRIVATE_DIR"
  if [[ -d "$PRIVATE_DIR" ]]; then
    ok "Ya existe, no se toca"
    return 0
  fi
  cp -r "$SCRIPT_DIR/private-template" "$PRIVATE_DIR"
  mkdir -p "$PRIVATE_DIR/skills" "$PRIVATE_DIR/agents" "$PRIVATE_DIR/commands"
  git -C "$PRIVATE_DIR" init -q -b main && ok "Creada con git init"
  echo "  1. Pon tus reglas en $PRIVATE_DIR/CLAUDE.md y tus términos en private-terms.txt"
  echo "  2. Crea un repo PRIVADO en GitHub y conéctalo:"
  echo "       git -C $PRIVATE_DIR remote add origin git@github.com:<tu-usuario>/ai-lordkit-private.git"
  echo "  3. ./install.sh update"
}

# ─── scan: busca tokens, datos personales y términos privados ────────────────
do_scan() {
  step "Escaneando el bundle"
  "$SCANNER" "$@"
}

# ─── doctor ──────────────────────────────────────────────────────────────────
do_doctor() {
  step "Verificando pre-requisitos del sistema"

  command -v git &>/dev/null && ok "git: $(git --version)" || err "git NO instalado"

  if command -v gh &>/dev/null; then
    ok "gh CLI: $(gh --version | head -1)"
    gh auth status &>/dev/null && ok "gh autenticado" || warn "gh NO autenticado: gh auth login"
  else
    err "gh CLI NO instalado ($PKG_HINT gh)"
  fi

  local gu ge gk gs
  gu=$(git config --global --get user.name 2>/dev/null || echo "")
  ge=$(git config --global --get user.email 2>/dev/null || echo "")
  gk=$(git config --global --get user.signingkey 2>/dev/null || echo "")
  gs=$(git config --global --get commit.gpgsign 2>/dev/null || echo "")
  [[ -n "$gu" && -n "$ge" ]] && ok "git config: $gu <$ge>" || warn "git config global incompleto (user.name/user.email)"
  [[ -n "$gk" && "$gs" == "true" ]] && ok "firma de commits activa" || warn "firma de commits NO configurada (ver CHECKLIST.md)"

  aviso_node

  if command -v pnpm &>/dev/null; then
    ok "pnpm: $(pnpm --version)"
    local mra="$(pnpm config get minimumReleaseAge 2>/dev/null || echo "")"
    [[ -n "$mra" && "$mra" != "undefined" ]] && ok "supply-chain: minimumReleaseAge=$mra" || warn "sin minimumReleaseAge — corre: ./install.sh harden"
  else
    err "pnpm NO instalado"
  fi

  command -v jq &>/dev/null && ok "jq: $(jq --version)" || err "jq NO instalado — los hooks (guard/prettier) lo necesitan: $PKG_HINT jq"
  command -v docker &>/dev/null && ok "docker: $(docker --version | cut -d, -f1)" || warn "docker NO instalado"
  command -v uv &>/dev/null && ok "uv: $(uv --version)" || warn "uv NO instalado (necesario para graphify)"
  command -v graphify &>/dev/null && ok "graphify: $(graphify --version 2>/dev/null | head -1)" || warn "graphify NO instalado: ./install.sh graphify"
  command -v claude &>/dev/null && ok "claude: $(claude --version 2>/dev/null || echo instalado)" || warn "claude NO en PATH (hash -r)"
  # claude-mem salió del kit (su observer ahora es de pago o gasta tu plan). Si quedó de antes, avisa.
  if command -v claude &>/dev/null && claude plugin list --json 2>/dev/null \
       | jq -e 'any(.[]; .id == "claude-mem@thedotmack")' >/dev/null 2>&1; then
    warn "claude-mem sigue instalado y el kit ya no lo usa: claude plugin uninstall claude-mem@thedotmack"
  fi

  [[ -x "$CLAUDE_DIR/hooks/guard.sh" ]] && ok "guard.sh activo (bloqueo de comandos destructivos)" || warn "guard.sh NO instalado — corre: ./install.sh update"
}

# ─── summary ─────────────────────────────────────────────────────────────────
print_summary() {
  echo ""
  echo -e "${BOLD}══════════════════════════════════════════════════${NC}"
  echo -e "${GREEN}${BOLD}  ¡Operación completa!${NC}"
  echo -e "${BOLD}══════════════════════════════════════════════════${NC}"
  echo ""
  echo -e "  ${BOLD}Subagents ($(ls "$CLAUDE_DIR/agents/"*.md 2>/dev/null | wc -l)) — modelos por alias, se auto-actualizan:${NC}"
  local a name model
  for a in "$CLAUDE_DIR/agents/"*.md; do
    name=$(basename "$a" .md)
    [[ ! -L "$a" ]] || continue
    model=$(awk '/^model:/ {print $2; exit}' "$a")
    printf "    • %-26s %s\n" "$name" "$model"
  done
  echo ""
  echo -e "  ${BOLD}Seguridad:${NC}"
  echo -e "    • guard.sh: bloquea borrados recursivos peligrosos, pipes remotos a shell,"
  echo -e "      force-push, push a main y lectura de archivos de entorno o llaves"
  echo -e "    • pnpm: cuarentena de 7 días para paquetes nuevos + scripts bloqueados"
  echo ""
  echo -e "  ${BOLD}Memoria:${NC} auto-memory + mem-search (historial) + graphify (/graphify .)"
  echo ""
  local n_kit n_all
  n_kit=$(ls -d "$SCRIPT_DIR/skills/"*/ 2>/dev/null | wc -l | tr -d ' ')
  n_all=$(ls -d "$CLAUDE_DIR/skills/"*/ 2>/dev/null | wc -l | tr -d ' ')
  echo -e "  ${BOLD}Skills:${NC} $n_kit del kit; $n_all en total en ~/.claude/skills/ (con las tuyas y la capa privada)"
  echo ""
  echo -e "  ${BOLD}Próximos pasos:${NC}"
  echo -e "    1. Nueva terminal (o hash -r)"
  echo -e "    2. ${GREEN}claude /agents${NC}  → deben aparecer $(ls "$CLAUDE_DIR/agents/"*.md 2>/dev/null | wc -l) subagents"
  echo -e "    3. ${GREEN}claude /status${NC}  → verifica modelo"
  echo ""
}

# ─── main ────────────────────────────────────────────────────────────────────
echo ""
echo -e "${BOLD}Claude Code — instalador v2${NC}"
echo -e "Bundle: ${BLUE}$SCRIPT_DIR${NC}"

# Validar antes de que el propio kit escriba respaldos o quite archivos.
case "${1:-all}" in
  all|restore|update|agentes|transitions|uninstall)
    if [[ -x "$SCRIPT_DIR/scripts/transitions-dev.sh" ]]; then
      "$SCRIPT_DIR/scripts/transitions-dev.sh" check-backups
    fi ;;
esac

case "${1:-all}" in
  verify)    do_verify ;;
  backup)    do_backup ;;
  clean)     do_clean ;;
  deps)      do_deps ;;
  install)   do_install ;;
  restore)   do_restore; print_summary ;;
  update)    do_update; do_mcp; do_plugins; do_doctor; print_summary ;;
  agentes)   shift; do_verify || { err "Bundle inválido — abortando"; exit 1; }; do_agentes "$@"; do_transitions ;;
  harden)    do_harden ;;
  graphify)  do_graphify ;;
  transitions) do_transitions ;;
  context7|mcp) do_mcp ;;
  plugins)   do_plugins ;;
  sync)      do_backup ;;
  private-init) do_private_init ;;
  scan)      shift; do_scan "$@" ;;
  doctor)    do_doctor ;;
  rollback)  shift; do_rollback "$@" ;;
  uninstall) do_uninstall ;;
  all)
    # verify/clean/install/restore son críticos (abortan si fallan);
    # harden/graphify/doctor son mejoras: si una falla, el resto continúa.
    do_verify
    do_deps    || warn "deps incompleto — revisa arriba y reintenta: ./install.sh deps"
    do_clean
    do_install
    do_restore
    do_harden    || warn "harden falló — reintenta: ./install.sh harden"
    do_graphify  || warn "graphify falló — reintenta: ./install.sh graphify"
    do_mcp       || warn "mcp falló — reintenta: ./install.sh mcp"
    do_plugins   || warn "plugins falló — reintenta: ./install.sh plugins"
    do_doctor    || true
    print_summary
    ;;
  *)
    echo "Uso: $0 [all|verify|backup|clean|deps|install|restore|update|agentes|transitions|rollback|uninstall|harden|graphify|mcp|plugins|sync|private-init|scan|doctor]"
    echo ""
    echo "  all       → instalación completa desde cero (máquina formateada): deps + install + restore + harden + graphify"
    echo "  deps      → instala pre-requisitos del sistema (git, gh, jq, Node 24, pnpm, uv)"
    echo "  update    → aplica el bundle a ~/.claude sin reinstalar (con backup)"
    echo "  agentes   → aplica reglas, skills, Context7 y guard a Codex, Antigravity, Copilot y OpenCode (sin tocar Claude)"
    echo "  backup    → guarda en privado y muestra diferencias sin modificar el bundle"
    exit 1
    ;;
esac
