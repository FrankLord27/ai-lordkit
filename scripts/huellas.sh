#!/usr/bin/env bash
# compat/publicados.sha256: huellas de todas las versiones publicadas de agents y comandos.
# Con ella, `update` distingue un archivo viejo del kit de uno que editaste cuando falta su registro.
#
#   scripts/huellas.sh          → falla si falta la versión actual de algún archivo (CI)
#   scripts/huellas.sh --write  → añade las que falten (nunca borra las anteriores)
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
LISTA=compat/publicados.sha256
faltan=()
for f in agents/*.md commands/*.md; do
  h="$({ sha256sum < "$f" 2>/dev/null || shasum -a 256 < "$f"; } | cut -d' ' -f1)  $f"
  grep -qxF "$h" "$LISTA" || faltan+=("$h")
done
if (( ${#faltan[@]} == 0 )); then echo "✓ huellas: todas las versiones actuales están en $LISTA"; exit 0; fi
if [[ "${1:-}" == --write ]]; then
  printf '%s\n' "${faltan[@]}" >> "$LISTA"; echo "✓ huellas: ${#faltan[@]} añadida(s) a $LISTA"; exit 0
fi
printf '  %s\n' "${faltan[@]}" >&2
echo "✗ huellas: faltan ${#faltan[@]} en $LISTA. Corre: scripts/huellas.sh --write" >&2
exit 1
