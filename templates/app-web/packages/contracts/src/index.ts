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

/** Presente solo si a un administrador le falta activar la verificación en dos pasos. */
const mfaSetupRequired = z.literal(true).optional();

export const authResultSchema = z.object({
  user: publicUserSchema,
  mfaSetupRequired,
}).strict();

/** Entrar devuelve `user`, o `mfaRequired` si todavía falta el segundo paso y no hay sesión. */
export const loginResultSchema = z.object({
  user: publicUserSchema.optional(),
  mfaSetupRequired,
  mfaRequired: z.literal(true).optional(),
}).strict();

/** Seis dígitos de la app o un código de respaldo; en base32 no hay 0, 1 ni 8. */
export const mfaCodeSchema = z.string('Escribe el código.')
  .max(40, 'El código no es válido.')
  .transform((value) => value.replace(/[\s-]/g, '').toUpperCase())
  .transform((value) => (
    value.length === 16 ? value.replace(/0/g, 'O').replace(/1/g, 'I').replace(/8/g, 'B') : value
  ))
  .refine(
    (value) => /^(?:\d{6}|[A-Z2-7]{16})$/.test(value),
    'Escribe los 6 dígitos de tu app o un código de respaldo completo.',
  );

export const mfaLoginSchema = z.object({
  code: mfaCodeSchema,
}).strict();

export const mfaManageSchema = z.object({
  password: passwordSchema,
  code: mfaCodeSchema,
}).strict();

export const mfaStatusSchema = z.object({
  enabled: z.boolean(),
  required: z.boolean(),
  backupCodesLeft: z.number().int(),
}).strict();

export const mfaSetupSchema = z.object({
  secret: z.string(),
  otpauthUrl: z.string(),
}).strict();

export const mfaBackupCodesSchema = z.object({
  backupCodes: z.array(z.string()),
}).strict();

export const emailRequestSchema = z.object({
  email: emailSchema,
}).strict();

const emailTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'El enlace no es válido.');

export const resetPasswordSchema = z.object({
  token: emailTokenSchema,
  password: passwordSchema,
}).strict();

export const verifyEmailSchema = z.object({
  token: emailTokenSchema,
  password: passwordSchema,
}).strict();

export const messageResultSchema = z.object({
  message: z.string(),
}).strict();

export type EmailRequestInput = z.infer<typeof emailRequestSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;
export type MessageResult = z.infer<typeof messageResultSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type PublicUser = z.infer<typeof publicUserSchema>;
export type AuthResult = z.infer<typeof authResultSchema>;
export type LoginResult = z.infer<typeof loginResultSchema>;
export type MfaLoginInput = z.infer<typeof mfaLoginSchema>;
export type MfaManageInput = z.infer<typeof mfaManageSchema>;
export type MfaStatus = z.infer<typeof mfaStatusSchema>;
export type MfaSetup = z.infer<typeof mfaSetupSchema>;
export type MfaBackupCodes = z.infer<typeof mfaBackupCodesSchema>;
