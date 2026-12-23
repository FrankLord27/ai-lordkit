#!/usr/bin/env bash
# Prueba la instalación, idempotencia, seguridad y desinstalación de transitions-dev
# en un HOME temporal con Claude, Codex, Antigravity y Copilot CLI usando únicamente
# un servidor HTTP local y archivos sintéticos (sin copiar nada de transitions.dev).
#
# Uso: ./tests/transiciones/test.sh  (sale con 1 si algo falla)

set -u

# Aislamiento estricto: ninguna variable de entorno del usuario debe prevalecer.
unset COPILOT_HOME CODEX_HOME CLAUDE_CONFIG_DIR CLAUDE_PRIVATE_DIR GEMINI_HOME GEMINI_CLI_HOME \
  XDG_CONFIG_HOME XDG_DATA_HOME XDG_CACHE_HOME XDG_STATE_HOME OPENCODE_CONFIG OPENCODE_CONFIG_DIR \
  AI_LORDKIT_DIR AI_LORDKIT_PRIVATE AI_LORDKIT_TRANSITIONS AI_LORDKIT_TRANSITIONS_URL \
  AI_LORDKIT_TRANSITIONS_SHA256 AI_LORDKIT_TRANSITIONS_COMMIT \
  NPM_CONFIG_USERCONFIG npm_config_userconfig GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE

KIT="$(cd "$(dirname "$0")/../.." && pwd)"
CACHE_BASE="${HOME}/.cache"
mkdir -p "$CACHE_BASE"
WORK="$(mktemp -d "${CACHE_BASE}/ai-lordkit-test-trans.XXXXXX")"
TMP_RUN="$WORK/tmp"
mkdir -p "$TMP_RUN"
export TMPDIR="$TMP_RUN"

SERVER_PID=""
cleanup() {
  if [[ -n "${SERVER_PID:-}" ]]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

fail=0
check() {
  if eval "$2"; then
    echo "ok   $1"
  else
    echo "FALLA $1"
    fail=1
  fi
}

pick_tar() {
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      if [[ -x /usr/bin/tar ]]; then printf '%s' /usr/bin/tar; return 0; fi ;;
  esac
  command -v tar
}

pick_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    printf '%s' "sha256sum"
  else
    printf '%s' "shasum"
  fi
}

hash_dir_test() {
  local dir="$1" tool
  tool="$(pick_sha256)"
  (
    cd "$dir" || exit 1
    if [[ "$tool" == sha256sum ]]; then
      find . -type f ! -name '.ai-lordkit-managed' | sed 's|^\./||' | LC_ALL=C sort \
        | tr '\n' '\0' | xargs -0 sha256sum | tr -d '\r' \
        | sed 's/^\([0-9a-f]\{64\}\) [* ]/\1  /' | sha256sum | awk '{print $1}' | tr -d '\r'
    else
      find . -type f ! -name '.ai-lordkit-managed' | sed 's|^\./||' | LC_ALL=C sort \
        | tr '\n' '\0' | xargs -0 shasum -a 256 | tr -d '\r' \
        | sed 's/^\([0-9a-f]\{64\}\) [* ]/\1  /' | shasum -a 256 | awk '{print $1}' | tr -d '\r'
    fi
  )
}

TAR_BIN="$(pick_tar)"
# Sin claude, pnpm ni uv: la prueba no toca plugins ni descarga dependencias.
KIT_PATH="/usr/bin:/bin:$(dirname "$(command -v jq)"):$(dirname "$(command -v git)")"
# En Git Bash cada instalación completa tarda ~3 min (ya la prueban tests/install y tests/agentes):
# allí solo se ejecuta el paso de transiciones (descarga fijada y rutas) y la desinstalación.
FULL=1
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) FULL=0 ;; esac
CMD_UPDATE=update CMD_AGENTES=agentes
(( FULL )) || { CMD_UPDATE=transitions; CMD_AGENTES=transitions; }
FAKE_COMMIT="1111111111111111111111111111111111111111"
SERVE="$WORK/serve"
mkdir -p "$SERVE"

