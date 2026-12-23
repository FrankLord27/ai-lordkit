#!/usr/bin/env bash
# check-normas-auth.sh — comprueba que la regla vieja de auth (JWT como estándar web
# por defecto, Swagger solo Bearer o tenantId solo desde JWT) no vuelva a aparecer
# en los archivos de normas del kit, sin falsos positivos en las guías de JWT.
#
# Uso:
#   scripts/check-normas-auth.sh              → revisa los archivos de normas del repo
#   scripts/check-normas-auth.sh --root DIR   → revisa los archivos de normas presentes en DIR
#   scripts/check-normas-auth.sh [archivos…]  → revisa rutas concretas
set -euo pipefail

RAIZ="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="$RAIZ"
TARGETS=()

while (( $# )); do
  case "$1" in
    --root)
      ROOT="$(cd "$2" && pwd)"
      shift 2
      ;;
    -h|--help)
      sed -n '2,10p' "$0"
      exit 0
      ;;
    *)
      TARGETS+=("$1")
      shift
      ;;
  esac
done

NORM_FILES=(
  "CLAUDE.md"
  "WORKFLOW.md"
  "compat/roles.md"
  "commands/new-project.md"
  "agents/planner.md"
  "agents/backend-architect.md"
  "agents/code-reviewer.md"
  "agents/security-auditor.md"
  "agents/readme-writer.md"
  "agents/frontend-specialist.md"
  "agents/git-workflow.md"
  "skills/fullstack/SKILL.md"
  "skills/crear-app/SKILL.md"
  "skills/nestjs-docs/SKILL.md"
  "skills/nestjs-security-hardening/SKILL.md"
  "skills/nestjs-security-hardening/references/arranque-y-operacion.md"
  "skills/nestjs-security-hardening/references/auth.md"
  "skills/nestjs-security-hardening/references/multi-tenant.md"
  "skills/erp-saas-core/SKILL.md"
  "skills/erp-saas-core/references/02-multi-tenant-rules.md"
  "skills/redis-docs/00-stack-integration.md"
  "skills/http-query-docs/SKILL.md"
  "skills/backend-quality-gate/SKILL.md"
  "skills/memory-bank-context/templates/techContext.md"
  "skills/memory-bank-context/templates/clinerules-example.md"
  "skills/memory-bank-context/templates/cursorrules-example.md"
  "templates/app-web/AGENTS.md"
  "templates/app-web/.github/copilot-instructions.md"
)

FILES=()
if (( ${#TARGETS[@]} > 0 )); then
  for t in "${TARGETS[@]}"; do
    if [[ "$t" = /* ]]; then
      FILES+=("$t")
    else
      FILES+=("$ROOT/$t")
    fi
  done
else
  for rel in "${NORM_FILES[@]}"; do
    if [[ -f "$ROOT/$rel" ]]; then
      FILES+=("$ROOT/$rel")
    elif [[ -f "$ROOT/scripts/check-normas-auth.sh" ]]; then
      # En el kit completo, una norma movida o borrada no puede quedar sin revisar
      echo "✗ check-normas-auth: falta $rel; actualiza NORM_FILES" >&2
      exit 2
    fi
  done
fi

if (( ${#FILES[@]} == 0 )); then
  echo "✗ check-normas-auth: no se encontraron archivos de normas para revisar en $ROOT" >&2
  exit 2
fi

check_file() {
  local file="$1"
  local rel="${file#"$ROOT"/}"

  awk -v rel="$rel" '
    BEGIN { in_fence = 0; errs = 0 }
    /^[[:space:]]*```/ { in_fence = !in_fence; next }
    in_fence { next }
    /❌/ { next }
    {
      raw = $0
      low = tolower($0)
      has_session = (low ~ /sesi(o|ó)n/ || low ~ /session/)
      has_jwt_scope = (low ~ /m(o|ó)vil/ || low ~ /varios servicios/ || low ~ /microservicios/ || low ~ /m2m/ || low ~ /solo si/ || low ~ /solo cuando/)

      # 1. Regla vieja: declarar JWT/Passport como estándar general/web
      if (low ~ /\*\*auth:\*\*[[:space:]]*jwt/ && !has_session && !has_jwt_scope) {
        printf "  [auth-default-jwt] %s:%d: declara JWT como auth por defecto\n    → %s\n", rel, NR, raw > "/dev/stderr"
        errs++
      } else if (low ~ /el est(a|á)ndar es jwt/) {
        printf "  [auth-default-jwt] %s:%d: declara JWT como estándar general\n    → %s\n", rel, NR, raw > "/dev/stderr"
        errs++
      } else if (low ~ /\|[[:space:]]*jwt[[:space:]]*\+[[:space:]]*passport[[:space:]]*\|/ && !has_jwt_scope) {
        printf "  [auth-default-jwt] %s:%d: tabla de stack fija JWT + Passport por defecto\n    → %s\n", rel, NR, raw > "/dev/stderr"
        errs++
      } else if (low ~ /^[[:space:]]*-[[:space:]]*\*\*jwt[[:space:]]*\+[[:space:]]*passport\*\*/ && !has_jwt_scope) {
        printf "  [auth-default-jwt] %s:%d: stack obligatorio fija JWT + Passport por defecto\n    → %s\n", rel, NR, raw > "/dev/stderr"
        errs++
      } else if ((low ~ /\+[[:space:]]*jwt\/passport/ || low ~ /\+[[:space:]]*jwt[[:space:]]*\+[[:space:]]*next\.js/) && !has_session && !has_jwt_scope) {
        printf "  [auth-default-jwt] %s:%d: resumen de stack fija JWT por defecto\n    → %s\n", rel, NR, raw > "/dev/stderr"
        errs++
      } else if (low ~ /auth[[:space:]]*\(breeze\/sanctum\)/ && low ~ /jwt/ && !has_session) {
        printf "  [auth-default-jwt] %s:%d: mapa Laravel->NestJS omite sesiones web en servidor\n    → %s\n", rel, NR, raw > "/dev/stderr"
        errs++
      }

      # 2. Regla vieja: Swagger solo con addBearerAuth sin addCookieAuth
      if (low ~ /addbearerauth/ && low !~ /addcookieauth/ && !has_jwt_scope) {
        printf "  [swagger-bearer-only] %s:%d: regla de Swagger pide solo addBearerAuth sin addCookieAuth\n    → %s\n", rel, NR, raw > "/dev/stderr"
        errs++
      }

      # 3. Regla vieja: tenantId/userId extraídos exclusivamente del JWT (sin explicar sesión)
      if ((low ~ /tenantid/ || low ~ /userid/) && !has_session && (low ~ /(se obtiene|obtiene|extra(i|í)do|desde el|from)[[:space:]]+(el[[:space:]]+|del[[:space:]]+)?jwt/ || low ~ /from jwt only/)) {
        printf "  [tenant-jwt-only] %s:%d: asume que tenantId/userId vienen solo del JWT (debe cubrir sesión en servidor)\n    → %s\n", rel, NR, raw > "/dev/stderr"
        errs++
      }
    }
    END { exit (errs > 0 ? 1 : 0) }
  ' "$file"
}

FAIL=0
for f in "${FILES[@]}"; do
  if ! check_file "$f"; then
    FAIL=1
  fi
done

if (( FAIL != 0 )); then
  echo "✗ check-normas-auth: se detectó la regla vieja de auth en archivos de normas." >&2
  exit 1
fi

echo "✓ check-normas-auth: ${#FILES[@]} archivo(s) de normas coherentes (sesión web en servidor por defecto)."
