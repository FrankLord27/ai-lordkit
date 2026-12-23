import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { ZodSerializerDto } from 'nestjs-zod';
import type { Request, Response } from 'express';
import type { AuthResult } from '@app/contracts';
import { AuthResultDto, LoginDto, RegisterDto } from './auth.dto.js';
import { Public, Roles } from './auth.decorators.js';
import { cookieSettings, readCookie } from './cookie-settings.js';
import { AuthService } from './auth.service.js';
import { sessionLimits } from './session-limits.js';

export function getClientIp(request: Request): string {
  if (!request.ip) {
    throw new InternalServerErrorException('No se pudo determinar la dirección del cliente.');
  }
  return request.ip;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly config: ConfigService,
  ) {}

  @Post('register')
  @Public()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Registra un usuario con rol y estado asignados por el servidor.' })
  @ApiCreatedResponse({ type: AuthResultDto })
  @ZodSerializerDto(AuthResultDto)
  async register(
    @Body() input: RegisterDto,
    @Req() request: Request,
  ): Promise<AuthResult> {
    return this.authService.register(input, getClientIp(request));
  }

  @Post('login')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Inicia sesión y emite una cookie HTTP-only.' })
  @ApiOkResponse({ type: AuthResultDto })
  @ZodSerializerDto(AuthResultDto)
  async login(
    @Body() input: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResult> {
    const cookies = cookieSettings(this.config.getOrThrow<string>('NODE_ENV'));
    const { result, accessToken, refreshToken, deviceToken } = await this.authService.login(
      input,
      getClientIp(request),
      readCookie(request, cookies.device.name),
    );
    response.cookie(cookies.device.name, deviceToken, {
      ...cookies.device.options,
      maxAge: sessionLimits.deviceTtlSeconds * 1000,
    });
    response.cookie(cookies.access.name, accessToken, {
      ...cookies.access.options,
      maxAge: sessionLimits.accessTtlSeconds * 1000,
    });
    response.cookie(cookies.refresh.name, refreshToken, {
      ...cookies.refresh.options,
      maxAge: sessionLimits.idleTtlSeconds * 1000,
    });
    return result;
  }

  @Post('refresh')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Rota el token opaco de actualización y emite una sesión corta.' })
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.assertRefreshAllowed(getClientIp(request));
    const cookies = cookieSettings(this.config.getOrThrow<string>('NODE_ENV'));
    const refreshToken = readCookie(request, cookies.refresh.name);
    if (!refreshToken) throw new UnauthorizedException('Sesión inválida.');
    const tokens = await this.authService.refresh(refreshToken);
    response.cookie(cookies.access.name, tokens.accessToken, {
      ...cookies.access.options,
      maxAge: tokens.accessTtlSeconds * 1000,
    });
    response.cookie(cookies.refresh.name, tokens.refreshToken, {
      ...cookies.refresh.options,
      maxAge: tokens.refreshTtlSeconds * 1000,
    });
  }

  @Post('logout')
  @Public()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Cierra la sesión actual e invalida sus tokens.' })
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const cookies = cookieSettings(this.config.getOrThrow<string>('NODE_ENV'));
    const accessToken = readCookie(request, cookies.access.name);
    const refreshToken = readCookie(request, cookies.refresh.name);
    await this.authService.logout(accessToken, refreshToken);
    response.clearCookie(cookies.access.name, cookies.access.options);
    response.clearCookie(cookies.refresh.name, cookies.refresh.options);
  }

  @Get('me')
  @Roles('USER', 'ADMIN')
  @ApiCookieAuth('session')
  @ApiOperation({ summary: 'Devuelve el usuario de la sesión activa.' })
  @ApiOkResponse({ type: AuthResultDto })
  @ZodSerializerDto(AuthResultDto)
  async me(@Req() request: Request): Promise<AuthResult> {
    const userId = request.authenticatedUserId;
    if (!userId) {
      throw new Error('SessionGuard no asignó el usuario autenticado.');
    }
    return this.authService.getActiveUser(userId);
  }
}