# ─── 1. Construir tarballs sintéticos de prueba (contenido 100% inventado) ───
SRC_OK="$WORK/src-ok/demo-repo-$FAKE_COMMIT/skills/transitions-dev"
mkdir -p "$SRC_OK"
printf 'Licencia de prueba sintetica.\n' > "$SRC_OK/LICENSE.txt"
printf ':root { --demo-dur: 150ms; }\n' > "$SRC_OK/_root.css"
printf '# Demo skill\n' > "$SRC_OK/SKILL.md"
printf '# Demo skeleton\n' > "$SRC_OK/14-skeleton-reveal.md"
printf 'echo nunca-ejecutar\n' > "$SRC_OK/helper.txt"
chmod +x "$SRC_OK/helper.txt"
EXPECTED_SHA="$(hash_dir_test "$SRC_OK")"
"$TAR_BIN" -czf "$SERVE/good.tar.gz" -C "$WORK/src-ok" "demo-repo-$FAKE_COMMIT"

# Tarball con huella alterada (un byte distinto)
SRC_BADHASH="$WORK/src-badhash/demo-repo-$FAKE_COMMIT/skills/transitions-dev"
mkdir -p "$SRC_BADHASH"
cp -R "$SRC_OK/." "$SRC_BADHASH/"
printf '# Alterado\n' >> "$SRC_BADHASH/14-skeleton-reveal.md"
"$TAR_BIN" -czf "$SERVE/badhash.tar.gz" -C "$WORK/src-badhash" "demo-repo-$FAKE_COMMIT"

# Contenido correcto más un marcador anidado que no debe colarse fuera de la huella
SRC_MARK="$WORK/src-mark/demo-repo-$FAKE_COMMIT/skills/transitions-dev"
mkdir -p "$SRC_MARK/sub"
cp -R "$SRC_OK/." "$SRC_MARK/"
printf 'sin verificar\n' > "$SRC_MARK/sub/.ai-lordkit-managed"
"$TAR_BIN" -czf "$SERVE/marker.tar.gz" -C "$WORK/src-mark" "demo-repo-$FAKE_COMMIT"

# Contenido correcto más un archivo con nombre de opción (se colaría fuera de la huella)
SRC_OPTF="$WORK/src-optf/demo-repo-$FAKE_COMMIT/skills/transitions-dev"
mkdir -p "$SRC_OPTF"
cp -R "$SRC_OK/." "$SRC_OPTF/"
printf 'sin verificar\n' > "$SRC_OPTF/--text"
"$TAR_BIN" -czf "$SERVE/optfile.tar.gz" -C "$WORK/src-optf" "demo-repo-$FAKE_COMMIT"

# Tarballs maliciosos: ruta con ../, ruta absoluta y enlace simbólico (generados con Node/gzip)
node - "$SERVE" "$FAKE_COMMIT" <<'NODE'
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const serveDir = process.argv[2];
const commit = process.argv[3];

function tarEntry(name, content, typeflag = '0', linkname = '') {
  const data = Buffer.isBuffer(content) ? content : Buffer.from(content || '', 'utf8');
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(typeflag, 156, 1, 'ascii');
  if (linkname) header.write(linkname, 157, 100, 'utf8');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i];
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  const pad = (512 - (data.length % 512)) % 512;
  return Buffer.concat([header, data, Buffer.alloc(pad, 0)]);
}

function writeTarGz(outPath, entries) {
  const tarBuf = Buffer.concat([...entries, Buffer.alloc(1024, 0)]);
  fs.writeFileSync(outPath, zlib.gzipSync(tarBuf));
}

const p = `demo-repo-${commit}/skills/transitions-dev`;
writeTarGz(path.join(serveDir, 'traversal.tar.gz'), [
  tarEntry(`${p}/LICENSE.txt`, 'ok\n'),
  tarEntry(`${p}/../../../escaped.txt`, 'pwned\n'),
]);
writeTarGz(path.join(serveDir, 'absolute.tar.gz'), [
  tarEntry(`${p}/LICENSE.txt`, 'ok\n'),
  tarEntry('/tmp/ai-lordkit-escaped.txt', 'pwned\n'),
]);
writeTarGz(path.join(serveDir, 'symlink.tar.gz'), [
  tarEntry(`${p}/LICENSE.txt`, 'ok\n'),
  tarEntry(`${p}/link.md`, '', '2', '/etc/passwd'),
]);
writeTarGz(path.join(serveDir, 'dash.tar.gz'), [
  tarEntry('-demo/skills/transitions-dev/LICENSE.txt', 'ok\n'),
]);
NODE

