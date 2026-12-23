import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';
import { RefreshTokenService, sha256 } from './refresh-token.service';

describe('RefreshTokenService (Redis real — rotación atómica y concurrencia)', () => {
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

  it('rota un token opaco guardando solo su hash SHA-256 en Redis (nunca el token en claro)', async () => {
    const userId = 'user-normal-1';
    const rt1 = await service.issue(userId);

    // El token en claro nunca existe como clave en Redis
    assert.equal(await redis.get(`rt:${rt1}`), null);
    assert.ok(await redis.get(`rt:${sha256(rt1)}`));

    const { userId: rotatedUser, refreshToken: rt2 } = await service.rotate(rt1);
    assert.equal(rotatedUser, userId);
    assert.notEqual(rt2, rt1);

    // rt1 ya no existe como activo; rt2 sí funciona
    assert.equal(await redis.get(`rt:${sha256(rt1)}`), null);
    const second = await service.rotate(rt2);
    assert.equal(second.userId, userId);

    await service.revokeAllForUser(userId);
  });

  it('dos renovaciones simultáneas del mismo token: solo una entra y la segunda revoca atómicamente toda la familia (incluido el token nuevo)', async () => {
    const userId = 'user-concurrent-1';
    const initialToken = await service.issue(userId);

    // Disparar dos renovaciones concurrentes con el mismo token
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

    // El token emitido a la ganadora DEBE haber quedado revocado atómicamente por detección de reuso
    const winnerNewToken = fulfilled[0].value.refreshToken;
    await assert.rejects(
      () => service.rotate(winnerNewToken),
      UnauthorizedException,
      'El nuevo token de la familia comprometida debe quedar invalidado sin carrera',
    );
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
