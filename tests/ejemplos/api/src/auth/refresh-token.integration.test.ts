import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';
import { RefreshTokenService, sha256 } from './refresh-token.service';

describe('RefreshTokenService (Redis standalone real — rotación y revocación atómicas)', () => {
  let redis: Redis;
  let service: RefreshTokenService;

  before(async () => {
    const redisUrl = process.env.REDIS_URL;
    assert.ok(redisUrl, 'REDIS_URL debe estar definida para probar refresh tokens contra Redis real');
    redis = new Redis(redisUrl);
    await redis.ping();
    service = new RefreshTokenService(redis);
  });

  after(async () => {
    await redis?.quit();
  });

  it('rota un token opaco guardando solo SHA-256 y retira el hash anterior de la familia (set acotado)', async () => {
    const userId = 'user-normal-1';
    let current = await service.issue(userId);
    assert.equal(await redis.get(`rt:${current}`), null);
    assert.ok(await redis.get(`rt:${sha256(current)}`));

    let familyId = '';
    for (let i = 0; i < 5; i++) {
      const next = await service.rotate(current);
      assert.equal(next.userId, userId);
      familyId = next.familyId;
      current = next.refreshToken;
    }

    // El set de familia mantiene solo el hash activo actual (no acumula hashes históricos)
    const members = await redis.smembers(`rt:family:${familyId}`);
    assert.deepEqual(members, [sha256(current)]);

    await service.revokeAllForUser(userId);
  });

  it('dos renovaciones simultáneas del mismo token: solo una entra y la segunda revoca atómicamente toda la familia', async () => {
    const userId = 'user-concurrent-1';
    const initialToken = await service.issue(userId);

    const settled = await Promise.allSettled([
      service.rotate(initialToken),
      service.rotate(initialToken),
    ]);

    const fulfilled = settled.filter(
      (r): r is PromiseFulfilledResult<{ userId: string; familyId: string; refreshToken: string }> =>
        r.status === 'fulfilled',
    );
    const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === 'rejected');

    assert.equal(fulfilled.length, 1, 'Exactamente una renovación puede tener éxito');
    assert.equal(rejected.length, 1, 'La renovación concurrente debe fallar por reuso');
    assert.ok(rejected[0].reason instanceof UnauthorizedException);

    // El sucesor emitido a la ganadora queda revocado atómicamente
    await assert.rejects(() => service.rotate(fulfilled[0].value.refreshToken), UnauthorizedException);
  });

  it('intercalación rotate + revokeAllForUser a la vez nunca deja ninguna sesión viva', async () => {
    const userId = 'user-revoke-race-1';

    for (let i = 0; i < 20; i++) {
      const initial = await service.issue(userId);

      // Competir revokeAllForUser y rotate simultáneamente
      const [revokeResult, rotateResult] = await Promise.allSettled([
        service.revokeAllForUser(userId),
        service.rotate(initial),
      ]);

      assert.equal(revokeResult.status, 'fulfilled');

      // Ni el token inicial ni ningún posible sucesor devuelto por rotate pueden seguir vivos tras revokeAllForUser
      await assert.rejects(() => service.rotate(initial), UnauthorizedException);
      if (rotateResult.status === 'fulfilled') {
        await assert.rejects(
          () => service.rotate(rotateResult.value.refreshToken),
          UnauthorizedException,
          'Ningún sucesor emitido durante revokeAllForUser puede sobrevivir al cierre global',
        );
      }
    }

    // Además, emitir una sesión nueva después de revokeAllForUser sí funciona con la nueva generación
    const freshAfterRevoke = await service.issue(userId);
    const rotated = await service.rotate(freshAfterRevoke);
    assert.equal(rotated.userId, userId);
    await service.revokeAllForUser(userId);
  });

  it('revokeAllForUser invalida todas las familias activas del usuario', async () => {
    const userId = 'user-logout-all-1';
    const rtA = await service.issue(userId);
    const rtB = await service.issue(userId);

    await service.revokeAllForUser(userId);

    await assert.rejects(() => service.rotate(rtA), UnauthorizedException);
    await assert.rejects(() => service.rotate(rtB), UnauthorizedException);
  });
});
