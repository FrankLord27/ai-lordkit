#!/usr/bin/env bash
# Hook PreToolUse (Bash), opcional: antes de instalar o ejecutar un paquete de npm
# (pnpm add, npm install, yarn add, bun add, npx, pnpm dlx, bunx) revisa cada paquete pedido:
#   - versión marcada como maliciosa en OSV.dev (MAL-*)  → bloquea (exit 2)
#   - versión publicada hace menos de N días (7)          → pide confirmación (o bloquea en --codex)
#   - sin red avisa, sin herramientas pide confirmación (o bloquea en --codex)
# Se desactiva con AI_LORDKIT_SUPPLY_GUARD=0 en "env" de settings.json (o en el entorno). Apagado no hace nada.
# Fuentes: registry.npmjs.org (dist-tags), deps.dev (fecha de publicación), OSV.dev (avisos).

[[ "${AI_LORDKIT_SUPPLY_GUARD:-1}" == 1 ]] || exit 0
codex=0
[[ "${1:-}" == --codex ]] && codex=1
duda() {
  if ((codex)); then
    echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"No se pudo determinar el registro. Confirma la procedencia del paquete (Codex no admite confirmación interactiva en PreToolUse; ejecútalo a mano si ya lo verificaste)."}}'
  else
    echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"No se pudo determinar el registro. Confirma la procedencia del paquete."}}'
  fi
  exit 0
}
command -v jq >/dev/null 2>&1 || duda
# Windows (Git Bash): jq.exe termina las líneas en CRLF; se quita el \r para que `read` y las comparaciones no fallen.
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) jq() { command jq "$@" | tr -d '\r'; return "${PIPESTATUS[0]}"; } ;; esac


dias="${AI_LORDKIT_SUPPLY_DAYS:-7}"
input=$(cat)
tool=$(jq -r '(.tool_name | strings) // empty' <<<"$input" 2>/dev/null) || exit 0
[[ "$tool" == Bash ]] || exit 0
cmd=$(jq -r '(.tool_input | objects | .command | strings) // empty' <<<"$input" 2>/dev/null) || exit 0
[[ -n "$cmd" ]] || exit 0
grep -Eq '(^|[^A-Za-z0-9_-])(npx|pnpx|bunx|dlx|add|install|i|exec|x)([^A-Za-z0-9_-]|$)' <<<"$cmd" || exit 0

# ── red (o fixtures en tests) ──────────────────────────────────────────────
safe() { local s="${1//\//__}"; echo "${s//@/_}"; }
dist_tags() {
  if [[ -n "${SUPPLY_GUARD_FIXTURES:-}" ]]; then cat "$SUPPLY_GUARD_FIXTURES/tags-$(safe "$1").json" 2>/dev/null
  else curl -fsS -m 6 "https://registry.npmjs.org/-/package/${1/\//%2f}/dist-tags" 2>/dev/null; fi
}
publicado() {
  if [[ -n "${SUPPLY_GUARD_FIXTURES:-}" ]]; then cat "$SUPPLY_GUARD_FIXTURES/depsdev-$(safe "$1")-$2.json" 2>/dev/null
  else curl -fsS -m 6 "https://api.deps.dev/v3/systems/npm/packages/${1/\//%2F}/versions/$2" 2>/dev/null; fi
}
osv() {
  if [[ -n "${SUPPLY_GUARD_FIXTURES:-}" ]]; then cat "$SUPPLY_GUARD_FIXTURES/osv-$(safe "$1")-$2.json" 2>/dev/null
  else
    curl -fsS -m 6 -H 'content-type: application/json' https://api.osv.dev/v1/query \
      -d "$(jq -cn --arg n "$1" --arg v "$2" '{package:{name:$n,ecosystem:"npm"},version:$v}')" 2>/dev/null
  fi
}

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
privacidad=""
for _p in \
  "$script_dir/../skills/brechas/scripts/privacidad.mjs" \
  "$script_dir/privacidad.mjs" \
  "${HOME:-}/.agents/skills/brechas/scripts/privacidad.mjs"; do
  if [[ -f "$_p" ]]; then privacidad="$_p"; break; fi
done

