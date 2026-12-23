# Prisma 7 — Testing

Estrategias para testear código que usa Prisma: mocking, test containers, y fixtures.

---

## Estrategias de testing

| Tipo             | Velocidad  | Confianza | Cuándo usar                 |
| ---------------- | ---------- | --------- | --------------------------- |
| Mock completo    | Muy rápida | Baja      | Tests unitarios de services |
| SQLite in-memory | Rápida     | Media     | Tests simples de queries    |
| Test container   | Lenta      | Alta      | Tests de integración        |
| DB de test       | Media      | Alta      | E2E tests                   |

---

## 1. Mock completo (tests unitarios)

Para tests unitarios donde solo quieres verificar la lógica del service:

```typescript
// __mocks__/prisma.mock.ts
import { PrismaClient } from "../src/generated/prisma/client.js";
import { mockDeep, DeepMockProxy } from "jest-mock-extended";

export type MockPrismaClient = DeepMockProxy<PrismaClient>;

export const createMockPrisma = (): MockPrismaClient => {
  return mockDeep<PrismaClient>();
};
```

### Test unitario y E2E canónicos (ejecutados en CI)

- **Unit test con defensa en profundidad:** verifica que `UsersService.create()`/`update()` asignan únicamente campos permitidos y nunca propagan `role`, `status`, `isActive`, `tenantId` o `permissions` aunque se omita Zod (`nestjs-security-hardening/examples/api/src/users/users.service.unit.test.ts`).
- **Integration / E2E contra PostgreSQL 16 real:** aplica migraciones + `rls.sql`, ejecuta la app con `appuser` (`NOSUPERUSER NOBYPASSRLS`) y prueba mass assignment (`400` + BD intacta), aislamiento multi-tenant, fail-closed sin tenant y `RolesGuard` fail-closed (`nestjs-security-hardening/examples/api/src/users.e2e.test.ts`). Ver [Prisma Testing](https://www.prisma.io/docs/orm/prisma-client/testing/unit-testing).

---

## 2. Test Containers (tests de integración)

Base de datos PostgreSQL real en Docker, creada y destruida por test:

```bash
pnpm add -D @testcontainers/postgresql testcontainers
```

### Setup global

```typescript
// test/setup/test-db.ts
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { execSync } from "child_process";

let container: StartedPostgreSqlContainer;

export async function setupTestDatabase() {
  container = await new PostgreSqlContainer("postgres:16")
    .withDatabase("test_db")
    .withUsername("test")
    .withPassword("test")
    .start();

  const databaseUrl = container.getConnectionUri();
  process.env.DATABASE_URL = databaseUrl;

  // Aplicar migraciones
  execSync("npx prisma migrate deploy", {
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });

  return container;
}

export async function teardownTestDatabase() {
  if (container) {
    await container.stop();
  }
}

export function getTestDatabaseUrl(): string {
  return container.getConnectionUri();
}
```

### Jest config

```typescript
// jest.integration.config.ts
export default {
  moduleFileExtensions: ["js", "json", "ts"],
  rootDir: ".",
  testRegex: ".*\\.integration\\.spec\\.ts$",
  transform: { "^.+\\.(t|j)s$": "ts-jest" },
  globalSetup: "./test/setup/global-setup.ts",
  globalTeardown: "./test/setup/global-teardown.ts",
  setupFilesAfterEnv: ["./test/setup/setup-after-env.ts"],
  testTimeout: 30000,
};
```

```typescript
// test/setup/global-setup.ts
import { setupTestDatabase } from "./test-db";

export default async () => {
  await setupTestDatabase();
};
```

```typescript
// test/setup/global-teardown.ts
import { teardownTestDatabase } from "./test-db";

export default async () => {
  await teardownTestDatabase();
};
```

### Test de integración, Factories y Limpieza de BD

- **Integración con PostgreSQL real:** usa `nestjs-security-hardening/examples/api/src/users.e2e.test.ts` como referencia (se ejecuta contra `postgres:16-alpine` con cuentas separadas `ADMIN_DATABASE_URL` y `DATABASE_URL` de `appuser`).
- **Factories:** construye fixtures con `tenantId` explícito y hashes `argon2id` (`nestjs-security-hardening/examples/api/src/common/password.ts`), nunca hashes `bcrypt` ni credenciales reales.
- **Limpieza entre tests:** trunca tablas en la BD efímera de pruebas usando `prisma.$executeRaw` parametrizado o bloques `PL/pgSQL` con `format('%I', tablename)` (jamás `$executeRawUnsafe` con interpolación JS) y prueba tanto rollback de transacciones como soft delete sobre la BD real ([Prisma Integration Testing](https://www.prisma.io/docs/orm/prisma-client/testing/integration-testing)).

---

## package.json scripts

```json
{
  "scripts": {
    "test": "jest",
    "test:watch": "jest --watch",
    "test:cov": "jest --coverage",
    "test:integration": "jest --config jest.integration.config.ts",
    "test:e2e": "jest --config jest.e2e.config.ts"
  }
}
```

---

## Checklist

- [ ] Decidir estrategia por tipo de test (mock vs container)
- [ ] Configurar test containers para integración
- [ ] Crear factories para cada modelo principal
- [ ] Helper para limpiar DB entre tests
- [ ] Separar configs de Jest (unit, integration, e2e)
- [ ] CI ejecuta tests con PostgreSQL real (GitHub Actions + services)
