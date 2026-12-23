# Rate limit, CSRF, cifrado, URLs firmadas y archivos

Parte de la skill `nestjs-security-hardening`; los números de sección son los de su índice y las rutas `examples/` salen de la carpeta de la skill.

## 4. Rate limiting (por IP y por usuario)

Configura dos contadores: uno por IP (frena fuerza bruta antes del login) y otro por usuario autenticado (evita bloquear un colegio/oficina tras un mismo NAT). El guard de autenticación (`SessionGuard` en web, o `JwtAuthGuard` si usa JWT) debe registrarse **antes** que `ThrottlerGuard` para que la identidad verificada exista cuando se calcula la clave de usuario, leyendo `req.authenticatedUserId ?? req.user?.userId ?? req.user?.sub`.

```ts
// AppModule imports
interface TrackedRequest {
  ip?: string;
  authenticatedUserId?: string;
  user?: { userId?: string; sub?: string };
}

ThrottlerModule.forRoot({
  throttlers: [
    {
      name: 'ip',
      ttl: 60_000,
      limit: 120,
      getTracker: (req: TrackedRequest) => `ip:${req.ip ?? 'unknown'}`,
    },
    {
      name: 'user',
      ttl: 60_000,
      limit: 60,
      getTracker: (req: TrackedRequest) => {
        const uid = req.authenticatedUserId ?? req.user?.userId ?? req.user?.sub;
        return uid ? `user:${uid}` : `ip:${req.ip ?? 'unknown'}`;
      },
    },
  ],
  // Varias instancias: storage: new ThrottlerStorageRedisService(redis) de @nest-lab/throttler-storage-redis
}),
```

```ts
// En login, registro, reset de contraseña y verificación de OTP (usar el nombre exacto del throttler: 'ip')
@Public()
@Throttle({ ip: { limit: 5, ttl: 900_000 } }) // 5 intentos / 15 min por IP
@Post('login')
```

> Nunca uses `@Throttle({ default: ... })` si tus throttlers se llaman `ip` / `user`: `@nestjs/throttler` ignora en silencio los nombres que no coinciden.

## 5. CSRF (obligatorio en web con cookies de sesión)

En proyectos web (estándar por defecto con sesión en servidor y cookies), la defensa CSRF es **obligatoria**: combina cookies `HttpOnly`, `Secure` (con prefijo `__Host-` en producción) y `SameSite=Strict` (o `Lax` solo si el flujo requiere navegación externa de nivel superior) con un guard global `OriginGuard` que, en todo método mutador (`POST`, `PUT`, `PATCH`, `DELETE`), exija que la cabecera `Origin` (o el origen de `Referer` si no llega `Origin`) coincida exactamente con el origen web permitido (`WEB_ORIGIN` / lista blanca `CORS_ORIGINS`), respondiendo `403 Forbidden` si falta o no coincide (referencia ejecutable: `templates/app-web/apps/api/src/auth/origin.guard.ts`).

Los tokens `Authorization: Bearer` (JWT en app móvil o comunicación entre servicios) no son vulnerables a CSRF porque el navegador no los adjunta automáticamente; no abras excepciones globales al `OriginGuard` en rutas con cookies para dar paso a clientes móviles/M2M (usa una política explícita sin cookies). Ver [OWASP CSRF Prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).

## 12. Cifrado de datos sensibles (equivale a Crypt)

```ts
// src/common/crypto/crypto.service.ts
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

@Injectable()
export class CryptoService {
  private readonly key: Buffer;

  constructor(config: ConfigService) {
    this.key = Buffer.from(config.getOrThrow<string>('APP_KEY'), 'base64');
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), enc]).toString('base64');
  }

  decrypt(payload: string): string {
    const buf = Buffer.from(payload, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', this.key, buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8');
  }
}
```

Usar para: cédulas, tokens de terceros, API keys de clientes, datos fiscales.

## 13. URLs firmadas (equivale a signedRoute)