ahora="${SUPPLY_GUARD_NOW:-$(date +%s)}"
malos=(); nuevos=(); incompleto=0
aviso() { echo '{"systemMessage":"supply-guard: no se comprobó todo. Verifica la conexión y ejecuta /brechas."}'; }
incierto=0; externo=0
revisar() {
  local estado s rest name ver tag datos ids ts
  [[ -n "$dir" && -n "$privacidad" ]] || { incierto=1; return; }
  [[ -n "${SUPPLY_GUARD_FIXTURES:-}" ]] || command -v curl >/dev/null 2>&1 || { incierto=1; return; }
  estado=$(node "$privacidad" "$dir" "$manager" "$registry" "${specs[@]}" 2>/dev/null) || { incierto=1; return; }
  for s in "${specs[@]}"; do
    if [[ "$s" == @* ]]; then rest="${s:1}"; name="@${rest%%@*}"; [[ "$rest" == *@* ]] && ver="${rest#*@}" || ver=""
    else name="${s%%@*}"; [[ "$s" == *@* ]] && ver="${s#*@}" || ver=""; fi
    [[ "$name" =~ ^(@[a-zA-Z0-9._-]+/)?[a-zA-Z0-9._-]+$ ]] || continue
    if [[ -z "$ver" && "$seg" =~ ^(npx|npm[[:space:]]+(exec|x))[[:space:]] && -f "$dir/node_modules/.bin/$name" ]]; then continue; fi
    grep -Fxq -- "privado $name" <<<"$estado" && continue
    if grep -Fxq -- "externo $name" <<<"$estado"; then externo=1; continue; fi
    grep -Fxq -- "publico $name" <<<"$estado" || { incierto=1; continue; }
    # Rango o tag → la versión del tag (o latest). Un rango se aproxima con latest.
    if ! [[ "$ver" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$ ]]; then
      tag="$ver"; [[ "$tag" =~ ^[A-Za-z][A-Za-z0-9._-]*$ ]] || tag=latest
      ver=$(dist_tags "$name" | jq -r --arg t "$tag" '.[$t] // .latest // empty' 2>/dev/null)
      [[ -n "$ver" ]] || { incompleto=1; continue; }
    fi
    datos=$(osv "$name" "$ver") || incompleto=1
    ids=$(jq -r '[.vulns[]?.id | select(startswith("MAL-"))] | join(", ")' <<<"$datos" 2>/dev/null) || incompleto=1
    [[ -n "$ids" ]] && malos+=("$name@$ver ($ids)")
    ts=$(publicado "$name" "$ver" | jq -r '.publishedAt // empty | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601' 2>/dev/null)
    [[ -n "$ts" ]] || incompleto=1
    if [[ "$ts" =~ ^[0-9]+$ ]] && (( ahora - ts < dias * 86400 )); then
      nuevos+=("$name@$ver (publicada el $(jq -rn --argjson t "$ts" '$t | todate[0:10]'))")
    fi
  done
}

