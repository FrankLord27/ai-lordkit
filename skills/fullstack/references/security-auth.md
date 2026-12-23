# Autenticación y Autorización — Seguridad

---

## Contraseñas — almacenamiento correcto

### argon2id — el estándar del kit para contraseñas

```typescript
// pnpm add argon2 (o crypto.argon2 nativo en Node >= 24.7)
import * as argon2 from 'argon2';

// Al registrar
async hashPassword(plaintext: string): Promise<string> {
  return argon2.hash(plaintext, { type: argon2.argon2id });
}

// Al verificar login
async verifyPassword(plaintext: string, hash: string): Promise<boolean> {
  return argon2.verify(hash, plaintext);
}
```

### Comparación de tiempo constante — prevenir timing attacks

```typescript
// ❌ Vulnerable a timing attack — la comparación corta en el primer mismatch
if (hash === storedHash) { ... }

// ✅ argon2.verify ya usa comparación de tiempo constante internamente
const isValid = await argon2.verify(storedHash, plaintext);

// Si necesitas comparar strings directamente
import { timingSafeEqual } from 'crypto';
const a = Buffer.from(inputToken);
const b = Buffer.from(storedToken);
const isEqual = a.length === b.length && timingSafeEqual(a, b);
```

### Política de contraseñas robusta

```typescript
// packages/shared-types/src/schemas/auth.schema.ts
export const PasswordSchema = z
  .string()
  .min(12, "Mínimo 12 caracteres")
  .max(128, "Máximo 128 caracteres")
  .regex(/[A-Z]/, "Al menos una mayúscula")
  .regex(/[a-z]/, "Al menos una minúscula")
  .regex(/[0-9]/, "Al menos un número")
  .regex(/[^A-Za-z0-9]/, "Al menos un caracter especial");
```

**Nunca almacenar:**

- Contraseña en texto plano
- MD5 o SHA1 del password (reversible con rainbow tables)
- SHA256 o SHA512 sin salt (vulnerable a rainbow tables)

---

## Sesión web en servidor (estándar por defecto)

> **Regla única de autenticación del kit (`nestjs-security-hardening` §5, §6 y §8; referencia ejecutable: `templates/app-web/apps/api/src/auth/`):** los proyectos web usan **sesión guardada en el servidor** (Redis standalone dedicado con `maxmemory-policy noeviction` y AOF) en cookie `HttpOnly`, `Secure` (prefijo `__Host-` en producción) y `SameSite=Strict`. Usa JWT **solo** cuando hay app móvil o varios servicios que deben validar por su cuenta.

### Controles obligatorios de la sesión web

- **Identificador opaco aleatorio:** mínimo 256 bits (`randomBytes(32)`), nunca JWT ni ID predecible.
- **Guardado como hash:** en Redis se almacena únicamente el hash SHA-256 (`session:<sha256>`), nunca el valor en claro.
- **Rotación al entrar y al cambiar privilegios:** al iniciar sesión se emite un identificador nuevo (previene fijación de sesión) y al cambiar rol, permisos o contraseña se rota/revoca la sesión anterior.
- **Caducidad por inactividad y absoluta:** acceso de 15 min renovable con refresh opaco rotado, inactividad de 24 h sin renovar y límite absoluto de 7 días desde que se entra; la rotación conserva la fecha límite y la cookie no dura más.
- **Cierre de una y de todas las sesiones:** `POST /auth/logout` revoca en el servidor la sesión actual y su familia (no solo borra la cookie); `revokeAll` cambia una generación/versión aleatoria opaca por usuario para invalidar al instante todas las sesiones activas (al cerrar todas las sesiones, cambiar contraseña, cambiar rol o desactivar la cuenta).
- **Defensa CSRF por `Origin`:** `OriginGuard` global en todo método mutador (`POST`, `PUT`, `PATCH`, `DELETE`) exigiendo `Origin` (o el origen de `Referer`) igual al origen web exacto (`WEB_ORIGIN`), rechazando con `403` si falta o no coincide.
- **Rol, estado y tenant nunca vienen del cliente:** `SessionGuard` valida la cookie opaca contra Redis, comprueba la generación del usuario y verifica en BD que la cuenta siga activa (`isActive` y `status`), adjuntando `{ userId, role, tenantId }` al request antes de `RolesGuard`.

