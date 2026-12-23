#!/usr/bin/env bash
# copiar-plantilla.sh — copia templates/app-web a un destino nuevo. Lo usa /new-project.
# Funciona desde cualquier carpeta: la plantilla se busca junto a este script.
#
# Uso: scripts/copiar-plantilla.sh <destino>
#
# No copia dependencias, compilados ni archivos de entorno locales (solo el .example).
# Sale con 1 sin tocar nada si el destino existe y no está vacío.
set -euo pipefail

[[ $# -eq 1 && -n "$1" ]] || { echo "Uso: $0 <destino>" >&2; exit 2; }
origen="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/templates/app-web"
destino="$1"
[[ -f "$origen/package.json" ]] || { echo "✗ Falta la plantilla en $origen: reinstala el kit" >&2; exit 1; }
if [[ -e "$destino" || -L "$destino" ]]; then
  if [[ ! -d "$destino" || -n "$(ls -A "$destino")" ]]; then
    echo "✗ $destino ya existe y no está vacío: no lo toco" >&2; exit 1
  fi
fi

mkdir -p "$destino"
destino="$(cd "$destino" && pwd)"
cd "$origen"
find . \( -name node_modules -o -name .next -o -name .turbo -o -name dist -o -name .mail -o -name .ssh \) -prune -o \
  -type f ! -name '*.pem' ! -name '*.key' ! -name '*.p12' ! -name 'id_rsa*' ! -name 'id_ed25519*' \
  ! \( -name '.env*' ! -name '.env.example' \) -print0 |
  while IFS= read -r -d '' f; do
    mkdir -p "$destino/$(dirname "$f")"
    cp -p "$f" "$destino/$f"
  done
echo "✓ Plantilla copiada en $destino"