# ─── 2. Servidor HTTP local con contador de descargas ────────────────────────
PORT_FILE="$WORK/port"
COUNT_FILE="$WORK/count"
echo 0 > "$COUNT_FILE"

node - "$SERVE" "$PORT_FILE" "$COUNT_FILE" <<'NODE' &
const http = require('http');
const fs = require('fs');
const path = require('path');

const [serveDir, portFile, countFile] = process.argv.slice(2);
let count = 0;

const srv = http.createServer((req, res) => {
  const clean = path.basename((req.url || '').split('?')[0]);
  // Solo cuentan las descargas: el sistema (o un IDE) puede sondear «/».
  if (!clean.endsWith('.tar.gz')) {
    res.writeHead(404);
    res.end();
    return;
  }
  count += 1;
  fs.writeFileSync(countFile, String(count));
  if (clean === 'down.tar.gz') {
    res.writeHead(503);
    res.end('unavailable');
    return;
  }
  const full = path.join(serveDir, clean);
  if (!fs.existsSync(full)) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/gzip' });
  fs.createReadStream(full).pipe(res);
});

srv.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(portFile, String(srv.address().port));
});
NODE
SERVER_PID=$!

for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  [[ -s "$PORT_FILE" ]] && break
  sleep 0.1
done
PORT="$(cat "$PORT_FILE")"
BASE_URL="http://127.0.0.1:$PORT"

# Helper para crear un HOME temporal con las cuatro CLIs (Claude, Codex, Antigravity, Copilot)
new_home() {
  local h="$WORK/$1"
  rm -rf "$h"
  mkdir -p "$h/.claude" "$h/.codex" "$h/.gemini/antigravity-cli" "$h/.gemini/config/skills" "$h/.copilot/hooks"
  echo '{}' > "$h/.claude/settings.json"
  printf '%s' "$h"
}

run_kit() { # $1 = HOME, $2 = url, $3 = sha, resto = args de install.sh
  local h="$1" url="$2" sha="$3"; shift 3
  HOME="$h" SHELL=/bin/bash CLAUDE_YES=1 CLAUDE_PRIVATE_DIR="$h/sin-capa" \
    TMPDIR="$TMP_RUN" PATH="$KIT_PATH" \
    AI_LORDKIT_TRANSITIONS_COMMIT="$FAKE_COMMIT" \
    AI_LORDKIT_TRANSITIONS_URL="$url" \
    AI_LORDKIT_TRANSITIONS_SHA256="$sha" \
    bash "$KIT/install.sh" "$@" >"$h/log" 2>&1
}

# ─── 3. Instalar en las 4 CLIs + verificar ruta común y no-skill suelta ──────
H1="$(new_home h-install)"
run_kit "$H1" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" "$CMD_UPDATE"
RC=$?
check "install: $CMD_UPDATE termina en verde" '[[ $RC -eq 0 ]]'
check "install: transitions-dev queda en ~/.local/share/transitions-dev con LICENSE.txt" \
  '[[ -f "$H1/.local/share/transitions-dev/LICENSE.txt" && -f "$H1/.local/share/transitions-dev/14-skeleton-reveal.md" ]]'
check "install: quita permisos de ejecución a archivos descargados" \
  '[[ ! -x "$H1/.local/share/transitions-dev/helper.txt" ]]'
check "install: NO se registra como skill suelta en ninguna de las 4 CLIs" \
  '[[ ! -e "$H1/.claude/skills/transitions-dev" && ! -e "$H1/.agents/skills/transitions-dev" && ! -e "$H1/.gemini/config/skills/transitions-dev" && ! -e "$H1/.copilot/skills/transitions-dev" ]]'
