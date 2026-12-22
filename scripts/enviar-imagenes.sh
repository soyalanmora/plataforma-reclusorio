#!/usr/bin/env bash
# =====================================================================
# Construye en ESTA máquina las imágenes de producción y las carga en un
# servidor cuyo Docker no tiene salida a internet (sicop.io, tras VPN): ahí
# `pnpm install` / `npm install` no pueden correr durante el build.
#
#   ./scripts/enviar-imagenes.sh usuario@servidor [ruta-del-repo] [servicio...]
#
# Sin servicios manda los seis; p. ej. solo el front (~90 MB en vez de ~3.8 GB):
#   ./scripts/enviar-imagenes.sh usuario@servidor /opt/plataforma-reclusorio reclusorio-web
#
# Luego, en el servidor:  ./scripts/deploy.sh --sin-build
#
# Requisitos: Docker con internet aquí, acceso SSH al servidor (que use
# Docker sin sudo) y el MISMO commit aquí y en el servidor, sin cambios.
# El token de Mapbox se hornea en el frontend: se toma el del servidor.
# =====================================================================
set -euo pipefail
cd "$(dirname "$0")/.."

DESTINO=${1:?Uso: $0 usuario@servidor [ruta-del-repo] [servicio...]}
REPO=${2:-/opt/plataforma-reclusorio}
SERVICIOS=(gateway-service auth-service reclusorio-service notification-service realtime-service reclusorio-web)
if (( $# > 2 )); then SERVICIOS=("${@:3}"); fi
MAPBOX=apps/reclusorio-web/public/mapbox-config.js

if [[ -n "$(git status --porcelain)" ]]; then
  echo "❌ Hay cambios sin commit: las imágenes deben salir de un commit exacto."
  exit 1
fi
aqui=$(git rev-parse HEAD)
alla=$(ssh "$DESTINO" "git -C '$REPO' rev-parse HEAD")
if [[ "$aqui" != "$alla" ]]; then
  echo "❌ El servidor está en ${alla:0:7} y aquí en ${aqui:0:7}: actualiza uno de los dos."
  exit 1
fi

# mapbox-config.js del servidor (fuera de git); el local se restaura al final.
respaldo=$(mktemp)
tenia_local=no
[[ -f "$MAPBOX" ]] && cp -p "$MAPBOX" "$respaldo" && tenia_local=si
restaurar() {
  if [[ $tenia_local == si ]]; then cp -p "$respaldo" "$MAPBOX"; else rm -f "$MAPBOX"; fi
  rm -f "$respaldo"
}
trap restaurar EXIT
scp -q "$DESTINO:$REPO/$MAPBOX" "$MAPBOX"
chmod 644 "$MAPBOX"

echo "🔨 Construyendo ${SERVICIOS[*]} (${aqui:0:7})..."
# Las variables obligatorias de Grafana no intervienen en el build.
GRAFANA_ADMIN_PASSWORD=solo-build GRAFANA_DB_PASSWORD=solo-build \
  docker compose -f docker-compose.prod.yml build "${SERVICIOS[@]}"

echo "📤 Enviando imágenes a $DESTINO (docker load)..."
imagenes=()
for s in "${SERVICIOS[@]}"; do imagenes+=("icms/$s:latest"); done
docker save "${imagenes[@]}" | gzip -1 | ssh "$DESTINO" 'gunzip | docker load'

echo "✅ Listo. En el servidor: cd $REPO && ./scripts/deploy.sh --sin-build"
