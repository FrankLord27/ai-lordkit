# Observabilidad: logs, errores, métricas y alertas

Empieza por logs estructurados, health check, Sentry y una alerta de caída. Métricas y trazas, cuando haya un problema que lo pida.

## Logs

JSON por la salida estándar con `nestjs-pino`; en desarrollo, `pino-pretty`. Nunca `console.log`.

```ts
import { LoggerModule } from 'nestjs-pino';
import type { Request } from 'express';

export const Logging = LoggerModule.forRoot({
  pinoHttp: {
    level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
        '*.password',
        '*.token',
        '*.refreshToken',
        '*.creditCard',
      ],
      censor: '[REDACTED]',
    },
    serializers: {
      // Solo método y ruta sin query: ahí viajan tokens, correos y búsquedas
      req: (req: Request) => ({ method: req.method, path: req.url.split('?')[0] }),
    },
  },
});
```

- Cada línea lleva `event`, `tenantId`, `userId` y un id de petición que se propaga a colas y servicios (`x-request-id`; si viene de fuera, valida su formato).
- **Registra:** acciones de negocio, entradas fallidas, cambios de permisos, exportaciones, errores 5xx, peticiones lentas y trabajos agotados.
- **Nunca, ni ocultándolo después:** contraseñas, tokens, cookies, códigos MFA, claves de API, tarjetas o cuentas bancarias, datos de salud, documentos de identidad ni el body completo. `redact` es la red de seguridad, no el permiso para registrar.
- Correo e IP son datos personales: solo si hacen falta para seguridad, y con plazo de borrado.
- El texto del usuario va como campo del JSON, nunca concatenado al mensaje.
- Rotación en Docker: `max-size: 100m`, `max-file: 3`.

La auditoría de negocio no es un log: va en la tabla `AuditLog` (`references/prisma.md`).

## Sentry

- `instrument.ts` es el **primer** import de `main.ts`. En Next.js, `instrumentation.ts` e `instrumentation-client.ts`.
- `sendDefaultPii: false`, `release` con el SHA y `tracesSampleRate` bajo (0,1).
- `beforeSend` borra `authorization`, `cookie`, el body y los parámetros de la URL. `setUser({ id })` sin correo ni nombre; tenant como etiqueta.
- Solo 5xx y errores no controlados. Un 4xx es ruido.
- El DSN del navegador es público; `SENTRY_AUTH_TOKEN` es un secreto y solo existe en CI.

## Health checks

| Ruta | Comprueba | La usa |
|---|---|---|
| `/health/live` | Que el proceso responde, sin tocar dependencias | Docker, para reiniciar |
| `/health/ready` | PostgreSQL y Redis, con un `timeout` corto | Proxy y despliegue, para enviar tráfico |

Son públicos: responden `ok` o 503 y nada más. Ni versiones, ni nombres de servicios, ni mensajes de error. Si `live` consulta la base de datos, una caída de PostgreSQL reinicia la API en bucle.

## Métricas

- Las que bastan: peticiones por segundo, porcentaje de 5xx, latencia p95, conexiones en uso, `evicted_keys`, trabajos en espera y fallidos, disco y memoria.
- `/metrics` solo en la red interna: no se publica en el proxy.
- Etiquetas de pocos valores (ruta, método, estado). Nunca `userId`, y `tenantId` solo si son pocos: cada valor crea una serie nueva.
- Prometheus, Grafana, Loki y paneles similares: en `127.0.0.1` o por VPN, con contraseña del gestor de secretos e imagen con versión fijada. Nunca `admin/admin` ni `latest`.

## Alertas

| Señal | Avisa si |
|---|---|
| `/health/ready` desde **fuera** del servidor | 2 fallos seguidos |
| Errores 5xx | más del 1 % durante 5 min |
| Latencia p95 | más de 1 s durante 10 min |
| Disco | más del 85 % |
| Último respaldo correcto | más de 26 h |
| Trabajos fallidos de dinero o DGII | cualquiera |
| Entradas fallidas | pico por IP o por cuenta |

Cada alerta dice qué hacer. Si se ignora tres veces, se corrige o se borra.

## Después de cada despliegue (10 min)

1. `/health/ready` da 200 y la versión nueva está corriendo.
2. Recorre el flujo principal con una cuenta de prueba.
3. Compara 5xx, latencia y errores nuevos de Sentry con la hora anterior.
4. Si empeora: vuelve a la imagen anterior primero e investiga después (`references/cicd-deployment.md`). Nada de arreglos en caliente dentro del servidor.

Para consultar datos de producción, cuenta de **solo lectura** (`pg_monitor` para estadísticas), nunca la de la app ni la de administración.