En el frontend web (`Next.js`), el navegador adjunta la cookie automáticamente con `credentials: "include"`: no hace falta guardar ningún token en memoria ni en `localStorage`/`sessionStorage`.

---

## JWT — solo para app móvil o varios servicios que validan por su cuenta

> **Cuándo usar esta sección:** únicamente si el proyecto tiene **app móvil (Expo)** o **varios servicios que deben validar identidad por su cuenta** (microservicios). Para aplicaciones web monolíticas aplica la sección anterior (**Sesión web en servidor**). Conserva siempre el refresh token opaco rotado en Redis con detección de reutilización.

### Estructura de tokens

```
Access Token:  vida corta (15 minutos), viaja en header Authorization
Refresh Token: 24 h de inactividad y máximo 7 días, viaja en cookie httpOnly, guardado en Redis
```

### Generación y rotación atómica de tokens

> **Seguridad de refresh tokens:** nunca guardes el token en claro dentro de la clave Redis (`refresh:${userId}:${token}`) ni hagas `GET` seguido de `DEL` en comandos separados (dos peticiones concurrentes pueden pasar ambas). Guarda el **hash SHA-256** del token y usa la rotación atómica por **script Lua** con versión aleatoria opaca (`rt:user_ver:<userId>`) en `RefreshTokenService` (`nestjs-security-hardening/SKILL.md` §8 y prueba concurrente en `nestjs-security-hardening/examples/api/src/auth/refresh-token.integration.test.ts`).

```typescript
// modules/auth/auth.service.ts
import { JwtService } from "@nestjs/jwt";
import { RefreshTokenService } from "./refresh-token.service";

@Injectable()
export class AuthService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly usersService: UsersService,
  ) {}

  async generateTokens(user: { id: string; tenantId: string; email: string; roles: string[] }) {
    const payload = {
      sub: user.id,
      tenantId: user.tenantId,
      email: user.email,
      roles: user.roles,
      // ← NO incluir datos sensibles: passwordHash, datos bancarios, etc.
    };

    const accessToken = this.jwtService.sign(payload, {
      secret: process.env.JWT_ACCESS_SECRET,
      expiresIn: "15m",
      algorithm: "HS256",
    });

    // Token opaco hasheado con SHA-256 y vinculado a una familia en Redis
    const refreshToken = await this.refreshTokens.issue(user.id);
    return { accessToken, refreshToken };
  }

  async refreshAccessToken(rawRefreshToken: string) {
    // Rotación atómica vía Lua en Redis: si llegan dos refresh concurrentes,
    // revoca toda la familia (incluido el token recién emitido)
    const { userId, refreshToken, ttlSeconds } = await this.refreshTokens.rotate(rawRefreshToken);
    // El usuario y su tenant salen de la BD a partir del token verificado, nunca de la petición
    const user = await this.usersService.findForAuth(userId);
    if (!user || !user.isActive || user.status !== "ACTIVE") {
      await this.refreshTokens.revokeAllForUser(userId);
      throw new UnauthorizedException("Sesión inválida");
    }

    const accessToken = this.jwtService.sign(
      { sub: user.id, tenantId: user.tenantId, email: user.email, roles: user.roles },
      {
        secret: process.env.JWT_ACCESS_SECRET,
        expiresIn: "15m",
        algorithm: "HS256",
      },
    );
    return { accessToken, refreshToken, ttlSeconds };
  }

  async logoutAllSessions(userId: string) {
    await this.refreshTokens.revokeAllForUser(userId);
  }
}
```

### Envío de tokens al cliente

```typescript
@Post('login')
async login(
  @Body() dto: LoginDto,
  @Res({ passthrough: true }) res: Response,
) {
  const { accessToken, refreshToken } = await this.authService.login(dto);

  // Refresh token en cookie httpOnly — no accesible desde JavaScript
  res.cookie('refresh_token', refreshToken, {
    httpOnly: true,      // ← JS no puede leerla. Previene robo por XSS.
    secure: true,        // ← Solo se envía por HTTPS
    sameSite: 'strict',  // ← No se envía en requests cross-site. Previene CSRF.
    maxAge: IDLE_TTL_SECONDS * 1000, // al rotar: ttlSeconds * 1000
    path: '/api/v1/auth', // ← La cookie solo se envía a rutas de auth
  });

  // Access token en el body — el cliente lo guarda en memoria (no localStorage)
  return { accessToken };
}
```

