# NestJS — Autenticación y Seguridad

## Stack recomendado

- `@nestjs/passport` + `passport-jwt` — estrategia JWT
- `@nestjs/jwt` — generación/verificación de tokens
- `argon2` — hash de contraseñas (`argon2id`, estándar del kit)
- `@nestjs/throttler` — rate limiting
- `helmet` — headers de seguridad

```bash
pnpm add @nestjs/passport @nestjs/jwt passport passport-jwt argon2
pnpm add -D @types/passport-jwt
pnpm add @nestjs/throttler helmet
```

---

## 1. AuthModule completo

```typescript
// auth/auth.module.ts
import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { AuthService } from "./auth.service";
import { AuthController } from "./auth.controller";
import { JwtStrategy } from "./strategies/jwt.strategy";
import { UsersModule } from "../users/users.module";

@Module({
  imports: [
    UsersModule,
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.get<string>("JWT_SECRET"),
        signOptions: { expiresIn: config.get<string>("JWT_EXPIRES_IN", "15m") },
      }),
    }),
  ],
  providers: [AuthService, JwtStrategy],
  controllers: [AuthController],
  exports: [AuthService],
})
export class AuthModule {}
```

---

## 2. JWT Strategy

```typescript
// auth/strategies/jwt.strategy.ts
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { ConfigService } from "@nestjs/config";
import { UsersService } from "../../users/users.service";

export interface JwtPayload {
  sub: string; // userId
  email: string;
  roles: string[];
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private config: ConfigService,
    private usersService: UsersService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.get<string>("JWT_SECRET"),
    });
  }

  // El resultado se adjunta a request.user
  async validate(payload: JwtPayload) {
    const user = await this.usersService.findById(payload.sub);
    if (!user) throw new UnauthorizedException();
    return user; // request.user = user
  }
}
```

---

## 3. AuthService

```typescript
// auth/auth.service.ts
import {
  Injectable,
  UnauthorizedException,
  ConflictException,
} from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import * as argon2 from "argon2";
import { createHash, randomBytes } from "crypto";
import { UsersService } from "../users/users.service";

@Injectable()
export class AuthService {
  constructor(
    private usersService: UsersService,
    private jwtService: JwtService,
  ) {}

  async register(tenantId: string, email: string, name: string, password: string) {
    const existing = await this.usersService.findByEmail(tenantId, email);
    if (existing) throw new ConflictException("Email already exists");

    // Ver patrón canónico de creación de usuarios en skills/nestjs-security-hardening/SKILL.md §9
    const user = await this.usersService.create(tenantId, { email, name, password });
    return this.generateTokens(user);
  }

  async login(tenantId: string, email: string, password: string) {
    const user = await this.usersService.findByEmailWithHash(tenantId, email);
    const valid = user ? await argon2.verify(user.passwordHash, password) : false;
    if (!user || !valid) throw new UnauthorizedException("Invalid credentials");

    return this.generateTokens(user);
  }

  private async generateTokens(user: { id: string; tenantId: string; email: string; roles: string[] }) {
    const payload = { sub: user.id, tenantId: user.tenantId, email: user.email, roles: user.roles };
    const accessToken = this.jwtService.sign(payload, {
      secret: process.env.JWT_ACCESS_SECRET,
      expiresIn: "15m",
      algorithm: "HS256",
    });

    // Refresh token opaco (NO JWT firmado con el mismo secreto de acceso) guardado como hash SHA-256 en Redis
    const refreshToken = randomBytes(32).toString("base64url");
    const refreshHash = createHash("sha256").update(refreshToken).digest("hex");
    await this.redis.set(
      `rt:${refreshHash}`,
      JSON.stringify({ userId: user.id, tenantId: user.tenantId }),
      "EX",
      7 * 24 * 3600,
    );

    return {
      accessToken,
      refreshToken,
      user: { id: user.id, email: user.email },
    };
  }
}
```

---

## 4. AuthController

```typescript
// auth/auth.controller.ts
import { Controller, Post, Body, Get, UseGuards } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { JwtAuthGuard } from "./guards/jwt-auth.guard";
import { CurrentUser } from "../common/decorators/current-user.decorator";
import { Public } from "../common/decorators/public.decorator";

@Controller("auth")
export class AuthController {
  constructor(private authService: AuthService) {}

  @Public()
  @Post("register")
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto.email, dto.password);
  }

  @Public()
  @Post("login")
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto.email, dto.password);
  }

  @UseGuards(JwtAuthGuard)
  @Get("me")
  getProfile(@CurrentUser() user: any) {
    return user;
  }
}
```

