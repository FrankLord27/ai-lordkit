import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service.js';

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly authService: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const sessionCookie = request.headers.cookie
      ?.split(';')
      .map((value) => value.trim())
      .find((value) => value.startsWith('session='));
    const session = sessionCookie?.slice('session='.length);

    if (!session || !/^[A-Za-z0-9_-]{43}$/.test(session)) {
      throw new UnauthorizedException('Autenticación requerida.');
    }

    const userId = await this.authService.getSessionUserId(session);
    if (!userId) {
      throw new UnauthorizedException('Sesión inválida.');
    }

    request.authenticatedUserId = userId;
    return true;
  }
}
