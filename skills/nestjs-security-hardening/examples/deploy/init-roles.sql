-- Inicializa los roles sin superusuario para despliegue y runtime.
-- - migrator: dueño del esquema public, aplica `prisma migrate deploy` y `rls.sql` (NOSUPERUSER NOBYPASSRLS).
-- - appuser: cuenta de la API en runtime (NOSUPERUSER NOBYPASSRLS; solo permisos por tabla concedidos por rls.sql).
-- En producción sustituye 'testpass' por contraseñas únicas del gestor de secretos.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'migrator') THEN
    CREATE ROLE migrator LOGIN PASSWORD 'testpass' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'appuser') THEN
    CREATE ROLE appuser LOGIN PASSWORD 'testpass' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

ALTER SCHEMA public OWNER TO migrator;
GRANT USAGE, CREATE ON SCHEMA public TO migrator;
GRANT USAGE ON SCHEMA public TO appuser;