(( FULL )) && check "install: guía transiciones.md llega a Claude, Codex, Antigravity y Copilot" \
  '[[ -f "$H1/.claude/skills/ui-ux-polish/references/transiciones.md" && -f "$H1/.agents/skills/ui-ux-polish/references/transiciones.md" && -f "$H1/.gemini/config/skills/ui-ux-polish/references/transiciones.md" ]]'

check "install: no quedan carpetas temporales de la descarga" \
  '[[ -z "$(find "$TMP_RUN" -maxdepth 1 -name "ai-lordkit-transitions.*")" ]]'

# ─── 4. Reinstalar (idempotente): no vuelve a descargar y sobrevive al kit ───
BEFORE_COUNT="$(cat "$COUNT_FILE")"
run_kit "$H1" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" "$CMD_UPDATE"
RC_RE=$?
run_kit "$H1" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" "$CMD_AGENTES"
RC_AG=$?
AFTER_COUNT="$(cat "$COUNT_FILE")"
check "reinstall: $CMD_UPDATE y $CMD_AGENTES terminan en verde" '[[ $RC_RE -eq 0 && $RC_AG -eq 0 ]]'
check "reinstall: si ya está la versión correcta, NO vuelve a descargar" '[[ "$BEFORE_COUNT" == "$AFTER_COUNT" ]]'
check "reinstall: sobrevive a reinstalar el kit" '[[ -f "$H1/.local/share/transitions-dev/LICENSE.txt" ]]'

# ─── 5. Desinstalar: quita la copia gestionada por el kit ────────────────────
run_kit "$H1" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" uninstall
RC_UN=$?
check "uninstall: termina en verde y quita ~/.local/share/transitions-dev" \
  '[[ $RC_UN -eq 0 && ! -e "$H1/.local/share/transitions-dev" ]]'

# ─── 6. Forma de no instalarla (AI_LORDKIT_TRANSITIONS=0) ────────────────────
H_OPT="$(new_home h-optout)"
BEFORE_OPT="$(cat "$COUNT_FILE")"
AI_LORDKIT_TRANSITIONS=0 run_kit "$H_OPT" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" transitions
RC_OPT=$?
check "opt-out: AI_LORDKIT_TRANSITIONS=0 no descarga ni crea nada" \
  '[[ $RC_OPT -eq 0 && ! -e "$H_OPT/.local/share/transitions-dev" && "$BEFORE_OPT" == "$(cat "$COUNT_FILE")" ]]'

# ─── 7. Sin red / GitHub caído (503 y puerto cerrado) ────────────────────────
H_OFF="$(new_home h-offline)"
run_kit "$H_OFF" "$BASE_URL/down.tar.gz" "$EXPECTED_SHA" "$CMD_AGENTES"
RC_503=$?
(( FULL )) && check "sin red: el resto del kit se instala igual" '[[ -f "$H_OFF/.agents/skills/ui-ux-polish/SKILL.md" ]]'
check "sin red (503): avisa claro y no deja nada a medias" \
  '[[ $RC_503 -eq 0 && ! -e "$H_OFF/.local/share/transitions-dev" ]] && grep -qi "no se pudo descargar" "$H_OFF/log"'
H_REF="$(new_home h-refused)"
run_kit "$H_REF" "http://127.0.0.1:1/x.tar.gz" "$EXPECTED_SHA" transitions
RC_REF=$?
check "sin red (conexión rechazada): avisa y termina en verde" \
  '[[ $RC_REF -eq 0 && ! -e "$H_REF/.local/share/transitions-dev" ]] && grep -qi "no se pudo descargar" "$H_REF/log"'
check "sin red: no quedan carpetas temporales de staging en ~/.local/share" \
  '[[ -z "$(find "$H_OFF/.local/share" -maxdepth 1 -name ".transitions-dev.*" 2>/dev/null)" ]]'

