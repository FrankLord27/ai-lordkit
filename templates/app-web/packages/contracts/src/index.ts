import { z } from 'zod';

const emailSchema = z.email('Escribe un correo válido.')
  .max(254, 'El correo no puede superar los 254 caracteres.')
  .transform((value) => value.trim().toLowerCase());
const passwordSchema = z.string('Escribe la contraseña.')
  .min(12, 'La contraseña debe tener al menos 12 caracteres.')
  .max(128, 'La contraseña no puede superar los 128 caracteres.');

export const registerSchema = z.object({
  email: emailSchema,
  displayName: z.string('Escribe tu nombre.')
    .trim()
    .min(1, 'Escribe tu nombre.')
    .max(80, 'El nombre no puede superar los 80 caracteres.')
    .refine((value) => !/[\u0000-\u001F\u007F]/.test(value), 'El nombre contiene caracteres no permitidos.'),
  password: passwordSchema,
}).strict();

export const loginSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
}).strict();

export const publicUserSchema = z.object({
  id: z.string(),
  email: z.email(),
  displayName: z.string(),
  role: z.enum(['USER', 'ADMIN']),
  status: z.enum(['ACTIVE', 'DISABLED']),
  isActive: z.boolean(),
  createdAt: z.iso.datetime(),
}).strict();

export const authResultSchema = z.object({
  user: publicUserSchema,
}).strict();

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type PublicUser = z.infer<typeof publicUserSchema>;
export type AuthResult = z.infer<typeof authResultSchema>;
