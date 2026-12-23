import { Injectable, NotFoundException } from '@nestjs/common';
import { hashPassword } from '../common/password';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserInput, UpdateUserInput } from './user.schemas';

/**
 * Proyección explícita de salida: jamás incluye passwordHash.
 */
export const USER_PUBLIC_SELECT = {
  id: true,
  tenantId: true,
  email: true,
  name: true,
  role: true,
  status: true,
  isActive: true,
  permissions: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async create(tenantId: string, input: CreateUserInput) {
    const passwordHash = await hashPassword(input.password);

    return this.prisma.withTenant(tenantId, (tx) =>
      tx.user.create({
        // Asignación explícita campo a campo; los privilegios siempre los fija el servidor.
        data: {
          tenantId,
          email: input.email,
          name: input.name,
          passwordHash,
          role: 'MEMBER',
          status: 'ACTIVE',
          isActive: true,
          permissions: [],
        },
        select: USER_PUBLIC_SELECT,
      }),
    );
  }

  async findAll(tenantId: string) {
    return this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findMany({
        where: { tenantId },
        select: USER_PUBLIC_SELECT,
        orderBy: { createdAt: 'desc' },
      }),
    );
  }

  async findById(tenantId: string, id: string) {
    const user = await this.prisma.withTenant(tenantId, (tx) =>
      tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      }),
    );
    if (!user) throw new NotFoundException('Usuario no encontrado');
    return user;
  }

  async update(tenantId: string, id: string, input: UpdateUserInput) {
    return this.prisma.withTenant(tenantId, async (tx) => {
      const updated = await tx.user.updateMany({
        where: { id, tenantId },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
        },
      });
      if (updated.count === 0) {
        throw new NotFoundException('Usuario no encontrado');
      }
      const user = await tx.user.findFirst({
        where: { id, tenantId },
        select: USER_PUBLIC_SELECT,
      });
      if (!user) throw new NotFoundException('Usuario no encontrado');
      return user;
    });
  }
}