# ─── 8. Huella SHA-256 alterada ──────────────────────────────────────────────
H_HASH="$(new_home h-badhash)"
run_kit "$H_HASH" "$BASE_URL/badhash.tar.gz" "$EXPECTED_SHA" transitions
RC_HASH=$?
check "huella alterada: rechaza, avisa claro, no deja archivos" \
  '[[ $RC_HASH -eq 0 && ! -e "$H_HASH/.local/share/transitions-dev" ]] && grep -qi "huella SHA-256 distinta" "$H_HASH/log"'

# ─── 9. Archivos peligrosos: path traversal, ruta absoluta y symlink ─────────
H_TRV="$(new_home h-traversal)"
run_kit "$H_TRV" "$BASE_URL/traversal.tar.gz" "$EXPECTED_SHA" transitions
RC_TRV=$?
check "ruta peligrosa (..): rechaza antes de extraer y no escapa nada" \
  '[[ $RC_TRV -eq 0 && ! -e "$H_TRV/.local/share/transitions-dev" && ! -e "$TMP_RUN/escaped.txt" ]] && grep -qi "ruta peligrosa" "$H_TRV/log"'

H_ABS="$(new_home h-absolute)"
run_kit "$H_ABS" "$BASE_URL/absolute.tar.gz" "$EXPECTED_SHA" transitions
RC_ABS=$?
check "ruta absoluta: rechaza antes de extraer" \
  '[[ $RC_ABS -eq 0 && ! -e "$H_ABS/.local/share/transitions-dev" && ! -e /tmp/ai-lordkit-escaped.txt ]] && grep -qi "ruta peligrosa" "$H_ABS/log"'

H_SYM="$(new_home h-symlink)"
run_kit "$H_SYM" "$BASE_URL/symlink.tar.gz" "$EXPECTED_SHA" transitions
RC_SYM=$?
check "enlace simbólico: rechaza antes de extraer" \
  '[[ $RC_SYM -eq 0 && ! -e "$H_SYM/.local/share/transitions-dev" ]] && grep -qi "enlace" "$H_SYM/log"'

H_MRK="$(new_home h-marker)"
run_kit "$H_MRK" "$BASE_URL/marker.tar.gz" "$EXPECTED_SHA" transitions
check "marcador anidado: se rechaza, nada queda sin verificar" \
  '[[ ! -e "$H_MRK/.local/share/transitions-dev" ]] && grep -qi "nombre reservado" "$H_MRK/log"'

H_DSH="$(new_home h-dash)"
run_kit "$H_DSH" "$BASE_URL/dash.tar.gz" "$EXPECTED_SHA" transitions
check "nombre que empieza por guion: rechaza antes de extraer" \
  '[[ ! -e "$H_DSH/.local/share/transitions-dev" ]] && grep -qi "prefijo inesperado" "$H_DSH/log"'

H_OPF="$(new_home h-optfile)"
run_kit "$H_OPF" "$BASE_URL/optfile.tar.gz" "$EXPECTED_SHA" transitions
check "archivo con nombre de opción: se rechaza" \
  '[[ ! -e "$H_OPF/.local/share/transitions-dev" ]] && grep -qi "nombre no permitido" "$H_OPF/log"'

# ─── 10. Copia previa del usuario: no se pisa ni se borra al desinstalar ─────
H_USR="$(new_home h-usercopy)"
mkdir -p "$H_USR/.local/share/transitions-dev" "$H_USR/.claude/skills/transitions-dev"
printf 'copia-propia-datos\n' > "$H_USR/.local/share/transitions-dev/mi-archivo.txt"
printf 'copia-propia-skill\n' > "$H_USR/.claude/skills/transitions-dev/SKILL.md"
BEFORE_USR="$(cat "$COUNT_FILE")"
run_kit "$H_USR" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" transitions
RC_U1=$?
AFTER_USR="$(cat "$COUNT_FILE")"
check "copia previa: instalar no la pisa ni descarga" \
  '[[ $RC_U1 -eq 0 && "$(cat "$H_USR/.local/share/transitions-dev/mi-archivo.txt")" == "copia-propia-datos" && ! -e "$H_USR/.local/share/transitions-dev/.ai-lordkit-managed" && "$BEFORE_USR" == "$AFTER_USR" ]]'
