#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
s=$(mktemp -d)
trap 'rm -rf "$s"' EXIT
export HOME="$s" COPILOT_HOME="$s" CODEX_HOME="$s" CLAUDE_CONFIG_DIR="$s" CLAUDE_PRIVATE_DIR="$s" XDG_CONFIG_HOME="$s" GEMINI_CLI_HOME="$s"
bash tests/agentes/test.sh
bash tests/install/test.sh
test -z "$(ls -A "$s")"
