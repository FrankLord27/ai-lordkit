import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import { sessionLimits } from './auth/session-limits.js';

const incrementScript = [
  "local hits = redis.call('INCR', KEYS[1])",
  "if hits == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end",
  'return hits',
].join('; ');

const issueSessionScript = `
local genKey = KEYS[5]
local generation = redis.call('GET', genKey)
if not generation then
  redis.call('SET', genKey, ARGV[6], 'EX', ARGV[4], 'NX')
  generation = redis.call('GET', genKey)
end
redis.call('EXPIRE', genKey, ARGV[8])
local expiresAt = tonumber(redis.call('TIME')[1]) + tonumber(ARGV[8])
local mfa = ARGV[9] == '1'
redis.call('SET', KEYS[1], cjson.encode({ userId = ARGV[1], familyId = ARGV[2], generation = generation, expiresAt = expiresAt, mfa = mfa }), 'EX', ARGV[4])
redis.call('SADD', KEYS[2], ARGV[5])
redis.call('EXPIRE', KEYS[2], ARGV[4])
redis.call('SET', KEYS[3], cjson.encode({ userId = ARGV[1], familyId = ARGV[2], generation = generation, mfa = mfa }), 'EX', ARGV[3])
redis.call('SADD', KEYS[4], ARGV[7])
redis.call('EXPIRE', KEYS[4], ARGV[8])
redis.call('SADD', KEYS[6], ARGV[2])
redis.call('EXPIRE', KEYS[6], ARGV[8])
redis.call('SET', KEYS[7], ARGV[1], 'EX', ARGV[4])
return generation
`;

const revokeSessionScript = `
local value = redis.call('GET', KEYS[1])
if value then
  local ok, session = pcall(cjson.decode, value)
  if ok and session.userId then
    redis.call('SREM', 'session:user:' .. session.userId, ARGV[1])
  end
end
redis.call('DEL', KEYS[1])
return value
`;

const revokeFamilyLua = `
local familyId = ARGV[1]
local metaKey = 'rt:family-meta:' .. familyId
local userId = redis.call('GET', metaKey)
local familyKey = 'rt:family:' .. familyId
local hashes = redis.call('SMEMBERS', familyKey)
for _, hash in ipairs(hashes) do
  redis.call('DEL', 'rt:' .. hash)
end
if userId then
  local sessionKey = 'session:user:' .. userId
  local sessions = redis.call('SMEMBERS', sessionKey)
  for _, hash in ipairs(sessions) do
    local value = redis.call('GET', 'session:' .. hash)
    if value then
      local ok, session = pcall(cjson.decode, value)
      if ok and session.familyId == familyId then
        redis.call('DEL', 'session:' .. hash)
        redis.call('SREM', sessionKey, hash)
      end
    end
  end
  redis.call('SREM', 'rt:user:' .. userId, familyId)
end
redis.call('DEL', familyKey, metaKey)
return 'OK'
`;

// Presupuesto de correo por cuenta: ráfaga de 3, uno más cada 30 min y nunca dos en 60 s.
// La recarga es menor que la vida del enlace (60 min): aunque un tercero la agote,
// en el buzón del dueño siempre queda un enlace vivo.
const takeMailBudgetScript = `
local now = tonumber(redis.call('TIME')[1])
local saved = redis.call('HMGET', KEYS[1], 'tokens', 'at', 'last')
local tokens = tonumber(saved[1]) or 3
local at = tonumber(saved[2]) or now
local last = tonumber(saved[3]) or 0
local gained = math.floor((now - at) / 1800)
if gained > 0 then
  tokens = math.min(3, tokens + gained)
  at = at + gained * 1800
end
if tokens == 3 then at = now end
if tokens < 1 or now - last < 60 then return 0 end
redis.call('HSET', KEYS[1], 'tokens', tokens - 1, 'at', at, 'last', now)
redis.call('EXPIRE', KEYS[1], 5400)
return 1
`;

// Navegador conocido: un ZSET por marca con las cuentas que entraron y cuándo caduca cada una.
// Se rota en cada entrada y conserva las demás cuentas vigentes del mismo navegador,
// con sus intentos fallidos: solo entrar en una cuenta reinicia su contador.
const registerDeviceScript = `
local now = tonumber(redis.call('TIME')[1])
local previous = redis.call('ZRANGEBYSCORE', KEYS[1], now + 1, '+inf', 'WITHSCORES')
for index = 1, #previous, 2 do
  local account = previous[index]
  redis.call('ZADD', KEYS[2], previous[index + 1], account)
  local attempts = ARGV[3] .. account
  if account ~= ARGV[1] and redis.call('EXISTS', attempts) == 1 then
    redis.call('RENAME', attempts, ARGV[4] .. account)
  end
end
redis.call('DEL', ARGV[3] .. ARGV[1])
redis.call('DEL', KEYS[1])
redis.call('ZADD', KEYS[2], now + tonumber(ARGV[2]), ARGV[1])
redis.call('EXPIRE', KEYS[2], ARGV[2])
return 'OK'
`;

