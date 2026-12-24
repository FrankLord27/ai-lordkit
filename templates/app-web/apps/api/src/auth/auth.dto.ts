import { createZodDto } from 'nestjs-zod';
import {
  authResultSchema,
  emailRequestSchema,
  loginSchema,
  messageResultSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '@app/contracts';

export class RegisterDto extends createZodDto(registerSchema) {}

export class LoginDto extends createZodDto(loginSchema) {}

export class AuthResultDto extends createZodDto(authResultSchema) {}

export class EmailRequestDto extends createZodDto(emailRequestSchema) {}

export class ResetPasswordDto extends createZodDto(resetPasswordSchema) {}

export class VerifyEmailDto extends createZodDto(verifyEmailSchema) {}

export class MessageResultDto extends createZodDto(messageResultSchema) {}
