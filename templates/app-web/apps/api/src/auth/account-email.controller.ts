import { Body, Controller, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiAcceptedResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import type { Request, Response } from 'express';
import type { MessageResult } from '@app/contracts';
import { AccountEmailService } from './account-email.service.js';
import { getClientIp } from './auth.controller.js';
import { Public } from './auth.decorators.js';
import { EmailRequestDto, MessageResultDto, ResetPasswordDto, VerifyEmailDto } from './auth.dto.js';
import { cookieSettings, readCookie } from './cookie-settings.js';
import { sessionLimits } from './session-limits.js';

@ApiTags('auth')
@Controller('auth')
export class AccountEmailController {
  constructor(
    private readonly accountEmail: AccountEmailService,
    private readonly config: ConfigService,
  ) {}

  @Post('password-reset/request')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Pública. Envía un enlace de recuperación; responde igual exista o no la cuenta.' })
  @ApiAcceptedResponse({ type: MessageResultDto })
  @ZodSerializerDto(MessageResultDto)
  async requestReset(@Body() input: EmailRequestDto, @Req() request: Request): Promise<MessageResult> {
    await this.accountEmail.request('reset', input.email, getClientIp(request));
    return { message: 'Si hay una cuenta con ese correo, te enviamos un enlace.' };
  }

  @Post('password-reset/confirm')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pública. Cambia la contraseña con el enlace y cierra todas las sesiones.' })
  @ApiOkResponse({ type: MessageResultDto })
  @ZodSerializerDto(MessageResultDto)
  async resetPassword(
    @Body() input: ResetPasswordDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MessageResult> {
    const cookies = cookieSettings(this.config.getOrThrow<string>('NODE_ENV'));
    const deviceToken = await this.accountEmail.recoverAccount(
      input,
      getClientIp(request),
      readCookie(request, cookies.device.name),
    );
    response.cookie(cookies.device.name, deviceToken, {
      ...cookies.device.options,
      maxAge: sessionLimits.deviceTtlSeconds * 1000,
    });
    response.clearCookie(cookies.access.name, cookies.access.options);
    response.clearCookie(cookies.refresh.name, cookies.refresh.options);
    return { message: 'Contraseña cambiada. Ya puedes iniciar sesión.' };
  }

  @Post('email-verification/request')
  @Public()
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Pública. Reenvía el enlace de confirmación; responde igual exista o no la cuenta.' })
  @ApiAcceptedResponse({ type: MessageResultDto })
  @ZodSerializerDto(MessageResultDto)
  async requestVerification(@Body() input: EmailRequestDto, @Req() request: Request): Promise<MessageResult> {
    await this.accountEmail.request('verify', input.email, getClientIp(request));
    return { message: 'Si hay una cuenta sin confirmar con ese correo, te enviamos un enlace.' };
  }

  @Post('email-verification/confirm')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Pública. Confirma el correo con el enlace y la contraseña de la cuenta.' })
  @ApiOkResponse({ type: MessageResultDto })
  @ZodSerializerDto(MessageResultDto)
  async verifyEmail(@Body() input: VerifyEmailDto, @Req() request: Request): Promise<MessageResult> {
    await this.accountEmail.verifyEmail(input, getClientIp(request));
    return { message: 'Correo confirmado. Ya puedes iniciar sesión.' };
  }
}
