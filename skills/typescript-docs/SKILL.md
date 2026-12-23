---
name: typescript-docs
description: "TypeScript strict en NestJS y Next.js: tipos avanzados, inferencia desde Zod y errores comunes."
---

# TypeScript — Referencia Completa (Strict Mode)

## Documentación oficial (Context7)

Para la doc oficial y actualizada de TypeScript, consulta el MCP **Context7** (`resolve-library-id` → `query-docs`) antes de generar código con APIs que no domines al 100%. Si contradice esta skill en una regla del estándar, gana la skill; si es un detalle de API, gana Context7.

## Configuración obligatoria (tsconfig.json)

```json
{
  "compilerOptions": {
    "strict": true,
    "noImplicitAny": true,
    "strictNullChecks": true,
    "strictFunctionTypes": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": false
  }
}
```

> Nota: `exactOptionalPropertyTypes: false` evita incompatibilidades con inputs opcionales de Prisma 7 (`undefined` explícito en objetos `where`/`data`).

## Utility types más usados en el stack

```typescript
// ❌ NUNCA derives UpdateUserDto de Partial<User>: expone role, status, isActive, tenantId y passwordHash
// ✅ Deriva DTOs de entrada desde schemas Zod .strict() por operación (ver nestjs-security-hardening §9)
type UpdateUserInput = Partial<Pick<User, "name">>;

// Pick — solo ciertos campos
type UserPublic = Pick<User, "id" | "name" | "email">;

// Omit — excluir campos sensibles
type UserWithoutPassword = Omit<User, "passwordHash">;

// ReturnType — extraer tipo de retorno
type QueryResult = ReturnType<typeof findUser>;

// Awaited — desenvolver Promise
type ResolvedUser = Awaited<ReturnType<typeof fetchUser>>;

// Record — objeto con claves tipadas
type RolePermissions = Record<Role, Permission[]>;
```

## Reglas no negociables

- **`any` está prohibido** — usar `unknown` + type guard, o definir el tipo correcto
- **`as Tipo`** solo cuando sea absolutamente necesario y con comentario de por qué
- **`!` non-null assertion** evitar — mejor narrowing o optional chaining
- **Discriminated unions** para modelar estados: `{ status: 'success', data: T } | { status: 'error', error: string }`
- **`satisfies`** para validar tipos sin widening: `const config = { ... } satisfies Config`
