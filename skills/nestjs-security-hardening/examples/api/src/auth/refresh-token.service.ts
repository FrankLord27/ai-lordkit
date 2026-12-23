import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';

const TTL_SECONDS = 7 * 24 * 60 * 60;

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function newUserVersion(): string {
  return randomBytes(16).toString('base64url');
}

/**
 * Requisitos de infraestructura:
 * - ÚNICAMENTE Redis de una instancia (standalone / primary-replica). No es apto para Redis Cluster (claves dinámicas -> CROSSSLOT).
 * - Instancia dedicada a sesiones con `maxmemory-policy noeviction` y persistencia AOF (`appendonly yes`),
 *   para que `rt:user_ver:<userId>` no se expulse nunca bajo presión de memoria.
 * - `rt:user_ver:<userId>` almacena una versión aleatoria opaca de 128 bits (nunca un contador que vuelva a 1),
 *   renovada al inicializar y en cada `revokeAllForUser`, comparada por igualdad exacta de cadena (fail-closed).
 */
const ISSUE_REFRESH_LUA = `
local ver = redis.call('GET', KEYS[1])
if not ver then
  ver = ARGV[5]
  redis.call('SET', KEYS[1], ver)
end
local userId = ARGV[1]
local familyId = ARGV[2]
local hash = ARGV[3]
local ttl = tonumber(ARGV[4])
local familyKey = 'rt:family:' .. familyId
local userKey = 'rt:user:' .. userId

redis.call('SET', 'rt:' .. hash, cjson.encode({ userId = userId, familyId = familyId, ver = ver }), 'EX', ttl)
redis.call('SADD', familyKey, hash)
redis.call('EXPIRE', familyKey, ttl)
redis.call('SADD', userKey, familyId)
redis.call('EXPIRE', userKey, ttl)
return ver
`;

const ROTATE_REFRESH_LUA = `
local data = redis.call('GET', KEYS[1])
if data then
  local parsed = cjson.decode(data)
  local familyId = parsed.familyId
  local userId = parsed.userId
  local tokenVer = parsed.ver
  local currentVer = redis.call('GET', 'rt:user_ver:' .. userId)
  local familyKey = 'rt:family:' .. familyId
  local userKey = 'rt:user:' .. userId
  local oldHash = ARGV[1]
  local newHash = ARGV[2]
  local ttl = tonumber(ARGV[3])

  -- Fail-closed: si falta la versión del usuario (pérdida/expulsión) o no coincide exactamente, denegar
  if (not currentVer) or (type(tokenVer) ~= 'string') or (tokenVer == '') or (currentVer ~= tokenVer) then
    redis.call('DEL', KEYS[1])
    redis.call('SREM', familyKey, oldHash)
    return { 'REVOKED' }
  end

  redis.call('DEL', KEYS[1])
  redis.call('SREM', familyKey, oldHash)
  redis.call('SET', KEYS[2], familyId, 'EX', ttl)
  redis.call('SET', 'rt:' .. newHash, cjson.encode({ userId = userId, familyId = familyId, ver = tokenVer }), 'EX', ttl)
  redis.call('SADD', familyKey, newHash)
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

const REVOKE_FAMILY_LUA = `
local familyKey = KEYS[1]
local members = redis.call('SMEMBERS', familyKey)
for _, h in ipairs(members) do
  redis.call('DEL', 'rt:' .. h)
end
redis.call('DEL', familyKey)
return #members
`;

const REVOKE_ALL_LUA = `
local userKey = KEYS[1]
local verKey = KEYS[2]
local nextVer = ARGV[1]
redis.call('SET', verKey, nextVer)
local families = redis.call('SMEMBERS', userKey)
for _, familyId in ipairs(families) do
  local familyKey = 'rt:family:' .. familyId
  local members = redis.call('SMEMBERS', familyKey)
  for _, h in ipairs(members) do
    redis.call('DEL', 'rt:' .. h)
  end
  redis.call('DEL', familyKey)
end
redis.call('DEL', userKey)
return nextVer
`;

@Injectable()
export class RefreshTokenService {
  constructor(private readonly redis: Redis) {}

  async issue(userId: string, familyId: string = randomUUID()): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    const hash = sha256(raw);
    const initialVer = newUserVersion();
    await this.redis.eval(
      ISSUE_REFRESH_LUA,
      1,
      `rt:user_ver:${userId}`,
      userId,
      familyId,
      hash,
      String(TTL_SECONDS),
      initialVer,
    );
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
      oldHash,
      nextHash,
      String(TTL_SECONDS),
    )) as [string, string?, string?];

    if (result[0] === 'OK' && result[1] && result[2]) {
      return { userId: result[1], familyId: result[2], refreshToken: nextRaw };
    }

    throw new UnauthorizedException('Sesión inválida');
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.redis.eval(REVOKE_FAMILY_LUA, 1, `rt:family:${familyId}`);
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const nextVer = newUserVersion();
    await this.redis.eval(
      REVOKE_ALL_LUA,
      2,
      `rt:user:${userId}`,
      `rt:user_ver:${userId}`,
      nextVer,
    );
  }
}
