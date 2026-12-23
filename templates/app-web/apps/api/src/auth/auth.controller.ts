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
  UseGuards,
} from '@nestjs/common';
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
import { AuthService } from './auth.service.js';
import { SessionGuard } from './session.guard.js';

const cookieOptions = {
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge: 60 * 60 * 1000,
};

function getClientIp(request: Request): string {
  if (!request.ip) {
    throw new InternalServerErrorException('No se pudo determinar la dirección del cliente.');
  }
  return request.ip;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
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
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Inicia sesión y emite una cookie HTTP-only.' })
  @ApiOkResponse({ type: AuthResultDto })
  @ZodSerializerDto(AuthResultDto)
  async login(
    @Body() input: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<AuthResult> {
    const { result, session } = await this.authService.login(input, getClientIp(request));
    response.cookie('session', session, cookieOptions);
    return result;
  }

  @Get('me')
  @UseGuards(SessionGuard)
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
