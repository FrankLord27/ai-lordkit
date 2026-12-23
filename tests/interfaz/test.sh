#!/usr/bin/env bash
# Comprueba las reglas de interfaz del kit y el script ui-check.
# Uso: ./tests/interfaz/test.sh   (sale con 1 si algo falla)
# Con UI_CHECK_DEPS=<carpeta con @playwright/test y @axe-core/playwright> corre además
# el navegador de verdad contra las dos páginas de fixtures/.
set -u
KIT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$KIT" || exit 1
fail=0
ok() { if eval "$2" >/dev/null 2>&1; then echo "ok   $1"; else echo "FALLA $1"; fail=1; fi; }
no() { ok "$1" "! { $2; }"; }
tools() { sed -n 's/^tools: //p' "agents/$1.md"; }

for a in frontend-specialist code-reviewer planner; do
  ok "$a puede invocar las skills que se le exigen" "tools $a | grep -qw Skill"
done
ok "taste-skill apagada por defecto" "[[ \$(jq '.enabledPlugins[\"taste-skill@ai-lordkit\"]' settings.json) == false ]]"
ok "frontend-design activa desde el marketplace del kit" "[[ \$(jq '.enabledPlugins[\"frontend-design@ai-lordkit\"]' settings.json) == true ]]"
ok "frontend-design fijada por SHA" "jq -e '.plugins[]|select(.name==\"frontend-design\")|.source.sha|test(\"^[0-9a-f]{40}$\")' .claude-plugin/marketplace.json"
no "sin tema oscuro con cian fijo" "grep -rqiE 'cyan-[0-9]|22d3ee|#0a0b0d' skills/ui-ux-polish"
for r in ficha-pagina design-md glosario-componentes criterios-no-generico direccion-visual critica revision-otra-ia impeccable-binario efectos estructura guias-web; do
  ok "referencia $r existe y SKILL.md la enlaza" "test -s skills/ui-ux-polish/references/$r.md && grep -q 'references/$r.md' skills/ui-ux-polish/SKILL.md"
done
ok "una pantalla nueva no es riesgo bajo" "grep -qiE 'pantalla nueva.*(🟡|Medio)|(🟡|Medio).*pantalla nueva' WORKFLOW.md"
no "pnpm test --run (falla con Jest)" "grep -rqE 'pnpm test (-- )?--run' agents"
ok "existen las guías de interfaz" "test -s skills/fullstack/references/next16.md && test -s skills/testing-actions/references/testing-frontend.md"
no "proxy.ts atribuido a 16.2" "grep -rqE '16\.2\+?' agents/frontend-specialist.md skills/fullstack/references/next16.md"
no "setupFilesAfterFramework no existe en Jest" "grep -rq setupFilesAfterFramework skills/fullstack"
no "QueryClient de módulo compartido entre usuarios" "grep -rqE '^export const queryClient = new QueryClient' skills/fullstack/references/{stack-frontend,legacy-sass-bem,librerias,next16}.md"
no "layout raíz marcado como cliente" "grep -A4 -E '^// app/layout.tsx' skills/fullstack/references/{stack-frontend,legacy-sass-bem}.md | grep -q 'use client'"
no "POST /search en lugar de QUERY" "grep -rqE \"post<[^>]*>\(\\\"/[a-z/]*search|http\.post\('[^']*search\" skills/fullstack/references"
ok "proyectos nuevos con Tailwind y Zod" "grep -qE 'Tailwind.*Zod' commands/new-project.md"
no "INP objetivo < 100ms" "grep -qE 'INP.*< ?100 ?ms' skills/fullstack/references/next16.md"
no "bandera de Lighthouse eliminada" "grep -q 'emulated-form-factor' skills/fullstack/references/next16.md"
no "Metro configurado a mano (Expo 52+ lo hace solo)" "grep -qE '^config\.(watchFolders|resolver)' skills/fullstack/references/mobile-monorepo.md"
no "precio de Apple Enterprise equivocado" "grep -q 'Enterprise (US\$99' skills/fullstack/references/mobile-distribucion.md"

