import type { RegisterInput } from '@app/contracts';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { hashPassword } from './secrets.js';

// Solo la usa el comando local admin:create; no la expongas en ningún controlador.
export async function createFirstAdmin(prisma: PrismaClient, input: RegisterInput): Promise<void> {
  const passwordHash = await hashPassword(input.password);
  try {
    await prisma.$transaction(async (tx) => {
      if (await tx.user.count({ where: { role: 'ADMIN' } }) > 0) {
        throw new Error('Ya existe un administrador; este comando solo crea el primero.');
      }
      await tx.user.create({
        data: {
          email: input.email,
          displayName: input.displayName,
          passwordHash,
          role: 'ADMIN',
          status: 'ACTIVE',
          isActive: true,
          emailVerifiedAt: new Date(),
        },
        select: { id: true },
      });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch (error) {
    // No se asciende una cuenta existente: pudo registrarla otra persona con ese correo.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new Error('Ese correo ya tiene una cuenta. Usa otro para el administrador.');
    }
    throw error;
  }
}
