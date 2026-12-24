import { Module } from '@nestjs/common';
import { AccountEmailController } from './account-email.controller.js';
import { AccountEmailService } from './account-email.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';

@Module({
  controllers: [AuthController, AccountEmailController],
  providers: [AuthService, AccountEmailService],
  exports: [AuthService],
})
export class AuthModule {}
