# Errores de punta a punta

Un error se captura una vez, en su sitio, y llega a la pantalla con un mensaje que sirve.

`servicio lanza → filtro global normaliza → cliente HTTP lo tipa → TanStack Query decide → la interfaz lo muestra`

## API

```json
{ "statusCode": 409, "error": "CONFLICT", "message": "El auto ya está reservado en esas fechas", "code": "BOOKING_DATE_OVERLAP" }
```

- El servicio lanza la excepción HTTP con `code` estable: `throw new ConflictException({ message, code: 'BOOKING_DATE_OVERLAP' })`. La interfaz decide por `code`, nunca por el texto.
- **Un 500 no cuenta nada:** responde siempre «Error interno del servidor», sin traza, SQL, mensaje de Prisma ni ruta de archivo. El detalle va al log. El filtro está en `nestjs-security-hardening` §3.
- Solo los 5xx van a Sentry y al log de error. Se registra la **plantilla de ruta** (`req.route?.path`), nunca la URL con parámetros, el body ni las cabeceras.
- `ZodValidationPipe` devuelve 400 con `errors: [{ path, message }]`; no cambies esa forma, el formulario la usa.
- No envuelvas cada método en `try/catch` para relanzar lo mismo. Captura solo si traduces (`P2002` → 409), compensas o añades contexto. Un `catch` vacío está prohibido.

## Cliente HTTP

```ts
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number, // 0 = no hubo respuesta
    readonly code?: string,
    readonly errors?: { path: (string | number)[]; message: string }[],
  ) {
    super(message);
    this.name = 'ApiError';
  }
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}${path}`, {
      ...init,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...init.headers },
      signal: init.signal ?? AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ApiError('No se pudo conectar. Revisa tu conexión.', 0);
  }
  if (res.status === 204) return undefined as T; // sin body: el llamador usa api<void>
  const body = await res.json().catch(() => null); // un proxy puede responder HTML
  if (!res.ok) {
    throw new ApiError(body?.message ?? 'Error inesperado del servidor', res.status, body?.code, body?.errors);
  }
  return body.data as T; // contrato { data } de la API
}
```

## Quién muestra qué

| Error | Dónde se trata | Qué ve la persona |
|---|---|---|
| 401 | Global | Se renueva la sesión una vez; si falla, a `/login` conservando la página de vuelta |
| 403 | Global | «No tienes permiso». **No** se envía al login: ya entró |
| 400 | Formulario | `form.setError()` en cada campo, con el foco en el primero |
| 404 | Página | `notFound()` o estado vacío |
| 409 y reglas de negocio | La mutación, por `code` | Qué pasó y qué puede hacer |
| 5xx | Global | «No pudimos guardar. Intenta de nuevo», sin perder lo escrito |
| Sin conexión | Global | Aviso y botón de reintentar |
| Fallo al pintar | `error.tsx` del segmento; `global-error.tsx` en la raíz | Pantalla con «Reintentar» |

## TanStack Query

- Lo global va en `QueryCache({ onError })` y `MutationCache({ onError })`; lo del dominio, en la mutación. No avises dos veces.
- `retry: (n, e) => e instanceof ApiError && e.retryable && n < 2` en lecturas. Las mutaciones no se reintentan solas, salvo que lleven `Idempotency-Key`.
- El `QueryClient` se crea **por petición** en el servidor y una vez en el navegador, nunca como constante de módulo: mezclaría datos de personas distintas.
- Si hay datos anteriores y falla la recarga, se siguen mostrando con un aviso; no los cambies por una pantalla de error.

## Next.js

- `error.tsx` es Client Component y recibe `error` y `reset`. Muestra `error.digest` para localizar el fallo en los logs, nunca `error.message`.
- `error.tsx` no captura lo que falla en el `layout.tsx` de su mismo segmento: lo captura el del segmento de arriba.
- Una Server Action **devuelve** los errores esperados (`{ ok: false, code }`) y lanza solo los inesperados. `redirect()` y `notFound()` funcionan lanzando: no los metas en un `try/catch`.
- En un fetch de servidor comprueba `res.ok`; `fetch` no falla con un 500.
