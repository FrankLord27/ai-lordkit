# Seguridad en Aplicación Web

---

## OWASP Top 10 — Las vulnerabilidades más críticas

| #   | Vulnerabilidad             | Prevención principal                                   |
| --- | -------------------------- | ------------------------------------------------------ |
| A01 | Broken Access Control      | Verificar permisos en cada request en el servidor      |
| A02 | Cryptographic Failures     | HTTPS siempre, argon2id para passwords, no MD5/SHA1    |
| A03 | Injection (SQL, XSS, etc.) | Validar y sanitizar todo input, usar ORMs              |
| A04 | Insecure Design            | Threat modeling desde el diseño                        |
| A05 | Security Misconfiguration  | Helmet, CORS estricto, sin defaults inseguros          |
| A06 | Vulnerable Components      | `pnpm audit` en cada deploy                            |
| A07 | Auth Failures              | argon2id, sesión en servidor (JWT solo móvil/servicios), rate limiting |
| A08 | Integrity Failures         | Verificar integridad de dependencias                   |
| A09 | Logging Failures           | Logs de seguridad, alertas en anomalías                |
| A10 | SSRF                       | Validar y restringir URLs externas que el server fetch |

---

## Headers HTTP de seguridad

### Con Helmet en NestJS — configuración completa

```typescript
// main.ts
import helmet from "helmet";

app.use(
  helmet({
    // Previene clickjacking — no permite embeder la app en iframes externos
    frameguard: { action: "deny" },

    // Fuerza HTTPS por 1 año — incluye subdominios
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true,
    },

    // Previene MIME type sniffing
    noSniff: true,

    // Deshabilita la cabecera X-Powered-By (no revelar tecnología)
    hidePoweredBy: true,

    // Content Security Policy — controla qué recursos puede cargar la página
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"], // Solo scripts del mismo origen
        styleSrc: ["'self'", "'unsafe-inline'"], // Sass genera estilos inline
        imgSrc: ["'self'", "data:", "https:"],
        connectSrc: ["'self'"], // Solo fetch al mismo origen
        fontSrc: ["'self'"],
        objectSrc: ["'none'"], // Bloquea <object>, <embed>, <applet>
        upgradeInsecureRequests: [], // Fuerza HTTPS en recursos
      },
    },

    // Cross-Origin Resource Policy
    crossOriginResourcePolicy: { policy: "same-site" },
    crossOriginOpenerPolicy: { policy: "same-origin" },
  }),
);
```

### Headers que deberías ver en producción

```
Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Content-Security-Policy: default-src 'self'; ...
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
```

---

## CORS — configuración correcta

```typescript
// main.ts — CORS estricto en producción
app.enableCors({
  origin: (origin, callback) => {
    const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(",") ?? [];

    // Permitir requests sin origin solo en desarrollo (Postman, curl)
    if (!origin && process.env.NODE_ENV === "development") {
      return callback(null, true);
    }

    if (allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error(`CORS bloqueado para origin: ${origin}`));
    }
  },
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  allowedHeaders: ["Content-Type", "Authorization"],
  credentials: true, // Necesario para cookies httpOnly
  maxAge: 86400, // Cache del preflight por 24 horas
});
```

```env
# .env
ALLOWED_ORIGINS=https://miapp.com,https://www.miapp.com
```

**Errores comunes de CORS:**

- `origin: '*'` con `credentials: true` — imposible y peligroso. El browser rechaza esto.
- `origin: '*'` — nunca en producción. Permite requests desde cualquier dominio.
- No validar el origin en el servidor — el header `Origin` puede ser falsificado en server-to-server.

---

## Rate Limiting

### En NestJS con @nestjs/throttler (por IP y por usuario)

> ⚠️ **Regla crítica:** el nombre en `@Throttle({ ip: ... })` debe coincidir exactamente con un `name` declarado en `ThrottlerModule.forRoot(...)`; de lo contrario `@nestjs/throttler` lo ignora en silencio. Además, registra el guard de auth (`SessionGuard` en web, o `JwtAuthGuard` si usa JWT en móvil/servicios) **antes** que `ThrottlerGuard` para que la identidad verificada exista al calcular el límite por usuario. Ver `skills/nestjs-security-hardening/SKILL.md` (sección 4 y 6).

```typescript
// app.module.ts
import { ThrottlerModule, ThrottlerGuard } from "@nestjs/throttler";
import { APP_GUARD } from "@nestjs/core";
import { SessionGuard } from "./auth/session.guard"; // o JwtAuthGuard si usa JWT (móvil/servicios)

interface TrackedRequest {
  ip?: string;
  authenticatedUserId?: string;
  user?: { userId?: string; sub?: string };
}

@Module({
  imports: [
    ThrottlerModule.forRoot({
      throttlers: [
        {
          name: "ip",
          ttl: 60_000,
          limit: 120,
          getTracker: (req: TrackedRequest) => `ip:${req.ip ?? "unknown"}`,
        },
        {
          name: "user",
          ttl: 60_000,
          limit: 60,
          getTracker: (req: TrackedRequest) => {
            const uid = req.authenticatedUserId ?? req.user?.userId ?? req.user?.sub;
            return uid ? `user:${uid}` : `ip:${req.ip ?? "unknown"}`;
          },
        },
      ],
    }),
  ],
  providers: [
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
```

