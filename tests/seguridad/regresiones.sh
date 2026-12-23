#!/usr/bin/env bash
source "$(dirname "$0")/../aislar.sh" || exit 1
set -eu
cd "$(dirname "$0")/../.."
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
export HOME="$t/home" CLAUDE_PRIVATE_DIR="$t/private" CLAUDE_YES=1 SHELL=/bin/bash
c=$HOME/.claude p=$CLAUDE_PRIVATE_DIR k=$t/kit
mkdir -p "$c" "$p" "$k"
fail=0
assert() { "$@" || { echo "FALLA $*"; fail=1; }; }
run() { PATH=/usr/bin:/bin bash install.sh "$@" >"$t/log" 2>&1; }
for d in agents commands hooks skills/x; do
  mkdir -p "$c/$d" "$p/$d" "$k/$d"
  echo v2 > "$c/$d/a"; echo v1 > "$p/$d/a"; echo publico > "$k/$d/a"
done
cp install.sh "$k/"
echo "model: sonnet" > "$c/agents/privado.md"; echo v1 > "$p/agents/privado.md"
echo extra > "$c/skills/x/extra"
bash "$k/install.sh" backup >/dev/null
for d in agents commands hooks skills/x; do
  assert grep -q v2 "$p/$d/a"
  assert grep -q publico "$k/$d/a"
done
assert test -f "$p/skills/x/extra"
assert grep -q sonnet "$p/agents/privado.md"
git -C "$k" init -q
mkdir -p "$k/skills/y" "$c/skills/y"
for tipo in nuevo enlace; do
  if [[ $tipo == nuevo ]]; then touch "$c/skills/y/n"; else ln -s ../x "$c/skills/y/n"; fi
  if bash "$k/install.sh" backup </dev/null >"$t/log" 2>&1; then echo "FALLA $tipo"; fail=1; fi
  if bash "$k/install.sh" sync </dev/null >"$t/log" 2>&1; then echo "FALLA sync $tipo"; fail=1; fi
  assert grep -q 'skills/y/n' "$t/log"
  assert test ! -e "$k/skills/y/n"
  rm "$c/skills/y/n"
done
if [[ -n ${KIT_ANTERIOR:-} ]]; then
  PATH=/usr/bin:/bin bash "$KIT_ANTERIOR/install.sh" update >"$t/log" 2>&1
else
  jq '.hooks.PreToolUse[0].matcher="Bash"' settings.json >"$c/settings.json"
fi
touch "$c/hooks/guard.sh"; chmod 644 "$c/hooks/guard.sh"
run update
assert test -x "$c/hooks/guard.sh"
assert grep -q sonnet "$c/agents/privado.md"
assert test -f "$c/skills/x/extra"
assert jq -e '.permissions.deny|index("Read(**/.env.local)")' "$c/settings.json"
# Simula caída después del primer mv y antes de guardar la propiedad.
jq -n --slurpfile live "$c/settings.json" --slurpfile owned "$c/.lordkit-settings.json" '{live:$live[0],owned:$owned[0]}' >"$c/.lordkit-pending"
rm "$c/.lordkit-settings.json"
run uninstall
assert jq -e '(.permissions.allow|length)==0 and (.hooks|length)==0 and (.enabledPlugins|length)==0' "$c/settings.json"
mkdir -p "$c/hooks" "$c/agents" "$c/commands"
echo local > "$t/local"
ln -s "$t/local" "$c/agents/debugger.md"
echo local > "$c/commands/new-project.md"
ln -s "$t/local" "$c/hooks/test-guard.sh"
run update || { tail -20 "$t/log"; fail=1; }
assert grep -qx local "$t/local"
assert grep -qx local "$c/commands/new-project.md"
mkdir "$t/legacy"; echo '{}' > "$t/legacy/settings.json"
touch "$c/shell-init.sh"
run rollback "$t/legacy"
assert test -f "$c/shell-init.sh"
echo invalid > "$c/settings.json"
touch "$c/CLAUDE.md"
if run uninstall; then fail=1; fi
assert test -f "$c/CLAUDE.md"
mkdir "$t/git"; git -C "$t/git" init -q
name=$(printf 'ghp_%036d' 0)
echo "$name" > "$t/git/$name"; touch "$t/git/z"
git -C "$t/git" add .; rm "$t/git/z"
scripts/scan-leaks.sh --root "$t/git" >"$t/log" || assert test $? = 1
if grep -q ghp_ "$t/log"; then echo 'FALLA ruta'; fail=1; fi
assert test -z "$(echo '{"toolName":"apply_patch","toolArgs":"*** Begin Patch"}' | bash compat/guard-adapter.sh copilot)"
exit "$fail"