check "copia previa: skill suelta del usuario en ~/.claude/skills/transitions-dev intacta" \
  '[[ "$(cat "$H_USR/.claude/skills/transitions-dev/SKILL.md")" == "copia-propia-skill" ]]'

run_kit "$H_USR" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" uninstall
RC_U2=$?
check "copia previa: uninstall NO borra la copia propia del usuario" \
  '[[ $RC_U2 -eq 0 && "$(cat "$H_USR/.local/share/transitions-dev/mi-archivo.txt")" == "copia-propia-datos" && "$(cat "$H_USR/.claude/skills/transitions-dev/SKILL.md")" == "copia-propia-skill" ]]'

# ─── 11. Copia gestionada: se repara, y una descarga mala no la destruye ──────
H_UPD="$(new_home h-update)"
run_kit "$H_UPD" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" transitions
printf 'tocado\n' >> "$H_UPD/.local/share/transitions-dev/14-skeleton-reveal.md"
run_kit "$H_UPD" "$BASE_URL/badhash.tar.gz" "$EXPECTED_SHA" transitions
check "actualizar: una descarga mala deja la copia anterior" \
  'grep -q tocado "$H_UPD/.local/share/transitions-dev/14-skeleton-reveal.md"'
run_kit "$H_UPD" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" transitions
check "actualizar: repone la copia verificada sin dejar restos" \
  '! grep -q tocado "$H_UPD/.local/share/transitions-dev/14-skeleton-reveal.md" && [[ -z "$(find "$H_UPD/.local/share" -maxdepth 1 -name ".transitions-dev.*")" && -z "$(find "$TMP_RUN" -maxdepth 1 -name "ai-lordkit-transitions.*")" ]]'

# ─── 12. Lo que el usuario añade o cambia dentro de la carpeta no se pierde ──
# $1 = HOME, $2 = archivo relativo, $3 = contenido: está en las copias del kit y se avisó con la ruta
saved() {
  local f
  f="$(find "$1/.claude-backups" -type f -path "*transitions*/$2" 2>/dev/null | head -n 1)"
  [[ -n "$f" && "$(cat "$f")" == *"$3"* ]] && grep -qF "${f%"/$2"}" "$1/log"
}
for op in transitions uninstall; do
  for target in . notas; do
    (( FULL )) || break  # Git Bash puede copiar el directorio en vez de crear el enlace.
    H_LINK="$(new_home "h-link-$op-$target")"
    D="$H_LINK/.local/share/transitions-dev"
    run_kit "$H_LINK" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" transitions
    mkdir -p "$D/notas"
    echo propia > "$D/nota.md"
    ln -s "$D/$target" "$H_LINK/.claude-backups"
    cp -R "$D" "$H_LINK/antes"
    run_kit "$H_LINK" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" "$op"
    RC_LINK=$?
    check "$op: rechaza respaldos en $target sin tocar la instalación" \
      '[[ $RC_LINK -ne 0 ]] && grep -q ".claude-backups" "$H_LINK/log" && diff -r "$H_LINK/antes" "$D"'
  done

  H_MINE="$(new_home "h-mine-$op")"
  D="$H_MINE/.local/share/transitions-dev"
  run_kit "$H_MINE" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" transitions
  mkdir -p "$D/notas"
  printf 'nota propia\n' > "$D/notas/mi nota.md"
  printf 'cambio propio\n' >> "$D/14-skeleton-reveal.md"
  run_kit "$H_MINE" "$BASE_URL/good.tar.gz" "$EXPECTED_SHA" "$op"
  RC_MINE=$?
  check "$op: el archivo propio queda en las copias del kit" '[[ $RC_MINE -eq 0 ]] && saved "$H_MINE" "notas/mi nota.md" "nota propia"'
  check "$op: el archivo modificado queda en las copias del kit" 'saved "$H_MINE" "14-skeleton-reveal.md" "cambio propio"'
  check "$op: no copia lo que no se tocó" '[[ -z "$(find "$H_MINE/.claude-backups" -type f -name _root.css)" ]]'
done

(( fail == 0 )) && echo "tests/transiciones: todas las comprobaciones pasan"
exit $fail
