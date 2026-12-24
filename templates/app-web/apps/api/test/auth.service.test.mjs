import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuthService } from '../dist/auth/auth.service.js';

const fixtureCredential = ['integration', 'user', 'example', 'only'].join('-');

test('AuthService.register ignores contaminated privilege fields', async () => {
  let createArgs;
  const createdAt = new Date('2026-01-01T00:00:00.000Z');
  const service = new AuthService({
    user: {
      create: async (args) => {
        createArgs = args;
        return {
          id: 'server-user-id',
          email: 'unit@example.com',
          displayName: 'Unit User',
          role: args.data.role,
          status: args.data.status,
          isActive: args.data.isActive,
          createdAt,
        };
      },
    },
  }, {
    incrementWindow: async () => 1,
  }, {
    enqueue: async () => {},
  });

  await service.register({
    email: 'unit@example.com',
    displayName: 'Unit User',
    password: fixtureCredential,
    role: 'ADMIN',
    status: 'DISABLED',
    isActive: false,
    tenantId: 'attacker-tenant',
    permissions: ['*'],
  }, '127.0.0.1');

  assert.deepEqual(createArgs.data, {
    email: 'unit@example.com',
    displayName: 'Unit User',
    passwordHash: createArgs.data.passwordHash,
    role: 'USER',
    status: 'ACTIVE',
    isActive: true,
  });
  assert.match(createArgs.data.passwordHash, /^argon2id\$1\$/);
});
