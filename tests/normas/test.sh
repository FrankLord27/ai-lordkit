#!/usr/bin/env bash
# Pruebas unitarias de scripts/check-normas-auth.sh:
# 1. Falla cuando reaparece la regla vieja en archivos de normas (ej. CLAUDE.md, agents, fullstack, multi-tenant).
# 2. Pasa sin falsos positivos sobre las guías reales de JWT del kit y sobre las normas actuales.
source "$(dirname "$0")/../aislar.sh" || exit 1
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="$RAIZ/scripts/check-normas-auth.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

assert_fails() {
  local name="$1"
  local rule="$2"
  local rel="$3"
  local content="$4"
  local dir="$TMP/fail-$name"
  mkdir -p "$dir/$(dirname "$rel")"
  printf '%s\n' "$content" > "$dir/$rel"

  local out
  if out="$("$CHECK" --root "$dir" 2>&1)"; then
    echo "✗ [$name] debía fallar con [$rule] pero pasó"
    exit 1
  fi
  if ! grep -qF "[$rule]" <<<"$out"; then
    echo "✗ [$name] falló pero no reportó [$rule]:"
    echo "$out"
    exit 1
  fi
}

assert_passes_files() {
  local name="$1"
  shift
  local out
  if ! out="$("$CHECK" "$@" 2>&1)"; then
    echo "✗ [$name] debía pasar sin falsos positivos pero falló:"
    echo "$out"
    exit 1
  fi
}

# 1. Regla vieja en archivos de normas -> DEBE fallar
assert_fails "claude-auth-jwt" "auth-default-jwt" "CLAUDE.md" \
  '- **Auth:** JWT + Passport, refresh tokens opacos rotados en Redis.'

assert_fails "claude-swagger-bearer" "swagger-bearer-only" "CLAUDE.md" \
  '- **API docs:** Swagger (`@nestjs/swagger`) obligatorio en toda API, con `addBearerAuth` y tags por módulo.'

assert_fails "workflow-estandar-jwt" "auth-default-jwt" "WORKFLOW.md" \
  '> se retiró el Anexo de Auth0 (el estándar es JWT + Passport propio).'

assert_fails "fullstack-tabla-jwt" "auth-default-jwt" "skills/fullstack/SKILL.md" \
  '| JWT + Passport | Backend | Auth; refresh tokens opacos rotados en Redis |'

assert_fails "backend-architect-jwt" "auth-default-jwt" "agents/backend-architect.md" \
  '- **JWT + Passport** — autenticación stateless'

assert_fails "planner-stack-jwt" "auth-default-jwt" "agents/planner.md" \
  '- **Backend:** NestJS 11 + Prisma 7 + PostgreSQL 16 + Redis 7 + JWT/Passport'

assert_fails "code-reviewer-jwt" "auth-default-jwt" "agents/code-reviewer.md" \
  'NestJS 11 + Prisma 7 + PostgreSQL 16 + Redis + JWT + Next.js 16 + Tailwind v4.'

assert_fails "hardening-map-jwt" "auth-default-jwt" "skills/nestjs-security-hardening/SKILL.md" \
  '| Auth (Breeze/Sanctum) | JWT corto + refresh opaco rotado (en Redis) en cookie httpOnly |'

assert_fails "erp-tenant-jwt-only" "tenant-jwt-only" "skills/erp-saas-core/references/02-multi-tenant-rules.md" \
  '**`tenantId` se obtiene del JWT en el backend, NUNCA del request body o query params.**'

assert_fails "cursorrules-tenant-jwt" "tenant-jwt-only" "skills/memory-bank-context/templates/cursorrules-example.md" \
  '1. `tenantId` from JWT only, never from body.'

# La tabla se movió a una referencia: se sigue revisando ahí
assert_fails "hardening-map-ref" "auth-default-jwt" "skills/nestjs-security-hardening/references/arranque-y-operacion.md" \
  '| Auth (Breeze/Sanctum) | JWT corto + refresh opaco rotado (en Redis) en cookie httpOnly |'

# En una copia del kit, una norma que desaparece hace fallar el control
dir="$TMP/falta"; mkdir -p "$dir"
cp -R "$RAIZ/scripts" "$RAIZ/agents" "$RAIZ/skills" "$RAIZ/commands" "$RAIZ/compat" "$RAIZ/templates" "$RAIZ/CLAUDE.md" "$RAIZ/WORKFLOW.md" "$dir/"
rm "$dir/agents/planner.md"
if out="$("$dir/scripts/check-normas-auth.sh" 2>&1)" || ! grep -qF "falta agents/planner.md" <<<"$out"; then
  echo "✗ check-normas-auth no avisó de que falta agents/planner.md: $out"; exit 1
fi

# 2. Guías de JWT reales -> NO deben generar falsos positivos
assert_passes_files "guias-jwt-reales" \
  "$RAIZ/skills/fullstack/references/security-auth.md" \
  "$RAIZ/skills/nestjs-docs/references/03-auth-security.md" \
  "$RAIZ/skills/nestjs-docs/references/14-authentication.md" \
  "$RAIZ/skills/microservicios/SKILL.md" \
  "$RAIZ/skills/microservicios/references/plantillas.md"

# 3. Archivos de normas actuales del kit -> DEBEN pasar
assert_passes_files "normas-actuales-del-kit"

echo "✓ tests/normas/test.sh: detección de regla vieja y cero falsos positivos en guías JWT pasan"
