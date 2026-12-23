import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';
import {
  ABSOLUTE_TTL_SECONDS,
  IDLE_TTL_SECONDS,
  RefreshTokenService,
  sha256,
} from './refresh-token.service';

describe('RefreshTokenService (Redis standalone real — versión opaca aleatoria y atomicidad Lua)', () => {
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

  it('inicializa rt:user_ver con versión opaca aleatoria (no contador), guarda solo SHA-256 y acota la familia', async () => {
    const userId = 'user-normal-1';
    await redisA.del(`rt:user_ver:${userId}`, `rt:user:${userId}`);

    let current = await serviceA.issue(userId);
    const ver = await redisA.get(`rt:user_ver:${userId}`);
    assert.ok(ver && ver.length >= 20 && !/^\d+$/.test(ver), 'rt:user_ver debe ser una cadena aleatoria opaca, nunca un entero');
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
    const verAfterRevoke = await redisA.get(`rt:user_ver:${userId}`);
    assert.ok(verAfterRevoke && verAfterRevoke !== ver, 'revokeAllForUser debe asignar una versión aleatoria distinta');
  });

  it('dos renovaciones simultáneas (dos clientes Redis): solo una entra y la segunda revoca toda la familia', async () => {
    const userId = 'user-concurrent-1';
    const initialToken = await serviceA.issue(userId);

    const settled = await Promise.allSettled([
      serviceA.rotate(initialToken),
      serviceB.rotate(initialToken),
    ]);

    const fulfilled = settled.filter(
      (r): r is PromiseFulfilledResult<{ userId: string; familyId: string; refreshToken: string; ttlSeconds: number }> =>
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

  it('fail-closed: si se pierden rt:user_ver y rt:user sin operación intermedia, rotate se deniega y limpia el token', async () => {
    const userId = 'user-lost-ver-0';
    const token = await serviceA.issue(userId);

    await redisA.del(`rt:user_ver:${userId}`, `rt:user:${userId}`);
    assert.ok(await redisA.get(`rt:${sha256(token)}`), 'el token sigue presente antes de intentar rotar');

    await assert.rejects(
      () => serviceA.rotate(token),
      UnauthorizedException,
      'rotate debe fallar cerrado cuando falta rt:user_ver:<userId>',
    );
    assert.equal(await redisA.get(`rt:${sha256(token)}`), null, 'el token huérfano debe limpiarse al denegarse');
  });

  it('secuencia 1 (pérdida parcial + revokeAllForUser): el token antiguo NUNCA se acepta tras revocar', async () => {
    const userId = 'user-partial-loss-seq1';
    const oldToken = await serviceA.issue(userId);

    // Simular pérdida de rt:user y rt:user_ver dejando rt:<hash> vivo
    await redisA.del(`rt:user:${userId}`, `rt:user_ver:${userId}`);
    assert.ok(await redisA.get(`rt:${sha256(oldToken)}`));

    await serviceA.revokeAllForUser(userId);

    await assert.rejects(
      () => serviceB.rotate(oldToken),
      UnauthorizedException,
      'revokeAllForUser tras pérdida parcial debe generar nueva versión opaca que invalide el token antiguo',
    );
    assert.equal(await redisA.get(`rt:${sha256(oldToken)}`), null);
  });

  it('secuencia 2 (pérdida parcial + nueva emisión): el token antiguo se deniega mientras el nuevo rota', async () => {
    const userId = 'user-partial-loss-seq2';
    const oldToken = await serviceA.issue(userId);

    await redisA.del(`rt:user:${userId}`, `rt:user_ver:${userId}`);
    assert.ok(await redisA.get(`rt:${sha256(oldToken)}`));

    const freshToken = await serviceA.issue(userId);

    await assert.rejects(
      () => serviceB.rotate(oldToken),
      UnauthorizedException,
      'issue tras pérdida parcial debe crear una versión opaca nueva que invalide el token anterior',
    );
    assert.equal(await redisA.get(`rt:${sha256(oldToken)}`), null);

    const rotatedFresh = await serviceB.rotate(freshToken);
    assert.equal(rotatedFresh.userId, userId);
    await serviceA.revokeAllForUser(userId);
  });

  it('secuencia 3 (pérdida de índice + revokeAll + pérdida de versión + nueva emisión): el token antiguo sigue rechazado', async () => {
    const userId = 'user-partial-loss-seq3';
    const oldToken = await serviceA.issue(userId);

    // 1. Se pierde rt:user (revokeAllForUser no puede borrar rt:<oldHash>)
    await redisA.del(`rt:user:${userId}`);
    // 2. Se revoca todo (cambia rt:user_ver)
    await serviceA.revokeAllForUser(userId);
    // 3. Se pierde rt:user_ver y el usuario vuelve a iniciar sesión
    await redisA.del(`rt:user_ver:${userId}`);
    const freshToken = await serviceA.issue(userId);

    assert.ok(await redisA.get(`rt:${sha256(oldToken)}`), 'el token antiguo seguía en Redis');

    await assert.rejects(
      () => serviceB.rotate(oldToken),
      UnauthorizedException,
      'El token antiguo jamás puede volver a coincidir con una versión recién emitida',
    );
    assert.equal(await redisA.get(`rt:${sha256(oldToken)}`), null);

    const rotatedFresh = await serviceB.rotate(freshToken);
    assert.equal(rotatedFresh.userId, userId);
    await serviceA.revokeAllForUser(userId);
  });

  async function setDeadline(token: string, secondsFromNow: number | null): Promise<void> {
    const key = `rt:${sha256(token)}`;
    const data = JSON.parse((await redisA.get(key)) ?? '{}');
    const [now] = await redisA.time();
    if (secondsFromNow === null) delete data.expiresAt;
    else data.expiresAt = Number(now) + secondsFromNow;
    await redisA.set(key, JSON.stringify(data), 'KEEPTTL');
  }

  it('la fecha límite se fija al emitir y la rotación la conserva', async () => {
    let token = await serviceA.issue('user-deadline-1');
    const read = async (raw: string) => JSON.parse((await redisA.get(`rt:${sha256(raw)}`)) ?? '{}');
    const { expiresAt } = await read(token);
    const [now] = await redisA.time();
    assert.ok(Math.abs(expiresAt - Number(now) - ABSOLUTE_TTL_SECONDS) <= 5);
    for (let i = 0; i < 3; i += 1) {
      const rotated = await serviceB.rotate(token);
      token = rotated.refreshToken;
      assert.equal((await read(token)).expiresAt, expiresAt);
      assert.ok(rotated.ttlSeconds <= IDLE_TTL_SECONDS);
    }
  });

  it('rotar no pasa del límite y pasado el límite se rechaza', async () => {
    let token = await serviceA.issue('user-deadline-2');
    await setDeadline(token, 3);
    for (let i = 0; i < 3; i += 1) {
      const rotated = await serviceB.rotate(token);
      token = rotated.refreshToken;
      assert.ok(rotated.ttlSeconds <= 3);
      assert.ok((await redisA.ttl(`rt:${sha256(token)}`)) <= 3);
    }
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    await assert.rejects(() => serviceA.rotate(token), UnauthorizedException);
  });

  it('un token vencido o sin fecha límite se rechaza dentro del script y revoca su familia', async () => {
    for (const secondsFromNow of [-1, null]) {
      const token = await serviceA.issue('user-deadline-3');
      await setDeadline(token, secondsFromNow);
      await assert.rejects(() => serviceB.rotate(token), UnauthorizedException);
      assert.equal(await redisA.get(`rt:${sha256(token)}`), null);
    }
  });

  it('una sesión cercana a su límite no acorta las demás del usuario', async () => {
    const userId = 'user-deadline-4';
    const short = await serviceA.issue(userId);
    const long = await serviceA.issue(userId);
    await setDeadline(short, 2);
    await serviceA.rotate(short);
    assert.ok((await redisA.ttl(`rt:user:${userId}`)) > IDLE_TTL_SECONDS);
    assert.equal((await serviceB.rotate(long)).userId, userId);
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
