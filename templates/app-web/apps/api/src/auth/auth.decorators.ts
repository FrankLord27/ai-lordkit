import { SetMetadata } from '@nestjs/common';

export const isPublicRoute = 'isPublicRoute';

export function Public(): MethodDecorator {
  return SetMetadata(isPublicRoute, true);
}
