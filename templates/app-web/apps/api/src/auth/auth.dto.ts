import { createZodDto } from 'nestjs-zod';
import {
  authResultSchema,
  loginSchema,
  registerSchema,
} from '@app/contracts';

export class RegisterDto extends createZodDto(registerSchema) {}

export class LoginDto extends createZodDto(loginSchema) {}

export class AuthResultDto extends createZodDto(authResultSchema) {}
