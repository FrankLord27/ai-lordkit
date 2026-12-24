import { fileURLToPath } from 'node:url';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { Module } from '@nestjs/common';
import { ZodSerializerInterceptor, ZodValidationPipe } from 'nestjs-zod';
import { z } from 'zod';
import { OriginGuard } from './auth/origin.guard.js';
import { RolesGuard } from './auth/roles.guard.js';
import { SessionGuard } from './auth/session.guard.js';
import { AuthModule } from './auth/auth.module.js';
import { parseMfaKeys } from './auth/mfa-crypto.js';
import { CoreModule } from './core.module.js';
import { parseTrustedProxy } from './http-security.js';
import { AllExceptionsFilter } from './all-exceptions.filter.js';

const webOriginSchema = z.url()
  .refine((value) => {
    const parsed = new URL(value);
    return ['http:', 'https:'].includes(parsed.protocol)
      && parsed.pathname === '/'
      && !parsed.search
      && !parsed.hash
      && !parsed.username
      && !parsed.password;
  })
  .transform((value) => new URL(value).origin);

// Una variable vacía en .env cuenta como ausente.
const optional = z.string().optional().transform((value) => value || undefined);

const environmentSchema = z.object({
  MAIL_MODE: z.enum(['local', 'smtp', '']).optional().transform((value) => value || undefined),
  MAIL_DIR: optional,
  MAIL_FROM: optional,
  SMTP_HOST: optional,
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_USER: optional,
  SMTP_PASSWORD: optional,
  // Obligatoria en todos los entornos: una clave de relleno acabaría en producción.
  MFA_ENCRYPTION_KEYS: z.string('Falta MFA_ENCRYPTION_KEYS: cifra los secretos de la verificación en dos pasos.')
    .transform(parseMfaKeys),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  HOST: z.string().min(1).default('127.0.0.1'),
  WEB_ORIGIN: webOriginSchema,
  TRUSTED_PROXY: z.string().transform(parseTrustedProxy).default(false),
  DATABASE_URL: z.url().refine((value) => value.startsWith('postgresql://') || value.startsWith('postgres://')),
  REDIS_URL: z.url().refine((value) => value.startsWith('redis://') || value.startsWith('rediss://')),
}).transform((env, context) => {
  const production = env.NODE_ENV === 'production';
  const mode = env.MAIL_MODE ?? (production ? 'smtp' : 'local');
  const fail = (variable: string, message: string) => {
    context.addIssue({ code: 'custom', path: [variable], message });
  };
  if (production && mode === 'local') {
    fail('MAIL_MODE', 'MAIL_MODE=local guarda los enlaces en disco y no se admite en producción.');
  }
  if (mode === 'smtp') {
    if (!env.SMTP_HOST) fail('SMTP_HOST', 'Falta SMTP_HOST: sin correo no hay confirmación ni recuperación.');
    if (!env.MAIL_FROM) fail('MAIL_FROM', 'Falta MAIL_FROM: la dirección remitente de los correos.');
  }
  const reused = [...env.MFA_ENCRYPTION_KEYS.values()].some((key) => (
    [env.DATABASE_URL, env.REDIS_URL, env.SMTP_PASSWORD]
      .some((value) => value?.toLowerCase().includes(key.toString('hex')))
  ));
  if (reused) fail('MFA_ENCRYPTION_KEYS', 'MFA_ENCRYPTION_KEYS debe ser una clave propia, no la de otro servicio.');
  return { ...env, MAIL_MODE: mode };
});

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: fileURLToPath(new URL('../../../.env', import.meta.url)),
      validate: (config: Record<string, unknown>) => environmentSchema.parse(config),
    }),
    CoreModule,
    AuthModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: OriginGuard,
    },
    {
      provide: APP_GUARD,
      useClass: SessionGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
    {
      provide: APP_PIPE,
      useClass: ZodValidationPipe,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ZodSerializerInterceptor,
    },
  ],
})
export class AppModule {}