# ── paquetes pedidos ────────────────────────────────────────────────────────
cwd=$(jq -r '(.cwd | strings) // empty' <<<"$input" 2>/dev/null) || cwd=""
if command -v cygpath >/dev/null 2>&1 && [[ -n "$cwd" ]]; then cwd=$(cygpath -u "$cwd" 2>/dev/null || printf '%s' "$cwd"); fi
cwd=${cwd:-$PWD}
exportado=""
spec_ok() { [[ -n "$1" && "$1" != [./~]* && "$1" != *:* ]]; }
set -f
while IFS= read -r seg; do
  seg=$(tr -d "\042\047" <<<"$seg")
  seg="${seg#"${seg%%[![:space:]]*}"}"
  read -r -a w <<<"$seg"
  i=0
  while [[ ${i} -lt ${#w[@]} && ( "${w[$i]}" == *=* || "${w[$i]}" == sudo || "${w[$i]}" == env ) ]]; do i=$((i+1)); done  # FOO=1 cmd, sudo cmd
  prog="${w[$i]:-}"; prog="${prog##*/}"
  if [[ "$prog" == export ]]; then
    for arg in "${w[@]}"; do
      case "$arg" in npm_config_registry=*|NPM_CONFIG_REGISTRY=*) exportado="${arg#*=}" ;; esac
    done
    continue
  fi
  if [[ "$prog" == cd || "$prog" == pushd ]]; then
    if [[ ${#w[@]} != 2 ]] || ! cwd=$(cd "$cwd" && cd -- "${w[1]}" && pwd); then
      incierto=1; cwd=""
    fi
    continue
  fi
  # Opciones antes del subcomando (pnpm --filter api add x, npm -w web i x)
  j=$((i+1))
  while (( j < ${#w[@]} )) && [[ "${w[$j]}" == -* ]]; do
    case "${w[$j]}" in
      --filter|-F|--dir|-C|--prefix|--workspace|--cwd|--registry) j=$((j+1)) ;;
      -w) [[ "$prog" == npm ]] && j=$((j+1)) ;;  # en npm -w lleva valor; en pnpm no
    esac
    j=$((j+1))
  done
  sub="${w[$j]:-}"
  modo=""
  case "$prog" in
    npx|pnpx|bunx) modo=uno; i=$((i+1)) ;;
    pnpm|yarn)
      case "$sub" in
        dlx) modo=uno ;;
        add|install|i) modo=todos ;;
      esac
      i=$((j+1)) ;;
    npm)
      case "$sub" in
        exec|x) modo=uno ;;
        install|i|add|isntall) modo=todos ;;
      esac
      i=$((j+1)) ;;
    bun)
      case "$sub" in add|install|i) modo=todos ;; esac
      i=$((j+1)) ;;
  esac
  [[ -n "$modo" ]] || continue
  specs=()
  dir=$cwd
  registry=$exportado
  case "$prog" in npx) manager=npm ;; pnpx) manager=pnpm ;; bunx) manager=bun ;; *) manager=$prog ;; esac
  for ((q=0;q<${#w[@]};q++)); do
    case "${w[q]}" in
      --registry=*|npm_config_registry=*|NPM_CONFIG_REGISTRY=*) registry="${w[q]#*=}" ;;
      --registry) registry="${w[q+1]:-}"; [[ -n "$registry" ]] || dir="" ;;
      --dir|-C|--cwd|--prefix) dir=$(cd "$cwd" && cd -- "${w[q+1]}" && pwd) || dir="" ;;
    esac
  done
  while (( i < ${#w[@]} )); do
    a="${w[$i]}"
    case "$a" in
      --) ;;
      -p|--package) i=$((i+1)); spec_ok "${w[$i]:-}" && specs+=("${w[$i]}") ;;
      --package=*) spec_ok "${a#--package=}" && specs+=("${a#--package=}") ;;
      --filter|-F|--dir|-C|--registry|--prefix|--workspace|--config|--cwd) i=$((i+1)) ;;
      -w) [[ "$prog" == npm ]] && i=$((i+1)) ;;
      -*) ;;
      *)
        spec_ok "$a" && specs+=("$a")
        [[ "$modo" == uno ]] && break ;;
    esac
    i=$((i+1))
  done
  (( ${#specs[@]} )) && revisar
done < <(sed -E 's/(&&|\|\||;|\|)/\n/g' <<<"$cmd")
set +f

if (( ${#malos[@]} )); then
  printf 'supply-guard BLOQUEÓ este comando: OSV.dev marca como malicioso %s. No lo instales; revisa https://osv.dev y corre /brechas.\n' "$(IFS=';'; echo "${malos[*]}")" >&2
  exit 2
fi
((incierto)) && duda
if (( ${#nuevos[@]} )); then
  if ((codex)); then
    razon="supply-guard BLOQUEÓ este comando en Codex: paquete publicado hace menos de $dias días: $(IFS=';'; echo "${nuevos[*]}"). Codex no admite confirmación interactiva (ask) en PreToolUse; revisa el paquete y ejecútalo a mano o ajusta AI_LORDKIT_SUPPLY_DAYS si lo verificaste."
    jq -cn --arg r "$razon" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"deny",permissionDecisionReason:$r}}'
  else
    razon="supply-guard: paquete publicado hace menos de $dias días: $(IFS=';'; echo "${nuevos[*]}"). Los paquetes recién publicados son el vector típico de ataques de supply chain. ¿Seguro que la quieres ya?"
    jq -cn --arg r "$razon" '{hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:"ask",permissionDecisionReason:$r}}'
  fi
elif ((externo)); then
  echo '{"systemMessage":"supply-guard: registro externo no verificado. No se enviaron sus nombres a servicios públicos."}'
elif ((incompleto)); then aviso
fi
exit 0
