#!/usr/bin/env bash
# =====================================================================
# Despliegue a producción en Docker Swarm — un solo comando:
#   ./scripts/deploy-swarm.sh
# Hace: valida .env → construye imágenes → (init swarm si hace falta)
#       → docker stack deploy. Idempotente: correrlo de nuevo actualiza.
# =====================================================================
set -euo pipefail
cd "$(dirname "$0")/.."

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

# stack deploy sustituye variables desde el entorno del shell, no lee .env.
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

# Archivo cifrado de logs (docs/ARCHIVO-LOGS.md).
if [[ ! "${LOG_ARCHIVE_AGE_RECIPIENTS:-}" =~ ^age1[0-9a-z]{58}( +age1[0-9a-z]{58})*$ ]]; then
  echo "❌ LOG_ARCHIVE_AGE_RECIPIENTS en .env debe tener la llave PÚBLICA age del custodio"
  echo "   (se genera en la computadora del custodio con ./scripts/archivo-logs.sh generar-llave)."
  exit 1
fi
if [[ -z "${LOG_ARCHIVE_S3_ENDPOINT:-}" || -z "${LOG_ARCHIVE_S3_BUCKET:-}" ]]; then
  echo "❌ Faltan LOG_ARCHIVE_S3_ENDPOINT / LOG_ARCHIVE_S3_BUCKET en .env."
  exit 1
fi

# ---- 2. Imágenes -----------------------------------------------------
# Se etiquetan con el SHA de git: si el tag no cambia, Swarm considera el
# servicio "sin cambios" y NO reinicia los contenedores con la imagen nueva.
IMAGE_TAG="$(git rev-parse --short HEAD)"
export IMAGE_TAG
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "⚠️  Hay cambios sin commit: el tag $IMAGE_TAG no los distingue."
  echo "    Si redepliegas sin commitear, fuerza con: docker service update --force reclusorio_<servicio>"
fi

echo "🔨 Construyendo imágenes (5 servicios + frontend + archivador de logs) [tag: $IMAGE_TAG]..."
docker compose -f docker-compose.prod.yml build \
  gateway-service auth-service reclusorio-service \
  notification-service realtime-service reclusorio-web

docker build -t icms/log-archiver:latest infra/log-archiver

for svc in log-archiver gateway-service auth-service reclusorio-service notification-service realtime-service reclusorio-web; do
  docker tag "icms/$svc:latest" "icms/$svc:$IMAGE_TAG"
done

# ---- 3. Swarm --------------------------------------------------------
if [[ "$(docker info --format '{{.Swarm.LocalNodeState}}')" != "active" ]]; then
  echo "🐝 Este nodo no está en un swarm: inicializando..."
  docker swarm init
fi

# Credenciales del bucket de archivo como secretos de Swarm (una sola vez).
for secreto in reclusorio_log_archive_s3_access_key reclusorio_log_archive_s3_secret_key; do
  if ! docker secret inspect "$secreto" >/dev/null 2>&1; then
    echo "❌ Falta el secreto de Swarm $secreto (credenciales del bucket de logs). Créalo con:"
    echo "     read -rsp 'Valor: ' v && printf %s \"\$v\" | docker secret create $secreto - ; unset v"
    exit 1
  fi
done

# ---- 4. Deploy -------------------------------------------------------
echo "🚀 Desplegando stack 'reclusorio'..."
docker stack deploy --resolve-image never -c docker-stack.yml reclusorio

echo
echo "📜 Logs y trazabilidad: https://<servidor>/grafana/ (usuario ${GRAFANA_ADMIN_USER:-admin})"
echo "🔐 Archivo cifrado de logs: ${LOG_ARCHIVE_S3_ENDPOINT}/${LOG_ARCHIVE_S3_BUCKET} (docker service logs reclusorio_log-archiver)"
echo "✅ Stack desplegado. Estado:"
docker stack services reclusorio
echo
echo "   Frontend:  https://${SERVER_NAME:-<IP-del-servidor>}/  (si certbot aún no emite el"
echo "              certificado real, verás el autofirmado unos minutos)"
echo "   Monitoreo: docker stack ps reclusorio | docker service logs reclusorio_<servicio>"
echo
echo "   Usuarios y permisos se administran desde el módulo /usuarios del"
echo "   sistema (requiere users:read/users:write/permissions:write)."
