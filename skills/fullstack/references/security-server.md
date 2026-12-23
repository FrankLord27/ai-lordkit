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

### 3. Configurar SSH seguro y UFW (comprobaciones en orden — sin scripts que cierren tu sesión)

No ejecutes `exit` ni un script todo-en-uno dentro de una sesión SSH interactiva. Sigue estas comprobaciones en orden y **detente manualmente** si alguna no coincide:

1. **Respaldo de acceso antes de tocar nada:** verifica acceso operativo a la **consola de recuperación del proveedor cloud** (out-of-band / KVM) y mantén una **segunda sesión SSH abierta** durante todo el proceso.
2. **Inspecciona el estado actual y prueba tu llave en el puerto real:**
   - Revisa el puerto real de tu conexión actual (`echo "$SSH_CONNECTION"` — cuarto campo), todos los puertos en escucha (`ss -tlnp | grep -E 'sshd|systemd'`), la configuración efectiva (`sshd -T | grep -E '^port '`), el modo de activación (`systemctl is-active ssh.socket`) y el estado actual del firewall (`ufw status verbose`).
   - Copia y prueba tu llave Ed25519 en `<PUERTO_ACTUAL>` exigiendo solo llave (`ssh -p <PUERTO_ACTUAL> -o BatchMode=yes -o IdentitiesOnly=yes -o PreferredAuthentications=publickey -i ~/.ssh/servidor_prod tu_usuario@ip_servidor`).
3. **Configurar, validar, recargar y comprobar escucha de `sshd` (elige la rama que corresponda a `systemctl is-active ssh.socket`):**
   - Crea `/etc/ssh/sshd_config.d/00-hardening.conf` con `PasswordAuthentication no`, `KbdInteractiveAuthentication no`, `PermitRootLogin no`, `AllowUsers tu_usuario`, `X11Forwarding no`, `LoginGraceTime 30` y `MaxAuthTries 3` (añade `Port 2222` en la rama sin socket).
   - **Valida primero siempre** antes de recargar o reiniciar nada: `sshd -t` (sintaxis) y `sshd -T | grep -E '^(port|passwordauthentication|kbdinteractiveauthentication|permitrootlogin|allowusers) '` (valores efectivos). Si algo no coincide, detente y corrígelo antes de continuar.
   - **Rama A — sin `ssh.socket` (`inactive`):**
     1. Recarga el servicio sin cortar sesiones abiertas: `systemctl reload ssh` (o `sshd` según distribución).
     2. Comprueba que `sshd` escucha en el puerto nuevo: `ss -tlnp | grep ':2222\b'`.
   - **Rama B — con `ssh.socket` activo (Ubuntu 22.10+/24.04):**
     1. `Port` en `sshd_config.d` no cambia el socket por sí solo: crea el override con `systemctl edit ssh.socket` definiendo `[Socket]`, `ListenStream=` (vacío para limpiar `22`) y `ListenStream=2222`.
     2. Solo después de haber pasado `sshd -t`, aplica el socket: `systemctl daemon-reload && systemctl restart ssh.socket`.
     3. Comprueba que `systemd`/`sshd` escucha en el puerto nuevo: `ss -tlnp | grep ':2222\b'`.
4. **Probar la nueva conexión y solo entonces tocar el cortafuegos (UFW):**
   - Si el proveedor tiene firewall externo / Security Group, permite `2222/tcp` conservando aún el puerto anterior. Si UFW ya estaba activo (`Status: active`), permite también `ufw allow 2222/tcp` (conservando el puerto actual) antes de probar.
   - Abre una **tercera terminal local**, entra por el puerto nuevo con `BatchMode=yes` y `IdentitiesOnly=yes` (`ssh -p 2222 -o BatchMode=yes -o IdentitiesOnly=yes -o PreferredAuthentications=publickey -i ~/.ssh/servidor_prod tu_usuario@ip_servidor`) y confirma `sudo`.
   - Solo con la nueva conexión verificada: añade en UFW las reglas necesarias (`ufw allow 2222/tcp`, `ufw allow 80/tcp`, `ufw allow 443/tcp`, `ufw default deny incoming`, `ufw default allow outgoing`), **activa** el cortafuegos si estaba inactivo con `ufw enable` y **comprueba** las reglas activas con `ufw status verbose`.
   - Por último, retira la regla temporal del puerto SSH anterior en UFW y en el firewall cloud.

Referencias oficiales: [OpenSSH `sshd_config(5)`](https://man.openbsd.org/sshd_config), [Ubuntu `systemd.socket(5)`](https://manpages.ubuntu.com/manpages/noble/en/man5/systemd.socket.5.html) y [Ubuntu OpenSSH socket-based activation](https://discourse.ubuntu.com/t/sshd-now-uses-socket-based-activation-ubuntu-22-10-and-later/30189).

### 4. Reglas adicionales de UFW (servicios internos)

Si PostgreSQL (`5432/tcp`) o Redis (`6379/tcp`) viven en un servidor separado, restringe UFW únicamente a la IP privada de la app (`ufw allow from <IP_PRIVADA_APP> to any port <PUERTO> proto tcp`) y comprueba el estado con `ufw status verbose`.

### 5. Fail2ban — bloqueo automático de IPs maliciosas

Instala `fail2ban` y declara jails en `/etc/fail2ban/jail.local` apuntando `port` al **puerto SSH efectivo** (p. ej. `2222`), `maxretry = 5`, `findtime = 600` y `bantime = 3600` para `[sshd]` y `[nginx-http-auth]`. Ver [Fail2ban Manual](https://fail2ban.readthedocs.io/en/latest/index.html).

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

Expón un endpoint `/health` con `@nestjs/terminus` (`PrismaHealthIndicator` pasando `this.prisma.client` + indicador de Redis) que devuelva estado `ok`/`degraded` sin filtrar detalles internos ni mensajes de error de infraestructura. Ver `skills/nestjs-docs/references/22-health-checks.md` y [NestJS Terminus](https://docs.nestjs.com/recipes/terminus).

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