```ts
import { createHmac, timingSafeEqual } from 'crypto';

sign(path: string, ttlSeconds: number): string {
  const expires = Math.floor(Date.now() / 1000) + ttlSeconds;
  const sig = createHmac('sha256', this.key).update(`${path}:${expires}`).digest('base64url');
  return `${path}?expires=${expires}&signature=${sig}`;
}

verify(path: string, expires: string, signature: string): boolean {
  if (Number(expires) < Math.floor(Date.now() / 1000)) return false;
  const expected = createHmac('sha256', this.key).update(`${path}:${expires}`).digest();
  const given = Buffer.from(signature, 'base64url');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

## 14. Subida y descarga segura de archivos

- Valida tamaño máximo (`limits.fileSize`, `files: 1`) y tipo real (magic bytes / MIME en lista blanca) con `ParseFilePipe` ([NestJS File Upload](https://docs.nestjs.com/techniques/file-upload), [OWASP File Upload](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)).
- Genera el nombre guardado con UUID (nunca `file.originalname`), prefija por `${tenantId}/...`, guarda en bucket privado (MinIO/S3, nunca `public-read`) y sirve mediante URLs firmadas temporales.
- Si descargas desde disco local, resuelve siempre contra una clave guardada en BD (filtrada por `tenantId`) usando la utilidad probada contra path traversal y enlaces simbólicos en `examples/api/src/files/safe-path.ts` (y pruebas unitarias en `examples/api/src/files/safe-path.unit.test.ts`, sincronizada al final de esta guía).

## Controles de exposición

- Helmet con CSP, desactiva `x-powered-by`, admite solo orígenes enumerados en CORS y aplica OriginGuard, nunca csurf. Configura `trust proxy` solo para proxies conocidos. Autentica antes de ThrottlerGuard para limitar por usuario.
- Limita longitudes y sanea HTML con DOMPurify contra XSS. Contra SSRF permite solo destinos y protocolos conocidos, comprueba IP tras resolver DNS, bloquea redes privadas, loopback y metadatos y evita redirecciones.
- MinIO con bucket privado y credenciales exclusivamente en el servidor. Prefija la clave UUID con el tenant verificado, elimina EXIF, firma las descargas por 300 segundos y envía `X-Content-Type-Options: nosniff`. Nunca uses `useStaticAssets` para archivos privados.
- Swagger solo en desarrollo o staging con control de acceso. Usa AES-256-GCM con IV único, nunca CTR ni sal fija.

## Resolución segura de rutas

```ts
// sync:nestjs-security-hardening/examples/api/src/files/safe-path.ts
import { lstat, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { ForbiddenException, NotFoundException } from '@nestjs/common';

/**
 * Resuelve una clave de almacenamiento dentro de un directorio raíz privado,
 * bloqueando path traversal (`../`) y enlaces simbólicos (symlinks).
 */
export async function resolveSafeLocalFile(
  uploadsRoot: string,
  storageKey: string,
): Promise<string> {
  const rootReal = await realpath(uploadsRoot);
  const candidatePath = resolve(rootReal, storageKey);
  if (!candidatePath.startsWith(`${rootReal}${sep}`)) {
    throw new ForbiddenException('Ruta de archivo inválida');
  }

  let safePath: string;
  try {
    const linkInfo = await lstat(candidatePath);
    if (linkInfo.isSymbolicLink() || !linkInfo.isFile()) {
      throw new ForbiddenException('Archivo no permitido');
    }
    safePath = await realpath(candidatePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new NotFoundException('Archivo no disponible en almacenamiento');
    }
    throw err;
  }

  if (!safePath.startsWith(`${rootReal}${sep}`)) {
    throw new ForbiddenException('Ruta de archivo inválida');
  }

  return safePath;
}

export function sanitizeDownloadFilename(originalName: string): string {
  const safe = originalName.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return safe.length > 0 ? safe.slice(0, 120) : 'download';
}
```
