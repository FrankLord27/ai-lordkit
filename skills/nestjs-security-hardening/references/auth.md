# Autenticación, autorización y sesiones

Parte de la skill `nestjs-security-hardening`; los números de sección son los de su índice y las rutas `examples/` salen de la carpeta de la skill.

## 6. Regla única de autenticación del kit (deny-by-default) y 7. Autorización fail-closed

> **Fuente única de verdad de autenticación del kit.** Todas las reglas, agents y skills del kit enlazan o resumen esta sección sin contradecirla. La referencia ejecutable para proyectos web es `templates/app-web/apps/api/src/auth/`.

### Regla de elección y controles obligatorios

1. **Proyectos web (estándar por defecto):** usan **sesión guardada en el servidor** (Redis standalone dedicado con `maxmemory-policy noeviction` y AOF) en cookie `HttpOnly`, `Secure` (con prefijo `__Host-` en producción) y `SameSite=Strict`:
   - **Identificador opaco aleatorio:** mínimo 256 bits (`randomBytes(32)`), nunca JWT ni identificador predecible.
   - **Guardado como hash:** el servidor almacena únicamente el hash SHA-256 del identificador; jamás guarda el valor en claro como clave ni contenido.
   - **Rotación al entrar y al cambiar privilegios:** al iniciar sesión se emite un identificador nuevo (evita fijación de sesión); al cambiar rol, permisos o contraseña se rota/revoca la sesión anterior.
   - **Caducidad por inactividad y absoluta:** acceso de 15 min renovable mediante refresh opaco rotado, inactividad de 24 h sin renovar y vida máxima absoluta de 7 días desde que se entra. La fecha límite se guarda con la sesión, la rotación la conserva, el TTL nuevo es el menor entre la inactividad y lo que falta, y la cookie no dura más.
   - **Cierre de una y de todas las sesiones:** el logout invalida la sesión actual y su familia en el servidor (no solo borra la cookie); `revokeAll` cambia una generación/versión aleatoria opaca por usuario para invalidar al instante todas sus sesiones activas (al cerrar todas las sesiones, cambiar contraseña, cambiar rol o desactivar la cuenta).
   - **Renovación desde el navegador, de una en una:** solo el navegador llama al refresh, con exclusión entre pestañas (Web Locks) y comprobando dentro del turno si otra ya renovó. Así no hace falta un margen de reutilización en el servidor, que debilitaría la detección de robo. Tras renovar, una petición solo se repite si la sesión sigue siendo del mismo usuario. Los componentes de servidor no renuevan: piden al navegador que lo haga. Si ya no se puede, se va a la entrada una sola vez y el destino solo se conserva si es una ruta interna.
   - **Defensa CSRF por `Origin`:** `OriginGuard` en todo método mutador validando `Origin` (o el origen de `Referer`) contra el origen web exacto (sección 5).
2. **JWT (solo cuando hay app móvil o varios servicios que deben validar por su cuenta):**
   - Access token JWT de vida corta (≤ 15 min), algoritmo explícito (`HS256`, o asimétrico `RS256`/`EdDSA` en microservicios), `ignoreExpiration: false` y `JWT_ACCESS_SECRET` / `JWT_PUBLIC_KEY` validados al arrancar.
   - **Conserva el refresh token opaco rotado en Redis con detección de reutilización** (`RefreshTokenService`, sección 8).
3. **Invariante en ambos modos:** el **rol**, el **estado** (`isActive`/`status`) y el **`tenantId`** **nunca** vienen del cliente (body, query, params ni headers editables). En web se resuelven en el servidor desde la sesión activa y la BD (`SessionGuard`); en JWT desde el token verificado en servidor (comprobando estado/revocación en acciones sensibles).

### Autorización deny-by-default y orden de guards globales