G=skills/ui-ux-polish/references/glosario-componentes.md
ok "glosario: toda fila tiene 5 columnas" "awk -F'|' '/^\\|/ && NF!=7 {bad=1} END {exit bad}' $G"
no "glosario: términos repetidos" "grep -E '^\\|' $G | cut -d'|' -f2 | sort | uniq -d | grep -q ."
ok "glosario: Toggle tiene fila propia" "grep -qE '^\| Toggle \|' $G"
ok "glosario: Toast es Sonner" "grep -q sonner $G"
ok "glosario: advierte sobre role=banner" "grep -q 'role=\"banner\"' $G"
ok "Copilot revisa con permiso de lectura" "grep -q 'copilot .*--allow-tool=read.*--attachment' skills/ui-ux-polish/references/revision-otra-ia.md"
ok "DESIGN.md se aprueba antes de construir" "grep -qi 'el dueño.*aprueb' skills/ui-ux-polish/references/design-md.md"
ok "proxy.ts: la función se llama proxy" "grep -q 'export function proxy' skills/fullstack/references/next16.md"
no "MSW que acepta cualquier verbo" "[[ \$(grep -c \"request.method !== 'QUERY'\" skills/testing-actions/references/testing-frontend.md) -lt 2 ]]"
ok "fetch de servidor comprueba r.ok" "grep -q 'res.ok' <(sed -n '/^## Server vs Client/,/^## TanStack/p' skills/fullstack/references/stack-frontend.md)"
no "useItems llamado con una firma que no tiene" "grep -q 'useItems({ initialData })' skills/fullstack/references/stack-frontend.md"
no "Button hecho a mano en vez de shadcn" "grep -q 'export function Button' skills/fullstack/references/stack-frontend.md"
no "store de Zustand sin la forma curried" "grep -rqE 'create<[A-Za-z]+>\\(\\(set' skills/fullstack/references/stack-frontend.md"
no "CSS Modules en un ejemplo" "grep -q 'styles\\.skeleton' skills/fullstack/references/next16.md"

ok "ui-check: reglas de evaluación" "node tests/interfaz/ui-check.test.mjs"
r=0; node skills/ui-ux-polish/scripts/ui-check.mjs --review no-existe.md >/dev/null 2>&1 || r=$?
ok "ui-check: sin archivo de revisión queda pendiente (3)" "(( $r == 3 ))"
if [[ -n "${UI_CHECK_DEPS:-}" ]]; then
  T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
  run() { (cd "$UI_CHECK_DEPS" && node "$KIT/skills/ui-ux-polish/scripts/ui-check.mjs" "$KIT/tests/interfaz/fixtures/$1.json" --out "$T/$1" --channel chrome); }
  run buena > "$T/buena.log" 2>&1; rb=$?
  run mala > "$T/mala.log" 2>&1; rm_=$?
  ok "navegador: la página correcta pasa" "(( $rb == 0 ))"
  ok "navegador: la página con fallos sale con 1" "(( $rm_ == 1 ))"
  for regla in axe objetivo-tactil borde-campo desborde accion-principal; do
    ok "navegador: detecta $regla" "grep -q '$regla' '$T/mala.log'"
  done
  (( rb == 0 )) || cat "$T/buena.log"
  # caso → código de salida esperado y texto que debe aparecer
  CASOS='controles 0 ^APROBADO