// Comprueba y cuenta a la vez: una rotación no puede colarse entre las dos cosas.
const countDeviceAttemptScript = `
local expiresAt = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not expiresAt or tonumber(expiresAt) <= tonumber(redis.call('TIME')[1]) then return 0 end
local hits = redis.call('INCR', KEYS[2])
if hits == 1 then redis.call('EXPIRE', KEYS[2], ARGV[2]) end
return hits
`;

// Intentos de cada cuenta desde una marca: la clave es este prefijo más la cuenta.
const deviceAttemptsPrefix = (deviceHash: string): string => `login:device:${deviceHash}:`;

// Segundo paso pendiente: cuenta el intento antes de comparar y, pasado el límite, deja de existir.
const takeMfaChallengeScript = `
local data = redis.call('HGET', KEYS[1], 'data')
if not data then return false end
if redis.call('HINCRBY', KEYS[1], 'attempts', 1) > tonumber(ARGV[1]) then
  redis.call('DEL', KEYS[1])
  return false
end
return data
`;

const refundAttemptScript = `
if tonumber(redis.call('GET', KEYS[1]) or '0') > 0 then redis.call('DECR', KEYS[1]) end
return 'OK'
`;

// Los índices por usuario (rt:user, session:user, rt:user_gen) duran el plazo absoluto:
// los comparten todas sus sesiones y ninguna puede acortarlos.
const rotateRefreshScript = `
local function revokeFamily(familyId)
  local familyKey = 'rt:family:' .. familyId
  local metaKey = 'rt:family-meta:' .. familyId
  local userId = redis.call('GET', metaKey)
  local hashes = redis.call('SMEMBERS', familyKey)
  for _, hash in ipairs(hashes) do
    redis.call('DEL', 'rt:' .. hash)
  end
  if userId then
    local sessionKey = 'session:user:' .. userId
    local sessions = redis.call('SMEMBERS', sessionKey)
    for _, hash in ipairs(sessions) do
      local value = redis.call('GET', 'session:' .. hash)
      if value then
        local ok, session = pcall(cjson.decode, value)
        if ok and session.familyId == familyId then
          redis.call('DEL', 'session:' .. hash)
          redis.call('SREM', sessionKey, hash)
        end
      end
    end
    redis.call('SREM', 'rt:user:' .. userId, familyId)
  end
  redis.call('DEL', familyKey, metaKey)
end

local value = redis.call('GET', KEYS[1])
if value then
  local session = cjson.decode(value)
  local familyId = session.familyId
  local userId = session.userId
  local generation = redis.call('GET', 'rt:user_gen:' .. userId)
  if not generation or generation ~= session.generation then
    return { 'INVALID_GENERATION' }
  end

  -- Sin fecha límite (sesión anterior a este control) o ya vencida: se vuelve a entrar.
  local expiresAt = tonumber(session.expiresAt)
  local remaining = 0
  if expiresAt then
    remaining = expiresAt - tonumber(redis.call('TIME')[1])
  end
  if remaining <= 0 then
    redis.call('DEL', KEYS[1])
    revokeFamily(familyId)
    return { 'EXPIRED' }
  end

  local familyKey = 'rt:family:' .. familyId
  local userKey = 'rt:user:' .. userId
  local refreshTtl = math.min(tonumber(ARGV[4]), remaining)
  local accessTtl = math.min(tonumber(ARGV[5]), remaining)
  local absoluteTtl = tonumber(ARGV[6])

  redis.call('DEL', KEYS[1])
  -- La marca de uso dura hasta el límite para detectar el reuso aunque pase la inactividad.
  redis.call('SET', KEYS[2], familyId, 'EX', remaining)
  redis.call('SET', 'rt:' .. ARGV[1], cjson.encode({ userId = userId, familyId = familyId, generation = generation, expiresAt = expiresAt, mfa = session.mfa == true }), 'EX', refreshTtl)
  redis.call('SREM', familyKey, ARGV[3])
  redis.call('SADD', familyKey, ARGV[1])
  redis.call('EXPIRE', familyKey, refreshTtl)
  redis.call('SADD', userKey, familyId)
  redis.call('EXPIRE', userKey, absoluteTtl)
  redis.call('SET', 'rt:family-meta:' .. familyId, userId, 'EX', refreshTtl)
  redis.call('SET', KEYS[3], cjson.encode({ userId = userId, familyId = familyId, generation = generation, mfa = session.mfa == true }), 'EX', accessTtl)
  redis.call('SADD', 'session:user:' .. userId, ARGV[2])
  redis.call('EXPIRE', 'session:user:' .. userId, absoluteTtl)
  redis.call('EXPIRE', 'rt:user_gen:' .. userId, absoluteTtl)
  return { 'OK', userId, familyId, refreshTtl, accessTtl }
end

local reusedFamily = redis.call('GET', KEYS[2])
if reusedFamily then
  revokeFamily(reusedFamily)
  return { 'REUSE_REVOKED' }
end

return { 'INVALID' }
`;

