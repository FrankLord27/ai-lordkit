# NestJS — Seguridad Web (Helmet, CORS, Rate Limiting, CSRF)

**Fuente:** https://docs.nestjs.com/security/helmet | cors | csrf | rate-limiting

## Helmet (headers de seguridad)

```bash
pnpm add helmet
```

```typescript
// main.ts
import helmet from "helmet";

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use(helmet()); // aplica antes de todo
  await app.listen(3000);
}
```

Helmet configura headers como:

- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: SAMEORIGIN`
- `Strict-Transport-Security` (HSTS)
- `X-XSS-Protection`
- `Content-Security-Policy`

## CORS

```typescript
// main.ts — habilitación simple
app.enableCors();

// Configuración completa
app.enableCors({
  origin: ["https://myapp.com", "https://admin.myapp.com"],
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Request-Id"],
  credentials: true, // para cookies/auth headers
  maxAge: 86400, // pre-flight cache en segundos
});

// Función dinámica
app.enableCors({
  origin: (origin, callback) => {
    const allowedOrigins = process.env.ALLOWED_ORIGINS?.split(",") ?? [];
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
});
```

## Rate Limiting (@nestjs/throttler)

```bash
pnpm add @nestjs/throttler
```

```typescript
// app.module.ts
import { ThrottlerModule, ThrottlerGuard } from "@nestjs/throttler";
import { APP_GUARD } from "@nestjs/core";

@Module({
  imports: [
    ThrottlerModule.forRoot([
      {
        name: "short",
        ttl: 1000, // 1 segundo
        limit: 3, // máx 3 requests
      },
      {
        name: "long",
        ttl: 60000, // 1 minuto
        limit: 100, // máx 100 requests
      },
    ]),
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
```

### Personalizar por ruta

```typescript
// Saltarse el throttle global
@SkipThrottle()
@Get('health')
healthCheck() {}

// Throttle específico para una ruta
@Throttle({ default: { limit: 5, ttl: 60000 } })
@Post('login')
signIn() {}
```

### Con Redis (distribuido)

```bash
pnpm add @nestjs/throttler @nestjs-throttler-storage-redis ioredis
```

```typescript
import { ThrottlerStorageRedisService } from "@nestjs-throttler-storage-redis";

ThrottlerModule.forRootAsync({
  useFactory: (config: ConfigService) => ({
    throttlers: [{ ttl: 60000, limit: 100 }],
    storage: new ThrottlerStorageRedisService({
      host: config.get("REDIS_HOST"),
      port: config.get("REDIS_PORT"),
    }),
  }),
  inject: [ConfigService],
});
```

## CSRF Protection

> ❌ **Nunca uses `csurf`**: el paquete está deprecado y archivado con vulnerabilidades conocidas. Si tu autenticación viaja en cookies, combina cookies `SameSite: 'strict'` + `HttpOnly` + `Secure` con `OriginGuard` (ver implementación completa en `skills/nestjs-security-hardening/SKILL.md` §5).

```typescript
// main.ts — cookie-parser firmado; CSRF cubierto por SameSite=Strict + OriginGuard
import cookieParser from "cookie-parser";

const app = await NestFactory.create(AppModule);
app.use(cookieParser(config.getOrThrow<string>("COOKIE_SECRET")));
```

> 📝 Para APIs REST stateless con JWT en el header `Authorization: Bearer`, CSRF no aplica porque el navegador no adjunta esa cabecera automáticamente.

## Encryption and Hashing (argon2id + AES-256-GCM)

```bash
pnpm add argon2
```

```typescript
import * as argon2 from "argon2";

// Hash de password (estándar del kit: argon2id)
const hashedPassword = await argon2.hash(plainPassword, {
  type: argon2.argon2id,
});

// Verificar password (tiempo constante)
const isMatch = await argon2.verify(hashedPassword, plainPassword);
```

### Cifrado simétrico autenticado (AES-256-GCM)

Ver `CryptoService` con `aes-256-gcm` (clave de 32 bytes validada al arrancar, IV aleatorio de 12 bytes y authTag verificado) en `skills/nestjs-security-hardening/SKILL.md` (sección 12). Evita `aes-256-ctr` sin autenticación (MAC) y salts fijas como `"salt"`.

## Configuración main.ts completa (producción)

```typescript
// Bootstrap endurecido — ver versión completa con APP_PIPE (ZodValidationPipe) y APP_GUARD en nestjs-security-hardening §2
async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());

  app.enableCors({
    origin: process.env.ALLOWED_ORIGINS?.split(",").map((o) => o.trim()),
    credentials: true,
  });

  app.setGlobalPrefix("api/v1");
  // Validación global vía APP_PIPE -> ZodValidationPipe en AppModule (nestjs-zod)

  const port = app.get(ConfigService).get("PORT", 3000);
  await app.listen(port);
  Logger.log(`App running on port ${port}`, "Bootstrap");
}
```
