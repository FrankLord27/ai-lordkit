#!/usr/bin/env bash
source "$(dirname "$0")/../aislar.sh" || exit 1
# Windows: instala en un HOME con espacios y EJECUTA los comandos registrados como los lanza cada
# CLI (cmd, PowerShell, Git Bash) con un PATH sin coreutils. Fuera de Windows no hace nada.
# Uso: ./tests/agentes/test-windows-launch.sh  (sale con 1 si algo falla)
set -u
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) ;; *) echo "windows-launch: omitido (no es Windows)"; exit 0 ;; esac
KIT="$(cd "$(dirname "$0")/../.." && pwd)"
JQ="$(type -P jq)"; JQDIR="$(dirname "$JQ"):$(dirname "$(type -P git)")"

base="$(mktemp -d)"; trap 'rm -rf "$base"' EXIT
H="$base/con espacio"; bin="$base/bin"
mkdir -p "$H/.codex" "$H/.gemini/antigravity-cli" "$H/.gemini/config" "$H/.copilot/hooks" \
         "$H/.claude/hooks" "$H/.claude/skills/brechas/scripts" "$H/proj" "$bin"

HOME="$H" XDG_CONFIG_HOME="$H/.config" CLAUDE_YES=1 CLAUDE_PRIVATE_DIR="$H/sin-capa" PATH="/usr/bin:/bin:$JQDIR" \
  bash "$KIT/install.sh" agentes codex antigravity copilot >"$base/log" 2>&1 || { cat "$base/log"; exit 1; }
# Claude Code: los mismos archivos que copia install.sh; su comando sale de settings.json.
cp "$KIT/hooks/guard.sh" "$KIT/hooks/supply-guard.sh" "$H/.claude/hooks/"
cp "$KIT/skills/brechas/scripts/privacidad.mjs" "$H/.claude/skills/brechas/scripts/"
chmod +x "$H/.claude/hooks/"*.sh
cp "$KIT/settings.json" "$H/.claude/settings.json"

printf '#!/bin/sh\ncase "$3" in registry) echo https://registry.npmjs.org/ ;; *) echo undefined ;; esac\n' > "$bin/pnpm"
chmod +x "$bin/pnpm"
echo '{"name":"x","version":"1.0.0"}' > "$H/proj/package.json"

KIT_HOME="$(cygpath -w "$H")" KIT_BIN="$(cygpath -w "$bin")" KIT_JQ="$(cygpath -w "$(dirname "$JQ")")" \
KIT_GIT="$(cygpath -w /)" KIT_FIXTURES="$(cygpath -m "$KIT/tests/brechas/guard")" \
  node "$KIT/tests/agentes/windows-launch.mjs"