```typescript
// Rate limiting estricto en endpoints de auth usando el nombre real del throttler ('ip')
import { Throttle, SkipThrottle } from '@nestjs/throttler';

@Controller('auth')
export class AuthController {

  @Public()
  @Post('login')
  @Throttle({ ip: { ttl: 900_000, limit: 5 } }) // 5 intentos por 15 min por IP
  async login(@Body() dto: LoginDto) { ... }

  @Public()
  @Post('register')
  @Throttle({ ip: { ttl: 3_600_000, limit: 10 } }) // 10 registros por hora por IP
  async register(@Body() dto: RegisterDto) { ... }

  @AuthenticatedOnly()
  @Get('me')
  @SkipThrottle({ ip: true }) // Eximir solo el contador por IP si hay NAT compartido; mantiene el límite por usuario
  async me(@CurrentUser() user: UserPayload) { ... }
}
```

---

## Validación de Input — reglas críticas

### Principio: whitelist con Zod 4 `.strict()`, nunca blacklist

```typescript
// ❌ Blacklist — intentas bloquear lo malo. Siempre habrá algo que no bloqueaste.
if (input.includes('<script>')) throw new Error('XSS detectado');

// ✅ Whitelist — defines exactamente qué está permitido con Zod .strict() (ver nestjs-security-hardening §9)
const NameSchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[a-zA-Z0-9\s\-_]+$/, 'Solo letras, números y guiones');
```

### ZodValidationPipe global en NestJS — registrado como APP_PIPE en AppModule

```typescript
// app.module.ts (aplica también en tests e2e)
import { APP_PIPE } from "@nestjs/core";
import { ZodValidationPipe } from "nestjs-zod";

@Module({
  providers: [{ provide: APP_PIPE, useClass: ZodValidationPipe }],
})
export class AppModule {}
```

### Sanitización de HTML — cuando el input permite HTML

Si el usuario puede enviar HTML (editor de texto enriquecido), nunca confiar en el HTML crudo:

```typescript
// pnpm add dompurify jsdom @types/dompurify
import DOMPurify from "dompurify";
import { JSDOM } from "jsdom";

const window = new JSDOM("").window;
const purify = DOMPurify(window);

// Limpia el HTML — elimina scripts, event handlers, atributos peligrosos
const safeHtml = purify.sanitize(userInput, {
  ALLOWED_TAGS: ["p", "br", "strong", "em", "ul", "ol", "li", "a"],
  ALLOWED_ATTR: ["href"], // Solo href en <a>
  FORBID_ATTR: ["style", "class"], // Sin estilos inline ni clases
});
```

### Longitudes máximas siempre

```typescript
export const CreatePostSchema = z
  .object({
    title: z.string().trim().min(1).max(100), // Sin límite = vector de DoS
    content: z.string().trim().min(1).max(10_000),
  })
  .strict();

export class CreatePostDto extends createZodDto(CreatePostSchema) {}
```

---

## XSS — Cross-Site Scripting

### Prevención en el frontend (Next.js)

React escapa automáticamente el contenido en JSX. El riesgo aparece cuando usas:

```tsx
// ❌ Peligroso — ejecuta el HTML sin sanitizar
<div dangerouslySetInnerHTML={{ __html: userContent }} />

// ✅ Correcto — sanitizar antes de insertar
import DOMPurify from 'dompurify';
<div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(userContent) }} />

// ✅ Mejor — evitar dangerouslySetInnerHTML cuando sea posible
<p>{userContent}</p>  // React escapa automáticamente
```

### CSP como segunda línea de defensa

El Content-Security-Policy configurado en Helmet bloquea la ejecución de scripts
inline aunque el XSS pase la validación. Es la red de seguridad.

---

## CSRF — Cross-Site Request Forgery

En proyectos web (estándar del kit con sesión guardada en el servidor y cookies `HttpOnly`, `Secure` y `SameSite=Strict`), la defensa CSRF es **obligatoria**: combina `SameSite=Strict` con un guard global `OriginGuard` en todo método mutador que valide el encabezado `Origin` (o el origen de `Referer`) contra el origen web exacto (`nestjs-security-hardening` §5 y referencia ejecutable en `templates/app-web/apps/api/src/auth/origin.guard.ts`).

