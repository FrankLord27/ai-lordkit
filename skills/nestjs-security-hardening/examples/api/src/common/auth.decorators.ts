import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';
export const IS_AUTHENTICATED_ONLY_KEY = 'isAuthenticatedOnly';
export const ROLES_KEY = 'roles';

export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
export const AuthenticatedOnly = () => SetMetadata(IS_AUTHENTICATED_ONLY_KEY, true);
export const Roles = (...roles: string[]) => SetMetadata(ROLES_KEY, roles);

export interface AuthUser {
  userId: string;
  tenantId: string;
  roles: string[];
}
