#!/usr/bin/env bash
# scripts/check-skills.mjs: cada regla falla cuando debe, y lo válido pasa.
source "$(dirname "$0")/../aislar.sh" || exit 1
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
n=0

skill() { # $1 = encabezado, $2 = cuerpo
  rm -rf "$T/kit"; mkdir -p "$T/kit/skills/demo/references" "$T/kit/agents"
  : > "$T/kit/skills/demo/references/si.md"
  printf -- '---\n%s\n---\n%s\n' "$1" "$2" > "$T/kit/skills/demo/SKILL.md"
}
espera() { # $1 = regla o "pasa", $2 = caso
  local out rc=0
  out="$(node "$RAIZ/scripts/check-skills.mjs" --root "$T/kit" 2>&1)" || rc=$?
  n=$((n + 1))
  if [[ "$1" == pasa ]]; then
    if (( rc != 0 )); then echo "✗ $2: debía pasar: $out"; exit 1; fi
  elif (( rc != 1 )) || ! grep -qF "[$1]" <<<"$out"; then
    echo "✗ $2: debía fallar con [$1] (salió $rc): $out"; exit 1
  fi
}
largo() { printf "%$1s" '' | tr ' ' a; }
B='name: demo'

skill "$B"$'\ndescription: "Usar cuando: algo #1"\nmetadata:\n  version: "1"\n  tags:\n    - uno\n    - dos' 'Lee `references/si.md` y [esto](references/si.md#parte).'
espera pasa "encabezado con mapa y lista"
skill "$B"$'\ndescription: >\n  Texto: en varias\n  líneas' ''; espera pasa "bloque plegado"
skill "$B"$'\ndescription: Usar cuando: algo' ''; espera yaml "dos puntos sin comillas"
skill "$B"$'\ndescription: "sin cerrar' ''; espera yaml "comillas sin cerrar"
skill "$B"$'\ndescription: "hola" mundo' ''; espera yaml "texto tras las comillas"
skill "$B"$'\ndescription: [a, b' ''; espera yaml "lista sin cerrar"
skill "$B"$'\n  description: a' ''; espera yaml "sangría inesperada"
skill "$B"$'\ndescription: a\ndescription: b' ''; espera yaml "clave repetida"
skill "$B" ''; printf 'name: demo\n' > "$T/kit/skills/demo/SKILL.md"; espera yaml "sin encabezado"
skill $'name: otra\ndescription: a' ''; espera nombre "nombre distinto de la carpeta"
skill "$B" ''; espera descripcion "sin descripción"
skill "$B"$'\ndescription: '"$(largo 1024)" ''; espera pasa "1.024 caracteres"
skill "$B"$'\ndescription: '"$(largo 1025)" ''; espera descripcion "1.025 caracteres"
skill "$B"$'\ndescription: a' "$(largo 7950)"; espera pasa "menos de 8.000 bytes"
skill "$B"$'\ndescription: a' "$(largo 8000)"; espera tamano "más de 8.000 bytes"
skill "$B"$'\ndescription: a' 'Lee `references/no.md`.'; espera enlace "ruta que no existe"
skill "$B"$'\ndescription: a' '[x](references/no.md)'; espera enlace "enlace que no existe"
skill "$B"$'\ndescription: a' 'Ver `05-no.md`.'; espera enlace "guía numerada que no existe"
skill "$B"$'\ndescription: a' ''; printf -- '---\nname: x\ndescription: usa: esto\n---\n' > "$T/kit/agents/x.md"; espera yaml "agent con YAML inválido"
skill "$B"$'\ndescription: a' ''; mkdir -p "$T/kit/skills/graphify"
printf -- '---\nname: graphify\ndescription: a\n---\n' > "$T/kit/skills/graphify/SKILL.md"; espera tamano "excepción que ya no hace falta"

echo "✓ tests/skills/test.sh: $n casos"
