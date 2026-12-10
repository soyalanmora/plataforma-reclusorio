#!/usr/bin/env bash
# =====================================================================
# Usuario de SOLO LECTURA para que Grafana muestre la auditoría y la
# bitácora (docs/ARCHIVO-LOGS.md › Auditoría y bitácora en Grafana).
#
# La documentación de Grafana pide que el usuario del data source tenga
# "only SELECT permissions on the relevant schemas and tables", porque
# Grafana no valida las consultas. Aquí solo puede leer:
#   icms_auth  › security_audit_logs (todo) y users (id, username, nombre;
#                nunca password_hash)
#   reclusorio › bitacora
# Además sus sesiones son de solo lectura y con tiempo máximo por consulta.
#
# Idempotente: corre en cada arranque (BD nueva o ya existente, como la del
# servidor). Espera a que los servicios hayan creado sus tablas.
# =====================================================================
set -euo pipefail

export PGHOST="${PGHOST:-postgres-primary}" PGUSER=postgres
export PGPASSWORD="${POSTGRES_PASSWORD:?falta POSTGRES_PASSWORD}"
: "${GRAFANA_DB_PASSWORD:?falta GRAFANA_DB_PASSWORD}"

existe_tabla() {
  [[ "$(psql -d "$1" -tAc "SELECT to_regclass('public.$2') IS NOT NULL" 2>/dev/null)" == t ]]
}

until pg_isready -q; do sleep 3; done
# auth-service y reclusorio-service crean sus tablas al arrancar.
for i in $(seq 1 120); do
  existe_tabla icms_auth security_audit_logs && existe_tabla icms_auth users \
    && existe_tabla reclusorio bitacora && break
  echo "[grafana-lector] esperando a que existan las tablas ($i)..."
  sleep 10
done

psql -v ON_ERROR_STOP=1 -v clave="$GRAFANA_DB_PASSWORD" -d postgres <<'SQL'
SELECT 'CREATE ROLE grafana_lector LOGIN'
  WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'grafana_lector')\gexec
ALTER ROLE grafana_lector WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'clave';
ALTER ROLE grafana_lector SET default_transaction_read_only = on;
ALTER ROLE grafana_lector SET statement_timeout = '30s';
GRANT CONNECT ON DATABASE icms_auth, reclusorio TO grafana_lector;
SQL

psql -v ON_ERROR_STOP=1 -d icms_auth <<'SQL'
GRANT USAGE ON SCHEMA public TO grafana_lector;
GRANT SELECT ON security_audit_logs TO grafana_lector;
GRANT SELECT (id, username, nombre) ON users TO grafana_lector;
SQL

psql -v ON_ERROR_STOP=1 -d reclusorio <<'SQL'
GRANT USAGE ON SCHEMA public TO grafana_lector;
GRANT SELECT ON bitacora TO grafana_lector;
SQL

echo "[grafana-lector] listo: grafana_lector solo puede leer auditoría, bitácora y nombres de usuario."
