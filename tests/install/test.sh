#!/usr/bin/env bash
source "$(dirname "$0")/../aislar.sh" || exit 1
# Prueba update → rollback → uninstall en un HOME de mentira, sin Claude Code instalado.
# Uso: ./tests/install/test.sh  (sale con 1 si algo falla)
set -u
KIT="$(cd "$(dirname "$0")/../.." && pwd)"
H="$(mktemp -d)"; trap 'rm -rf "$H"' EXIT
fail=0
JQDIR="$(dirname "$(command -v jq)"):$(dirname "$(command -v git)")"  # en Windows jq y git no viven en /usr/bin
check() { if eval "$2"; then echo "ok   $1"; else echo "FALLA $1"; fail=1; fi; }
run() { HOME="$H" SHELL=/bin/zsh CLAUDE_YES=1 CLAUDE_PRIVATE_DIR="$H/sin-capa" PATH="/usr/bin:/bin:$JQDIR" \
          bash "$KIT/install.sh" "$@" >"$H/log" 2>&1 || { echo "--- install.sh $* falló:"; cat "$H/log"; fail=1; }; }
s() { jq -r "$1" "$H/.claude/settings.json"; }

mkdir -p "$H/.claude"
cat > "$H/.claude/settings.json" <<'JSON'
{ "theme": "dark", "env": { "MI_VAR": "1" },
  "hooks":{"PreToolUse":[{"matcher":"Local","hooks":[]}]}, "permissions": { "deny":["Read(local)","Read(.env)"], "allow": ["Bash(node *)"] },
  "enabledPlugins": { "mio@otro": true } }
JSON
# Copias viejas de la versión anterior del kit + una skill propia con nombre parecido
mkdir -p "$H/.claude/skills/eas-workflows/scripts" "$H/.claude/skills/expo-router" "$H/.claude/skills/expo-mia"
echo '{}' > "$H/.claude/skills/eas-workflows/scripts/package.json"

run update
check "update borra las copias viejas de Expo/EAS" '[[ ! -e $H/.claude/skills/eas-workflows && ! -e $H/.claude/skills/expo-router ]]'
check "update no toca una skill propia parecida"   '[[ -d $H/.claude/skills/expo-mia ]]'
check "update no instala deps de lo que borra"     '! grep -q "skill eas-workflows" "$H/log"'
check "update cuenta solo las skills del kit"      'grep -q "skills del kit instaladas en ~/.claude/skills/ ($(ls -d "$KIT"/skills/*/ | wc -l))" "$H/log"'
check "update conserva una clave propia"        '[[ $(s .theme) == dark ]]'
check "update conserva una variable propia"     '[[ $(s .env.MI_VAR) == 1 ]]'
check "plugins de animación, diseño y React apagados en una instalación nueva" '[[ $(s "[.enabledPlugins[\"react-best-practices@ai-lordkit\",\"composition-patterns@ai-lordkit\",\"web-design-guidelines@ai-lordkit\",\"emil-design-eng@ai-lordkit\",\"review-animations@ai-lordkit\",\"improve-animations@ai-lordkit\",\"animation-performance@ai-lordkit\"]] | unique | tostring") == "[false]" ]]'
check "update conserva un plugin propio"        '[[ $(s ".enabledPlugins[\"mio@otro\"]") == true ]]'
check "update conserva permisos propios"      '[[ $(s ".permissions.allow | index(\"Bash(node *)\")") == 0 ]]'
if [[ "$(uname)" == Linux ]]; then check "settings privado" '[[ $(stat -c %a "$H/.claude/settings.json") == 600 ]]'; fi
check "update instala el guard"                 '[[ -x $H/.claude/hooks/guard.sh ]]'
check "update instala los 3 modos"              '[[ -f $H/.claude/output-styles/completo.md && -f $H/.claude/output-styles/intermedio.md && -f $H/.claude/output-styles/ahorro.md ]]'
check "update deja intermedio por defecto"        '[[ $(s .outputStyle) == intermedio ]]'
check "update crea ~/.zshrc con shell-init"     'grep -q claude/shell-init.sh "$H/.zshrc"'

# /new-project desde una carpeta que no es la del kit: se ejecuta el mismo bloque que lee el comando
W="$H/otra carpeta"; mkdir -p "$W"
K="$(cd "$W" && HOME="$H" bash -c "$(sed -n '/^```bash$/,/^```$/p' "$KIT/commands/new-project.md" | sed '/^```/d')")"
check "/new-project encuentra el kit desde otra carpeta" '[[ -n "$K" && "$K" == "$KIT" ]]'
check "el kit localizado trae la prueba de la plantilla" '[[ -f "$K/tests/plantilla/test.mjs" ]]'
mkdir -p "$H/kit2" && cp -R "$KIT/scripts" "$KIT/templates" "$H/kit2/"
mkdir -p "$H/kit2/templates/app-web/node_modules/x" "$H/kit2/templates/app-web/apps/web/.next"
touch "$H/kit2/templates/app-web/node_modules/x/y" "$H/kit2/templates/app-web/.env.local" "$H/kit2/templates/app-web/apps/web/.next/z"
mkdir -p "$H/kit2/templates/app-web/apps/.ssh"
touch "$H/kit2/templates/app-web/apps/.ssh/config" "$H/kit2/templates/app-web/apps/web/prueba.pem"
check "la plantilla se copia completa" '(cd "$W" && "$H/kit2/scripts/copiar-plantilla.sh" "mi app") >/dev/null && [[ -f "$W/mi app/.env.example" && -x "$W/mi app/.githooks/pre-commit" && $(cd "$W/mi app" && find . -type f | wc -l) -eq $(git -C "$KIT" ls-files templates/app-web | wc -l) ]]'
check "sin credenciales" '[[ ! -e "$W/mi app/apps/.ssh" && ! -e "$W/mi app/apps/web/prueba.pem" ]]'
check "sin dependencias, compilados ni entorno local" '[[ ! -e "$W/mi app/node_modules" && ! -e "$W/mi app/.env.local" && ! -e "$W/mi app/apps/web/.next" ]]'
check "no pisa un destino con archivos" '! "$H/kit2/scripts/copiar-plantilla.sh" "$W/mi app" 2>/dev/null'

