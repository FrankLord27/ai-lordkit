# Aislamiento multi-tenant

Parte de la skill `nestjs-security-hardening`; los números de sección son los de su índice y las rutas `examples/` salen de la carpeta de la skill.

## 11. Multi-tenant (capa extra que Laravel no trae)

Primera capa: `tenantId` en todo `where` (sección 7) y denegar inmediatamente (fail-closed) si falta el contexto de tenant. Segunda capa en PostgreSQL con Row Level Security fail-closed (`NULLIF` evita que una cadena vacía coincida), permisos **por tabla** (nunca `GRANT ALL TABLES` ni permisos sobre `"Tenant"`) y cuenta de aplicación **sin privilegios de superusuario** (`examples/api/prisma/rls.sql`):

```sql
-- sync:nestjs-security-hardening/examples/api/prisma/rls.sql
-- Configura rol sin privilegios de superusuario y RLS fail-closed para la prueba canónica.
-- appuser NO recibe permisos sobre "Tenant" (ni lectura ni escritura/borrado con cascada).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'appuser') THEN
    CREATE ROLE appuser LOGIN PASSWORD 'testpass' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

REVOKE ALL ON TABLE "Tenant" FROM appuser;
GRANT USAGE ON SCHEMA public TO appuser;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "User" TO appuser;

ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "User" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_tenant_isolation ON "User";
CREATE POLICY user_tenant_isolation ON "User"
  FOR ALL
  TO appuser
  USING ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), ''))
  WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), ''));
```

```ts
// sync:nestjs-security-hardening/examples/api/src/prisma/prisma.service.ts
import {
  Injectable,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { Prisma, PrismaClient } from '../generated/prisma/client';

export type TenantTransactionClient = Prisma.TransactionClient;

@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly pool: Pool;
  public readonly client: PrismaClient;

  constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL es obligatoria');
    }
    this.pool = new Pool({ connectionString });
    const adapter = new PrismaPg(this.pool);
    this.client = new PrismaClient({ adapter });
  }

  async onModuleInit(): Promise<void> {
    await this.client.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.$disconnect();
    await this.pool.end();
  }

  /**
   * Ejecuta una transacción fijando el tenant actual para RLS.
   * Falla cerrado (401) si falta el tenantId.
   */
  async withTenant<T>(
    tenantId: string | undefined,
    fn: (tx: TenantTransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!tenantId || tenantId.trim().length === 0) {
      throw new UnauthorizedException('Contexto de tenant obligatorio');
    }

    return this.client.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
      return fn(tx);
    });
  }
}
```

El usuario de BD de la app **no puede ser superusuario ni tener `BYPASSRLS`** (ambos saltan RLS incluso con `FORCE ROW LEVEL SECURITY`). Las migraciones corren con una cuenta separada en `.env.migrations`. Ver [PostgreSQL RLS](https://www.postgresql.org/docs/16/ddl-rowsecurity.html).

Resuelve el tenant en el guard desde la sesión, nunca en `NestMiddleware`. Usa `withTenant` y `set_config` local a la transacción. Si añades `$extends`, cubre ambas ramas de `upsert`, `createManyAndReturn` y las escrituras anidadas. Incluye el tenant en cada `@@unique` de negocio y prueba aislamiento con dos tenants y sin contexto.