### Almacenamiento del access token en el frontend

```typescript
// ❌ Nunca en localStorage — vulnerable a XSS
localStorage.setItem("token", accessToken);

// ❌ Nunca en sessionStorage — también vulnerable a XSS
sessionStorage.setItem("token", accessToken);

// ✅ En memoria — desaparece al refrescar la página
// Se mantiene en el store de Zustand (sin persist)
export const useAuthStore = create<AuthStore>((set) => ({
  accessToken: null, // ← Sin persist middleware
  setToken: (token) => set({ accessToken: token }),
  clearToken: () => set({ accessToken: null }),
}));

// Al iniciar la app: intentar refrescar con la cookie httpOnly
// Si la cookie existe y es válida, se obtiene un nuevo access token
// Si no, el usuario está deslogueado.
```

### Interceptor de refresh automático en el frontend

```typescript
// lib/api-client.ts — manejo automático de token expirado
async function apiFetch<T>(
  endpoint: string,
  options?: RequestInit,
): Promise<T> {
  const token = useAuthStore.getState().accessToken;

  const response = await fetch(`${BASE_URL}${endpoint}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options?.headers,
    },
    credentials: "include",
  });

  // Si el token expiró, intentar refresh automático
  if (response.status === 401 && !endpoint.includes("/auth/")) {
    const refreshed = await tryRefreshToken();
    if (refreshed) {
      // Reintentar la request original con el nuevo token
      return apiFetch<T>(endpoint, options);
    }
    // Si el refresh falla, desloguear al usuario
    useAuthStore.getState().clearToken();
    window.location.href = "/login";
  }

  if (!response.ok) {
    const error = await response.json();
    throw new ApiClientError(error.message, error.statusCode);
  }

  return response.json();
}
```

---

## Roles y Permisos — RBAC (fail-closed)

> Toda ruta debe declarar explícitamente `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`. Si falta el decorador, `RolesGuard` **deniega con 403** (fail-closed). Ver implementación completa y prueba en `nestjs-security-hardening/SKILL.md` (sección 7) y `nestjs-security-hardening/examples/api/src/common/roles.guard.ts`.

```typescript
// common/decorators/roles.decorator.ts
import { SetMetadata } from "@nestjs/common";

export enum Role {
  USER = "user",
  MODERATOR = "moderator",
  ADMIN = "admin",
}

export const ROLES_KEY = "roles";
export const IS_AUTHENTICATED_ONLY_KEY = "isAuthenticatedOnly";

export const Roles = (...roles: Role[]) => SetMetadata(ROLES_KEY, roles);
export const AuthenticatedOnly = () => SetMetadata(IS_AUTHENTICATED_ONLY_KEY, true);
```

```typescript
// common/guards/roles.guard.ts
import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import {
  IS_AUTHENTICATED_ONLY_KEY,
  ROLES_KEY,
  Role,
} from "../decorators/roles.decorator";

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
    // Fail-closed: si la ruta no declara @Roles ni @AuthenticatedOnly/@Public, denegar
    if (!requiredRoles?.length) {
      throw new ForbiddenException("Ruta sin política de roles explícita");
    }

    return requiredRoles.includes(user.role);
  }
}
```

```typescript
// Uso en controller: en web va SessionGuard (global) + RolesGuard;
// en móvil o varios servicios con JWT va JwtAuthGuard + RolesGuard.
// El rol, el estado y el tenantId nunca vienen del cliente: salen de la sesión verificada en servidor (o del JWT).
@Delete(':id')
@Roles(Role.ADMIN)            // ← Solo admins
async deleteItem(@Param('id') id: string) { ... }

@Patch(':id')
@Roles(Role.ADMIN, Role.MODERATOR)  // ← Admins y moderadores
async updateItem(@Param('id') id: string, @Body() dto: UpdateItemDto) { ... }
```

### Verificación de propiedad de recursos

```typescript
// No basta con estar autenticado — verificar que el recurso pertenece al usuario
// @CurrentUser() lee la identidad resuelta en servidor por SessionGuard (web) o JwtAuthGuard (móvil/servicios)

