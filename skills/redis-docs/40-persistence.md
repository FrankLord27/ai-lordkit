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

> ⚠️ Consideraciones críticas de Redis 7:
> - `LASTSAVE` tiene resolución de **1 segundo**: si ya ocurrió un `SAVE`/`BGSAVE` en el mismo segundo, el timestamp antes y después coincide y el bucle se queda esperando. Espera al siguiente segundo antes de disparar `BGSAVE` (o usa `redis-cli --rdb`) y comprueba `rdb_bgsave_in_progress`.
> - Redis 7 usa **Multi-Part AOF** en `appendonlydir/`. Empaquetarlo en caliente puede coincidir con un `BGREWRITEAOF` activo: pausa temporalmente las reescrituras automáticas (`CONFIG SET auto-aof-rewrite-percentage 0`), espera a que termine cualquier reescritura en curso (`aof_rewrite_in_progress == 0`) y restaura el valor original en un `trap EXIT`.

```bash
#!/usr/bin/env bash
set -euo pipefail

REDIS_DIR="${REDIS_DIR:-/var/lib/redis}"
BACKUP_DIR="${BACKUP_DIR:-/backups/redis}"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"

prev_aof_pct="$(redis-cli CONFIG GET auto-aof-rewrite-percentage | tail -n 1)"
cleanup() {
  if [[ -n "${prev_aof_pct:-}" ]]; then
    redis-cli CONFIG SET auto-aof-rewrite-percentage "$prev_aof_pct" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

# 1. Asegurar avance de segundo (resolución de 1s de LASTSAVE) y lanzar BGSAVE
prev_save="$(redis-cli LASTSAVE)"
sleep 1
bgsave_reply="$(redis-cli BGSAVE)"
[[ "$bgsave_reply" == *"Background saving"* || "$bgsave_reply" == *"OK"* ]] || {
  echo "ERROR: BGSAVE rechazado: $bgsave_reply" >&2
  exit 1
}

for _ in $(seq 1 120); do
  in_prog="$(redis-cli INFO persistence | awk -F: '/^rdb_bgsave_in_progress:/ {gsub(/\r/,"",$2); print $2}')"
  cur_save="$(redis-cli LASTSAVE)"
  if [[ "$in_prog" == "0" && "$cur_save" -gt "$prev_save" ]]; then
    break
  fi
  sleep 1
done

status="$(redis-cli INFO persistence | awk -F: '/^rdb_last_bgsave_status:/ {gsub(/\r/,"",$2); print $2}')"
[[ "$status" == "ok" && "${cur_save:-0}" -gt "$prev_save" ]] || {
  echo "ERROR: BGSAVE no finalizó correctamente (status=$status)" >&2
  exit 1
}

# 2. Copiar RDB a archivo temporal y publicar atómicamente
tmp_rdb="$BACKUP_DIR/.redis-${TS}.rdb.tmp"
cp --preserve=timestamps "$REDIS_DIR/dump.rdb" "$tmp_rdb"
mv "$tmp_rdb" "$BACKUP_DIR/redis-${TS}.rdb"

# 3. Pausar reescritura AOF automática, esperar a que termine la activa y empaquetar appendonlydir/
if [[ -d "$REDIS_DIR/appendonlydir" ]]; then
  redis-cli CONFIG SET auto-aof-rewrite-percentage 0 >/dev/null
  for _ in $(seq 1 120); do
    aof_prog="$(redis-cli INFO persistence | awk -F: '/^aof_rewrite_in_progress:/ {gsub(/\r/,"",$2); print $2}')"
    [[ "$aof_prog" == "0" ]] && break
    sleep 1
  done
  [[ "${aof_prog:-1}" == "0" ]] || { echo "ERROR: BGREWRITEAOF sigue activo" >&2; exit 1; }

  tmp_aof="$BACKUP_DIR/.aof-${TS}.tar.gz.tmp"
  tar -C "$REDIS_DIR" -czf "$tmp_aof" appendonlydir
  tar -tzf "$tmp_aof" >/dev/null
  mv "$tmp_aof" "$BACKUP_DIR/aof-${TS}.tar.gz"
fi

# 4. Rotar backups antiguos solo después de confirmar que el nuevo es válido
find "$BACKUP_DIR" -type f \( -name "redis-*.rdb" -o -name "aof-*.tar.gz" \) -mtime +7 -delete
```

### Restauración (validar el archivo antes de reemplazar el directorio vivo)

```bash
set -euo pipefail

AOF_ARCHIVE="/backups/redis/aof-20250325T020000Z.tar.gz"
RDB_FILE="/backups/redis/redis-20250325T020000Z.rdb"

# Validar primero integridad en staging antes de detener Redis o borrar appendonlydir
test -s "$RDB_FILE"
if [[ -f "$AOF_ARCHIVE" ]]; then
  tar -tzf "$AOF_ARCHIVE" >/dev/null
  STAGING="$(mktemp -d)"
  tar -C "$STAGING" -xzf "$AOF_ARCHIVE"
  test -d "$STAGING/appendonlydir"
fi

sudo systemctl stop redis
cp "$RDB_FILE" /var/lib/redis/dump.rdb
if [[ -n "${STAGING:-}" ]]; then
  rm -rf /var/lib/redis/appendonlydir
  mv "$STAGING/appendonlydir" /var/lib/redis/appendonlydir
  rmdir "$STAGING"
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
