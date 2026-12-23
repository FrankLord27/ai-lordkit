import { z } from 'zod';

/**
 * Patrón canónico de usuarios (Zod 4 estricto por operación).
 * Ningún schema de entrada acepta role, status, isActive, tenantId ni permissions:
 * cualquier campo extra dispara 400 Bad Request vía ZodValidationPipe.
 */
export const CreateUserSchema = z
  .object({
    email: z.email().trim().toLowerCase().max(255),
    name: z.string().trim().min(2).max(100),
    password: z.string().min(12).max(128),
  })
  .strict();

export const UpdateUserSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
  })
  .strict();

/** Listado siempre paginado: 20 por página, 100 como máximo. */
export const ListUsersQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
    cursor: z.uuid().optional(),
  })
  .strict();

export type CreateUserInput = z.infer<typeof CreateUserSchema>;
export type UpdateUserInput = z.infer<typeof UpdateUserSchema>;
export type ListUsersQuery = z.infer<typeof ListUsersQuerySchema>;
