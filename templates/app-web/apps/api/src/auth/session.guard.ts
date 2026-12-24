import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';
import { isPublicRoute } from './auth.decorators.js';
import { cookieSettings, readCookie } from './cookie-settings.js';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly authService: AuthService,
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(isPublicRoute, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const environment = this.config.getOrThrow<string>('NODE_ENV');
    if (
      environment !== 'production'
      && (request.path === '/docs-json' || request.path === '/docs' || request.path.startsWith('/docs/'))
    ) {
      return true;
    }

    const settings = cookieSettings(environment);
    const session = readCookie(request, settings.access.name);

    if (!session || !/^[A-Za-z0-9_-]{43}$/.test(session)) {
      throw new UnauthorizedException('Autenticación requerida.');
    }

    const identity = await this.authService.getSessionIdentity(session);
    if (!identity) {
      throw new UnauthorizedException('Sesión inválida.');
    }

    request.authenticatedUserId = identity.userId;
    request.authenticatedUserRole = identity.role;
    request.sessionFamilyId = identity.familyId;
    request.mfaVerified = identity.mfaVerified;
    return true;
  }
}
