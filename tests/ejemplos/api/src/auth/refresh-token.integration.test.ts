import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';
import { RefreshTokenService, sha256 } from './refresh-token.service';

describe('RefreshTokenService (Redis standalone real — rotación y revocación atómicas)', () => {
  let redisA: Redis;
  let redisB: Redis;
  let serviceA: RefreshTokenService;
  let serviceB: RefreshTokenService;

  before(async () => {
    const redisUrl = process.env.REDIS_URL;
    assert.ok(redisUrl, 'REDIS_URL debe estar definida para probar refresh tokens contra Redis real');
    redisA = new Redis(redisUrl);
    redisB = new Redis(redisUrl);
    await Promise.all([redisA.ping(), redisB.ping()]);
    serviceA = new RefreshTokenService(redisA);
    serviceB = new RefreshTokenService(redisB);
  });

  after(async () => {
    await Promise.all([redisA?.quit(), redisB?.quit()]);
  });

  it('inicializa rt:user_gen al emitir, rota guardando solo SHA-256 y mantiene acotado el set de familia', async () => {
    const userId = 'user-normal-1';
    await redisA.del(`rt:user_gen:${userId}`, `rt:user:${userId}`);

    let current = await serviceA.issue(userId);
    assert.equal(await redisA.get(`rt:user_gen:${userId}`), '1');
    assert.equal(await redisA.get(`rt:${current}`), null);
    assert.ok(await redisA.get(`rt:${sha256(current)}`));

    let familyId = '';
    for (let i = 0; i < 5; i++) {
      const next = await serviceA.rotate(current);
      assert.equal(next.userId, userId);
      familyId = next.familyId;
      current = next.refreshToken;
    }

    const members = await redisA.smembers(`rt:family:${familyId}`);
    assert.deepEqual(members, [sha256(current)]);

    await serviceA.revokeAllForUser(userId);
  });

  it('dos renovaciones simultáneas (dos clientes Redis): solo una entra y la segunda revoca toda la familia', async () => {
    const userId = 'user-concurrent-1';
    const initialToken = await serviceA.issue(userId);

    const settled = await Promise.allSettled([
      serviceA.rotate(initialToken),
      serviceB.rotate(initialToken),
    ]);

    const fulfilled = settled.filter(
      (r): r is PromiseFulfilledResult<{ userId: string; familyId: string; refreshToken: string }> =>
        r.status === 'fulfilled',
    );
    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    assert.equal(fulfilled.length, 1, 'Exactamente una renovación puede tener éxito');
    assert.equal(rejected.length, 1, 'La renovación concurrente debe fallar por reuso');
    assert.ok(rejected[0].reason instanceof UnauthorizedException);

    await assert.rejects(() => serviceA.rotate(fulfilled[0].value.refreshToken), UnauthorizedException);
  });

  it('intercalación rotate + revokeAllForUser en ambos órdenes con dos clientes nunca deja sesión viva', async () => {
    const userId = 'user-revoke-race-1';

    for (let i = 0; i < 20; i++) {
      const initial = await serviceA.issue(userId);

      // Alternar el orden de encolado entre los dos clientes independientes
      const [revokeResult, rotateResult] =
        i % 2 === 0
          ? await Promise.allSettled([
              serviceA.revokeAllForUser(userId),
              serviceB.rotate(initial),
            ])
          : await (async () => {
              const [rot, rev] = await Promise.allSettled([
                serviceA.rotate(initial),
                serviceB.revokeAllForUser(userId),
              ]);
              return [rev, rot] as const;
            })();

      assert.equal(revokeResult.status, 'fulfilled');

      await assert.rejects(() => serviceA.rotate(initial), UnauthorizedException);
      if (rotateResult.status === 'fulfilled') {
        await assert.rejects(
          () => serviceB.rotate(rotateResult.value.refreshToken),
          UnauthorizedException,
          'Ningún sucesor emitido durante revokeAllForUser puede sobrevivir al cierre global',
        );
      }
    }

    const freshAfterRevoke = await serviceA.issue(userId);
    const rotated = await serviceB.rotate(freshAfterRevoke);
    assert.equal(rotated.userId, userId);
    await serviceA.revokeAllForUser(userId);
  });

  it('fail-closed: si se pierde rt:user_gen (y el índice de usuario) con el token vivo, rotate se deniega', async () => {
    const userId = 'user-lost-gen-1';
    const token = await serviceA.issue(userId);

    // Simular pérdida del contador de generación y del índice de usuario mientras rt:<hash> sigue vivo
    await redisA.del(`rt:user_gen:${userId}`, `rt:user:${userId}`);
    assert.ok(await redisA.get(`rt:${sha256(token)}`), 'el token sigue presente antes de intentar rotar');

    await assert.rejects(
      () => serviceA.rotate(token),
      UnauthorizedException,
      'rotate debe fallar cerrado cuando falta rt:user_gen:<userId>',
    );
    assert.equal(await redisA.get(`rt:${sha256(token)}`), null, 'el token huérfano debe limpiarse al denegarse');
  });

  it('revokeAllForUser invalida todas las familias activas del usuario', async () => {
    const userId = 'user-logout-all-1';
    const rtA = await serviceA.issue(userId);
    const rtB = await serviceB.issue(userId);

    await serviceA.revokeAllForUser(userId);

    await assert.rejects(() => serviceA.rotate(rtA), UnauthorizedException);
    await assert.rejects(() => serviceB.rotate(rtB), UnauthorizedException);
  });
});
