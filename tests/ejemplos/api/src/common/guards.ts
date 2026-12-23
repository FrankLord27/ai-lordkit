import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import {
  AuthUser,
  IS_AUTHENTICATED_ONLY_KEY,
  IS_PUBLIC_KEY,
  ROLES_KEY,
} from './auth.decorators';

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

/**
 * Guard de autenticación simplificado para el proyecto de demostración.
 * En producción se usa JwtStrategy (Passport) verificando JWT con algoritmo fijado.
 */
@Injectable()
export class DemoAuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const rawUser = req.headers['x-test-user'];
    if (typeof rawUser !== 'string' || rawUser.trim() === '') {
      throw new UnauthorizedException('Autenticación requerida');
    }

    try {
      const parsed = JSON.parse(rawUser) as Partial<AuthUser>;
      if (!parsed.userId || !parsed.tenantId || !Array.isArray(parsed.roles)) {
        throw new UnauthorizedException('Token inválido');
      }
      req.user = {
        userId: parsed.userId,
        tenantId: parsed.tenantId,
        roles: parsed.roles,
      };
      return true;
    } catch {
      throw new UnauthorizedException('Token inválido');
    }
  }
}

/**
 * RolesGuard fail-closed: toda ruta debe declarar @Public(), @AuthenticatedOnly() o @Roles(...).
 * Si falta metadato de autorización, deniega el acceso con 403.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = req.user;
    if (!user) throw new UnauthorizedException();

    const isAuthOnly = this.reflector.getAllAndOverride<boolean>(
      IS_AUTHENTICATED_ONLY_KEY,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (isAuthOnly) return true;

    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!requiredRoles?.length) {
      throw new ForbiddenException('Ruta sin política de roles explícita');
    }

    const allowed = requiredRoles.some((role) => user.roles.includes(role));
    if (!allowed) {
      throw new ForbiddenException('Permisos insuficientes');
    }
    return true;
  }
}
