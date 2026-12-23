#!/usr/bin/env bash
# scripts/transitions-dev.sh — descarga, verifica e instala skills/transitions-dev
# desde Jakubantalik/transitions.dev en ~/.local/share/transitions-dev.
#
# Ningún archivo de transitions.dev vive en el repositorio de ai-lordkit: este script
# lo descarga directamente al equipo del usuario manteniendo su LICENSE.txt intacto.
#
# Uso:
#   scripts/transitions-dev.sh install    → descarga/verifica si no está ya instalado
#   scripts/transitions-dev.sh uninstall  → quita solo si fue instalado por ai-lordkit
#   scripts/transitions-dev.sh verify     → verifica que commit y huella estén bien definidos
#
# Variables:
#   AI_LORDKIT_TRANSITIONS=0        → omite la descarga e instalación
#   AI_LORDKIT_TRANSITIONS_URL      → URL alternativa del .tar.gz (solo para pruebas)
#   AI_LORDKIT_TRANSITIONS_SHA256   → huella SHA-256 esperada (solo para pruebas)
#   AI_LORDKIT_TRANSITIONS_COMMIT   → commit esperado (solo para pruebas)
#
# Compatible con bash 3.2 (macOS), Linux y Git Bash (Windows).

set -euo pipefail
umask 022

# ─── Fuente única de verdad (commit > 7 días + huella SHA-256 del contenido) ──
TRANSITIONS_REPO="Jakubantalik/transitions.dev"
TRANSITIONS_COMMIT="87f9d6d2f78d0a67a3bbde3cd3b7cf470c6f149b"
TRANSITIONS_SUBDIR="skills/transitions-dev"
TRANSITIONS_CONTENT_SHA256="4da83285e0f09dee3fe7fb4f5dc284e6fbf412450eb175d2f04e83950856bb44"

TRANSITIONS_DIR="$HOME/.local/share/transitions-dev"
MARKER_NAME=".ai-lordkit-managed"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
ok()   { printf '%b[✓]%b %s\n' "$GREEN" "$NC" "$*"; }
# A stderr: validate_archive devuelve el prefijo por stdout.
warn() { printf '%b[!]%b %s\n' "$YELLOW" "$NC" "$*" >&2; }
err()  { printf '%b[✗]%b %s\n' "$RED" "$NC" "$*" >&2; }

pick_tar() {
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      if [[ -x /usr/bin/tar ]]; then printf '%s' /usr/bin/tar; return 0; fi ;;
  esac
  command -v tar 2>/dev/null || return 1
}

pick_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "sha256sum"
  elif command -v shasum >/dev/null 2>&1; then
    printf '%s' "shasum"
  else
    return 1
  fi
}

sha256_stdin() {
  local tool="$1"
  if [[ "$tool" == sha256sum ]]; then
    sha256sum | awk '{print $1}' | tr -d '\r'
  else
    shasum -a 256 | awk '{print $1}' | tr -d '\r'
  fi
}

# «huella  ruta» (sin «./») de cada archivo; las rutas llegan separadas por NUL.
sha_lines() {
  local tool="$1"
  if [[ "$tool" == sha256sum ]]; then
    xargs -0 sha256sum
  else
    xargs -0 shasum -a 256
  fi | tr -d '\r' | sed 's/^\([0-9a-f]\{64\}\) [* ]\(\.\/\)\{0,1\}/\1  /'
}

# Lista determinista (rutas ordenadas con LC_ALL=C) del contenido de una carpeta,
# sin el marcador propio .ai-lordkit-managed.
list_hashes() {
  local dir="$1" tool="$2"
  (
    cd "$dir" || exit 1
    local count
    count="$(find . -type f ! -path "./$MARKER_NAME" | wc -l | tr -d ' ')"
    [[ "$count" -gt 0 ]] || exit 1
    find . -type f ! -path "./$MARKER_NAME" | LC_ALL=C sort | tr '\n' '\0' | sha_lines "$tool"
  )
}

hash_dir() {
  list_hashes "$1" "$2" | sha256_stdin "$2"
}

# Antes de reemplazar o borrar la carpeta gestionada: mueve a las copias del kit lo
# que no figure idéntico en la lista de lo descargado que guarda el marcador.
# Si algo no se puede mover devuelve 1 y el llamador no debe borrar nada.
preserve_user_files() {
  local tool="$1" dest="" f rel line
  while IFS= read -r -d '' f; do
    rel="${f#./}"
    if [[ ! -L "$TRANSITIONS_DIR/$rel" && -f "$TRANSITIONS_DIR/$rel" ]]; then
      line="$(cd "$TRANSITIONS_DIR" && printf '%s\0' "$f" | sha_lines "$tool")" || return 1
      grep -Fxq -- "$line" "$TRANSITIONS_DIR/$MARKER_NAME" && continue
    fi
    if [[ -z "$dest" ]]; then
      mkdir -p "$HOME/.claude-backups" || return 1
      dest="$(mktemp -d "$HOME/.claude-backups/$(date +%Y%m%d-%H%M%S)-transitions.XXXXXX")" || return 1
    fi
    mkdir -p "$(dirname "$dest/$rel")" || return 1
    mv "$TRANSITIONS_DIR/$rel" "$dest/$rel" || return 1
  done < <(cd "$TRANSITIONS_DIR" && find . ! -type d ! -path "./$MARKER_NAME" -print0)
  [[ -z "$dest" ]] || warn "transitions-dev: lo que añadiste o cambiaste se guardó en $dest"
}

