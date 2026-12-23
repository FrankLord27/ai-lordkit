import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { NotFoundException } from '@nestjs/common';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { hashPassword } from '../common/password';
import { PrismaService } from '../prisma/prisma.service';
import { UserCacheService } from './user-cache.service';

describe('UserCacheService (PostgreSQL 16 + Redis 7 — aislamiento de caché entre dos tenants)', () => {
  let prismaService: PrismaService;
  let redis: Redis;
  let cacheService: UserCacheService;
  let adminPool: Pool;
  let tenantAId: string;
  let tenantBId: string;
  let userAId: string;
  let userBId: string;

  before(async () => {
    const adminUrl = process.env.ADMIN_DATABASE_URL;
    const redisUrl = process.env.REDIS_URL;
    assert.ok(adminUrl, 'ADMIN_DATABASE_URL requerida');
    assert.ok(redisUrl, 'REDIS_URL requerida');

    adminPool = new Pool({ connectionString: adminUrl });
    prismaService = new PrismaService();
    await prismaService.onModuleInit();

    redis = new Redis(redisUrl);
    await redis.ping();
    cacheService = new UserCacheService(prismaService, redis);

    const resA = await adminPool.query<{ id: string }>(
      `INSERT INTO "Tenant" ("id", "name") VALUES (gen_random_uuid(), 'Cache Tenant A') RETURNING "id"`,
    );
    const resB = await adminPool.query<{ id: string }>(
      `INSERT INTO "Tenant" ("id", "name") VALUES (gen_random_uuid(), 'Cache Tenant B') RETURNING "id"`,
    );
    tenantAId = resA.rows[0].id;
    tenantBId = resB.rows[0].id;

    const pwHash = await hashPassword('PasswordSegura123!');
    const uA = await prismaService.withTenant(tenantAId, (tx) =>
      tx.user.create({
        data: {
          tenantId: tenantAId,
          email: 'cache-a@example.com',
          name: 'Usuario A',
          passwordHash: pwHash,
          role: 'MEMBER',
          status: 'ACTIVE',
          isActive: true,
          permissions: [],
        },
        select: { id: true },
      }),
    );
    const uB = await prismaService.withTenant(tenantBId, (tx) =>
      tx.user.create({
        data: {
          tenantId: tenantBId,
          email: 'cache-b@example.com',
          name: 'Usuario B',
          passwordHash: pwHash,
          role: 'MEMBER',
          status: 'ACTIVE',
          isActive: true,
          permissions: [],
        },
        select: { id: true },
      }),
    );
    userAId = uA.id;
    userBId = uB.id;
  });

  after(async () => {
    await cacheService?.invalidateUser(tenantAId, userAId);
    await cacheService?.invalidateUser(tenantBId, userBId);
    await redis?.quit();
    await prismaService?.onModuleDestroy();
    if (adminPool) {
      await adminPool.query(`DELETE FROM "Tenant" WHERE "id" IN ($1, $2)`, [tenantAId, tenantBId]);
      await adminPool.end();
    }
  });

  it('usa la misma clave con tenantId para leer y escribir, sin mezclar datos entre Tenant A y Tenant B ni filtrar passwordHash', async () => {
    // 1. Miss en Tenant A -> lee BD y guarda en tenant:<A>:user:<id>
    const firstA = await cacheService.getUser(tenantAId, userAId);
    assert.ok(firstA);
    assert.equal(firstA.name, 'Usuario A');
    assert.equal(firstA.tenantId, tenantAId);
    assert.equal('passwordHash' in firstA, false);

    // Verificar que la clave existe con prefijo de tenant y sin passwordHash
    const rawCached = await redis.get(`tenant:${tenantAId}:user:${userAId}`);
    assert.ok(rawCached);
    assert.equal(rawCached.includes('passwordHash'), false);

    // 2. Tenant B pide el ID del usuario de Tenant A -> debe devolver null (ni hit cruzado ni fila en BD)
    const crossRead = await cacheService.getUser(tenantBId, userAId);
    assert.equal(crossRead, null);

    // 3. Hit en Tenant A devuelve el registro cacheado
    const hitA = await cacheService.getUser(tenantAId, userAId);
    assert.equal(hitA?.id, userAId);
    assert.equal(hitA?.name, 'Usuario A');

    // 4. Write-Through en Tenant A actualiza BD y la misma clave de caché
    const updatedA = await cacheService.updateUser(tenantAId, userAId, {
      name: 'Usuario A Actualizado',
    });
    assert.equal(updatedA.name, 'Usuario A Actualizado');
    assert.equal('passwordHash' in updatedA, false);

    const afterUpdate = await cacheService.getUser(tenantAId, userAId);
    assert.equal(afterUpdate?.name, 'Usuario A Actualizado');

    // 5. Tenant B no puede modificar el usuario de Tenant A ni contaminar su caché
    await assert.rejects(
      () => cacheService.updateUser(tenantBId, userAId, { name: 'Hackeado' }),
      NotFoundException,
    );
    const stillA = await cacheService.getUser(tenantAId, userAId);
    assert.equal(stillA?.name, 'Usuario A Actualizado');

    // 6. Tenant B sigue accediendo a su propio usuario con normalidad
    const ownB = await cacheService.getUser(tenantBId, userBId);
    assert.equal(ownB?.name, 'Usuario B');
  });
});
