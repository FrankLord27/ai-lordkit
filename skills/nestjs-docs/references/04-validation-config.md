# NestJS — Validación y Configuración

> **Patrón canónico de usuarios:** para crear y editar usuarios usa la fuente única en `nestjs-security-hardening/SKILL.md` (sección 9) y `nestjs-security-hardening/examples/api/` (Zod 4 `.strict()`, asignación explícita y salida sin hash).

## 1. DTOs con Zod 4 + nestjs-zod

```bash
pnpm add zod nestjs-zod
```

### Schemas estrictos y DTOs

```typescript
import { z } from "zod";
import { createZodDto } from "nestjs-zod";

export const AddressSchema = z
  .object({
    street: z.string().trim().min(2).max(120),
    city: z.string().trim().min(2).max(80),
    country: z.string().length(2),
  })
  .strict();

export const OrderItemSchema = z
  .object({
    productId: z.uuid(),
    quantity: z.number().int().min(1).max(1000),
  })
  .strict();

export const CreateOrderSchema = z
  .object({
    address: AddressSchema,
    items: z.array(OrderItemSchema).min(1).max(100),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();

export class CreateOrderDto extends createZodDto(CreateOrderSchema) {}
```

### Serialización de respuestas y migración desde `class-transformer`

Usa `select` explícito en Prisma (`USER_PUBLIC_SELECT`, etc.) o un Mapper explícito en vez de devolver entidades completas con `@Exclude()`/`ClassSerializerInterceptor`. Si migras un servicio legado con `class-transformer`:
- `@Exclude()` / `@Expose()` → `select` explícito en Prisma o schema/mapper de salida.
- `@Transform()` → `.trim()`, `.toLowerCase()` o `.transform()` en Zod 4.
- `@Type(() => Number)` / `@Type(() => Date)` → `z.coerce.number()` / `z.iso.datetime()`.
- Grupos de validación → schemas independientes por operación (`CreateXSchema`, `UpdateXSchema`) con `.strict()`.

Ver `skills/nestjs-security-hardening/SKILL.md` (sección 9).

---

## 2. ConfigModule (@nestjs/config)

```bash
pnpm add @nestjs/config
```

### Setup básico

```typescript
// app.module.ts
import { ConfigModule } from "@nestjs/config";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true, // disponible en todos los módulos sin importar
      envFilePath: [".env.local", ".env"], // en orden de prioridad
      cache: true, // cachea variables de entorno
    }),
  ],
})
export class AppModule {}
```

### ConfigService

```typescript
@Injectable()
export class DatabaseService {
  constructor(private config: ConfigService) {}

  getUrl(): string {
    return this.config.get<string>("DATABASE_URL");
  }

  getPort(): number {
    return this.config.get<number>("PORT", 3000); // default value
  }
}
```

### Config con namespacing

```typescript
// config/database.config.ts
import { registerAs } from "@nestjs/config";

export default registerAs("database", () => ({
  url: process.env.DATABASE_URL,
  host: process.env.DB_HOST || "localhost",
  port: parseInt(process.env.DB_PORT, 10) || 5432,
  name: process.env.DB_NAME,
  username: process.env.DB_USER,
  password: process.env.DB_PASS,
}));

// app.module.ts
ConfigModule.forRoot({ load: [databaseConfig] });

// Uso:
const dbUrl = this.config.get<string>("database.url");
```

### Validación de variables de entorno con Joi

```bash
pnpm add joi
```

```typescript
import * as Joi from "joi";

ConfigModule.forRoot({
  validationSchema: Joi.object({
    NODE_ENV: Joi.string()
      .valid("development", "production", "test")
      .default("development"),
    PORT: Joi.number().default(3000),
    DATABASE_URL: Joi.string().required(),
    JWT_SECRET: Joi.string().min(32).required(),
    JWT_EXPIRES_IN: Joi.string().default("15m"),
    REDIS_URL: Joi.string().required(),
  }),
  validationOptions: {
    allowUnknown: true,
    abortEarly: false, // muestra todos los errores, no solo el primero
  },
});
```

### Validación con Zod (alternativa moderna)

```typescript
// config/env.validation.ts
import { z } from "zod";

export const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  JWT_EXPIRES_IN: z.string().default("15m"),
  REDIS_URL: z.string(),
});

export type Env = z.infer<typeof envSchema>;

// Validar al inicio (en main.ts o en config factory):
const env = envSchema.parse(process.env);
```

---

## 3. Variables de entorno (.env)

```env
# App
NODE_ENV=development
PORT=3000

# Database
DATABASE_URL=postgresql://user:password@localhost:5432/mydb

# JWT
JWT_SECRET=your-super-secret-key-minimum-32-characters
JWT_EXPIRES_IN=15m
JWT_REFRESH_EXPIRES_IN=7d

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379

# Frontend (CORS)
FRONTEND_URL=http://localhost:3001
```

---

## 4. Validación de query params con DTOs (Zod 4)

```typescript
// dto/pagination.dto.ts
import { z } from "zod";
import { createZodDto } from "nestjs-zod";

export const PaginationSchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(100).optional(),
    order: z.enum(["asc", "desc"]).default("desc"),
  })
  .strict();

export class PaginationDto extends createZodDto(PaginationSchema) {}

// Controller:
@Get()
findAll(@Query() pagination: PaginationDto) {
  return this.service.findAll(pagination);
}
```

---

## 5. Respuesta paginada estándar

```typescript
// interfaces/paginated-result.interface.ts
export interface PaginatedResult<T> {
  data: T[];
  meta: {
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}

// En service:
async findAll(dto: PaginationDto): Promise<PaginatedResult<Car>> {
  const { page, limit } = dto;
  const skip = (page - 1) * limit;

  const [data, total] = await this.prisma.$transaction([
    this.prisma.car.findMany({ skip, take: limit }),
    this.prisma.car.count(),
  ]);

  return {
    data,
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
}
```
