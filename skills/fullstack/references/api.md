# API REST, búsquedas con QUERY y Swagger

## URLs y verbos

- `/api/v1/` desde el primer endpoint. Sustantivos en plural, kebab-case y minúsculas: `/api/v1/rental-cars/123`. Como mucho dos niveles: `/users/123/bookings`.
- Una acción que no es CRUD es un sub-recurso: `POST /bookings/123/cancellation`, no `/bookings/123/cancel` ni `/cancelBooking`.
- Filtros simples en la URL: `?status=ACTIVE&sort=-createdAt&limit=20`. `sort` y los filtros salen de una lista cerrada.

| Verbo | Para | Respuesta |
|---|---|---|
| `GET` | Leer | 200 |
| `QUERY` | Buscar con filtros complejos en el body | 200 |
| `POST` | Crear | 201 y cabecera `Location` |
| `PATCH` | Cambiar algunos campos | 200 |
| `PUT` | Reemplazar entero (raro) | 200 |
| `DELETE` | Borrar | 204 sin body |

| Código | Cuándo |
|---|---|
| 400 | No cumple el schema |
| 401 · 403 | Sin identidad · con identidad pero sin permiso |
| 404 | No existe **o es de otro tenant o dueño**: no se revela cuál |
| 409 | Choca con el estado actual (duplicado, fechas ocupadas) |
| 422 | Formato correcto pero incumple una regla |
| 429 · 503 | Límite superado · una dependencia caída |

Un `POST` que mueve dinero exige `Idempotency-Key` (`erp-saas-core`).

## Forma de las respuestas

```json
{ "data": { "id": "550e8400-…", "price": "80.00", "createdAt": "2026-03-20T14:30:00.000Z" } }
{ "data": { "items": [], "nextCursor": null } }
{ "statusCode": 404, "error": "NOT_FOUND", "message": "Reserva no encontrada", "code": "BOOKING_NOT_FOUND" }
```

- Éxito dentro de `{ data }`, con un interceptor global. Errores: `references/errores.md`.
- JSON en camelCase; ids UUID como texto; **dinero como texto decimal** o centavos enteros; fechas ISO 8601 en UTC; lista vacía `[]`, nunca `null`.
- Paginación siempre, con `limit` máximo 100. Con total: `{ items, pagination: { total, page, limit, totalPages } }`. En tablas grandes, cursor.

## Búsquedas complejas: HTTP QUERY (RFC 10008)

`QUERY` es un **método**, seguro e idempotente, que lee con filtros en el body. Reemplaza a `POST /recurso/search`.

1. ¿Modifica datos, aunque sea un contador? → nunca `QUERY`.
2. ¿Filtros simples que caben en la URL (menos de ~2.000 caracteres) y conviene poder compartirla? → `GET`.
3. ¿Filtros anidados, rangos, agregaciones? → `QUERY /products`. Nunca `/search`, `/filter` ni `QUERY /products/query`.
4. Un proxy o cliente ajeno todavía no lo admite → `POST /products/search` solo como puente en una API **existente**, marcado `deprecated` y con fecha de retiro.

```http
QUERY /api/v1/products
Content-Type: application/json

{ "filter": { "category": { "in": ["ropa"] }, "price": { "gte": "500.00" } },
  "sort": [{ "field": "price", "direction": "asc" }], "limit": 24 }
```

**Reglas:**

- **`tenantId`, rol y estado nunca van en el body:** salen de la sesión, o del JWT verificado en móvil y servicios.
- Un solo formato para toda la API (`filter`, `sort`, `limit`, `cursor`), validado con Zod `.strict()`. Campos y operadores (`eq`, `in`, `gte`, `lte`, `contains`) son una **lista cerrada por recurso**; nunca pases el filtro del cliente directo a Prisma.
- Sin `Content-Type` → 400; no admitido → 415 con `Accept-Query: application/json`; bien formado pero imposible → 422.
- Entre orígenes se necesita autorización por preflight (el navegador puede reutilizar una autorización vigente): `QUERY` tiene que estar en los `methods` de CORS. El `OriginGuard` también lo comprueba.
- Si se cachea, la clave incluye el body y el tenant.

El middleware adapta el método a una ruta interna. Para la implementación y las pruebas de CORS consulta `http-query-docs/references/rfc10008-guia-completa.md` §17.

El controller atiende `@Post('_query')` con `@HttpCode(200)`, `@Roles(...)` y un DTO Zod; el servicio busca dentro de `withTenant()` con `select` público y `take`. En el cliente: `fetch(url, { method: 'QUERY', headers, body, signal: AbortSignal.timeout(5000) })`. Comprueba que Nginx, el gateway y el CDN dejan pasar el método.

## Swagger

- `/docs` **solo en dev y staging**. Protege el acceso con sesión de administrador o VPN.
- `addCookieAuth('session')` en web; `addBearerAuth()` solo si hay JWT para móvil o servicios.
- `@ApiTags` por módulo, `@ApiOperation` con un resumen y los errores posibles con `@ApiResponse`. El body sale solo de los DTO de `nestjs-zod`. Rutas privadas con `@ApiCookieAuth('session')`; las públicas, sin él.
- Un endpoint que no aparece en `/docs` no está terminado. La ruta `_query` se documenta indicando que se llama con `QUERY`.
- Los ejemplos no llevan datos ni credenciales reales.

## Versiones y cambios

`app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })` con el prefijo global `api`.

- **No rompe:** campo nuevo en la respuesta, parámetro opcional, endpoint nuevo, un obligatorio que pasa a opcional.
- **Rompe, y pide `/v2`:** quitar o renombrar un campo, cambiar su tipo o su significado, volver obligatorio un opcional, cambiar URL o verbo. Un valor nuevo en un enum puede romper a quien no lo espere: avísalo.
- **Retiro:** `deprecated: true` en Swagger, cabeceras `Deprecation` y `Sunset`, registro de quién lo sigue usando, y plazo de 3 meses en API interna o de 6 a 12 en pública. Anótalo en el CHANGELOG.