- **Regla:** todo endpoint exige autenticación y autorización explícita salvo que declare `@Public()`, `@AuthenticatedOnly()` (p. ej. `GET /auth/me`) o `@Roles(...)`. Si falta el decorador, `RolesGuard` deniega con `403 Forbidden`.
- **Producción — orden de guards globales (`APP_GUARD`):**
  - **Web (por defecto):** `OriginGuard` → `SessionGuard` (valida cookie opaca hasheada en Redis, verifica generación de usuario y estado activo en BD, adjunta identidad/rol/tenant en el request) → `ThrottlerGuard` → `RolesGuard`.
  - **App móvil o varios servicios (JWT):** `JwtAuthGuard` (Passport `JwtStrategy` con algoritmo fijado y `ignoreExpiration: false`) → `ThrottlerGuard` (después del guard de auth para conocer al usuario) → `RolesGuard`. Ver [NestJS Authentication](https://docs.nestjs.com/security/authentication) y [NestJS Guards](https://docs.nestjs.com/guards).
- **Separación demo vs producción:** los decoradores (`examples/api/src/common/auth.decorators.ts`) y `RolesGuard` (`examples/api/src/common/roles.guard.ts`) son código listo para producción. En cambio, `examples/api/src/common/demo-auth.guard.ts` y `examples/api/src/app.module.ts` usan `DemoAuthGuard` (cabecera `x-test-user`, sin `SessionGuard`/`JwtAuthGuard` ni `ThrottlerGuard`) **exclusivamente** para la suite E2E local/CI sin proveedor de auth externo: **nunca** copies `DemoAuthGuard` a una aplicación real.

```ts
// sync:nestjs-security-hardening/examples/api/src/common/roles.guard.ts
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import {
  AuthUser,
  IS_AUTHENTICATED_ONLY_KEY,
  IS_PUBLIC_KEY,
  ROLES_KEY,
} from './auth.decorators';

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

/**
 * RolesGuard fail-closed para producción: toda ruta debe declarar
 * @Public(), @AuthenticatedOnly() o @Roles(...).
 * Si falta metadato de autorización, deniega el acceso con 403.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const user = req.user;
    if (!user) throw new UnauthorizedException();

    const isAuthOnly = this.reflector.getAllAndOverride<boolean>(
      IS_AUTHENTICATED_ONLY_KEY,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (isAuthOnly) return true;

    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!requiredRoles?.length) {
      throw new ForbiddenException('Ruta sin política de roles explícita');
    }

    const allowed = requiredRoles.some((role) => user.roles.includes(role));
    if (!allowed) {
      throw new ForbiddenException('Permisos insuficientes');
    }
    return true;
  }
}
```

- **Contra IDOR:** los roles no bastan; toda lectura o mutación por `id` debe filtrar por `tenantId` (dentro de `withTenant()`) y por dueño (`ownerId: user.userId` salvo rol `ADMIN`), devolviendo `404 NotFoundException` (no `403`) para no revelar existencia. Ver [OWASP IDOR Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Insecure_Direct_Object_Reference_Prevention_Cheat_Sheet.html).

## 8. Contraseñas, sesiones web en servidor, refresh tokens y resets

Hashea contraseñas con `argon2id` (`crypto.argon2` nativo de Node ≥ 24.7 o paquete `argon2`; implementación probada instalada en `examples/api/src/common/password.ts`) y en login verifica siempre contra un hash dummy precomputado si el usuario no existe, devolviendo `401 Credenciales inválidas` en ambos casos ([OWASP Password Storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)).

- **Sesiones web en servidor (referencia ejecutable: `templates/app-web/apps/api/src/auth/auth.service.ts` y `redis.service.ts`):** emite identificadores opacos aleatorios de 32 bytes (`randomBytes(32)`), guarda solo sus hashes SHA-256 en Redis, rota al entrar, impone acceso de 15 min, inactividad de 24 h y límite absoluto de 7 días (plazos en `auth/session-limits.ts`), revoca una sesión y su familia en logout y todas las sesiones mediante una generación aleatoria opaca por usuario (`revokeAllUserSessions`). La plantilla no rota la sesión por cambio de privilegios (no tiene esa operación): lee rol y estado en la base de datos en cada petición y revoca todo al desactivar la cuenta. Si añades cambio de rol, permisos o contraseña, llama ahí a `revokeAllUserSessions`.
- **Refresh token opaco rotado con detección de reutilización (compartido por sesiones web y por JWT en móvil/varios servicios):** guardado como hash SHA-256 en Redis y gestionado íntegramente con **scripts Lua atómicos** (`issue`, `rotate`, `revokeFamily`, `revokeAllForUser`) + **versión aleatoria opaca de 128 bits por usuario** (`rt:user_ver:<userId>`), generada al inicializar y en cada `revokeAllForUser` (nunca un contador que vuelva a `1`) y comparada por igualdad exacta de cadena (**fail-closed** si falta o no coincide).

> **Requisitos de infraestructura del almacén de sesiones:**
> - **Solo Redis de una instancia (standalone / primary-replica).** No usar en Redis Cluster (las claves dinámicas provocan `CROSSSLOT`); ver [Redis EVAL](https://redis.io/docs/latest/commands/eval/).
> - **Sin expulsión de claves (`maxmemory-policy noeviction`) y con persistencia AOF (`appendonly yes`):** separa el Redis de sesiones del caché LRU/LFU para que `rt:user_ver:<userId>` no se expulse bajo presión de memoria ([Redis Eviction](https://redis.io/docs/latest/develop/reference/eviction/)).
> - Fuente y pruebas de integración contra Redis 7 real (carreras en ambos órdenes con dos clientes, familia acotada y las tres secuencias de pérdida parcial) instaladas en `examples/api/src/auth/refresh-token.service.ts` y `examples/api/src/auth/refresh-token.integration.test.ts`.

```ts
// sync:nestjs-security-hardening/examples/api/src/auth/refresh-token.service.ts
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import Redis from 'ioredis';

// Los plazos de la sesión viven solo aquí.
/** Sin rotar durante este tiempo, el refresh muere. Debe superar la vida del acceso (15 min). */
export const IDLE_TTL_SECONDS = 24 * 60 * 60;
/** Vida máxima desde que se entra; la rotación nunca la alarga. */
export const ABSOLUTE_TTL_SECONDS = 7 * 24 * 60 * 60;

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function newUserVersion(): string {
  return randomBytes(16).toString('base64url');
}

/**
 * Requisitos de infraestructura:
 * - ÚNICAMENTE Redis de una instancia (standalone / primary-replica). No es apto para Redis Cluster (claves dinámicas -> CROSSSLOT).
 * - Instancia dedicada a sesiones con `maxmemory-policy noeviction` y persistencia AOF (`appendonly yes`),
 *   para que `rt:user_ver:<userId>` no se expulse nunca bajo presión de memoria.
 * - `rt:user_ver:<userId>` almacena una versión aleatoria opaca de 128 bits (nunca un contador que vuelva a 1),
 *   renovada al inicializar y en cada `revokeAllForUser`, comparada por igualdad exacta de cadena (fail-closed).
 */
const ISSUE_REFRESH_LUA = `
local ver = redis.call('GET', KEYS[1])
if not ver then
  ver = ARGV[5]
  redis.call('SET', KEYS[1], ver)
end
local userId = ARGV[1]
local familyId = ARGV[2]
local hash = ARGV[3]
local ttl = tonumber(ARGV[4])
local absoluteTtl = tonumber(ARGV[6])
local expiresAt = tonumber(redis.call('TIME')[1]) + absoluteTtl
local familyKey = 'rt:family:' .. familyId
local userKey = 'rt:user:' .. userId

redis.call('SET', 'rt:' .. hash, cjson.encode({ userId = userId, familyId = familyId, ver = ver, expiresAt = expiresAt }), 'EX', ttl)
redis.call('SADD', familyKey, hash)
redis.call('EXPIRE', familyKey, ttl)
redis.call('SADD', userKey, familyId)
-- rt:user lo comparten todas las familias: dura el plazo absoluto y ninguna lo acorta
redis.call('EXPIRE', userKey, absoluteTtl)
return ver
`;

const ROTATE_REFRESH_LUA = `
local data = redis.call('GET', KEYS[1])
if data then
  local parsed = cjson.decode(data)
  local familyId = parsed.familyId
  local userId = parsed.userId
  local tokenVer = parsed.ver
  local currentVer = redis.call('GET', 'rt:user_ver:' .. userId)
  local familyKey = 'rt:family:' .. familyId
  local userKey = 'rt:user:' .. userId
  local oldHash = ARGV[1]
  local newHash = ARGV[2]
  local ttl = tonumber(ARGV[3])
  local absoluteTtl = tonumber(ARGV[4])

  -- Fail-closed: si falta la versión del usuario (pérdida/expulsión) o no coincide exactamente, denegar
  if (not currentVer) or (type(tokenVer) ~= 'string') or (tokenVer == '') or (currentVer ~= tokenVer) then
    redis.call('DEL', KEYS[1])
    redis.call('SREM', familyKey, oldHash)
    return { 'REVOKED' }
  end

  -- Sin fecha límite (token anterior a este control) o ya vencida: se vuelve a entrar
  local expiresAt = tonumber(parsed.expiresAt)
  local remaining = 0
  if expiresAt then
    remaining = expiresAt - tonumber(redis.call('TIME')[1])
  end
  if remaining <= 0 then
    redis.call('DEL', KEYS[1])
    for _, h in ipairs(redis.call('SMEMBERS', familyKey)) do
      redis.call('DEL', 'rt:' .. h)
    end
    redis.call('DEL', familyKey)
    redis.call('SREM', userKey, familyId)
    return { 'EXPIRED' }
  end
  ttl = math.min(ttl, remaining)

  redis.call('DEL', KEYS[1])
  redis.call('SREM', familyKey, oldHash)
  -- La marca de uso dura hasta el límite para detectar el reuso aunque pase la inactividad
  redis.call('SET', KEYS[2], familyId, 'EX', remaining)
  redis.call('SET', 'rt:' .. newHash, cjson.encode({ userId = userId, familyId = familyId, ver = tokenVer, expiresAt = expiresAt }), 'EX', ttl)
  redis.call('SADD', familyKey, newHash)
  redis.call('EXPIRE', familyKey, ttl)
  redis.call('SADD', userKey, familyId)
  redis.call('EXPIRE', userKey, absoluteTtl)
  return { 'OK', userId, familyId, ttl }
end

local reusedFamily = redis.call('GET', KEYS[2])
if reusedFamily then
  local familyKey = 'rt:family:' .. reusedFamily
  local members = redis.call('SMEMBERS', familyKey)
  for _, h in ipairs(members) do
    redis.call('DEL', 'rt:' .. h)
  end
  redis.call('DEL', familyKey)
  return { 'REUSE_REVOKED', reusedFamily }
end

return { 'INVALID' }
`;

const REVOKE_FAMILY_LUA = `
local familyKey = KEYS[1]
local members = redis.call('SMEMBERS', familyKey)
for _, h in ipairs(members) do
  redis.call('DEL', 'rt:' .. h)
end
redis.call('DEL', familyKey)
return #members
`;

const REVOKE_ALL_LUA = `
local userKey = KEYS[1]
local verKey = KEYS[2]
local nextVer = ARGV[1]
redis.call('SET', verKey, nextVer)
local families = redis.call('SMEMBERS', userKey)
for _, familyId in ipairs(families) do
  local familyKey = 'rt:family:' .. familyId
  local members = redis.call('SMEMBERS', familyKey)
  for _, h in ipairs(members) do
    redis.call('DEL', 'rt:' .. h)
  end
  redis.call('DEL', familyKey)
end
redis.call('DEL', userKey)
return nextVer
`;

@Injectable()
export class RefreshTokenService {
  constructor(private readonly redis: Redis) {}

  async issue(userId: string, familyId: string = randomUUID()): Promise<string> {
    const raw = randomBytes(32).toString('base64url');
    const hash = sha256(raw);
    const initialVer = newUserVersion();
    await this.redis.eval(
      ISSUE_REFRESH_LUA,
      1,
      `rt:user_ver:${userId}`,
      userId,
      familyId,
      hash,
      String(IDLE_TTL_SECONDS),
      initialVer,
      String(ABSOLUTE_TTL_SECONDS),
    );
    return raw;
  }

  /** `ttlSeconds` es lo que le queda al nuevo token: úsalo como maxAge de la cookie. */
  async rotate(
    raw: string,
  ): Promise<{ userId: string; familyId: string; refreshToken: string; ttlSeconds: number }> {
    const oldHash = sha256(raw);
    const nextRaw = randomBytes(32).toString('base64url');
    const nextHash = sha256(nextRaw);

    const result = (await this.redis.eval(
      ROTATE_REFRESH_LUA,
      2,
      `rt:${oldHash}`,
      `rt:used:${oldHash}`,
      oldHash,
      nextHash,
      String(IDLE_TTL_SECONDS),
      String(ABSOLUTE_TTL_SECONDS),
    )) as [string, string?, string?, number?];

    if (result[0] === 'OK' && result[1] && result[2] && result[3]) {
      return { userId: result[1], familyId: result[2], refreshToken: nextRaw, ttlSeconds: result[3] };
    }

    throw new UnauthorizedException('Sesión inválida');
  }

  async revokeFamily(familyId: string): Promise<void> {
    await this.redis.eval(REVOKE_FAMILY_LUA, 1, `rt:family:${familyId}`);
  }

  async revokeAllForUser(userId: string): Promise<void> {
    const nextVer = newUserVersion();
    await this.redis.eval(
      REVOKE_ALL_LUA,
      2,
      `rt:user:${userId}`,
      `rt:user_ver:${userId}`,
      nextVer,
    );
  }
}
```

- **Red y cookie del refresh:** Redis corre con `requirepass` solo en la red privada interna; la cookie del refresh lleva `httpOnly: true`, `secure: true`, `sameSite: 'strict'`, `path: '/auth/refresh'` y `maxAge` igual a lo que le queda al token (`IDLE_TTL_SECONDS` al emitir, `ttlSeconds` al rotar) ([MDN Set-Cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Set-Cookie)).
- **Reset de contraseña:** genera `randomBytes(32)`, guarda solo `sha256(token)` con expiración ≤ 60 min de un solo uso, devuelve respuesta idéntica exista o no el correo y llama a `revokeAllForUser` al cambiar la contraseña. Referencia ejecutable: `templates/app-web/apps/api/src/auth/account-email.service.ts`.
  - La petición solo encola: mirar la cuenta, crear el token y enviar ocurren fuera, así la respuesta no depende de que exista y el secreto no pasa por la cola.
  - Enlace con el token en el fragmento (`#token=`) y dominio de la configuración; se consume con un POST del usuario, nunca al abrirlo. Borrar la fila es consumirlo (atómico).
  - Un enlace nuevo anula los anteriores cuando su correo ya salió: si el envío falla, siguen valiendo. Usar uno borra los demás con la cuenta bloqueada (`FOR UPDATE`), para que dos a la vez no cambien la contraseña.
  - La cola guarda en Redis el mensaje de cada fallo y el del servidor SMTP repite la dirección: relanza solo el código.
  - El tope de correos por cuenta recarga antes de que caduque el enlace: un tercero no inunda el buzón ni deja al dueño sin uno vivo.
  - Cambiar la contraseña olvida las marcas de navegador y entrega una nueva al navegador que la cambia, para que el dueño entre durante un ataque sin subir el límite del atacante.
- **Confirmación de correo:** mismas garantías; una cuenta sin confirmar no entra, y confirmar pide además la contraseña para no activar cuentas registradas a nombre de otro.

## Controles complementarios

- **El límite por cuenta no puede servir para dejar fuera al dueño:** al entrar, entrega una marca de navegador conocido (aleatoria, `HttpOnly`, con caducidad, guardada como hash y ligada a la cuenta, rotada en cada entrada; al rotar, cada cuenta conserva sus intentos fallidos). Con una marca válida se aplican límites propios en lugar de los compartidos por IP y cuenta; sin ella, o con la de otra cuenta, los de siempre. Nunca da acceso por sí sola ni cambia las respuestas. Referencia: `templates/app-web/apps/api/src/auth/auth.service.ts`.
- Contraseñas de 12 a 128 caracteres con Argon2id, nunca MD5 ni SHA. Comprueba filtraciones con HIBP sin enviar la clave completa. Usa un hash falso de igual coste si la cuenta no existe, respuestas uniformes y límites por cuenta e IP contra enumeración y credential stuffing.
- Ni localStorage ni sessionStorage para tokens. Nunca apliques bcrypt a un JWT. Rota el refresh opaco de forma atómica con Lua.
- **Verificación en dos pasos (TOTP):** obligatoria para administradores y aplicada en el guard de la API, no solo en la web. Referencia ejecutable: `templates/app-web/apps/api/src/auth/mfa.service.ts` y `mfa-crypto.ts`.
  - Contraseña correcta con segundo paso pendiente no crea sesión: estado opaco en Redis, corto, de un solo uso, ligado a la cuenta y a la versión de su contraseña, con sus propios intentos. La sesión (identificador nuevo) nace al completar y anota que pasó el segundo paso.
  - Secreto cifrado con AES-256-GCM, el id de la cuenta como dato autenticado y una clave propia con versión, para poder rotarla. Sin clave la API no arranca; nunca una de reserva ni derivada de otra.
  - Se activa solo tras confirmar un código. Ventana de ±1 paso; guarda el último paso aceptado con una actualización condicional para que cada código sirva una vez, también en paralelo.
  - Códigos de respaldo aleatorios (80 bits), independientes del secreto, guardados como hash, mostrados una vez. Borrar la fila es consumirlo.
  - Activar, desactivar y regenerar piden contraseña y código, avisan por correo y cierran las demás sesiones. Ni recuperar la contraseña ni la marca de navegador conocido saltan el código.
  - Los fallos de quien ya sabe la contraseña no pueden dejar fuera al dueño: contador aparte para navegadores conocidos, por cuenta y no por marca: recuperar la contraseña da una marca nueva y reiniciaría los intentos.
  - Sin teléfono ni códigos: comando interactivo en el servidor, con motivo y registro de auditoría; nunca una ruta HTTP.
- Compón los decoradores en `@Auth` sin saltarte los guards globales. Incluye el tenant en las condiciones CASL y responde 404 si el recurso queda fuera de su ámbito (IDOR). En rutas públicas resuelve el tenant por host validado contra el registro o por invitación firmada vigente.
- WebSocket con CORS estricto. Valida Origin y la cookie de sesión en el handshake, separa salas por tenant, verifica membresía al entrar y al enviar y expulsa al revocar.
- El endpoint público de salud solo comunica disponibilidad. Reserva diagnósticos y nombres internos para operadores autenticados.