---

## 5. Guard JWT con soporte @Public()

```typescript
// auth/guards/jwt-auth.guard.ts
import { Injectable, ExecutionContext } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../../common/decorators/public.decorator";

@Injectable()
export class JwtAuthGuard extends AuthGuard("jwt") {
  constructor(private reflector: Reflector) {
    super();
  }

  canActivate(context: ExecutionContext) {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    return super.canActivate(context);
  }
}
```

---

## 6. Refresh Tokens (opaco rotado en Redis — jamás reutilizar el secreto de access)

> ❌ **Nunca** firmes un refresh token con el mismo `JWT_SECRET` y mismo payload que el access token: un refresh token de 7 días podría enviarse como `Authorization: Bearer <refresh>` y actuar como access token durante 7 días. Usa tokens **opacos** aleatorios hasheados con SHA-256 y rotación con detección de reuso (ver implementación completa en `skills/nestjs-security-hardening/SKILL.md` §8).

```typescript
// En AuthService: consumo atómico de un solo uso con getdel
async refreshToken(rawRefreshToken: string) {
  const hash = createHash("sha256").update(rawRefreshToken).digest("hex");
  const raw = await this.redis.getdel(`rt:${hash}`);
  if (!raw) {
    throw new UnauthorizedException("Invalid refresh token");
  }

  const { userId, tenantId } = JSON.parse(raw) as { userId: string; tenantId: string };
  const user = await this.usersService.findById(tenantId, userId);
  if (!user) throw new UnauthorizedException("Invalid refresh token");

  return this.generateTokens(user);
}
```

---

## 7. RBAC (fail-closed — Role-Based Access Control)

> Ver implementación fail-closed completa en `skills/nestjs-security-hardening/SKILL.md` (sección 7).

```typescript
// enums/role.enum.ts
export enum Role { USER = 'user', ADMIN = 'admin', MODERATOR = 'moderator' }

// decorators/roles.decorator.ts
export const ROLES_KEY = 'roles';
export const IS_AUTHENTICATED_ONLY_KEY = 'isAuthenticatedOnly';
export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const AuthenticatedOnly = () => SetMetadata(IS_AUTHENTICATED_ONLY_KEY, true);

// guards/roles.guard.ts
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const isAuthOnly = this.reflector.getAllAndOverride<boolean>(IS_AUTHENTICATED_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isAuthOnly) return true;

    const requiredRoles = this.reflector.getAllAndOverride<Role[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles?.length) {
      throw new ForbiddenException('Ruta sin política de roles explícita');
    }

    const { user } = context.switchToHttp().getRequest();
    return requiredRoles.some((role) => user.roles?.includes(role));
  }
}

// Uso en controller:
@Roles(Role.ADMIN)
@UseGuards(JwtAuthGuard, RolesGuard)
@Delete(':id')
adminDelete(@Param('id') id: string) { ... }
```

---

## 8. Rate Limiting

```typescript
// app.module.ts
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';

@Module({
  imports: [
    ThrottlerModule.forRoot([
      { ttl: 60000, limit: 100 },  // 100 req/minuto por defecto
    ]),
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}

// Override por endpoint:
@Throttle({ default: { ttl: 60000, limit: 5 } })
@Post('login')
login() { ... }

// Saltar throttle:
@SkipThrottle()
@Get('health')
health() { ... }
```

---

## 9. Helmet + CORS

```typescript
// main.ts
import helmet from "helmet";

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
      },
    },
  }),
);

app.enableCors({
  origin: [process.env.FRONTEND_URL],
  methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true,
});
```

---

## 10. DTOs de autenticación (Zod 4 + nestjs-zod)

> Para el registro/creación y edición de usuarios usa el patrón canónico único de `skills/nestjs-security-hardening/SKILL.md` (sección 9).

```typescript
// auth/dto/auth.dto.ts
import { z } from "zod";
import { createZodDto } from "nestjs-zod";

export const RegisterSchema = z
  .object({
    email: z.email().trim().toLowerCase().max(255),
    password: z.string().min(12).max(128),
    name: z.string().trim().min(2).max(100),
  })
  .strict();

export const LoginSchema = z
  .object({
    email: z.email().trim().toLowerCase().max(255),
    password: z.string().min(1).max(128),
  })
  .strict();

export class RegisterDto extends createZodDto(RegisterSchema) {}
export class LoginDto extends createZodDto(LoginSchema) {}
```
