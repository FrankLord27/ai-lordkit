import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';

// Los plazos de la sesión viven solo aquí.
/** Sin rotar durante este tiempo, el refresh muere. Debe superar la vida del acceso (15 min). */
export const IDLE_TTL_SECONDS = 24 * 60 * 60;
/** Vida máxima desde que se entra; la rotación nunca la alarga. */
export const ABSOLUTE_TTL_SECONDS = 7 * 24 * 60 * 60;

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
local absoluteTtl = tonumber(ARGV[6])
local expiresAt = tonumber(redis.call('TIME')[1]) + absoluteTtl
local familyKey = 'rt:family:' .. familyId
local userKey = 'rt:user:' .. userId

redis.call('SET', 'rt:' .. hash, cjson.encode({ userId = userId, familyId = familyId, ver = ver, expiresAt = expiresAt }), 'EX', ttl)
redis.call('SADD', familyKey, hash)
redis.call('EXPIRE', familyKey, ttl)
redis.call('SADD', userKey, familyId)
-- rt:user lo comparten todas las familias: dura el plazo absoluto y ninguna lo acorta
redis.call('EXPIRE', userKey, absoluteTtl)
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
  local absoluteTtl = tonumber(ARGV[4])

  -- Fail-closed: si falta la versión del usuario (pérdida/expulsión) o no coincide exactamente, denegar
  if (not currentVer) or (type(tokenVer) ~= 'string') or (tokenVer == '') or (currentVer ~= tokenVer) then
    redis.call('DEL', KEYS[1])
    redis.call('SREM', familyKey, oldHash)
    return { 'REVOKED' }
  end

  -- Sin fecha límite (token anterior a este control) o ya vencida: se vuelve a entrar
  local expiresAt = tonumber(parsed.expiresAt)
  local remaining = 0
  if expiresAt then
    remaining = expiresAt - tonumber(redis.call('TIME')[1])
  end
  if remaining <= 0 then
    redis.call('DEL', KEYS[1])
    for _, h in ipairs(redis.call('SMEMBERS', familyKey)) do
      redis.call('DEL', 'rt:' .. h)
    end
    redis.call('DEL', familyKey)
    redis.call('SREM', userKey, familyId)
    return { 'EXPIRED' }
  end
  ttl = math.min(ttl, remaining)

  redis.call('DEL', KEYS[1])
  redis.call('SREM', familyKey, oldHash)
  -- La marca de uso dura hasta el límite para detectar el reuso aunque pase la inactividad
  redis.call('SET', KEYS[2], familyId, 'EX', remaining)
  redis.call('SET', 'rt:' .. newHash, cjson.encode({ userId = userId, familyId = familyId, ver = tokenVer, expiresAt = expiresAt }), 'EX', ttl)
  redis.call('SADD', familyKey, newHash)
  redis.call('EXPIRE', familyKey, ttl)
  redis.call('SADD', userKey, familyId)
  redis.call('EXPIRE', userKey, absoluteTtl)
  return { 'OK', userId, familyId, ttl }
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
      String(IDLE_TTL_SECONDS),
      initialVer,
      String(ABSOLUTE_TTL_SECONDS),
    );
    return raw;
  }

  /** `ttlSeconds` es lo que le queda al nuevo token: úsalo como maxAge de la cookie. */
  async rotate(
    raw: string,
  ): Promise<{ userId: string; familyId: string; refreshToken: string; ttlSeconds: number }> {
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
      String(IDLE_TTL_SECONDS),
      String(ABSOLUTE_TTL_SECONDS),
    )) as [string, string?, string?, number?];

    if (result[0] === 'OK' && result[1] && result[2] && result[3]) {
      return { userId: result[1], familyId: result[2], refreshToken: nextRaw, ttlSeconds: result[3] };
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
