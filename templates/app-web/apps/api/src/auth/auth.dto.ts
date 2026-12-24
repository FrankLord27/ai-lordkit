import { createZodDto } from 'nestjs-zod';
import {
  authResultSchema,
  emailRequestSchema,
  loginResultSchema,
  loginSchema,
  messageResultSchema,
  mfaBackupCodesSchema,
  mfaLoginSchema,
  mfaManageSchema,
  mfaSetupSchema,
  mfaStatusSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '@app/contracts';

export class RegisterDto extends createZodDto(registerSchema) {}

export class LoginDto extends createZodDto(loginSchema) {}

export class LoginResultDto extends createZodDto(loginResultSchema) {}

export class AuthResultDto extends createZodDto(authResultSchema) {}

export class EmailRequestDto extends createZodDto(emailRequestSchema) {}

export class ResetPasswordDto extends createZodDto(resetPasswordSchema) {}

export class VerifyEmailDto extends createZodDto(verifyEmailSchema) {}

export class MessageResultDto extends createZodDto(messageResultSchema) {}

export class MfaLoginDto extends createZodDto(mfaLoginSchema) {}

export class MfaManageDto extends createZodDto(mfaManageSchema) {}

export class MfaStatusDto extends createZodDto(mfaStatusSchema) {}

export class MfaSetupDto extends createZodDto(mfaSetupSchema) {}

export class MfaBackupCodesDto extends createZodDto(mfaBackupCodesSchema) {}
