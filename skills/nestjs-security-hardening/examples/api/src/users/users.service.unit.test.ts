import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PrismaService, TenantTransactionClient } from '../prisma/prisma.service';
import { CreateUserInput, UpdateUserInput } from './user.schemas';
import { USER_PUBLIC_SELECT, UsersService } from './users.service';

describe('UsersService (unit — defensa en profundidad contra mass assignment)', () => {
  it('create() asigna solo campos permitidos aunque el llamador omita Zod y envíe campos privilegiados', async () => {
    let capturedCreateArgs: Record<string, unknown> | undefined;

    const fakeTx = {
      user: {
        create: async (args: Record<string, unknown>) => {
          capturedCreateArgs = args;
          return { id: 'u-1', email: 'ana@example.com', name: 'Ana' };
        },
      },
    } as unknown as TenantTransactionClient;

    const fakePrisma = {
      withTenant: async <T>(
        _tenantId: string,
        fn: (tx: TenantTransactionClient) => Promise<T>,
      ) => fn(fakeTx),
    } as unknown as PrismaService;

    const service = new UsersService(fakePrisma);

    // Simula un llamador interno que salta Zod y pasa propiedades extra privilegiadas
    const pollutedInput = {
      email: 'ana@example.com',
      name: 'Ana',
      password: 'PasswordSegura123!',
      id: '00000000-0000-4000-8000-000000000099',
      role: 'SUPERADMIN',
      status: 'SUSPENDED',
      isActive: false,
      tenantId: 'tenant-atacante',
      permissions: ['*'],
      extraField: 'inyeccion',
    } as unknown as CreateUserInput;

    await service.create('tenant-real', pollutedInput);

    assert.ok(capturedCreateArgs, 'Debe llamar a tx.user.create');
    assert.deepEqual(capturedCreateArgs.select, USER_PUBLIC_SELECT);

    const data = capturedCreateArgs.data as Record<string, unknown>;
    assert.deepEqual(Object.keys(data).sort(), [
      'email',
      'isActive',
      'name',
      'passwordHash',
      'permissions',
      'role',
      'status',
      'tenantId',
    ]);
    assert.equal(data.tenantId, 'tenant-real');
    assert.equal(data.email, 'ana@example.com');
    assert.equal(data.name, 'Ana');
    assert.equal(data.role, 'MEMBER');
    assert.equal(data.status, 'ACTIVE');
    assert.equal(data.isActive, true);
    assert.deepEqual(data.permissions, []);
    assert.equal(typeof data.passwordHash, 'string');
    assert.ok((data.passwordHash as string).startsWith('argon2id$'));
    assert.equal('password' in data, false);
    assert.equal('id' in data, false);
    assert.equal('extraField' in data, false);
  });

  it('update() asigna solo name aunque el llamador envíe role, status, isActive, tenantId o permissions', async () => {
    let capturedUpdateManyArgs: Record<string, unknown> | undefined;

    const fakeTx = {
      user: {
        updateMany: async (args: Record<string, unknown>) => {
          capturedUpdateManyArgs = args;
          return { count: 1 };
        },
        findFirst: async () => ({ id: 'u-1', name: 'Nuevo Nombre' }),
      },
    } as unknown as TenantTransactionClient;

    const fakePrisma = {
      withTenant: async <T>(
        _tenantId: string,
        fn: (tx: TenantTransactionClient) => Promise<T>,
      ) => fn(fakeTx),
    } as unknown as PrismaService;

    const service = new UsersService(fakePrisma);

    const pollutedUpdate = {
      name: 'Nuevo Nombre',
      email: 'hacked@example.com',
      role: 'SUPERADMIN',
      status: 'DELETED',
      isActive: false,
      tenantId: 'tenant-atacante',
      permissions: ['*'],
      passwordHash: 'forged',
    } as unknown as UpdateUserInput;

    await service.update('tenant-real', 'u-1', pollutedUpdate);

    assert.ok(capturedUpdateManyArgs, 'Debe llamar a tx.user.updateMany');
    assert.deepEqual(capturedUpdateManyArgs.where, {
      id: 'u-1',
      tenantId: 'tenant-real',
    });
    assert.deepEqual(capturedUpdateManyArgs.data, { name: 'Nuevo Nombre' });
  });
});
