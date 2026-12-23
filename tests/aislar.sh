# Cada prueba define su HOME temporal. Ninguna ruta heredada debe prevalecer.
unset COPILOT_HOME CODEX_HOME CLAUDE_CONFIG_DIR CLAUDE_PRIVATE_DIR GEMINI_CLI_HOME \
  XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME OPENCODE_CONFIG OPENCODE_CONFIG_DIR \
  AI_LORDKIT_DIR AI_LORDKIT_PRIVATE NPM_CONFIG_USERCONFIG npm_config_userconfig GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
# Ninguna prueba descarga transitions.dev de Internet (se prueba en tests/transiciones).
export AI_LORDKIT_TRANSITIONS=0
