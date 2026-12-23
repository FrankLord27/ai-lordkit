import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';

const TTL_SECONDS = 7 * 24 * 60 * 60;

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Script Lua ejecutado de forma 100% atómica en Redis:
 * - Si rt:<oldHash> existe: lo elimina, marca rt:used:<oldHash>=familyId,
 *   guarda rt:<newHash> y lo registra en rt:family:<familyId> sin ventana de carrera.
 * - Si rt:<oldHash> no existe pero rt:used:<oldHash> sí (reuso/concurrencia):
 *   revoca atómicamente TODOS los tokens activos de esa familia (incluido el recién emitido).
 */
const ROTATE_REFRESH_LUA = `
local data = redis.call('GET', KEYS[1])
if data then
  local parsed = cjson.decode(data)
  local familyId = parsed.familyId
  local userId = parsed.userId
  local familyKey = 'rt:family:' .. familyId
  local userKey = 'rt:user:' .. userId
  local ttl = tonumber(ARGV[2])

  redis.call('DEL', KEYS[1])
  redis.call('SET', KEYS[2], familyId, 'EX', ttl)
  redis.call('SET', 'rt:' .. ARGV[1], cjson.encode({ userId = userId, familyId = familyId }), 'EX', ttl)
  redis.call('SADD', familyKey, ARGV[1])
  redis.call('EXPIRE', familyKey, ttl)
  redis.call('SADD', userKey, familyId)
  redis.call('EXPIRE', userKey, ttl)
  return { 'OK', userId, familyId }
end

local reusedFamily = redis.call('GET', KEYS[2])
if reusedFamily then
  local familyKey = 'rt:family:' .. reusedFamily
  local members = redis.call('SMEMBERS', familyKey)
  for _, h in ipairs(members) do
    redis.call('DEL', 'rt:' .. h)
  end
  redis.call('DEL', familyKey)
  return { 'REUSE_REVOKED', reusedFamily }
end

return { 'INVALID' }
`;

@Injectable()
export class RefreshTokenService {
  constructor(private readonly redis: Redis) {}

  async issue(userId: string, familyId: string = randomUUID()): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    const hash = sha256(raw);
    await this.redis
      .multi()
      .set(`rt:${hash}`, JSON.stringify({ userId, familyId }), 'EX', TTL_SECONDS)
      .sadd(`rt:family:${familyId}`, hash)
      .expire(`rt:family:${familyId}`, TTL_SECONDS)
      .sadd(`rt:user:${userId}`, familyId)
      .expire(`rt:user:${userId}`, TTL_SECONDS)
      .exec();
    return raw;
  }

  async rotate(raw: string): Promise<{ userId: string; familyId: string; refreshToken: string }> {
    const oldHash = sha256(raw);
    const nextRaw = randomBytes(32).toString('base64url');
    const nextHash = sha256(nextRaw);

    const result = (await this.redis.eval(
      ROTATE_REFRESH_LUA,
      2,
      `rt:${oldHash}`,
      `rt:used:${oldHash}`,
      nextHash,
      String(TTL_SECONDS),
    )) as [string, string?, string?];

    if (result[0] === 'OK' && result[1] && result[2]) {
      return { userId: result[1], familyId: result[2], refreshToken: nextRaw };
    }

    throw new UnauthorizedException('Sesión inválida');
  }

  async revokeFamily(familyId: string): Promise<void> {
    const hashes = await this.redis.smembers(`rt:family:${familyId}`);
    const tx = this.redis.multi().del(`rt:family:${familyId}`);
    for (const h of hashes) tx.del(`rt:${h}`);
    await tx.exec();
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const families = await this.redis.smembers(`rt:user:${userId}`);
    for (const f of families) await this.revokeFamily(f);
    await this.redis.del(`rt:user:${userId}`);
  }
}