read_marker_commit() {
  local marker="$1"
  awk -F= '$1 == "commit" { print $2; exit }' "$marker" 2>/dev/null | tr -d '\r'
}

# Valida el archivo .tar.gz ANTES de extraer nada: rechaza rutas absolutas, traversals,
# barras invertidas, unidades de Windows, enlaces simbólicos/duros y archivos especiales.
# Imprime en stdout el prefijo raíz único que contiene $TRANSITIONS_SUBDIR y escribe en
# $2 la lista exacta de miembros regulares a extraer.
validate_archive() {
  local archive="$1" members_out="$2" tar_bin="$3"
  local list_file verbose_file line mode prefix="" p
  list_file="$(dirname "$members_out")/tar-list.txt"
  verbose_file="$(dirname "$members_out")/tar-verbose.txt"

  "$tar_bin" -tzf "$archive" > "$list_file" 2>/dev/null || return 1
  "$tar_bin" -tvzf "$archive" > "$verbose_file" 2>/dev/null || return 1

  # 1. Revisar tipos de entrada en todo el archivo: solo archivos regulares (-) y carpetas (d).
  while IFS= read -r line; do
    line="${line%$'\r'}"
    [[ -n "$line" ]] || continue
    mode="${line%% *}"
    case "$mode" in
      -*|d*) ;;
      *) warn "transitions-dev: archivo rechazado (contiene enlace o entrada especial: $mode)"; return 1 ;;
    esac
  done < "$verbose_file"

  # 2. Revisar cada ruta en todo el archivo y recoger solo los archivos de $TRANSITIONS_SUBDIR.
  : > "$members_out"
  while IFS= read -r line; do
    line="${line%$'\r'}"
    [[ -n "$line" ]] || continue
    if [[ "$line" == */"$TRANSITIONS_SUBDIR"/*/-* || "$line" == */"$TRANSITIONS_SUBDIR"/-* ]]; then
      warn "transitions-dev: nombre no permitido (empieza por guion): $line"
      return 1
    fi
    case "$line" in
      /*|'~'*|[A-Za-z]:*|*\\*|..|../*|*/../*|*/..)
        warn "transitions-dev: archivo rechazado por ruta peligrosa: $line"
        return 1 ;;
    esac
    if [[ "$line" == */"$TRANSITIONS_SUBDIR"/* && "$line" != */ ]]; then
      p="${line%%/"$TRANSITIONS_SUBDIR"/*}"
      # El prefijo debe ser un solo segmento limpio (sin barras ni caracteres especiales)
      if [[ ! "$p" =~ ^[A-Za-z0-9._][A-Za-z0-9._-]*$ ]]; then
        warn "transitions-dev: prefijo inesperado en el archivo: $p"
        return 1
      fi
      if [[ -z "$prefix" ]]; then
        prefix="$p"
      elif [[ "$prefix" != "$p" ]]; then
        warn "transitions-dev: múltiples prefijos raíz en el archivo"
        return 1
      fi
      # Restringir los nombres de destino a caracteres seguros (evita globs en tar -T)
      if [[ ! "$line" =~ ^[A-Za-z0-9._][A-Za-z0-9._/-]*$ ]]; then
        warn "transitions-dev: nombre de archivo no permitido en $TRANSITIONS_SUBDIR: $line"
        return 1
      fi
      if [[ "${line##*/}" == "$MARKER_NAME" ]]; then
        warn "transitions-dev: nombre reservado en el archivo: $line"
        return 1
      fi
      printf '%s\n' "$line" >> "$members_out"
    fi
  done < "$list_file"

  if [[ -z "$prefix" || ! -s "$members_out" ]]; then
    warn "transitions-dev: el archivo no contiene $TRANSITIONS_SUBDIR"
    return 1
  fi
  printf '%s' "$prefix"
}

TMP_WORK=""
STAGE=""
cleanup() {
  [[ -n "$TMP_WORK" ]] && rm -rf "$TMP_WORK"
  [[ -n "$STAGE" ]] && rm -rf "$STAGE"
  return 0
}
trap cleanup EXIT

