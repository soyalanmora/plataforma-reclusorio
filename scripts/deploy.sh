#!/usr/bin/env bash
# =====================================================================
# Despliegue a producción con Docker Compose — un solo comando:
#   ./scripts/deploy.sh               # construye aquí las imágenes y levanta
#   ./scripts/deploy.sh --sin-build   # usa las imágenes ya cargadas
# Hace: valida .env y secretos → construye imágenes → docker compose up -d.
# Idempotente: correrlo de nuevo actualiza (solo se recrean los contenedores
# cuya imagen o configuración cambió).
#
# --sin-build: para servidores donde Docker no tiene salida a internet
# (sicop.io, tras VPN) y no puede instalar dependencias al construir. Las
# imágenes se construyen en otra máquina y se cargan con
# ./scripts/enviar-imagenes.sh usuario@servidor.
# =====================================================================
set -euo pipefail
cd "$(dirname "$0")/.."

COMPOSE=(docker compose -f docker-compose.prod.yml)
CONSTRUIR=si
case "${1:-}" in
  '') ;;
  --sin-build) CONSTRUIR=no ;;
  *) echo "Uso: $0 [--sin-build]"; exit 1 ;;
esac

# ---- 1. Configuración ------------------------------------------------
if [[ ! -f .env ]]; then
  cp .env.docker.example .env
  echo "⚠️  No había .env: lo creé desde .env.docker.example."
  echo "    EDITA los secretos (JWT_SECRET, POSTGRES_PASSWORD, RABBITMQ_PASSWORD,"
  echo "    S3_ACCESS_KEY/S3_SECRET_KEY, GRAFANA_ADMIN_PASSWORD) y vuelve a correr este script."
  exit 1
fi

if grep -qE 'change-me-in-production|cambia-esto-por-un-secreto-fuerte|cambia-esta-contrasena' .env; then
  echo "❌ .env todavía tiene secretos de ejemplo (cambia-esta-contrasena / JWT_SECRET de muestra)."
  echo "   Cambia TODOS los valores marcados antes de desplegar."
  exit 1
fi

# Compose lee .env por su cuenta; aquí se carga solo para validarlo.
set -a; source .env; set +a

# ---- 1b. Token público de Mapbox ------------------------------------
# El frontend lee el token de public/mapbox-config.js, un archivo fuera de Git
# que se hornea en la imagen. Se regenera en cada despliegue desde .env para
# que la fuente de verdad sea una sola (equivale a `pnpm mapbox:configure`,
# pero sin exigir Node en el servidor).
MAPBOX_CONFIG=apps/reclusorio-web/public/mapbox-config.js
if [[ "${MAPBOX_ACCESS_TOKEN:-}" == pk.* ]]; then
  printf 'window.__RECLUSORIO_CONFIG__ = {"mapboxAccessToken":"%s"};\n' \
    "$MAPBOX_ACCESS_TOKEN" > "$MAPBOX_CONFIG"
  # 644: nginx corre como usuario `nginx` y debe poder LEER el archivo dentro
  # de la imagen (un 600 de root le devuelve 403). El token es público (pk.*).
  chmod 644 "$MAPBOX_CONFIG"
  echo "🗺️  Token de Mapbox escrito en $MAPBOX_CONFIG"
elif [[ -s "$MAPBOX_CONFIG" ]]; then
  echo "⚠️  MAPBOX_ACCESS_TOKEN no está en .env; se reutiliza el $MAPBOX_CONFIG existente."
else
  echo "⚠️  Sin MAPBOX_ACCESS_TOKEN (pk.*) en .env: los mapas mostrarán un aviso."
fi

if [[ -z "${GRAFANA_ADMIN_PASSWORD:-}" ]]; then
  echo "❌ Falta GRAFANA_ADMIN_PASSWORD en .env (acceso a los logs en /grafana/)."
  exit 1
fi

if [[ -z "${GRAFANA_DB_PASSWORD:-}" ]]; then
  echo "❌ Falta GRAFANA_DB_PASSWORD en .env (usuario de solo lectura con el que"
  echo "   Grafana muestra la auditoría y la bitácora)."
  exit 1
fi