@Get(':id')
@AuthenticatedOnly()
async getItem(@Param('id') id: string, @CurrentUser() user: AuthUser) {
  const item = await this.itemsService.findById(user.tenantId, id);

  if (!item) throw new NotFoundException('Item no encontrado');

  // ← Verificar propiedad. Sin esto, cualquier usuario autenticado
  // puede ver items de otros usuarios (Broken Access Control - OWASP A01)
  if (item.userId !== user.userId && user.role !== Role.ADMIN) {
    throw new ForbiddenException('No tienes acceso a este recurso');
  }

  return item;
}
```

---

## Ataques comunes contra auth — cómo prevenirlos

### Brute Force

```typescript
// Rate limiting agresivo en endpoints de auth — ver web-security.md
// Además: bloqueo progresivo por IP

@Public()
@Post('login')
@Throttle({ ip: { ttl: 900_000, limit: 5 } }) // 5 intentos / 15 min (debe coincidir con el name 'ip')
async login(@Body() dto: LoginDto, @Ip() ip: string) {
  // Registrar intento fallido en Redis para auditoría
  const attempts = await this.redisService.get(`login_attempts:${ip}`);
  if (Number(attempts) >= 5) {
    await this.securityService.notifyAdminOfSuspiciousActivity(ip);
  }
}
```

### Credential Stuffing

Ataques con listas de emails/passwords de otros breaches.

```typescript
// Prevención:
// 1. Rate limiting (ya cubierto)
// 2. Verificar passwords contra Have I Been Pwned
import { checkPwnedPassword } from '@xfbs/hibp';

async register(dto: RegisterDto) {
  const isPwned = await checkPwnedPassword(dto.password);
  if (isPwned > 0) {
    throw new BadRequestException(
      'Esta contraseña aparece en brechas de datos conocidas. Elige otra.',
    );
  }
  // ...
}
```

### Account Enumeration

```typescript
// ❌ Revela si el email existe
if (!user) throw new NotFoundException("Usuario no encontrado");
if (!validPassword) throw new UnauthorizedException("Contraseña incorrecta");

// ✅ Mismo mensaje siempre — el atacante no sabe cuál de los dos falló
// DUMMY_HASH generado una vez al arrancar con argon2.hash(randomBytes(16).toString('hex'), { type: argon2.argon2id })
const validPassword = await argon2.verify(
  user?.passwordHash ?? DUMMY_HASH,
  dto.password,
);
if (!user || !validPassword) {
  throw new UnauthorizedException("Credenciales incorrectas");
}
```

### JWT Algorithm Confusion

```typescript
// ❌ Vulnerable — acepta cualquier algoritmo
jwt.verify(token, secret); // Un atacante puede cambiar el algoritmo a 'none'

// ✅ Siempre especificar el algoritmo explícitamente
this.jwtService.verify(token, {
  secret: process.env.JWT_SECRET,
  algorithms: ["HS256"], // ← Solo acepta este algoritmo
});
```

---

## Multi-Factor Authentication (MFA) — implementación básica

```typescript
// pnpm add speakeasy qrcode @types/speakeasy @types/qrcode
import * as speakeasy from "speakeasy";
import * as QRCode from "qrcode";

@Injectable()
export class MfaService {
  // 1. Generar secret y QR para el usuario
  async setupMfa(userId: string, userEmail: string) {
    const secret = speakeasy.generateSecret({
      name: `MiApp (${userEmail})`,
      length: 32,
    });

    // Guardar el secret en DB (cifrado) — aún no activado
    await this.usersService.saveMfaSecret(userId, secret.base32, false);

    // QR para escanear con Google Authenticator / Authy
    const qrDataUrl = await QRCode.toDataURL(secret.otpauth_url);
    // manualKey es el propio secreto (para teclearlo si no hay cámara): se muestra una vez y
    // no es un código de respaldo; esos se generan aparte y se guardan hasheados.
    return { qrDataUrl, manualKey: secret.base32 };
  }

  // 2. Verificar el código TOTP del usuario
  async verifyTotp(userId: string, token: string): Promise<boolean> {
    const user = await this.usersService.findById(userId);
    if (!user.mfaSecret) return false;

    return speakeasy.totp.verify({
      secret: user.mfaSecret,
      encoding: "base32",
      token,
      window: 1, // ← Acepta el token del período anterior y siguiente
    });
  }
}
```
