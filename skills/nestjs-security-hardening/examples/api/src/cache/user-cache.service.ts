import { Injectable, NotFoundException } from '@nestjs/common';
import Redis from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateUserInput } from '../users/user.schemas';
import { USER_PUBLIC_SELECT } from '../users/users.service';

export interface PublicUser {
  id: string;
  tenantId: string;
  email: string;
  name: string;
  role: string;
  status: string;
  isActive: boolean;
  permissions: string[];
  createdAt: Date | string;
  updatedAt: Date | string;
}

const USER_CACHE_TTL_SECONDS = 300;

@Injectable()
export class UserCacheService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: Redis,
  ) {}

  private cacheKey(tenantId: string, id: string): string {
    return `tenant:${tenantId}:user:${id}`;
  }

  /** Cache-Aside: misma clave con tenantId para leer y escribir, proyección pública sin passwordHash. */
  async getUser(tenantId: string, id: string): Promise<PublicUser | null> {
    const key = this.cacheKey(tenantId, id);
    const cached = await this.redis.get(key);
    if (cached) {
      return JSON.parse(cached) as PublicUser;
    }

    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      }),
    );

    if (user) {
      await this.redis.setex(key, USER_CACHE_TTL_SECONDS, JSON.stringify(user));
    }
    return user;
  }

  /** Write-Through: actualiza en BD vía withTenant con asignación explícita y refresca la misma clave con tenant. */
  async updateUser(
    tenantId: string,
    id: string,
    input: UpdateUserInput,
  ): Promise<PublicUser> {
    const user = await this.prisma.withTenant(tenantId, async (tx) => {
      const res = await tx.user.updateMany({
        where: { id, tenantId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
      });
      if (res.count === 0) throw new NotFoundException('Usuario no encontrado');

      const fresh = await tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      });
      if (!fresh) throw new NotFoundException('Usuario no encontrado');
      return fresh;
    });

    await this.redis.setex(
      this.cacheKey(tenantId, id),
      USER_CACHE_TTL_SECONDS,
      JSON.stringify(user),
    );
    return user;
  }

  /** Invalidación por evento acotada al tenant. */
  async invalidateUser(tenantId: string, id: string): Promise<void> {
    await this.redis.del(this.cacheKey(tenantId, id));
  }
}
