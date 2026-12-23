# Redis — Persistencia

Cómo Redis guarda datos en disco para sobrevivir reinicios.

## Opciones

| Método               | Descripción          | Pérdida de datos   |
| -------------------- | -------------------- | ------------------ |
| **RDB**              | Snapshots periódicos | Hasta minutos      |
| **AOF**              | Log de operaciones   | Máximo ~1 segundo  |
| **RDB + AOF**        | Ambos (recomendado)  | Mínima             |
| **Sin persistencia** | Solo memoria         | Total al reiniciar |

## RDB (Snapshots)

```conf
# redis.conf
save 900 1      # Guardar si 1 cambio en 15 min
save 300 10     # Guardar si 10 cambios en 5 min
save 60 10000   # Guardar si 10000 cambios en 1 min

dbfilename dump.rdb
dir /var/lib/redis
rdbcompression yes
```

```bash
BGSAVE              # Crear snapshot (background)
LASTSAVE            # Ver último guardado
```

**Pros:** Archivos compactos, restauración rápida  
**Contras:** Puede perder datos entre snapshots

## AOF (Append Only File)

```conf
# redis.conf
appendonly yes
appendfilename "appendonly.aof"

# Cuándo sincronizar
appendfsync everysec    # Cada segundo (recomendado)
# appendfsync always    # Cada operación (más seguro, más lento)
# appendfsync no        # Dejar al OS

# Reescritura automática
auto-aof-rewrite-percentage 100
auto-aof-rewrite-min-size 64mb
```

```bash
BGREWRITEAOF        # Reescribir AOF (optimizar)
```

**Pros:** Pérdida mínima, log legible  
**Contras:** Archivos más grandes, restauración más lenta

## Configuración Recomendada

### Producción (balanceado)

```conf
appendonly yes
appendfsync everysec

save 900 1
save 300 10
save 60 10000
```

### Máxima durabilidad

```conf
appendonly yes
appendfsync always
```

### Cache puro (sin persistencia)

```conf
appendonly no
save ""
```

## Docker

```yaml
services:
  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes --appendfsync everysec
    volumes:
      - redis-data:/data
volumes:
  redis-data:
```

## Backup y Restauración

### Backup (seguro y determinista para Redis 7)

> ⚠️ Nunca uses `sleep 5` tras `BGSAVE` (copia un RDB incompleto si el dataset crece) ni copies un único `appendonly.aof` (Redis 7 usa **Multi-Part AOF** en el directorio `appendonlydir/`).

```bash
#!/usr/bin/env bash
set -euo pipefail

REDIS_DIR="${REDIS_DIR:-/var/lib/redis}"
BACKUP_DIR="${BACKUP_DIR:-/backups/redis}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"

# 1. Leer LASTSAVE antes de lanzar BGSAVE y esperar hasta que cambie realmente
prev_save="$(redis-cli LASTSAVE)"
redis-cli BGSAVE >/dev/null

for _ in $(seq 1 120); do
  cur_save="$(redis-cli LASTSAVE)"
  if [[ "$cur_save" != "$prev_save" ]]; then
    break
  fi
  sleep 1
done

if [[ "${cur_save:-$prev_save}" == "$prev_save" ]]; then
  echo "ERROR: BGSAVE no terminó dentro del timeout" >&2
  exit 1
fi

# 2. Verificar que el último BGSAVE terminó en ok
status="$(redis-cli INFO persistence | awk -F: '/^rdb_last_bgsave_status:/ {gsub(/\r/,"",$2); print $2}')"
[[ "$status" == "ok" ]] || { echo "ERROR: rdb_last_bgsave_status=$status" >&2; exit 1; }

# 3. Copiar RDB atómicamente y empaquetar Multi-Part AOF de Redis 7 (appendonlydir/)
cp --preserve=timestamps "$REDIS_DIR/dump.rdb" "$BACKUP_DIR/redis-${TS}.rdb"
if [[ -d "$REDIS_DIR/appendonlydir" ]]; then
  tar -C "$REDIS_DIR" -czf "$BACKUP_DIR/aof-${TS}.tar.gz" appendonlydir
fi

find "$BACKUP_DIR" -type f \( -name "redis-*.rdb" -o -name "aof-*.tar.gz" \) -mtime +7 -delete
```

### Restauración

```bash
sudo systemctl stop redis
cp /backups/redis/redis-20250325T020000Z.rdb /var/lib/redis/dump.rdb
if [[ -f /backups/redis/aof-20250325T020000Z.tar.gz ]]; then
  rm -rf /var/lib/redis/appendonlydir
  tar -C /var/lib/redis -xzf /backups/redis/aof-20250325T020000Z.tar.gz
fi
chown -R redis:redis /var/lib/redis
sudo systemctl start redis
```

## Health Check

```typescript
@Injectable()
export class RedisPersistenceHealth extends HealthIndicator {
  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    const info = await this.redis.info("persistence");
    const rdbStatus = info.match(/rdb_last_bgsave_status:(\w+)/)?.[1];
    const aofStatus = info.match(/aof_last_rewrite_status:(\w+)/)?.[1];
    const lastSave = parseInt(
      info.match(/rdb_last_save_time:(\d+)/)?.[1] ?? "0",
    );
    const age = Date.now() / 1000 - lastSave;

    const healthy = rdbStatus === "ok" && aofStatus === "ok" && age < 3600;
    return this.getStatus(key, healthy, {
      rdbStatus,
      aofStatus,
      lastSaveAgo: `${Math.floor(age)}s`,
    });
  }
}
```
