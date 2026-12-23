# NestJS — Authorization (RBAC / CASL)

**Fuente:** https://docs.nestjs.com/security/authorization

## RBAC básico con decoradores y Reflector

```typescript
// roles.enum.ts
export enum Role {
  USER = "user",
  ADMIN = "admin",
  SUPER_ADMIN = "super_admin",
}

// roles.decorator.ts
import { SetMetadata } from "@nestjs/common";
import { Role } from "./roles.enum";
export const ROLES_KEY = "roles";
export const IS_AUTHENTICATED_ONLY_KEY = "isAuthenticatedOnly";
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const AuthenticatedOnly = () => SetMetadata(IS_AUTHENTICATED_ONLY_KEY, true);

// roles.guard.ts (fail-closed: ver patrón completo en skills/nestjs-security-hardening/SKILL.md §7)
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const { user } = context.switchToHttp().getRequest();
    if (!user) return false;

    const isAuthOnly = this.reflector.getAllAndOverride<boolean>(
      IS_AUTHENTICATED_ONLY_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isAuthOnly) return true;

    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles?.length) {
      throw new ForbiddenException("Ruta sin política de roles explícita");
    }

    return requiredRoles.some((role) => user.role === role);
  }
}

// Uso en controller:
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller("admin")
export class AdminController {
  @Roles(Role.ADMIN, Role.SUPER_ADMIN)
  @Get("users")
  getAllUsers() {}

  @Roles(Role.SUPER_ADMIN)
  @Delete("users/:id")
  deleteUser() {}
}
```

## CASL (Claims-Based Access Control)

Para permisos finos por recurso/condición (ABAC/PBAC), usa `@casl/ability` v6 (`createMongoAbility` y `AbilityBuilder` — la clase `Ability` v5 está deprecada) junto con un `PoliciesGuard` fail-closed que verifique el `tenantId` del recurso. Ver [NestJS Authorization — CASL](https://docs.nestjs.com/security/authorization#integrating-casl) y [CASL Guide](https://casl.js.org/v6/en/guide/intro).

## Combinar JWT + Roles en un solo decorador

```typescript
// auth.decorator.ts
import { applyDecorators, UseGuards } from '@nestjs/common';

export function Auth(...roles: Role[]) {
  return applyDecorators(
    roles.length ? Roles(...roles) : AuthenticatedOnly(),
    UseGuards(JwtAuthGuard, RolesGuard),
    ApiBearerAuth(),
    ApiUnauthorizedResponse({ description: 'Unauthorized' }),
    ApiForbiddenResponse({ description: 'Forbidden' }),
  );
}

// Uso limpio:
@Auth(Role.ADMIN)
@Delete(':id')
remove(@Param('id') id: string) {}

@Auth()  // solo autenticado, sin rol específico
@Get('profile')
profile() {}
```

## Guard jerárquico de roles

```typescript
const roleHierarchy = {
  [Role.SUPER_ADMIN]: [Role.ADMIN, Role.USER],
  [Role.ADMIN]: [Role.USER],
  [Role.USER]: [],
};

function hasRole(userRole: Role, requiredRole: Role): boolean {
  if (userRole === requiredRole) return true;
  const inheritance = roleHierarchy[userRole] ?? [];
  return (
    inheritance.includes(requiredRole) ||
    inheritance.some((r) => hasRole(r, requiredRole))
  );
}
```