do_install() {
  if [[ "${AI_LORDKIT_TRANSITIONS:-1}" == "0" ]]; then
    ok "transitions-dev omitido (AI_LORDKIT_TRANSITIONS=0)"
    return 0
  fi

  local commit="${AI_LORDKIT_TRANSITIONS_COMMIT:-$TRANSITIONS_COMMIT}"
  local expected_sha="${AI_LORDKIT_TRANSITIONS_SHA256:-$TRANSITIONS_CONTENT_SHA256}"
  local url="${AI_LORDKIT_TRANSITIONS_URL:-https://codeload.github.com/${TRANSITIONS_REPO}/tar.gz/${commit}}"
  local short_commit="${commit:0:7}"

  local sha_tool tar_bin
  if ! sha_tool="$(pick_sha256)"; then
    warn "transitions-dev omitido: falta sha256sum o shasum (el resto del kit sigue igual)"
    return 0
  fi
  if ! tar_bin="$(pick_tar)"; then
    warn "transitions-dev omitido: falta tar (el resto del kit sigue igual)"
    return 0
  fi
  if ! command -v curl >/dev/null 2>&1; then
    warn "transitions-dev omitido: falta curl (el resto del kit sigue igual)"
    return 0
  fi

  # No pisar una copia propia del usuario ni seguir enlaces simbólicos.
  if [[ -L "$TRANSITIONS_DIR" ]]; then
    warn "transitions-dev: ~/.local/share/transitions-dev es un enlace simbólico; no se toca"
    return 0
  fi
  if [[ -e "$TRANSITIONS_DIR" && ! -f "$TRANSITIONS_DIR/$MARKER_NAME" ]]; then
    warn "transitions-dev: ya existe una copia propia en ~/.local/share/transitions-dev; no se pisa"
    return 0
  fi

  # Si ya está instalada la versión correcta y su huella coincide, no descarga.
  if [[ -d "$TRANSITIONS_DIR" && -f "$TRANSITIONS_DIR/$MARKER_NAME" ]]; then
    local cur_commit cur_sha
    cur_commit="$(read_marker_commit "$TRANSITIONS_DIR/$MARKER_NAME")"
    if [[ "$cur_commit" == "$commit" ]]; then
      cur_sha="$(hash_dir "$TRANSITIONS_DIR" "$sha_tool" 2>/dev/null || true)"
      if [[ "$cur_sha" == "$expected_sha" ]]; then
        ok "transitions-dev ($short_commit) ya instalado y verificado en ~/.local/share/transitions-dev"
        return 0
      fi
    fi
  fi

  # Carpeta temporal nueva para descargar, validar y extraer sin tocar el destino.
  local tmp_base="${TMPDIR:-/tmp}" tmp
  mkdir -p "$tmp_base"
  TMP_WORK="$(mktemp -d "${tmp_base%/}/ai-lordkit-transitions.XXXXXX")"
  tmp="$TMP_WORK"

  local archive="$tmp/repo.tar.gz"
  if ! curl -fsSL --connect-timeout 15 --max-time 120 --retry 1 "$url" > "$archive" 2>/dev/null; then
    warn "transitions-dev no se pudo descargar (sin red o GitHub no disponible); el resto del kit se instala igual"
    return 0
  fi

  local members="$tmp/members.txt" prefix
  if ! prefix="$(validate_archive "$archive" "$members" "$tar_bin")"; then
    warn "transitions-dev omitido: el archivo descargado no pasó las comprobaciones de seguridad; el resto del kit se instala igual"
    return 0
  fi

  mkdir -p "$tmp/extract"
  if ! "$tar_bin" -xzf "$archive" -C "$tmp/extract" -T "$members" 2>/dev/null; then
    warn "transitions-dev no se pudo extraer; el resto del kit se instala igual"
    return 0
  fi

  local extracted="$tmp/extract/$prefix/$TRANSITIONS_SUBDIR"
  if [[ ! -d "$extracted" || -L "$extracted" ]]; then
    warn "transitions-dev: carpeta extraída inválida; el resto del kit se instala igual"
    return 0
  fi

  # Comprobación posterior a la extracción: sin enlaces ni archivos especiales.
  if [[ -n "$(find "$extracted" -type l 2>/dev/null)" ]] || \
     [[ -n "$(find "$extracted" ! -type f ! -type d 2>/dev/null)" ]]; then
    warn "transitions-dev rechazado: contiene enlaces simbólicos o archivos especiales; el resto del kit se instala igual"
    return 0
  fi

  # Quitar permisos de ejecución: son datos de referencia, nunca se ejecuta nada.
  find "$extracted" -type d -exec chmod 755 {} +
  find "$extracted" -type f -exec chmod 644 {} +

  if [[ ! -f "$extracted/LICENSE.txt" ]]; then
    warn "transitions-dev rechazado: falta LICENSE.txt en la descarga; el resto del kit se instala igual"
    return 0
  fi

  local actual_sha
  actual_sha="$(hash_dir "$extracted" "$sha_tool" 2>/dev/null || true)"
  if [[ "$actual_sha" != "$expected_sha" ]]; then
    warn "transitions-dev rechazado: huella SHA-256 distinta (esperada ${expected_sha:0:12}…, obtenida ${actual_sha:0:12}…); el resto del kit se instala igual"
    return 0
  fi

  # Escribir marcador de propiedad después de verificar la huella del contenido.
  cat > "$extracted/$MARKER_NAME" <<EOF
commit=$commit
sha256=$expected_sha
source=https://github.com/$TRANSITIONS_REPO
EOF
  list_hashes "$extracted" "$sha_tool" >> "$extracted/$MARKER_NAME"
  chmod 644 "$extracted/$MARKER_NAME"

  # Colocación atómica en el mismo sistema de archivos: nunca queda a medias.
  mkdir -p "$HOME/.local/share"
  STAGE="$(mktemp -d "$HOME/.local/share/.transitions-dev.stage.XXXXXX")"
  cp -R "$extracted/." "$STAGE/"
  chmod 755 "$STAGE"

  local prev=""
  if [[ -d "$TRANSITIONS_DIR" && -f "$TRANSITIONS_DIR/$MARKER_NAME" ]]; then
    prev="$HOME/.local/share/.transitions-dev.prev.$$"
    rm -rf "$prev"
    if ! preserve_user_files "$sha_tool"; then
      warn "transitions-dev: no se pudieron guardar tus cambios; no se reemplaza"
      return 0
    fi
    mv "$TRANSITIONS_DIR" "$prev"
  fi
  if mv "$STAGE" "$TRANSITIONS_DIR"; then
    STAGE=""
    [[ -n "$prev" ]] && rm -rf "$prev"
    ok "transitions-dev ($short_commit) instalado y verificado en ~/.local/share/transitions-dev"
  else
    [[ -n "$prev" && ! -e "$TRANSITIONS_DIR" ]] && mv "$prev" "$TRANSITIONS_DIR" || true
    warn "transitions-dev: no se pudo mover a ~/.local/share/transitions-dev; el resto del kit se instala igual"
  fi
  return 0
}

