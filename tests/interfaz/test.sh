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
for r in ficha-pagina design-md glosario-componentes criterios-no-generico; do
  ok "referencia $r existe y SKILL.md la enlaza" "test -s skills/ui-ux-polish/references/$r.md && grep -q 'references/$r.md' skills/ui-ux-polish/SKILL.md"
done
ok "una pantalla nueva no es riesgo bajo" "grep -qiE 'pantalla nueva.*(🟡|Medio)|(🟡|Medio).*pantalla nueva' WORKFLOW.md"
no "pnpm test --run (falla con Jest)" "grep -rqE 'pnpm test (-- )?--run' agents"
no "proxy.ts atribuido a 16.2" "grep -rqE '16\.2\+?' agents/frontend-specialist.md skills/nextjs-docs/references/next16-cambios.md"
no "setupFilesAfterFramework no existe en Jest" "grep -rq setupFilesAfterFramework skills/fullstack"
no "QueryClient de módulo compartido entre usuarios" "grep -rqE '^export const queryClient = new QueryClient' skills/fullstack/references/{stack-frontend,legacy-sass-bem,testing-frontend,performance-frontend}.md"
no "layout raíz marcado como cliente" "grep -A4 -E '^// app/layout.tsx' skills/fullstack/references/{stack-frontend,legacy-sass-bem}.md | grep -q 'use client'"
no "POST /search en lugar de QUERY" "grep -rqE \"post<[^>]*>\(\\\"/[a-z/]*search|http\.post\('[^']*search\" skills/fullstack/references"
no "roadmap crea proyectos nuevos con Sass" "grep -qiE 'sass' skills/fullstack/references/roadmap-phases.md"
no "INP objetivo < 100ms" "grep -qE 'INP.*< ?100 ?ms' skills/fullstack/references/performance-frontend.md"
no "bandera de Lighthouse eliminada" "grep -q 'emulated-form-factor' skills/fullstack/references/performance-frontend.md"
no "Metro configurado a mano (Expo 52+ lo hace solo)" "grep -qE '^config\.(watchFolders|resolver)' skills/fullstack/references/mobile-monorepo.md"
no "precio de Apple Enterprise equivocado" "grep -q 'Enterprise (US\$99' skills/fullstack/references/mobile-distribucion.md"

ok "ui-check: reglas de evaluación" "node tests/interfaz/ui-check.test.mjs"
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
else
  echo "salto navegador (define UI_CHECK_DEPS)"
fi
(( fail == 0 )) && echo "interfaz: todo pasa"
exit $fail