serifa 0 ^APROBADO
crema 0 ^APROBADO
estetica 3 AVISO.*etiquetas-mayusculas
estetica 3 AVISO.*estetica-por-defecto
estetica 3 AVISO.*borde-lateral
estetica 3 AVISO.*fuente-sin-cargar.*Fuente.Que
estetica 3 AVISO.*360.*primer-dato
justificada 0 JUSTIFICADO.*borde-lateral
alerta 0 ^APROBADO
cristal 0 JUSTIFICADO.*contraste
cristal-fallo 1 FALLA.*axe.*color-contrast
sticky 0 ^APROBADO
gradiente 3 AVISO.*contraste
foco 1 FALLA.*foco
recorte 1 FALLA.*recortado
vacio 1 FALLA.*estado-igual
doble 1 FALLA.*accion-principal
sinformerror 1 FALLA.*formerror
clicable 3 AVISO.*clicable
panel 0 ^APROBADO
contenedor 3 AVISO.*(768|1440).*recorte-interno
muchos 3 AVISO.*foco-sin-recorrer
anchos-bien 0 ^APROBADO
anchos-bien 0 ^Anchos.probados:.320,.360,.390,.*639,.640,.*768,.844x390,.899,.900,.1023,.1024,.1440,.1920$
ancho-320 1 FALLA.*datos.320].desborde.*div.resumen
corte-desborde 1 FALLA.*datos.900].desborde.*Detalle
corte-solape 1 FALLA.*datos.448,.639].solape.*p.nota
corte-contenedor 1 FALLA.*datos.866].desborde.*Tarde
corte-js 1 FALLA.*datos.1100].desborde.*div#caja
horizontal 1 FALLA.*datos.844x390].desborde.*div.barra
cabecera-tapa 1 FALLA.*datos.480,.559].solape.*cabecera.fija
solo-girar 3 AVISO.*datos.844x390].desborde.*sin.recargar
popover-abierto 0 ^APROBADO'
  # cada caso se corre una vez, de cuatro en cuatro; después se comprueban las líneas
  n=0
  for caso in $(cut -d' ' -f1 <<<"$CASOS" | sort -u); do
    { run "$caso" > "$T/$caso.log" 2>&1; echo $? > "$T/$caso.salida"; } &
    n=$((n+1)); (( n % 4 == 0 )) && wait
  done
  wait
  while read -r caso salida patron; do
    r=$(cat "$T/$caso.salida")
    ok "navegador: $caso sale $salida" "(( $r == $salida ))"
    ok "navegador: $caso dice '$patron'" "grep -qE '$patron' '$T/$caso.log'"
  done <<<"$CASOS"
  ok "navegador: una carga del recorrido con error no se aprueba" "node tests/interfaz/respuestas.test.mjs"
  ok "navegador: deja las capturas ciegas" "test -s '$T/estetica/ciega-360.png' && test -s '$T/estetica/ciega-1440.png'"
  ok "navegador: la captura ciega vuelve arriba (ventana y contenedor)" "(cd '$UI_CHECK_DEPS' && node -e '
    const fs = require(\"node:fs\");
    const { chromium } = require(\"@playwright/test\");
    (async () => {
      const b = await chromium.launch({ channel: \"chrome\" });
      const p = await b.newPage();
      const b64 = fs.readFileSync(process.argv[1]).toString(\"base64\");
      const r = await p.evaluate(async (src) => {
        const img = new Image();
        img.src = \"data:image/png;base64,\" + src;
        await img.decode();
        const c = Object.assign(document.createElement(\"canvas\"), { width: img.width, height: img.height });
        const ctx = c.getContext(\"2d\");
        ctx.drawImage(img, 0, 0);
        const px = (x, y) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
        const isGreen = ([r, g, b]) => g > 60 && r < 40 && b < 70;
        const isBlue = ([r, g, b]) => b > 180 && r < 60;
        let blueTop = false;
        let greenMid = false;
        for (let y = 100; y < Math.min(360, img.height); y += 4) if (isBlue(px(180, y))) blueTop = true;
        for (let y = 360; y < Math.min(900, img.height); y += 8) if (isGreen(px(180, y))) greenMid = true;
        return { topGreen: isGreen(px(180, 20)), blueTop, greenMid };
      }, b64);
      await b.close();
      if (!r.topGreen || !r.blueTop || r.greenMid) { console.error(r); process.exit(1); }
    })();
  ' '$T/sticky/ciega-360.png')"
else
  echo "salto navegador (define UI_CHECK_DEPS)"
fi
(( fail == 0 )) && echo "interfaz: todo pasa"
exit $fail