do_uninstall() {
  if [[ -L "$TRANSITIONS_DIR" ]]; then
    warn "transitions-dev: ~/.local/share/transitions-dev es un enlace simbólico; no se borra"
    return 0
  fi
  if [[ ! -e "$TRANSITIONS_DIR" ]]; then
    return 0
  fi
  if [[ ! -f "$TRANSITIONS_DIR/$MARKER_NAME" ]]; then
    warn "transitions-dev: copia propia en ~/.local/share/transitions-dev; no se borra"
    return 0
  fi
  local sha_tool
  if ! sha_tool="$(pick_sha256)" || ! preserve_user_files "$sha_tool"; then
    warn "transitions-dev: no se pudieron guardar tus cambios; no se borra"
    return 0
  fi
  rm -rf "$TRANSITIONS_DIR"
  ok "transitions-dev quitado de ~/.local/share/transitions-dev"
}

do_verify() {
  if [[ ! "$TRANSITIONS_COMMIT" =~ ^[0-9a-f]{40}$ ]]; then
    err "TRANSITIONS_COMMIT inválido en scripts/transitions-dev.sh"
    return 1
  fi
  if [[ ! "$TRANSITIONS_CONTENT_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
    err "TRANSITIONS_CONTENT_SHA256 inválido en scripts/transitions-dev.sh"
    return 1
  fi
  ok "transitions-dev fijado a ${TRANSITIONS_COMMIT:0:7} con huella SHA-256"
}

check_backups() {
  local root="$HOME/.claude-backups" managed backups
  [[ -d "$TRANSITIONS_DIR" && ! -L "$TRANSITIONS_DIR" ]] || return 0
  [[ -e "$root" || -L "$root" ]] || return 0
  if ! managed="$(cd -P "$TRANSITIONS_DIR" && pwd -P)" ||
     ! backups="$(cd -P "$root" && pwd -P)"; then
    err "transitions-dev: no se pudo verificar la ruta de ~/.claude-backups" >&2
    return 1
  fi
  if [[ "$backups" == "$managed" || "$backups" == "$managed/"* ]]; then
    err "transitions-dev: ~/.claude-backups debe estar fuera de $managed. No se modificó nada." >&2
    return 1
  fi
}

case "${1:-install}" in
  check-backups) check_backups ;;
  install)   check_backups; do_install ;;
  uninstall) check_backups; do_uninstall ;;
  verify)    do_verify ;;
  *) err "Uso: $0 [install|uninstall|verify|check-backups]"; exit 1 ;;
esac
