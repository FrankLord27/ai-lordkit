#!/usr/bin/env bash
# Pruebas unitarias de scripts/check-ejemplos.sh usando fixtures en carpeta temporal.
# Verifica que cada patrón peligroso FALLA fuera de ejemplos ❌ y PASA si está marcado como ❌.
set -euo pipefail

RAIZ="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="$RAIZ/scripts/check-ejemplos.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

assert_fails() {
  local name="$1"
  local rule="$2"
  local content="$3"
  local dir="$TMP/fail-$name"
  mkdir -p "$dir"
  printf '%s\n' "$content" > "$dir/guia.md"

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

assert_passes() {
  local name="$1"
  local content="$2"
  local dir="$TMP/pass-$name"
  mkdir -p "$dir"
  printf '%s\n' "$content" > "$dir/guia.md"

  local out
  if ! out="$("$CHECK" --root "$dir" 2>&1)"; then
    echo "✗ [$name] debía pasar pero falló:"
    echo "$out"
    exit 1
  fi
}

# 1. Patrones peligrosos que DEBEN fallar fuera de bloques ❌
assert_fails "mass-assignment-direct" "mass-assignment-prisma" '```ts
await this.prisma.user.create({ data: dto });
```'

assert_fails "mass-assignment-spread" "mass-assignment-prisma" '```ts
await this.prisma.user.create({ data: { ...dto, tenantId } });
```'

assert_fails "raw-sql" "raw-sql-unsafe" '```ts
await prisma.$queryRawUnsafe(`SELECT * FROM users`);
```'

assert_fails "bcrypt" "bcrypt-nuevo" '```ts
import * as bcrypt from "bcrypt";
```'

assert_fails "class-validator" "class-validator-nuevo" '```ts
app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
```'

assert_fails "csurf" "csurf-deprecated" '```ts
app.use(csurf({ cookie: true }));
```'

assert_fails "roles-fail-open" "roles-guard-fail-open" '```ts
if (!requiredRoles) return true;
```'

assert_fails "sentry-body" "sentry-raw-body" '```ts
Sentry.captureException(err, { extra: { body: req.body } });
```'

assert_fails "tenant-fail-open" "tenant-extension-fail-open" '```ts
if (!tenantId || GLOBAL_MODELS.has(model)) return query(args);
```'

assert_fails "path-traversal" "path-traversal-upload" '```ts
const filePath = join(__dirname, "..", "uploads", filename);
```'

assert_fails "bullboard" "bullboard-sin-auth" '```ts
app.use("/admin/queues", serverAdapter.getRouter());
```'

assert_fails "prisma-url" "prisma7-url-en-schema" '```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}
```'

assert_fails "turbo-pipeline" "turbo-pipeline-v1" '```json
{
  "pipeline": {
    "build": {}
  }
}
```'

assert_fails "md5-cache" "md5-cache-key" '```ts
return createHash("md5").update(sorted).digest("hex");
```'

assert_fails "too-many-requests" "nestjs-too-many-requests-inexistente" '```ts
throw new TooManyRequestsException("Espera");
```'

assert_fails "postgres-superuser" "postgres-superuser-appuser" '```bash
POSTGRES_USER=appuser
```'

assert_fails "tailwind-prohibido" "tailwind-prohibido" '| Estilos | SCSS | prohibido Tailwind |'

# 2. Los mismos patrones DEBEN pasar cuando están marcados como ❌ o en comandos rg
assert_passes "antipattern-marked" '```ts
// ❌ Incorrecto — vulnerable a mass assignment y SQL injection
await this.prisma.user.create({ data: dto });
await prisma.$queryRawUnsafe(`SELECT * FROM users`);

// ✅ Correcto — campos explícitos y query parametrizada
await this.prisma.user.create({ data: { email: dto.email, name: dto.name, tenantId } });
await prisma.$queryRaw`SELECT 1`;
```'

assert_passes "audit-rg-command" '```bash
rg -n "queryRawUnsafe|data:\s*dto" --glob "*.ts"
```'

echo "✓ test-check: todos los casos positivos y negativos de check-ejemplos.sh pasaron"
