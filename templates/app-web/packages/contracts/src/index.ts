import { z } from 'zod';

const emailSchema = z.email().max(254).transform((value) => value.trim().toLowerCase());
const passwordSchema = z.string().min(12).max(128);

export const registerSchema = z.object({
  email: emailSchema,
  displayName: z.string()
    .trim()
    .min(1)
    .max(80)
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
