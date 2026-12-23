import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { isPublicRoute, requiredRoles } from './auth.decorators.js';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly config: ConfigService,
    private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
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

    const roles = this.reflector.getAllAndOverride<Array<'USER' | 'ADMIN'>>(
      requiredRoles,
      [context.getHandler(), context.getClass()],
    );
    if (!roles?.length || !request.authenticatedUserRole || !roles.includes(request.authenticatedUserRole)) {
      throw new ForbiddenException('La ruta no tiene una política de roles permitida.');
    }
    return true;
  }
}
