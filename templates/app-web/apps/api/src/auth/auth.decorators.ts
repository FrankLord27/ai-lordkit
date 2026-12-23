import { SetMetadata } from '@nestjs/common';

export const isPublicRoute = 'isPublicRoute';
export const requiredRoles = 'requiredRoles';

export function Public(): MethodDecorator {
  return SetMetadata(isPublicRoute, true);
}

export function Roles(...roles: Array<'USER' | 'ADMIN'>): MethodDecorator {
  return SetMetadata(requiredRoles, roles);
}