# Archivo cifrado de logs (P14, docs/ARCHIVO-LOGS.md). Se activa al definir
# LOG_ARCHIVE_S3_ENDPOINT en .env; entonces todo lo demás es obligatorio.
ARCHIVO_LOGS=no
if [[ -n "${LOG_ARCHIVE_S3_ENDPOINT:-}" ]]; then
  if [[ ! "${LOG_ARCHIVE_AGE_RECIPIENTS:-}" =~ ^age1[0-9a-z]{58}( +age1[0-9a-z]{58})*$ ]]; then
    echo "❌ LOG_ARCHIVE_AGE_RECIPIENTS en .env debe tener la llave PÚBLICA age del custodio"
    echo "   (se genera en la computadora del custodio con ./scripts/archivo-logs.sh generar-llave)."
    exit 1
  fi
  if [[ -z "${LOG_ARCHIVE_S3_BUCKET:-}" ]]; then
    echo "❌ Falta LOG_ARCHIVE_S3_BUCKET en .env."
    exit 1
  fi

  # Credenciales del bucket de archivo: archivos en ./secrets/ (una sola vez).
  # Carpeta 700 (nadie más del servidor entra); archivos 644 porque el
  # archivador corre dentro del contenedor con su propio usuario (uid 10001).
  for secreto in log_archive_s3_access_key log_archive_s3_secret_key; do
    if [[ ! -s "secrets/$secreto" ]]; then
      echo "❌ Falta el secreto secrets/$secreto (credenciales del bucket de logs). Créalo con:"
      echo "     install -d -m 700 secrets"
      echo "     read -rsp 'Valor: ' v && printf %s \"\$v\" > secrets/$secreto && chmod 644 secrets/$secreto; unset v"
      exit 1
    fi
  done
  ARCHIVO_LOGS=si
  COMPOSE+=(--profile archivo-logs)
else
  echo "⚠️  Archivo cifrado de logs (P14) DESACTIVADO: falta LOG_ARCHIVE_S3_ENDPOINT en .env."
  echo "    Los logs solo se conservan los 90 días de Loki. Para activarlo:"
  echo "    docs/ARCHIVO-LOGS.md."
fi

# ---- 2. Servidor que venía de Swarm ----------------------------------
# El stack "reclusorio" y este proyecto de Compose usan los mismos volúmenes
# (reclusorio_*), pero no pueden correr a la vez: comparten la red y los
# puertos 80/443. Quitar el stack NO borra los volúmenes ni los datos.
if [[ "$(docker info --format '{{.Swarm.LocalNodeState}}' 2>/dev/null)" == "active" ]] \
  && docker stack ls --format '{{.Name}}' 2>/dev/null | grep -qx reclusorio; then
  echo "❌ Este servidor todavía corre el stack de Swarm 'reclusorio'."
  echo "   Para pasar a Docker Compose conservando los datos:"
  echo "     docker stack rm reclusorio        # los volúmenes reclusorio_* se quedan"
  echo "     docker swarm leave --force        # opcional, si nada más usa Swarm"
  echo "   Antes, detén limpio PostgreSQL (README, «Migrar un servidor que venía de Swarm»)."
  echo "   Luego corre de nuevo este script."
  exit 1
fi

# ---- 3. Imágenes + arranque ------------------------------------------
if [[ $CONSTRUIR == si ]]; then
  echo "🔨 Construyendo imágenes (5 servicios + frontend$([[ $ARCHIVO_LOGS == si ]] && echo ' + archivador de logs'))..."
  "${COMPOSE[@]}" build
else
  echo "📦 --sin-build: se usan las imágenes icms/*:latest ya cargadas."
  imagenes=(gateway-service auth-service reclusorio-service notification-service realtime-service reclusorio-web)
  [[ $ARCHIVO_LOGS == si ]] && imagenes+=(log-archiver)
  for img in "${imagenes[@]}"; do
    if ! docker image inspect "icms/$img:latest" >/dev/null 2>&1; then
      echo "❌ Falta la imagen icms/$img:latest. Cárgala con ./scripts/enviar-imagenes.sh"
      exit 1
    fi
  done
fi

echo "🚀 Levantando SICOP (proyecto de Compose 'reclusorio')..."
if [[ $CONSTRUIR == si ]]; then
  "${COMPOSE[@]}" up -d --remove-orphans
else
  "${COMPOSE[@]}" up -d --remove-orphans --no-build
fi

echo
echo "📜 Logs y trazabilidad: https://<servidor>/grafana/ (usuario ${GRAFANA_ADMIN_USER:-admin})"
if [[ $ARCHIVO_LOGS == si ]]; then
  echo "🔐 Archivo cifrado de logs: ${LOG_ARCHIVE_S3_ENDPOINT}/${LOG_ARCHIVE_S3_BUCKET} (docker compose -f docker-compose.prod.yml logs log-archiver)"
else
  echo "⚠️  Archivo cifrado de logs (P14) desactivado (sin LOG_ARCHIVE_S3_ENDPOINT en .env)."
fi
echo "✅ SICOP desplegado. Estado:"
"${COMPOSE[@]}" ps
echo
echo "   Frontend:  https://${SERVER_NAME:-<IP-del-servidor>}/  (si certbot aún no emite el"
echo "              certificado real, verás el autofirmado unos minutos)"
echo "   Monitoreo: docker compose -f docker-compose.prod.yml ps | logs -f <servicio>"
echo
echo "   Usuarios y permisos se administran desde el módulo /usuarios del"
echo "   sistema (requiere users:read/users:write/permissions:write)."
