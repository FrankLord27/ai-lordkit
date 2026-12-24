import { SetMetadata } from '@nestjs/common';

export const isPublicRoute = 'isPublicRoute';
export const requiredRoles = 'requiredRoles';

export const allowsPendingMfa = 'allowsPendingMfa';

export function Public(): MethodDecorator {
  return SetMetadata(isPublicRoute, true);
}

export function Roles(...roles: Array<'USER' | 'ADMIN'>): MethodDecorator {
  return SetMetadata(requiredRoles, roles);
}

/** Ruta que un administrador puede usar antes de activar el segundo paso. Solo para llegar a activarlo. */
export function AllowPendingMfa(): MethodDecorator {
  return SetMetadata(allowsPendingMfa, true);
}
