import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

const incrementScript = [
  "local hits = redis.call('INCR', KEYS[1])",
  "if hits == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end",
  'return hits',
].join('; ');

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

  async setIfAbsent(key: string, value: string, ttlSeconds: number): Promise<boolean> {
    return (await this.client.set(key, value, 'EX', ttlSeconds, 'NX')) === 'OK';
  }
}