En clientes móviles o servicios con JWT en la cabecera `Authorization: Bearer`, CSRF no aplica porque el navegador no envía esa cabecera automáticamente desde otro origen.

```typescript
// Si usas cookies httpOnly para auth: SameSite='strict' + OriginGuard (ver nestjs-security-hardening §5)
// ❌ Nunca usar `csurf`: paquete deprecado y sin mantenimiento.

// Alternativa adicional: Double Submit Cookie firmado
// 1. Generar token CSRF al login, guardarlo en cookie no-httpOnly
// 2. El frontend lee esa cookie y la envía en header X-CSRF-Token
// 3. El backend valida en tiempo constante que el header coincide con la cookie

@Post('login')
async login(@Res({ passthrough: true }) res: Response, @Body() dto: LoginDto) {
  const { accessToken, refreshToken, csrfToken } = await this.authService.login(dto);

  // Refresh token — httpOnly, no accesible desde JS
  res.cookie('refresh_token', refreshToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  // CSRF token — accesible desde JS para enviarlo en header
  res.cookie('csrf_token', csrfToken, {
    httpOnly: false,   // ← El frontend necesita leerla
    secure: true,
    sameSite: 'strict',
  });

  return { accessToken };
}
```

**`sameSite: 'strict'`** ya mitiga la mayoría de ataques CSRF modernos.

---

## Upload de archivos — vectores de ataque

```typescript
// Validaciones obligatorias en cualquier endpoint de upload
import { FileInterceptor } from '@nestjs/platform-express';
import { Express } from 'express';

@Post('upload')
@UseInterceptors(FileInterceptor('file', {
  limits: {
    fileSize: 5 * 1024 * 1024,  // 5MB máximo — previene DoS
    files: 1,                    // Un solo archivo por request
  },
  fileFilter: (req, file, callback) => {
    // Whitelist de MIME types permitidos — nunca blacklist
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];

    if (!allowed.includes(file.mimetype)) {
      return callback(
        new BadRequestException('Tipo de archivo no permitido'),
        false,
      );
    }
    callback(null, true);
  },
}))
async uploadFile(@UploadedFile() file: Express.Multer.File) {
  // NUNCA usar el nombre original del archivo
  // El usuario puede enviar: "../../etc/passwd", "malware.exe.jpg"
  const safeFilename = `${randomUUID()}.${this.getExtension(file.mimetype)}`;

  // Verificar el magic number — el MIME type puede ser falsificado
  const isValidImage = await this.verifyImageMagicBytes(file.buffer);
  if (!isValidImage) throw new BadRequestException('Archivo inválido');

  // Guardar en S3/Cloudinary, nunca en el servidor directamente
  return this.storageService.upload(file.buffer, safeFilename);
}

private getExtension(mimetype: string): string {
  const map = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  return map[mimetype] ?? 'bin';
}
```

---

## Gestión de dependencias

```bash
# Auditar antes de cada deploy
pnpm audit

# Solo vulnerabilidades críticas y altas bloquean el deploy
pnpm audit --audit-level=high

# Ver detalles de una vulnerabilidad específica
pnpm audit --json | jq '.advisories'

# Actualizar dependencias con vulnerabilidades conocidas
pnpm update [paquete]
```

**Política recomendada:**

- Vulnerabilidades **críticas** o **altas**: bloquean el deploy. Se parchean inmediatamente.
- Vulnerabilidades **medias**: se parchean en el siguiente sprint.
- Vulnerabilidades **bajas**: se documentan y se parchean cuando hay actualizaciones disponibles.

---

## Variables de entorno y secrets

```typescript
// ❌ Nunca — hardcodeado en el código
const dbPassword = "mi_password_super_secreto";

// ❌ Nunca — en un archivo commiteado
// config.json: { "jwtSecret": "secreto123" }

// ✅ Variables de entorno validadas con Zod al arrancar
const EnvSchema = z.object({
  DATABASE_URL: z.string().startsWith("postgresql://"),
  REDIS_URL: z.string().url(),
  WEB_ORIGIN: z.string().url(),
  // Solo obligatorio si hay app móvil o varios servicios con JWT
  JWT_ACCESS_SECRET: z.string().min(32, "Mínimo 32 caracteres").optional(),
});

// ✅ En producción: usar un secrets manager
// AWS Secrets Manager, HashiCorp Vault, Doppler
```

```bash
# Verificar que no hay secrets commiteados
git log --all --full-history -- '*.env'
git grep -r "password\s*=" --include="*.ts"

# Herramienta de detección de secrets
npx @secretlint/secretlint "**/*"
```

**Si un secret se commitea accidentalmente:**

1. Rotarlo inmediatamente — el secret está comprometido aunque borres el commit.
2. Limpiar el historial de git con `git filter-branch` o BFG.
3. Auditar si fue accedido en el tiempo que estuvo expuesto.
