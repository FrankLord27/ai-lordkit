import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';

const sessionGenerationTtlSeconds = 7 * 24 * 60 * 60;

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
redis.call('EXPIRE', genKey, ARGV[4])
redis.call('SET', KEYS[1], cjson.encode({ userId = ARGV[1], familyId = ARGV[2], generation = generation }), 'EX', ARGV[4])
redis.call('SADD', KEYS[2], ARGV[5])
redis.call('EXPIRE', KEYS[2], ARGV[4])
redis.call('SET', KEYS[3], cjson.encode({ userId = ARGV[1], familyId = ARGV[2], generation = generation }), 'EX', ARGV[3])
redis.call('SADD', KEYS[4], ARGV[7])
redis.call('EXPIRE', KEYS[4], ARGV[4])
redis.call('SADD', KEYS[6], ARGV[2])
redis.call('EXPIRE', KEYS[6], ARGV[4])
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

const rotateRefreshScript = `
local value = redis.call('GET', KEYS[1])
if value then
  local session = cjson.decode(value)
  local familyId = session.familyId
  local userId = session.userId
  local generation = redis.call('GET', 'rt:user_gen:' .. userId)
  if not generation or generation ~= session.generation then
    return { 'INVALID_GENERATION' }
  end
  local familyKey = 'rt:family:' .. familyId
  local userKey = 'rt:user:' .. userId
  local refreshTtl = tonumber(ARGV[4])
  local accessTtl = tonumber(ARGV[5])

  redis.call('DEL', KEYS[1])
  redis.call('SET', KEYS[2], familyId, 'EX', refreshTtl)
  redis.call('SET', 'rt:' .. ARGV[1], cjson.encode({ userId = userId, familyId = familyId, generation = generation }), 'EX', refreshTtl)
  redis.call('SREM', familyKey, ARGV[3])
  redis.call('SADD', familyKey, ARGV[1])
  redis.call('EXPIRE', familyKey, refreshTtl)
  redis.call('SADD', userKey, familyId)
  redis.call('EXPIRE', userKey, refreshTtl)
  redis.call('SET', 'rt:family-meta:' .. familyId, userId, 'EX', refreshTtl)
  redis.call('SET', KEYS[3], cjson.encode({ userId = userId, familyId = familyId, generation = generation }), 'EX', accessTtl)
  redis.call('SADD', 'session:user:' .. userId, ARGV[2])
  redis.call('EXPIRE', 'session:user:' .. userId, refreshTtl)
  redis.call('EXPIRE', 'rt:user_gen:' .. userId, refreshTtl)
  return { 'OK', userId, familyId }
end

local reusedFamily = redis.call('GET', KEYS[2])
if reusedFamily then
  local familyKey = 'rt:family:' .. reusedFamily
  local metaKey = 'rt:family-meta:' .. reusedFamily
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
        if ok and session.familyId == reusedFamily then
          redis.call('DEL', 'session:' .. hash)
          redis.call('SREM', sessionKey, hash)
        end
      end
    end
    redis.call('SREM', 'rt:user:' .. userId, reusedFamily)
  end
  redis.call('DEL', familyKey, metaKey)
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

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async ttl(key: string): Promise<number> {
    return this.client.ttl(key);
  }

  async delete(key: string): Promise<void> {
    await this.client.del(key);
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
    );
  }

  async rotateRefreshToken(
    oldTokenHash: string,
    newTokenHash: string,
    newAccessHash: string,
    refreshTtlSeconds: number,
    accessTtlSeconds: number,
  ): Promise<{ userId: string; familyId: string } | null> {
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
    );
    if (
      !Array.isArray(rawResult)
      || rawResult[0] !== 'OK'
      || typeof rawResult[1] !== 'string'
      || typeof rawResult[2] !== 'string'
    ) {
      return null;
    }
    return { userId: rawResult[1], familyId: rawResult[2] };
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
      String(sessionGenerationTtlSeconds),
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
