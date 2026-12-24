import { Module } from '@nestjs/common';
import { AccountEmailController } from './account-email.controller.js';
import { AccountEmailService } from './account-email.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { MfaController } from './mfa.controller.js';
import { MfaService } from './mfa.service.js';

@Module({
  controllers: [AuthController, AccountEmailController, MfaController],
  providers: [AuthService, AccountEmailService, MfaService],
  exports: [AuthService],
})
export class AuthModule {}
