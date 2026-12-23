#!/usr/bin/env bash
# Pruebas unitarias de scripts/check-ejemplos.sh usando fixtures en carpeta temporal.
# Verifica que cada patrón peligroso FALLA fuera de ejemplos ❌ y que no haya falsos positivos.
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

# Una guía declarada que desaparece no puede quedar sin revisar
mkdir -p "$TMP/falta"
cp -R "$RAIZ/scripts" "$RAIZ/agents" "$RAIZ/skills" "$TMP/falta/"
rm "$TMP/falta/agents/qa-engineer.md"
if out="$("$TMP/falta/scripts/check-ejemplos.sh" 2>&1)" || ! grep -qF "falta agents/qa-engineer.md" <<<"$out"; then
  echo "✗ check-ejemplos no avisó de que falta agents/qa-engineer.md: $out"; exit 1
fi

cp "$RAIZ/agents/qa-engineer.md" "$TMP/falta/agents/"
mv "$TMP/falta/skills/fullstack/references/prisma.md" "$TMP/falta/skills/fullstack/references/otra.md"
if out="$("$TMP/falta/scripts/check-ejemplos.sh" 2>&1)" || ! grep -qF "falta skills/fullstack/references/prisma.md" <<<"$out"; then
  echo "✗ check-ejemplos no detectó la guía perdida: $out"; exit 1
fi

# 1. Patrones peligrosos que DEBEN fallar fuera de bloques ❌ (incluidos casos AST de la revisión)
assert_fails "mass-assignment-dto" "mass-assignment-prisma" '```ts
await this.prisma.user.create({ data: dto });
```'

assert_fails "mass-assignment-payload" "mass-assignment-prisma" '```ts
await this.prisma.user.create({ data: payload });
```'

assert_fails "mass-assignment-shorthand" "mass-assignment-prisma" '```ts
await this.prisma.user.create({ data });
```'

assert_fails "mass-assignment-spread" "mass-assignment-prisma" '```ts
await this.prisma.user.create({ data: { ...payload, tenantId } });
```'

assert_fails "mass-assignment-as-any" "mass-assignment-prisma" '```ts
await tx.user.create({ data: req.body as any });
```'

assert_fails "mass-assignment-parens-db" "mass-assignment-prisma" '```ts
await db.user.update({ where: { id }, data: (payload) });
```'

assert_fails "mass-assignment-spread-as" "mass-assignment-prisma" '```ts
await db.user.create({ data: { ...(dto as Record<string, unknown>), tenantId } });
```'

assert_fails "mass-assignment-local-tainted" "mass-assignment-prisma" '```ts
const bodyCopy = req.body;
await prisma.user.create({ data: bodyCopy });
```'

assert_fails "mass-assignment-local-spread-tainted" "mass-assignment-prisma" '```ts
const merged = { ...dto, tenantId };
await prisma.user.create({ data: merged });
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
class RolesGuard {
  canActivate(ctx: ExecutionContext): boolean {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>("roles", []);
    if (!requiredRoles) return true;
    return false;
  }
}
```'

assert_fails "roles-fail-open-length" "roles-guard-fail-open" '```ts
class RolesGuard {
  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<string[]>("roles", []);
    if (!required?.length) return true;
    return false;
  }
}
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

# 2. Casos que NO deben generar falsos positivos (validados por AST)
assert_passes "response-json-data-input" '```ts
function sendOk(response: Response, input: unknown) {
  return response.json({ data: input });
}
```'

assert_passes "non-role-guard-required-fields" '```ts
function validateForm(requiredFields?: string[]) {
  if (!requiredFields) return true;
  return requiredFields.length > 0;
}
```'

assert_passes "explicit-conditional-spread-prisma" '```ts
await tx.user.updateMany({
  where: { id, tenantId },
  data: {
    ...(dto.name !== undefined ? { name: dto.name } : {}),
  },
});
```'

assert_passes "local-const-object-literal" '```ts
const trustedDefaults = { email: "a@example.com", name: "Ana", role: "MEMBER", isActive: true } as const;
await prisma.user.create({ data: trustedDefaults });
```'

# 3. Los patrones peligrosos DEBEN pasar cuando están marcados como ❌ o en comandos rg
assert_passes "antipattern-marked" '```ts
// ❌ Incorrecto — vulnerable a mass assignment y SQL injection
await this.prisma.user.create({ data: payload });
await prisma.$queryRawUnsafe(`SELECT * FROM users`);

// ✅ Correcto — campos explícitos y query parametrizada
await this.prisma.user.create({ data: { email: dto.email, name: dto.name, tenantId } });
await prisma.$queryRaw`SELECT 1`;
```'

assert_passes "audit-rg-command" '```bash
rg -n "queryRawUnsafe|data:\s*dto" --glob "*.ts"
```'

echo "✓ test-check: todos los casos positivos, negativos y sin falsos positivos de check-ejemplos.sh pasaron"
