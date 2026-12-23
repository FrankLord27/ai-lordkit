import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

const mutatingMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

@Injectable()
export class OriginGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (!mutatingMethods.has(request.method)) return true;

    const environment = this.config.getOrThrow<string>('NODE_ENV');
    const expectedOrigin = this.config.getOrThrow<string>('WEB_ORIGIN');
    const origin = request.get('origin');
    const referer = request.get('referer');
    let receivedOrigin: string | null = null;

    if (origin) {
      receivedOrigin = origin;
    } else if (referer) {
      try {
        receivedOrigin = new URL(referer).origin;
      } catch {
        throw new ForbiddenException('Origen de solicitud no permitido.');
      }
    } else {
      throw new ForbiddenException('Origen de solicitud no permitido.');
    }

    if (
      environment !== 'production'
      && receivedOrigin === `${request.protocol}://${request.get('host')}`
    ) {
      return true;
    }

    if (receivedOrigin !== expectedOrigin) {
      throw new ForbiddenException('Origen de solicitud no permitido.');
    }
    return true;
  }
}
