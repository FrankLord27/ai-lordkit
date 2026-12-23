import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser, IS_PUBLIC_KEY } from './auth.decorators';
import { AuthenticatedRequest } from './roles.guard';

/**
 * SOLO DEMO / TESTS E2E LOCALES — NUNCA USAR EN PRODUCCIÓN.
 * Lee el usuario desde la cabecera `x-test-user` para probar el pipeline HTTP
 * sin un proveedor JWT externo. En producción sustitúyelo por:
 *   OriginGuard (si usas cookies) -> JwtAuthGuard (Passport + algoritmo fijado) -> ThrottlerGuard -> RolesGuard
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
