#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/../aislar.sh"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
export HOME="$t/home" CLAUDE_PRIVATE_DIR="$t/private" CLAUDE_YES=1 SHELL=/bin/bash
c=$HOME/.claude p=$CLAUDE_PRIVATE_DIR k=$t/kit
mkdir -p "$c" "$p"/{agents,hooks,skills/mia} "$k" "$HOME/.codex"
git checkout-index --all --prefix="$k/"
git init -q --bare "$t/remoto"
git -C "$k" init -q
git -C "$k" remote add origin "$t/remoto"
run() { PATH="/usr/bin:/bin:$(dirname "$(command -v jq)")" bash "$1/install.sh" "$2" >"$t/log" 2>&1 || { tail "$t/log"; exit 1; }; }
echo 'model: privado' > "$p/agents/debugger.md"
echo regla-original > "$p/CLAUDE.md"
echo mio > "$p/hooks/notify.sh"
echo v1 > "$p/skills/mia/SKILL.md"
run "$KIT_ANTERIOR" update
# Instalación vieja, sin registro: lo del kit se actualiza; lo que editaste se conserva y se avisa
test ! -e "$c/.lordkit-files"
if cmp -s "$c/agents/code-reviewer.md" "$k/agents/code-reviewer.md"; then echo "la versión anterior no difiere: la prueba no prueba nada"; exit 1; fi
echo mi-regla >> "$c/agents/planner.md"
jq '.permissions.deny += ["Read(local)"] | .permissions.ask += ["Bash(local)"]' "$c/settings.json" > "$t/s"
mv "$t/s" "$c/settings.json"
echo local > "$c/agents/local.md"
echo local > "$c/hooks/local.sh"
# Dos skills publicadas en la versión anterior, una modificada y otra intacta.
read -r edited intact < <(awk '{print $2}' compat/skills-retiradas.sha256 | sort -u | paste -sd' ' - | cut -d' ' -f1,2)
for root in "$c" "$HOME/.agents"; do
  test -f "$root/skills/$intact/SKILL.md"
  echo mi-cambio >> "$root/skills/$edited/SKILL.md"
done
mkdir -p "$HOME/proyecto/memory-bank"
echo nota > "$HOME/proyecto/memory-bank/nota.md"
run "$k" update
for root in "$c" "$HOME/.agents"; do
  test ! -e "$root/skills/$intact"
  grep -qx mi-cambio "$root/skills/$edited/SKILL.md"
done
test "$(grep -c "Conservo .*skills/$edited:" "$t/log")" -eq 2
grep -qx nota "$HOME/proyecto/memory-bank/nota.md"
cmp "$c/agents/code-reviewer.md" "$k/agents/code-reviewer.md"
cmp "$c/commands/new-project.md" "$k/commands/new-project.md"
grep -q mi-regla "$c/agents/planner.md"
grep -q 'Conservo .*agents/planner.md' "$t/log"
if grep 'Conservo ' "$t/log" | grep -v -e agents/planner.md -e "skills/$edited:"; then exit 1; fi
# Una versión publicada restaurada a mano difiere del registro local.
cp "$KIT_ANTERIOR/agents/code-reviewer.md" "$c/agents/code-reviewer.md"
rm "$p/agents/debugger.md"
echo v2 > "$c/skills/mia/SKILL.md"
ln -s "$t/sentinel" "$p/agents/local.md"
mkdir -p "$c/skills/mapa-bloque/scripts/"{node_modules,__pycache__}
touch "$c/skills/mapa-bloque/scripts/"{node_modules,__pycache__}/archivo
echo cambio >> "$c/skills/mapa-bloque/SKILL.md"
echo nota > "$c/skills/mapa-bloque/mi-nota.md"
echo regla-editada >> "$c/CLAUDE.md"
{ echo "edicion-publica"; cat "$c/CLAUDE.md"; } > "$t/editado"; mv "$t/editado" "$c/CLAUDE.md"
echo nuevo > "$k/agents/sin-versionar.md"
run "$k" sync
grep -q cambio "$t/log"
if grep -q 'model: privado' "$t/log"; then exit 1; fi
sin_artefactos() {
  local dir ruta
  for dir in "$k" "$p"; do
    for ruta in "$dir/skills/mapa-bloque/scripts/"{node_modules,__pycache__}{,/archivo}; do
      if [[ -e "$ruta" || -L "$ruta" ]]; then
        echo "Copia inesperada: $ruta" >&2
        return 1
      fi
    done
  done
}
sin_artefactos
run "$k" backup
sin_artefactos
grep -q regla-editada "$p/CLAUDE.md"
if grep -q edicion-publica "$p/CLAUDE.md" || grep -q regla-editada "$t/log"; then exit 1; fi
grep -q edicion-publica "$t/log"
grep -q mi-nota.md "$t/log"
test ! -e "$k/skills/mapa-bloque/mi-nota.md"
grep -q v2 "$p/skills/mia/SKILL.md"
grep -q mio "$p/hooks/notify.sh"
test ! -e "$t/sentinel"
test ! -e "$p/agents/debugger.md"
test -z "$(git -C "$k" ls-files)"
test -z "$(git -C "$t/remoto" for-each-ref)"
cmp "$k/agents/debugger.md" agents/debugger.md
cmp "$k/skills/mapa-bloque/SKILL.md" skills/mapa-bloque/SKILL.md
sleep 1
run "$k" update
cmp "$KIT_ANTERIOR/agents/code-reviewer.md" "$c/agents/code-reviewer.md"
grep -q regla-editada "$c/CLAUDE.md"
grep -q mi-nota.md "$t/log"
grep -q edicion-publica "$t/log"
find "$HOME/.claude-backups" -name mi-nota.md | grep -q mi-nota.md
cmp "$c/agents/debugger.md" agents/debugger.md
sleep 1
run "$k" rollback
grep -q cambio "$c/skills/mapa-bloque/SKILL.md"
run "$k" uninstall
cmp "$KIT_ANTERIOR/agents/code-reviewer.md" "$c/agents/code-reviewer.md"
grep -q local "$c/agents/local.md"
grep -q local "$c/hooks/local.sh"
grep -q v2 "$p/skills/mia/SKILL.md"
test ! -e "$c/hooks/guard.sh"
test ! -e "$c/agents/debugger.md"
grep -q mi-regla "$c/agents/planner.md"
jq -e '.permissions == {deny:["Read(local)"],ask:["Bash(local)"]} and (.hooks|length)==0' "$c/settings.json"
