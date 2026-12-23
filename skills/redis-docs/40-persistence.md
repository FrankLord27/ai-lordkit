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

- **Regla de backup:** usa snapshots administrados por tu proveedor o un snapshot atómico con `redis-cli --rdb <archivo.rdb>` (con autenticación y TLS si aplican); evita empaquetar `appendonlydir/` en caliente sin coordinar `BGREWRITEAOF` porque Redis 7 usa Multi-Part AOF y una reescritura activa puede dejar una copia incoherente. Valida siempre la copia nueva antes de rotar backups anteriores.
- **Regla de restauración (desde `dump.rdb` cuando la instancia usa AOF):** conserva una copia íntegra del directorio de datos actual antes de tocar nada; **nunca** arranques con `appendonly yes` tras retirar `appendonlydir/` esperando que cargue `dump.rdb` (Redis 7 crea un AOF vacío e ignora el RDB). En su lugar: (1) levanta una instancia aislada con `appendonly no` apuntando al `dump.rdb` validado y verifica los datos, (2) habilita AOF en caliente (`CONFIG SET appendonly yes`) y espera a que `INFO persistence` reporte `aof_rewrite_in_progress:0`, (3) deja `appendonly yes` en `redis.conf`, reinicia y vuelve a comprobar las claves antes de pasar tráfico.
- **Documentación oficial:** [Redis persistence & backup](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/) y [Redis CLI `--rdb`](https://redis.io/docs/latest/develop/tools/cli/).

## Health Check

Comprueba `INFO persistence` en tu health check verificando que `rdb_last_bgsave_status` sea `ok`, `aof_last_rewrite_status` sea `ok` (si usas AOF) y que la edad de `rdb_last_save_time` esté dentro de tu SLA; referencia en [Redis `INFO` persistence](https://redis.io/docs/latest/commands/info/).
