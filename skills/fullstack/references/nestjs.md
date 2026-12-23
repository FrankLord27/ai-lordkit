# NestJS 11: cómo se estructura la API

Reglas del kit. Para la API de Nest, Context7. Seguridad (auth, guards, rate limit, archivos, tenant): `nestjs-security-hardening`. Código ejecutable de partida: `templates/app-web/apps/api/`.

## Módulos y capas

Cada dominio es un módulo que expone servicios por `exports`; otro módulo lo importa, nunca su archivo suelto. Dependencia circular = falta un tercer módulo; `forwardRef` solo como último recurso.

```
modules/<dominio>/
  <dominio>.module.ts
  <dominio>.controller.ts     HTTP: recibe, delega, devuelve
  <dominio>.service.ts        reglas de negocio y orquestación
  <dominio>.repository.ts     solo si el acceso a datos se repite o es complejo
  dto/                        createZodDto(...) desde packages/contracts
```

- **Controller:** sin lógica, sin Prisma, sin Redis. Cada ruta declara `@Public()`, `@AuthenticatedOnly()` o `@Roles(...)`.
- **Service:** recibe `tenantId` y `userId` como argumentos, tomados de la identidad verificada; nunca del body.
- **Datos:** `this.prisma.withTenant(tenantId, (tx) => ...)`, `select` explícito y campos asignados uno a uno (`references/prisma.md`).
- **Nunca** devuelvas la entidad de Prisma: `select` público o mapper. El `Decimal` sale con `toFixed(2)`, nunca con `Number()`.

## Ciclo de una petición

`middleware → guards → interceptors (antes) → pipes → controller → interceptors (después) → exception filters`

- Un `NestMiddleware` corre **antes** que los guards: ahí todavía no hay usuario ni tenant.
- Guards globales con `APP_GUARD` en el orden de `nestjs-security-hardening` §6. Pipes, filtros e interceptores globales con `APP_PIPE`, `APP_FILTER` y `APP_INTERCEPTOR`, para que también valgan en los tests e2e.
- Los providers son singleton. `Scope.REQUEST` se contagia a todo lo que lo inyecta: para el contexto de la petición usa `nestjs-cls`.

## Arranque

`main.ts` lleva, en este orden: logger, `trust proxy`, Helmet, `cookie-parser`, límite de body, CORS por lista, prefijo `api` con versionado por URI, filtro global, `enableShutdownHooks()` y Swagger solo fuera de producción. El código está en `nestjs-security-hardening` §2 y §3; Swagger y versionado, en `references/api.md`.

- **Configuración:** Zod valida el entorno al arrancar y la app no inicia si falta algo (§1). En los servicios se lee por `ConfigService` con `getOrThrow`, nunca `process.env` suelto.
- **Cierre:** implementa `OnModuleDestroy` para cerrar Prisma, Redis, colas, intervalos y listeners. Lo que no se cierra es la fuga de memoria habitual, junto con un `Map` usado como caché sin límite.

## Entrada con Zod

```ts
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

export const CreateItemSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    price: z.string().regex(/^\d{1,8}(\.\d{1,2})?$/, 'Precio inválido'), // dinero: texto decimal
    categoryId: z.uuid(),
  })
  .strict();

export class CreateItemDto extends createZodDto(CreateItemSchema) {}
```

- Un schema por operación, en `packages/contracts` y con `.strict()`. No derives el de editar con `.partial()` si el de crear tiene campos sensibles.
- `z.coerce.number()` en query params; `ParseUUIDPipe` en `:id`.
- Ojo con `z.coerce.boolean()`: convierte `"false"` en `true`. Usa `z.stringbool()`.

## Decoradores propios

```ts
import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext) =>
  ctx.switchToHttp().getRequest<{ user?: { userId: string; tenantId: string } }>().user,
);
```

Para no repetir varios decoradores (roles, Swagger, throttle), agrúpalos con `applyDecorators`.

## Rendimiento en la capa HTTP

- Operaciones independientes con `Promise.all`; dentro de una transacción de Prisma van en serie, porque comparten conexión.
- `timeout` en toda llamada externa: `fetch(url, { signal: AbortSignal.timeout(5_000) })`.
- Más de 300 ms o un servicio de terceros → cola BullMQ y respuesta `202` (`references/redis.md`).
- Respuesta grande (CSV, PDF): `StreamableFile` o `stream.pipeline`, leyendo por cursor en lotes. Nunca `res.write` en bucle sin respetar la contrapresión.
- La compresión la hace Nginx; si no hay proxy delante, el paquete `compression`.
- `Cache-Control: no-store` en respuestas privadas. `public, max-age=…` solo en datos iguales para todo el mundo.
- `LazyModuleLoader` solo en serverless o si el arranque medido es un problema.

## Eventos y tareas programadas

- `@nestjs/event-emitter` es en memoria: sirve para efectos que se pueden perder. Lo que no se puede perder va a una cola o al patrón outbox, guardado en la misma transacción.
- `@Cron` se ejecuta en **cada** instancia. Con más de una, usa un job programado de BullMQ o un lock.

## Monorepo

- `packages/contracts` compila a `dist/`; las apps lo consumen con `workspace:*`. La configuración de Turborepo, `tsconfig`, `compose.yaml` y pnpm se copia de `templates/app-web`, no se reescribe.
- `apps/api` guarda `prisma/`. Las variables se documentan en `.env.example`; el archivo real nunca se commitea.

## Antes de dar un endpoint por terminado

- [ ] Política de acceso declarada y tenant tomado de la sesión.
- [ ] Schema Zod `.strict()`, respuesta con `select` y listado paginado.
- [ ] Aparece en `/docs` con sus errores posibles.
- [ ] Sin query en bucle; índice para cada filtro nuevo.
- [ ] Prueba del camino bueno, del `403`/`404` de otro tenant y del body con un campo extra (`400`).
