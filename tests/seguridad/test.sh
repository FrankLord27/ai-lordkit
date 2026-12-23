#!/usr/bin/env bash
source "$(dirname "$0")/../aislar.sh" || exit 1
set -eu
cd "$(dirname "$0")/../.."
t=$(mktemp -d)
trap 'rm -rf "$t"' EXIT
export HOME="$t/home" CLAUDE_PRIVATE_DIR="$t/private"
mkdir -p "$HOME/.claude/agents" "$CLAUDE_PRIVATE_DIR/agents" "$t/kit/agents" "$t/scan" "$t/hooks"
cp install.sh settings.json "$t/kit/"
touch "$t/kit/agents/a" "$CLAUDE_PRIVATE_DIR/agents/a"
echo privado > "$HOME/.claude/agents/a"
bash "$t/kit/install.sh" backup >/dev/null
test ! -s "$t/kit/agents/a"
git -C "$t/kit" init -q
git -C "$t/kit" add settings.json
bash "$t/kit/install.sh" sync >"$t/log" 2>&1
test "$(git -C "$t/kit" diff --cached --name-only)" = settings.json
printf 'ghp_%036d\n' 0 > "$t/scan/demo"
if scripts/scan-leaks.sh --root "$t/scan" >"$t/log"; then exit 1; fi
! grep -q ghp_ "$t/log" || exit 1
if scripts/scan-leaks.sh --staged --root "$t/scan" >/dev/null 2>&1; then exit 1; fi
cp compat/guard-adapter.sh "$t/hooks/"
printf '{"tool":"read","args":{"filePath":"demo"}}' | bash "$t/hooks/guard-adapter.sh" opencode 2>/dev/null && exit 1
for f in install.sh skills/graphify/SKILL.md; do grep -q 'install graphifyy==0.9.130' "$f"; done
printf '{"tool_name":"Read","tool_input":{"file_path":"a/.env.example"}}' | hooks/guard.sh
jq -e '.permissions.deny | index("Read(**/.env.*)") == null' settings.json >/dev/null
if printf '{"tool_name":"Read","tool_input":{"file_path":"a/.env.example.local"}}' | hooks/guard.sh 2>/dev/null; then exit 1; fi
for suffix in prod qa backup; do
  jq -e --arg rule "Read(**/.env.$suffix)" '.permissions.deny|index($rule)' settings.json >/dev/null
done
grep -q 'claude.ai/install.ps1' install.sh
# Configuración anterior al registro. No duplicar el guard al actualizar.
jq '.hooks.PreToolUse[0].matcher = "Bash" | .permissions.deny += ["Read(.env.*)", "Read(**/.env.*)"]' settings.json > "$t/legacy"
echo '{}' > "$t/empty"
jq -es -f scripts/settings.jq "$t/legacy" "$t/empty" settings.json |
  jq -e '(.live.hooks.PreToolUse|length)==1 and (.live.permissions.deny|index("Read(.env.*)"))==null' >/dev/null
if command -v node >/dev/null; then
  cp compat/opencode-guard.js "$t/plugin.mjs"
  node --input-type=module - "$t/plugin.mjs" <<'JS'
const {AiLordkitGuard} = await import(process.argv[2]);
const before = (await AiLordkitGuard({}))["tool.execute.before"];
await before({tool:"edit"},{args:{}});
await import("node:assert/strict").then(({rejects}) => rejects(before({tool:"bash"},{args:{command:"pwd"}})));
JS
fi
# El comando de Codex debe funcionar bajo /bin/sh incluso en locale C.
sed -n '/^shell_path() {/,/^}/p' install.sh > "$t/quote"
source "$t/quote"
ruta="$t/á b"
test "$(sh -c "printf %s $(LC_ALL=C shell_path "$ruta")")" = "$ruta"
mkdir "$t/bin"
printf '#!/bin/sh\nexit 2\n' > "$t/bin/grep"
chmod +x "$t/bin/grep"
echo prueba > "$t/scan/demo"
if PATH="$t/bin:$PATH" scripts/scan-leaks.sh --root "$t/scan" >"$t/log" 2>&1; then exit 1; fi
# La sintaxis de Read es gitignore. Probar también sufijos no enumerados.
mkdir "$t/deny"
git -C "$t/deny" init -q
jq -r '.permissions.deny[] | select(startswith("Read(")) | .[5:-1]' settings.json >"$t/deny/.gitignore"
for suffix in prod qa backup e exa example.local otro; do
  git -C "$t/deny" check-ignore -q "sub/.env.$suffix"
done
if git -C "$t/deny" check-ignore -q sub/.env.example; then exit 1; fi
