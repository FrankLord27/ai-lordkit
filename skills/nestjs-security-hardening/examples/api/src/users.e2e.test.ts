import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from './app.module';
import { PrismaService } from './prisma/prisma.service';

describe('Patrón canónico de usuarios + aislamiento multi-tenant con RLS sin superusuario', () => {
  let app: INestApplication;
  let prismaService: PrismaService;
  let adminPool: Pool;
  let tenantAId: string;
  let tenantBId: string;
  let createdUserId: string;

  const authHeader = (tenantId: string, roles: string[] = ['ADMIN']) =>
    JSON.stringify({ userId: '00000000-0000-4000-8000-000000000001', tenantId, roles });

  before(async () => {
    const adminUrl = process.env.ADMIN_DATABASE_URL;
    assert.ok(adminUrl, 'ADMIN_DATABASE_URL debe estar definida para preparar tenants');
    adminPool = new Pool({ connectionString: adminUrl });

    const resA = await adminPool.query<{ id: string }>(
      `INSERT INTO "Tenant" ("id", "name") VALUES (gen_random_uuid(), 'Tenant A') RETURNING "id"`,
    );
    const resB = await adminPool.query<{ id: string }>(
      `INSERT INTO "Tenant" ("id", "name") VALUES (gen_random_uuid(), 'Tenant B') RETURNING "id"`,
    );
    tenantAId = resA.rows[0].id;
    tenantBId = resB.rows[0].id;

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
    prismaService = app.get(PrismaService);
  });

  after(async () => {
    await app?.close();
    if (adminPool) {
      await adminPool.query(`DELETE FROM "Tenant" WHERE "id" IN ($1, $2)`, [tenantAId, tenantBId]);
      await adminPool.end();
    }
  });

  it('la conexión de la app NO es superusuario y NO puede saltar RLS', async () => {
    const rows = await prismaService.client.$queryRaw<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

    assert.equal(rows.length, 1);
    assert.equal(rows[0].rolsuper, false, 'La cuenta de la app jamás debe ser superusuario');
    assert.equal(rows[0].rolbypassrls, false, 'La cuenta de la app jamás debe tener BYPASSRLS');
  });

  it('appuser no tiene permisos de lectura, escritura ni borrado sobre la tabla Tenant', async () => {
    await assert.rejects(
      () => prismaService.client.$queryRaw`SELECT count(*) FROM "Tenant"`,
      /permission denied/i,
      'appuser no debe poder leer la tabla Tenant',
    );

    await assert.rejects(
      () => prismaService.client.$executeRaw`UPDATE "Tenant" SET "name" = 'Hack' WHERE "id" = ${tenantAId}`,
      /permission denied/i,
      'appuser no debe poder actualizar la tabla Tenant',
    );

    await assert.rejects(
      () => prismaService.client.$executeRaw`DELETE FROM "Tenant" WHERE "id" = ${tenantAId}`,
      /permission denied/i,
      'appuser no debe poder borrar en la tabla Tenant (evita borrado en cascada)',
    );
  });

  it('POST /users rechaza con 400 cualquier campo privilegiado (mass assignment) y deja la BD intacta', async () => {
    const beforeCount = await adminPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "User" WHERE "tenantId" = $1`,
      [tenantAId],
    );

    const maliciousPayloads = [
      {
        email: 'evil-all@example.com',
        name: 'Atacante Completo',
        password: 'PasswordSegura123!',
        role: 'SUPERADMIN',
        status: 'SUSPENDED',
        isActive: false,
        tenantId: tenantBId,
        permissions: ['*'],
      },
      { email: 'evil-role@example.com', name: 'Atacante Role', password: 'PasswordSegura123!', role: 'ADMIN' },
      { email: 'evil-status@example.com', name: 'Atacante Status', password: 'PasswordSegura123!', status: 'LOCKED' },
      { email: 'evil-active@example.com', name: 'Atacante Active', password: 'PasswordSegura123!', isActive: false },
      { email: 'evil-tenant@example.com', name: 'Atacante Tenant', password: 'PasswordSegura123!', tenantId: tenantBId },
      { email: 'evil-perms@example.com', name: 'Atacante Perms', password: 'PasswordSegura123!', permissions: ['users:delete'] },
    ];

    for (const payload of maliciousPayloads) {
      const res = await request(app.getHttpServer())
        .post('/users')
        .set('x-test-user', authHeader(tenantAId))
        .send(payload);

      assert.equal(
        res.status,
        400,
        `Esperaba 400 para payload con campos prohibidos (${Object.keys(payload).join(', ')}), obtuvo ${res.status}`,
      );
    }

    const afterCount = await adminPool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "User" WHERE "tenantId" IN ($1, $2)`,
      [tenantAId, tenantBId],
    );
    assert.equal(afterCount.rows[0].count, beforeCount.rows[0].count, 'La BD debe quedar intacta');
  });

  it('POST /users crea usuario con defaults de servidor, hash argon2id y salida sin passwordHash', async () => {
    const res = await request(app.getHttpServer())
      .post('/users')
      .set('x-test-user', authHeader(tenantAId))
      .send({
        email: 'ANA@example.com',
        name: 'Ana Pérez',
        password: 'PasswordSegura123!',
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.email, 'ana@example.com');
    assert.equal(res.body.name, 'Ana Pérez');
    assert.equal(res.body.tenantId, tenantAId);
    assert.equal(res.body.role, 'MEMBER');
    assert.equal(res.body.status, 'ACTIVE');
    assert.equal(res.body.isActive, true);
    assert.deepEqual(res.body.permissions, []);
    assert.equal('passwordHash' in res.body, false, 'La respuesta jamás debe incluir passwordHash');
    assert.equal('password' in res.body, false, 'La respuesta jamás debe incluir password');

    createdUserId = res.body.id;

    // Verificar en BD que el password se guardó como argon2id (no texto plano)
    const dbRow = await adminPool.query<{ passwordHash: string }>(
      `SELECT "passwordHash" FROM "User" WHERE "id" = $1`,
      [createdUserId],
    );
    assert.ok(dbRow.rows[0].passwordHash.startsWith('argon2id$'));
  });

  it('PATCH /users/:id rechaza con 400 role, status, isActive, tenantId y permissions y deja la fila intacta', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/users/${createdUserId}`)
      .set('x-test-user', authHeader(tenantAId))
      .send({
        name: 'Nombre Robado',
        role: 'SUPERADMIN',
        status: 'DELETED',
        isActive: false,
        tenantId: tenantBId,
        permissions: ['*'],
      });

    assert.equal(res.status, 400);

    const dbRow = await adminPool.query<{
      name: string;
      role: string;
      status: string;
      isActive: boolean;
      tenantId: string;
      permissions: string[];
    }>(
      `SELECT "name", "role", "status", "isActive", "tenantId", "permissions" FROM "User" WHERE "id" = $1`,
      [createdUserId],
    );
    assert.deepEqual(dbRow.rows[0], {
      name: 'Ana Pérez',
      role: 'MEMBER',
      status: 'ACTIVE',
      isActive: true,
      tenantId: tenantAId,
      permissions: [],
    });
  });

  it('PATCH /users/:id actualiza solo campos permitidos y devuelve salida sin hash', async () => {
    const res = await request(app.getHttpServer())
      .patch(`/users/${createdUserId}`)
      .set('x-test-user', authHeader(tenantAId))
      .send({ name: 'Ana María Pérez' });

    assert.equal(res.status, 200);
    assert.equal(res.body.name, 'Ana María Pérez');
    assert.equal(res.body.role, 'MEMBER');
    assert.equal('passwordHash' in res.body, false);
  });

  it('GET /users pagina por cursor sin repetir ni saltar filas y limita el tamaño de página', async () => {
    // Misma fecha para todos: solo el desempate por id mantiene el orden estable.
    await adminPool.query(
      `INSERT INTO "User" ("id", "tenantId", "email", "name", "passwordHash", "createdAt", "updatedAt")
       SELECT gen_random_uuid(), $1, 'pag' || n || '@example.com', 'Pag', 'x', '2026-01-01', '2026-01-01'
       FROM generate_series(1, 5) AS n`,
      [tenantAId],
    );
    const total = await adminPool.query<{ id: string }>(
      `SELECT "id" FROM "User" WHERE "tenantId" = $1`,
      [tenantAId],
    );

    const vistos: string[] = [];
    let cursor: string | null = null;
    do {
      const res: request.Response = await request(app.getHttpServer())
        .get('/users')
        .query({ limit: 2, ...(cursor ? { cursor } : {}) })
        .set('x-test-user', authHeader(tenantAId));
      assert.equal(res.status, 200);
      assert.ok(res.body.items.length <= 2);
      vistos.push(...res.body.items.map((u: { id: string }) => u.id));
      cursor = res.body.nextCursor;
    } while (cursor);
    assert.deepEqual([...vistos].sort(), total.rows.map((r) => r.id).sort());

    for (const query of ['limit=101', 'limit=0', 'cursor=no-es-uuid', 'tenantId=otro']) {
      const res = await request(app.getHttpServer())
        .get(`/users?${query}`)
        .set('x-test-user', authHeader(tenantAId));
      assert.equal(res.status, 400, query);
    }
  });

  it('aislamiento multi-tenant: Tenant B no puede leer ni modificar usuarios de Tenant A', async () => {
    const listB = await request(app.getHttpServer())
      .get('/users')
      .set('x-test-user', authHeader(tenantBId));
    assert.equal(listB.status, 200);
    assert.deepEqual(listB.body, { items: [], nextCursor: null });

    const cursorDeA = await request(app.getHttpServer())
      .get('/users')
      .query({ cursor: createdUserId })
      .set('x-test-user', authHeader(tenantBId));
    assert.deepEqual(cursorDeA.body.items, [], 'un cursor de otro tenant no devuelve filas');

    const getB = await request(app.getHttpServer())
      .get(`/users/${createdUserId}`)
      .set('x-test-user', authHeader(tenantBId));
    assert.equal(getB.status, 404);

    const patchB = await request(app.getHttpServer())
      .patch(`/users/${createdUserId}`)
      .set('x-test-user', authHeader(tenantBId))
      .send({ name: 'Hackeado' });
    assert.equal(patchB.status, 404);
  });

  it('fail-closed: falta de contexto de tenant falla en la app y en PostgreSQL RLS', async () => {
    await assert.rejects(
      () => prismaService.withTenant(undefined, (tx) => tx.user.findMany()),
      UnauthorizedException,
    );

    // Incluso saltándose withTenant(), RLS sin app.current_tenant_id devuelve 0 filas.
    const rawWithoutTenant = await prismaService.client.user.findMany();
    assert.deepEqual(rawWithoutTenant, []);
  });

  it('RolesGuard fail-closed: deniega con 403 rutas sin @Roles/@AuthenticatedOnly/@Public', async () => {
    const res = await request(app.getHttpServer())
      .get('/users/undeclared-policy')
      .set('x-test-user', authHeader(tenantAId, ['ADMIN']));
    assert.equal(res.status, 403);

    const meRes = await request(app.getHttpServer())
      .get('/users/me')
      .set('x-test-user', authHeader(tenantAId, ['MEMBER']));
    assert.equal(meRes.status, 200);
  });
});