const revokeUserScript = `
local sessionKey = 'session:user:' .. ARGV[1]
local sessions = redis.call('SMEMBERS', sessionKey)
for _, hash in ipairs(sessions) do
  redis.call('DEL', 'session:' .. hash)
end
redis.call('DEL', sessionKey)

local userKey = 'rt:user:' .. ARGV[1]
local families = redis.call('SMEMBERS', userKey)
for _, familyId in ipairs(families) do
  local familyKey = 'rt:family:' .. familyId
  local hashes = redis.call('SMEMBERS', familyKey)
  for _, hash in ipairs(hashes) do
    redis.call('DEL', 'rt:' .. hash)
  end
  redis.call('DEL', familyKey, 'rt:family-meta:' .. familyId)
end
redis.call('DEL', userKey)
redis.call('SET', 'rt:user_gen:' .. ARGV[1], ARGV[2], 'EX', ARGV[3])
return 'OK'
`;

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly client: Redis;

  constructor(config: ConfigService) {
    this.client = new Redis(config.getOrThrow<string>('REDIS_URL'), {
      connectTimeout: 5_000,
      enableOfflineQueue: false,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status === 'ready') {
      await this.client.quit();
    } else {
      this.client.disconnect();
    }
  }

  async incrementWindow(key: string, windowSeconds: number): Promise<number> {
    const hits = await this.client.eval(incrementScript, 1, key, windowSeconds);
    if (typeof hits !== 'number') {
      throw new Error('Redis devolvió un contador de intentos no numérico.');
    }
    return hits;
  }

  /** Devuelve 0 si la cuenta no ha entrado con esta marca; si no, los intentos en la ventana. */
  async countDeviceAttempt(
    deviceHash: string,
    accountHash: string,
    windowSeconds: number,
  ): Promise<number> {
    const hits = await this.client.eval(
      countDeviceAttemptScript,
      2,
      `device:${deviceHash}`,
      `${deviceAttemptsPrefix(deviceHash)}${accountHash}`,
      accountHash,
      windowSeconds,
    );
    if (typeof hits !== 'number') {
      throw new Error('Redis devolvió un contador de intentos no numérico.');
    }
    return hits;
  }

  async registerDevice(
    previousHash: string | null,
    nextHash: string,
    accountHash: string,
    ttlSeconds: number,
  ): Promise<void> {
    await this.client.eval(
      registerDeviceScript,
      2,
      `device:${previousHash ?? 'none'}`,
      `device:${nextHash}`,
      accountHash,
      String(ttlSeconds),
      deviceAttemptsPrefix(previousHash ?? 'none'),
      deviceAttemptsPrefix(nextHash),
    );
  }

  /** Devuelve al contador un intento que resultó correcto. */
  async refundAttempt(key: string): Promise<void> {
    await this.client.eval(refundAttemptScript, 1, key);
  }

  async createMfaChallenge(tokenHash: string, data: string, ttlSeconds: number): Promise<void> {
    const key = `mfa:challenge:${tokenHash}`;
    await this.client.multi().hset(key, 'data', data).expire(key, ttlSeconds).exec();
  }

  async takeMfaChallenge(tokenHash: string, maximum: number): Promise<string | null> {
    const data = await this.client.eval(takeMfaChallengeScript, 1, `mfa:challenge:${tokenHash}`, maximum);
    return typeof data === 'string' ? data : null;
  }

  /** Solo una petición lo consigue: es la que abre la sesión. */
  async consumeMfaChallenge(tokenHash: string): Promise<boolean> {
    return (await this.client.del(`mfa:challenge:${tokenHash}`)) === 1;
  }

  async takeMailBudget(key: string): Promise<boolean> {
    return (await this.client.eval(takeMailBudgetScript, 1, key)) === 1;
  }

  /** Identidad de la cuenta en las marcas de navegador; cambia al olvidarlas todas. */
  async deviceAccountId(accountHash: string): Promise<string> {
    const epoch = await this.client.get(`login:device-epoch:${accountHash}`);
    return epoch === null
      ? accountHash
      : createHash('sha256').update(`${accountHash}:${epoch}`).digest('hex');
  }

  async forgetKnownDevices(accountHash: string): Promise<void> {
    await this.client.set(`login:device-epoch:${accountHash}`, randomBytes(16).toString('base64url'));
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async ttl(key: string): Promise<number> {
    return this.client.ttl(key);
  }

  async delete(key: string): Promise<void> {
    await this.client.del(key);
  }

  async setWithTtl(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.client.set(key, value, 'EX', ttlSeconds);
  }

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return (await this.client.set(key, value, 'EX', ttlSeconds, 'NX')) === 'OK';
  }

  async revokeAccessSession(tokenHash: string): Promise<string | null> {
    const raw = await this.client.eval(
      revokeSessionScript,
      1,
      `session:${tokenHash}`,
      tokenHash,
    );
    if (typeof raw !== 'string') return null;
    try {
      const session: unknown = JSON.parse(raw);
      return typeof session === 'object'
        && session !== null
        && 'familyId' in session
        && typeof session.familyId === 'string'
        ? session.familyId
        : null;
    } catch {
      return null;
    }
  }

  async issueSession(
    accessHash: string,
    refreshHash: string,
    userId: string,
    familyId: string,
    accessTtlSeconds: number,
    refreshTtlSeconds: number,
    sessionGeneration: string,
    absoluteTtlSeconds: number = sessionLimits.absoluteTtlSeconds,
    mfa = false,
  ): Promise<void> {
    await this.client.eval(
      issueSessionScript,
      7,
      `rt:${refreshHash}`,
      `rt:family:${familyId}`,
      `session:${accessHash}`,
      `session:user:${userId}`,
      `rt:user_gen:${userId}`,
      `rt:user:${userId}`,
      `rt:family-meta:${familyId}`,
      userId,
      familyId,
      String(accessTtlSeconds),
      String(refreshTtlSeconds),
      refreshHash,
      sessionGeneration,
      accessHash,
      String(absoluteTtlSeconds),
      mfa ? '1' : '0',
    );
  }

  async rotateRefreshToken(
    oldTokenHash: string,
    newTokenHash: string,
    newAccessHash: string,
    refreshTtlSeconds: number,
    accessTtlSeconds: number,
    absoluteTtlSeconds: number = sessionLimits.absoluteTtlSeconds,
  ): Promise<{
    userId: string;
    familyId: string;
    refreshTtlSeconds: number;
    accessTtlSeconds: number;
  } | null> {
    const rawResult: unknown = await this.client.eval(
      rotateRefreshScript,
      3,
      `rt:${oldTokenHash}`,
      `rt:used:${oldTokenHash}`,
      `session:${newAccessHash}`,
      newTokenHash,
      newAccessHash,
      oldTokenHash,
      String(refreshTtlSeconds),
      String(accessTtlSeconds),
      String(absoluteTtlSeconds),
    );
    if (
      !Array.isArray(rawResult)
      || rawResult[0] !== 'OK'
      || typeof rawResult[1] !== 'string'
      || typeof rawResult[2] !== 'string'
      || typeof rawResult[3] !== 'number'
      || typeof rawResult[4] !== 'number'
    ) {
      return null;
    }
    return {
      userId: rawResult[1],
      familyId: rawResult[2],
      refreshTtlSeconds: rawResult[3],
      accessTtlSeconds: rawResult[4],
    };
  }

  async revokeRefreshFamily(familyId: string): Promise<void> {
    await this.client.eval(revokeFamilyLua, 0, familyId);
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    await this.client.eval(
      revokeUserScript,
      0,
      userId,
      randomBytes(32).toString('base64url'),
      String(sessionLimits.absoluteTtlSeconds),
    );
  }

  async revokeRefreshToken(tokenHash: string): Promise<void> {
    const active = await this.client.get(`rt:${tokenHash}`);
    const usedFamily = await this.client.get(`rt:used:${tokenHash}`);
    let familyId = usedFamily;
    if (active) {
      const session: unknown = JSON.parse(active);
      if (typeof session === 'object' && session !== null && 'familyId' in session
        && typeof session.familyId === 'string') {
        familyId = session.familyId;
      }
    }
    if (familyId) await this.revokeRefreshFamily(familyId);
  }

  async getUserGeneration(userId: string): Promise<string | null> {
    return this.client.get(`rt:user_gen:${userId}`);
  }
}
