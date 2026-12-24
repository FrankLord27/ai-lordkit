import {
  Body, Controller, Get, Header, HttpCode, HttpStatus, Post, Req, Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import type { Request, Response } from 'express';
import type { MessageResult, MfaBackupCodes, MfaSetup, MfaStatus } from '@app/contracts';
import { AllowPendingMfa, Roles } from './auth.decorators.js';
import { MessageResultDto, MfaBackupCodesDto, MfaManageDto, MfaSetupDto, MfaStatusDto } from './auth.dto.js';
import { AuthService } from './auth.service.js';
import { cookieSettings, readCookie, setSessionCookies } from './cookie-settings.js';
import { MfaService, type MfaAccount, type MfaActor } from './mfa.service.js';

function actorOf(request: Request): MfaActor {
  const { authenticatedUserId: userId, authenticatedUserRole: role, sessionFamilyId: familyId } = request;
  if (!userId || !role || !familyId) throw new Error('SessionGuard no asignó la sesión.');
  return { userId, role, familyId };
}

@ApiTags('auth')
@ApiCookieAuth('session')
@Controller('auth/mfa')
export class MfaController {
  constructor(
    private readonly mfa: MfaService,
    private readonly authService: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @Roles('USER', 'ADMIN')
  @AllowPendingMfa()
  @ApiOperation({ summary: 'Estado de la verificación en dos pasos de la cuenta.' })
  @ApiOkResponse({ type: MfaStatusDto })
  @ZodSerializerDto(MfaStatusDto)
  async status(@Req() request: Request): Promise<MfaStatus> {
    return this.mfa.status(actorOf(request));
  }

  @Post('setup')
  @Roles('USER', 'ADMIN')
  @AllowPendingMfa()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Crea un secreto pendiente; no activa nada hasta confirmarlo.' })
  @ApiOkResponse({ type: MfaSetupDto })
  @ZodSerializerDto(MfaSetupDto)
  async setup(@Req() request: Request): Promise<MfaSetup> {
    return this.mfa.setup(actorOf(request));
  }

  @Post('enable')
  @Roles('USER', 'ADMIN')
  @AllowPendingMfa()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Activa con contraseña y código, muestra una vez los códigos de respaldo y rota la sesión.' })
  @ApiOkResponse({ type: MfaBackupCodesDto })
  @ZodSerializerDto(MfaBackupCodesDto)
  async enable(
    @Body() input: MfaManageDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MfaBackupCodes> {
    const { account, backupCodes } = await this.mfa.enable(actorOf(request), input);
    await this.rotateSession(account, true, request, response);
    return { backupCodes };
  }

  @Post('backup-codes')
  @Roles('USER', 'ADMIN')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Cambia los códigos de respaldo con contraseña y código, y cierra las demás sesiones.' })
  @ApiOkResponse({ type: MfaBackupCodesDto })
  @ZodSerializerDto(MfaBackupCodesDto)
  async regenerate(
    @Body() input: MfaManageDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MfaBackupCodes> {
    const { account, backupCodes } = await this.mfa.regenerate(actorOf(request), input);
    await this.rotateSession(account, true, request, response);
    return { backupCodes };
  }

  @Post('disable')
  @Roles('USER', 'ADMIN')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Desactiva con contraseña y código, y cierra las demás sesiones. No disponible para ADMIN.' })
  @ApiOkResponse({ type: MessageResultDto })
  @ZodSerializerDto(MessageResultDto)
  async disable(
    @Body() input: MfaManageDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MessageResult> {
    const account = await this.mfa.disable(actorOf(request), input);
    await this.rotateSession(account, false, request, response);
    return { message: 'Verificación en dos pasos desactivada.' };
  }

  /** Todas las sesiones acaban de cerrarse; este navegador sigue dentro con una nueva. */
  private async rotateSession(
    account: MfaAccount,
    mfa: boolean,
    request: Request,
    response: Response,
  ): Promise<void> {
    const cookies = cookieSettings(this.config.getOrThrow<string>('NODE_ENV'));
    const device = readCookie(request, cookies.device.name);
    setSessionCookies(response, cookies, await this.authService.openSession(account, mfa, device));
  }
}