sleep 1; run rollback
check "rollback devuelve el settings.json"      '[[ $(s ".permissions.allow[0]") == "Bash(node *)" ]]'
check "rollback quita los agents que no había"  '[[ ! -d $H/.claude/agents ]]'

sleep 1; run rollback
check "un segundo rollback lo deshace"          '[[ -x $H/.claude/hooks/guard.sh ]]'

# Lo que añadió graphify y lo que apagaste sobrevive a update; Node 26 avisa
P="$(jq -r '.enabledPlugins | to_entries[] | select(.value) | .key' "$KIT/settings.json" | head -1)"
printf '\n# graphify\n- **graphify** regla de prueba\n' >> "$H/.claude/CLAUDE.md"
jq --arg p "$P" '.enabledPlugins[$p] = false | .enabledPlugins["sentry@claude-plugins-official"] = true' "$H/.claude/settings.json" > "$H/s" && mv "$H/s" "$H/.claude/settings.json"
mkdir -p "$H/n26"; printf '#!/bin/sh\necho v26.13.0\n' > "$H/n26/node"; chmod +x "$H/n26/node"
JQ0="$JQDIR"; JQDIR="$H/n26:$JQDIR"
run_node() { HOME="$H" NVM_DIR="$H/no" PATH="$H/n26:/usr/bin:/bin:$JQ0" bash "$KIT/install.sh" doctor >"$H/doctor" 2>&1 || true; }
echo intacto > "$H/externo"
ln -sf "$H/externo" "$H/.claude/.lordkit-dir"
sleep 1; run update
check "update no escribe a través de .lordkit-dir" 'grep -qx intacto "$H/externo"'
check "update no anuncia que borra la sección de graphify" '! grep -q "Se reemplazará CLAUDE.md" "$H/log"'
check "update conserva la sección de graphify, una vez" '[[ $(grep -c "^# graphify" "$H/.claude/CLAUDE.md") == 1 && $(grep -c "regla de prueba" "$H/.claude/CLAUDE.md") == 1 ]]'
check "el resto de CLAUDE.md es el del kit" 'cmp -s <(head -n "$(wc -l < "$KIT/CLAUDE.md")" "$H/.claude/CLAUDE.md") "$KIT/CLAUDE.md"'
check "update no enciende un plugin que apagaste" '[[ $(jq -r --arg p "$P" ".enabledPlugins[\$p]" "$H/.claude/settings.json") == false ]] && grep -q "siguen como los tenías.*(apagado)" "$H/log"'
check "update conserva un plugin encendido a mano" 's ".enabledPlugins[\"sentry@claude-plugins-official\"]" | grep -qx true'
run_node
check "doctor avisa con Node 26 y dice cómo tener el 24" 'grep -q "node v26.13.0" "$H/doctor" && grep -A1 "node v26.13.0" "$H/doctor" | grep -q "para tener el 24: .*24"'
sed -i.bak s/v26.13.0/v24.23.0/ "$H/n26/node"; run_node
check "doctor avisa con Node 24.23" 'grep -q "node v24.23.0" "$H/doctor"'
sed -i.bak s/v24.23.0/v24.24.0/ "$H/n26/node"; run_node
check "doctor acepta Node 24" 'grep -q "node: v24.24.0" "$H/doctor" && ! grep -q "exigen Node 24" "$H/doctor"'
JQDIR="$JQ0"

sleep 1; run uninstall
check "uninstall quita el guard"                '[[ ! -e $H/.claude/hooks/guard.sh ]]'
check "uninstall quita CLAUDE.md"               '[[ ! -e $H/.claude/CLAUDE.md ]]'
check "uninstall quita la ruta del kit"         '[[ ! -e $H/.claude/.lordkit-dir ]]'
check "uninstall quita los modos"              '[[ ! -e $H/.claude/output-styles/ahorro.md ]]'
check "uninstall deja tus claves"               '[[ $(s .theme) == dark && $(s .env.MI_VAR) == 1 ]]'
check "conserva deny local" '[[ $(s .permissions.deny[0]) == "Read(local)" ]]'
check "conserva permiso compartido" '[[ $(s .permissions.deny[1]) == "Read(.env)" ]]'
check "conserva hook local" '[[ $(s .hooks.PreToolUse[0].matcher) == Local ]]'
check "uninstall quita las claves del kit"       '[[ $(s ".hooks.PreToolUse | length") == 1 && $(s .env.BASH_DEFAULT_TIMEOUT_MS) == null ]]'
check "uninstall limpia el .zshrc"              '! grep -q claude/shell-init.sh "$H/.zshrc"'

(( fail == 0 )) && echo "install.sh: update, rollback y uninstall pasan"
exit $fail
