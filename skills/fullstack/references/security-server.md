# Servidor e Infraestructura — Hardening y Configuración Segura

---

## Hardening inicial de un servidor Linux (Ubuntu/Debian)

### 1. Actualizar el sistema inmediatamente

```bash
apt update && apt upgrade -y

# Actualizaciones de seguridad automáticas
apt install -y unattended-upgrades
dpkg-reconfigure --priority=low unattended-upgrades

# /etc/apt/apt.conf.d/50unattended-upgrades
# Verificar que está activo:
cat /etc/apt/apt.conf.d/20auto-upgrades
# Debe mostrar:
# APT::Periodic::Update-Package-Lists "1";
# APT::Periodic::Unattended-Upgrade "1";
```

### 2. Crear usuario no-root para la aplicación

```bash
# Nunca correr la aplicación como root
adduser --system --group --no-create-home appuser

# La aplicación corre como appuser, no como root
# En el servicio systemd:
# User=appuser
# Group=appuser
```

### 3. Configurar SSH seguro (en orden para NO quedar fuera del servidor)

> ⚠️ **Orden obligatorio (detenerse si cualquier comprobación no coincide):**
> 1. Detecta el **puerto SSH efectivo actual** (`sshd -T`) — nunca asumas `22` — y verifica acceso en tu máquina local **exclusivamente con tu llave** (`BatchMode=yes`, `IdentitiesOnly=yes`, `PreferredAuthentications=publickey`).
> 2. Configura UFW permitiendo **el puerto SSH real actual** más el nuevo (`2222/tcp`) y abre `2222/tcp` también en el firewall/security group de tu proveedor cloud **antes** de activar UFW.
> 3. Si el servidor usa activación por socket de systemd (`ssh.socket`, por defecto en Ubuntu 24.04), `Port` en `sshd_config.d` no basta: debes configurar el override de `ssh.socket` o pasar a `ssh.service` ([Ubuntu OpenSSH socket activation](https://ubuntu.com/server/docs/openssh-server)).
> 4. Valida sintaxis con `sshd -t`, comprueba valores efectivos con `sshd -T` y puerto real en escucha con `ss -tlnp`, y prueba entrar desde una **segunda terminal** por `2222` con `BatchMode=yes`. Si algo no coincide, detente y corrige antes de cerrar tu sesión o borrar el puerto anterior. Referencia: [OpenSSH `sshd_config(5)`](https://man.openbsd.org/sshd_config).

```bash
# Paso 1 (en tu máquina local): generar par de llaves y copiar la pública
ssh-keygen -t ed25519 -C "tu@example.com" -f ~/.ssh/servidor_prod
ssh-copy-id -i ~/.ssh/servidor_prod.pub tu_usuario@ip_servidor

# Paso 2 (en tu máquina local): verificar acceso SOLO con esa llave (sin contraseña ni otras llaves)
ssh -o BatchMode=yes -o IdentitiesOnly=yes -o PreferredAuthentications=publickey \
  -i ~/.ssh/servidor_prod tu_usuario@ip_servidor
```

```bash
# Paso 3 (en el servidor): detectar el puerto SSH actual REAL antes de activar UFW
set -euo pipefail
CURRENT_SSH_PORT="$(sshd -T | awk '$1 == "port" { print $2; exit }')"
NEW_SSH_PORT="2222"

# Detenerse si no se detecta un puerto numérico válido
[[ "$CURRENT_SSH_PORT" =~ ^[0-9]+$ ]] || { echo "No se pudo detectar el puerto SSH actual; abortando." >&2; exit 1; }
echo "Puerto SSH actual detectado: $CURRENT_SSH_PORT"

# (Recuerda abrir también $NEW_SSH_PORT/tcp en el firewall externo / Security Group del proveedor cloud)
apt install -y ufw
ufw default deny incoming
ufw default allow outgoing
ufw allow "${CURRENT_SSH_PORT}/tcp"   # Mantener abierto el puerto real actual hasta validar el nuevo
ufw allow "${NEW_SSH_PORT}/tcp"       # Nuevo puerto SSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
ufw status verbose
```

```bash
# Paso 4: escribir drop-in /etc/ssh/sshd_config.d/00-hardening.conf (00- gana precedencia sobre 50-cloud-init.conf)
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers tu_usuario
Port 2222
X11Forwarding no
LoginGraceTime 30
MaxAuthTries 3
```

```bash
# Paso 5: validar sintaxis, comprobar configuración efectiva y puerto en escucha (detenerse si algo no coincide)
set -euo pipefail
sshd -t

# En Ubuntu 24.04 con ssh.socket activo, adaptar el socket antes de recargar (ver docs de Ubuntu OpenSSH)
if systemctl is-active --quiet ssh.socket 2>/dev/null; then
  echo "ssh.socket está activo: configura el puerto en systemd (systemctl edit ssh.socket) antes de continuar." >&2
  exit 1
fi

EFFECTIVE_PORT="$(sshd -T | awk '$1 == "port" { print $2; exit }')"
EFFECTIVE_PASS="$(sshd -T | awk '$1 == "passwordauthentication" { print $2; exit }')"
EFFECTIVE_ROOT="$(sshd -T | awk '$1 == "permitrootlogin" { print $2; exit }')"
[[ "$EFFECTIVE_PORT" == "2222" && "$EFFECTIVE_PASS" == "no" && "$EFFECTIVE_ROOT" == "no" ]] || {
  echo "Configuración efectiva inesperada (port=$EFFECTIVE_PORT pass=$EFFECTIVE_PASS root=$EFFECTIVE_ROOT); abortando." >&2
  exit 1
}

systemctl reload ssh
ss -tlnp | grep -E ':2222\b' || { echo "sshd no está escuchando en :2222; abortando." >&2; exit 1; }

# Paso 6 (en una SEGUNDA terminal local): probar acceso estricto con llave por el puerto 2222
ssh -p 2222 -o BatchMode=yes -o IdentitiesOnly=yes -o PreferredAuthentications=publickey \
  -i ~/.ssh/servidor_prod tu_usuario@ip_servidor

# Paso 7 (solo tras confirmar el paso 6): cerrar el puerto SSH anterior en UFW y en el firewall cloud
if [[ "$CURRENT_SSH_PORT" != "2222" ]]; then
  ufw delete allow "${CURRENT_SSH_PORT}/tcp"
fi
```

### 4. Reglas adicionales de UFW (servicios internos)

```bash
# Si la DB o Redis están en servidor separado: abrir solo para la IP privada de la app
# ufw allow from 10.0.1.100 to any port 5432 proto tcp  # PostgreSQL
# ufw allow from 10.0.1.100 to any port 6379 proto tcp  # Redis
ufw status verbose
```

### 5. Fail2ban — bloqueo automático de IPs maliciosas

```bash
apt install -y fail2ban

# /etc/fail2ban/jail.local
[DEFAULT]
bantime  = 3600     # Bloquear por 1 hora
findtime = 600      # Ventana de 10 minutos
maxretry = 5        # Máximo 5 intentos fallidos

[sshd]
enabled = true
port    = 2222      # Puerto SSH personalizado
logpath = %(sshd_log)s

[nginx-http-auth]
enabled = true

# Si tienes tu propia app NestJS, crear jail personalizado
[nestjs-auth]
enabled  = true
filter   = nestjs-auth
logpath  = /var/log/nestjs/app.log
maxretry = 5
bantime  = 900      # 15 minutos por intentos de auth fallidos
```

---

## HTTPS con Nginx y Let's Encrypt

### Instalación

```bash
apt install -y nginx certbot python3-certbot-nginx

# Obtener certificado SSL gratuito
certbot --nginx -d tudominio.com -d www.tudominio.com

# Renovación automática — certbot instala cron automáticamente
# Verificar:
certbot renew --dry-run
```

### Configuración Nginx — hardening completo

```nginx
# /etc/nginx/sites-available/myapp

# Redirigir HTTP a HTTPS
server {
    listen 80;
    listen [::]:80;
    server_name tudominio.com www.tudominio.com;

    # Solo para renovación de Let's Encrypt
    location /.well-known/acme-challenge/ {
        root /var/www/certbot;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name tudominio.com www.tudominio.com;

    # Certificados SSL (gestionados por certbot)
    ssl_certificate /etc/letsencrypt/live/tudominio.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/tudominio.com/privkey.pem;

    # TLS moderno — desactivar versiones obsoletas
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384;
    ssl_prefer_server_ciphers off;

    # HSTS — fuerza HTTPS por 1 año
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always;

    # OCSP Stapling — mejora performance de validación del certificado
    ssl_stapling on;
    ssl_stapling_verify on;
    ssl_trusted_certificate /etc/letsencrypt/live/tudominio.com/chain.pem;

    # Tamaño máximo de body — previene DoS por uploads masivos
    client_max_body_size 10M;

    # Ocultar versión de Nginx
    server_tokens off;

    # Proxy al frontend (Next.js)
    location / {
        proxy_pass http://localhost:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        proxy_read_timeout 60s;
    }

    # Proxy al backend (NestJS)
    location /api/ {
        proxy_pass http://localhost:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;

        # Rate limiting a nivel de Nginx — primera línea antes de llegar a NestJS
        limit_req zone=api burst=20 nodelay;
    }

    # Bloquear acceso a archivos sensibles
    location ~ /\. { deny all; }
    location ~ ~$  { deny all; }
}

# Zona de rate limiting — definir en nginx.conf
# http {
#   limit_req_zone $binary_remote_addr zone=api:10m rate=30r/m;
# }
```

```bash
# Verificar configuración y activar
nginx -t
ln -s /etc/nginx/sites-available/myapp /etc/nginx/sites-enabled/
systemctl reload nginx

# Verificar que el certificado es válido
curl -I https://tudominio.com
# Debe mostrar: HTTP/2 200 y los headers de seguridad
```

---

## Correr la aplicación como servicio systemd

```ini
# /etc/systemd/system/nestjs-api.service

[Unit]
Description=NestJS API
After=network.target postgresql.service redis.service
Requires=postgresql.service redis.service

[Service]
Type=simple
User=appuser                    # ← Usuario sin privilegios
Group=appuser
WorkingDirectory=/apps/api

# Cargar variables de entorno desde archivo seguro
EnvironmentFile=/apps/api/.env

# Nunca como root
NoNewPrivileges=true

# Restringir acceso al sistema de archivos
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/apps/api/logs   # Solo puede escribir en logs

# Limitar llamadas al sistema (hardening avanzado)
PrivateTmp=true
PrivateDevices=true

ExecStart=/usr/bin/node dist/main.js
Restart=always
RestartSec=10
StandardOutput=journal
StandardError=journal
SyslogIdentifier=nestjs-api

[Install]
WantedBy=multi-user.target
```

```bash
# Activar y arrancar el servicio
systemctl daemon-reload
systemctl enable nestjs-api
systemctl start nestjs-api
systemctl status nestjs-api

# Ver logs en tiempo real
journalctl -u nestjs-api -f
```

---

## Monitoreo y alertas

### Logs estructurados en NestJS con Pino

```typescript
// pnpm add nestjs-pino pino-http
// main.ts
import { Logger } from "nestjs-pino";

app.useLogger(app.get(Logger));
```

```typescript
// app.module.ts
import { LoggerModule } from "nestjs-pino";

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.NODE_ENV === "production" ? "info" : "debug",
        // En producción: JSON estructurado para parsear con herramientas
        transport:
          process.env.NODE_ENV !== "production"
            ? { target: "pino-pretty" } // Legible en desarrollo
            : undefined,
        // Correlation ID por request
        genReqId: (req) => req.headers["x-request-id"] ?? randomUUID(),
        // No loguear datos sensibles
        redact: ["req.headers.authorization", "req.body.password"],
        // Loguear todas las requests con su duración
        autoLogging: true,
      },
    }),
  ],
})
export class AppModule {}
```

### Qué monitorear

```bash
# CPU, memoria, disco
apt install -y htop

# Conexiones de red activas
ss -tulpn

# Procesos escuchando en puertos
netstat -tlnp

# Intentos de login fallidos SSH
journalctl -u ssh | grep "Failed"

# IPs bloqueadas por fail2ban
fail2ban-client status sshd

# Logs de Nginx
tail -f /var/log/nginx/access.log
tail -f /var/log/nginx/error.log

# Estado de la aplicación
systemctl status nestjs-api
journalctl -u nestjs-api --since "1 hour ago"
```

### Health check endpoint

```typescript
// modules/health/health.controller.ts
import { Controller, Get } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";

@Controller("health")
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get()
  async check() {
    const checks = await Promise.allSettled([
      this.prisma.$queryRaw`SELECT 1`,
      this.redis.get("health:ping"),
    ]);

    const [db, cache] = checks;

    return {
      status: checks.every((c) => c.status === "fulfilled") ? "ok" : "degraded",
      database: db.status === "fulfilled" ? "ok" : "error",
      cache: cache.status === "fulfilled" ? "ok" : "error",
      timestamp: new Date().toISOString(),
    };
  }
}
```

---

## Audit de seguridad — comandos de diagnóstico rápido

```bash
# Ver todos los puertos abiertos al exterior
ss -tulpn | grep LISTEN

# Verificar que PostgreSQL no está expuesto a internet
ss -tulpn | grep 5432
# Debe mostrar 127.0.0.1:5432, nunca 0.0.0.0:5432

# Verificar que Redis no está expuesto
ss -tulpn | grep 6379
# Debe mostrar 127.0.0.1:6379

# Verificar headers de seguridad de tu dominio
curl -I https://tudominio.com

# Test de configuración TLS
openssl s_client -connect tudominio.com:443 -tls1_1
# Debe fallar si desactivaste TLS 1.1

# Verificar certificado
openssl s_client -connect tudominio.com:443 | openssl x509 -noout -dates

# Escanear vulnerabilidades conocidas en dependencias
pnpm audit --audit-level=high

# Verificar permisos de archivos sensibles
ls -la /apps/api/.env
# Debe ser: -rw------- (solo el owner puede leer/escribir)
chmod 600 /apps/api/.env

# Buscar archivos con permisos excesivos
find /apps -name "*.env" -perm /o+r
# No debe retornar nada — los .env no deben ser legibles por otros

# Ver usuarios del sistema con shell
grep -v nologin /etc/passwd | grep -v false
```

### Herramientas de audit externas

```
SSL Labs — calificación de configuración TLS
https://www.ssllabs.com/ssltest/

Security Headers — verificar headers HTTP
https://securityheaders.com

Observatory Mozilla — audit completo de seguridad web
https://observatory.mozilla.org

Shodan — verificar qué puertos tiene expuestos tu IP
https://www.shodan.io
```
