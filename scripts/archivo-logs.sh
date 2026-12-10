#!/usr/bin/env bash
# =====================================================================
# Herramientas del CUSTODIO para el archivo cifrado de logs (P14).
# Se corre en la computadora del custodio (solo requiere Docker), NO en
# el servidor. Ver docs/ARCHIVO-LOGS.md.
#
#   ./scripts/archivo-logs.sh generar-llave [carpeta]
#   ./scripts/archivo-logs.sh probar
#   ./scripts/archivo-logs.sh listar
#   ./scripts/archivo-logs.sh verificar [desde] [hasta]
#   ./scripts/archivo-logs.sh restaurar DESDE [HASTA] --llave ARCHIVO [--salida CARPETA]
#
# Bucket: LOG_ARCHIVE_S3_ENDPOINT / LOG_ARCHIVE_S3_BUCKET / LOG_ARCHIVE_S3_PREFIX
# del entorno o del .env; las llaves del bucket se piden en pantalla (o
# ARCHIVE_S3_ACCESS_KEY / ARCHIVE_S3_SECRET_KEY en el entorno).
# =====================================================================
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGEN=icms/log-archiver:latest
if ! docker image inspect "$IMAGEN" >/dev/null 2>&1; then
  echo "Construyendo la imagen del archivador..." >&2
  docker build -q -t "$IMAGEN" infra/log-archiver >/dev/null
fi

leer_env() { [[ -f .env ]] && sed -nE "s/^$1=['\"]?([^'\"]*)['\"]?$/\1/p" .env | tail -1; }
ENDPOINT=${LOG_ARCHIVE_S3_ENDPOINT:-$(leer_env LOG_ARCHIVE_S3_ENDPOINT)}
BUCKET=${LOG_ARCHIVE_S3_BUCKET:-$(leer_env LOG_ARCHIVE_S3_BUCKET)}
PREFIJO=${LOG_ARCHIVE_S3_PREFIX:-$(leer_env LOG_ARCHIVE_S3_PREFIX)}
ENDPOINT=${ENDPOINT:-https://usc1.contabostorage.com}
BUCKET=${BUCKET:-penal}
PREFIJO=${PREFIJO:-sicop/logs}

pedir_credenciales() {
  if [[ -z "${ARCHIVE_S3_ACCESS_KEY:-}" ]]; then read -rsp "Access key del bucket $BUCKET: " ARCHIVE_S3_ACCESS_KEY; echo >&2; fi
  if [[ -z "${ARCHIVE_S3_SECRET_KEY:-}" ]]; then read -rsp "Secret key del bucket $BUCKET: " ARCHIVE_S3_SECRET_KEY; echo >&2; fi
  export ARCHIVE_S3_ACCESS_KEY ARCHIVE_S3_SECRET_KEY
}

# /tmp en memoria: la llave privada descifrada nunca toca el disco.
correr() {
  docker run --rm -it --tmpfs /tmp:rw,mode=1777 \
    -e ARCHIVE_S3_ENDPOINT="$ENDPOINT" -e ARCHIVE_S3_BUCKET="$BUCKET" -e ARCHIVE_S3_PREFIX="$PREFIJO" \
    -e ARCHIVE_S3_ACCESS_KEY -e ARCHIVE_S3_SECRET_KEY \
    --user "$(id -u):$(id -g)" "$@"
}

modo=${1:-}; shift || true
case $modo in
  generar-llave)
    carpeta=$(realpath -m "${1:-$HOME/sicop-llave-logs}")
    mkdir -p "$carpeta"; chmod 700 "$carpeta"
    correr -v "$carpeta:/salida" "$IMAGEN" generar-llave
    echo
    echo "Guardado en $carpeta. Pasos siguientes (docs/ARCHIVO-LOGS.md):"
    echo "  1. Copia sicop-logs.pub en LOG_ARCHIVE_AGE_RECIPIENTS del .env del servidor."
    echo "  2. Respalda sicop-logs.key.age fuera de esta computadora y la frase por separado."
    ;;
  probar | listar | verificar)
    pedir_credenciales
    correr "$IMAGEN" "$modo" "$@"
    ;;
  restaurar)
    fechas=() llave="" salida="$PWD/logs-restaurados"
    while (($#)); do
      case $1 in
        --llave) llave=$2; shift 2 ;;
        --salida) salida=$2; shift 2 ;;
        *) fechas+=("$1"); shift ;;
      esac
    done
    [[ -n $llave && -f $llave ]] || { echo "Indica la llave privada con --llave RUTA" >&2; exit 2; }
    ((${#fechas[@]} >= 1)) || { echo "Indica la fecha: restaurar AAAA-MM-DD [AAAA-MM-DD]" >&2; exit 2; }
    mkdir -p "$salida"; chmod 700 "$salida"
    pedir_credenciales
    correr -v "$(realpath "$llave"):/llave/sicop-logs.key.age:ro" -v "$(realpath "$salida"):/salida" \
      "$IMAGEN" restaurar "${fechas[@]}"
    echo "Logs en claro en $salida: contienen datos personales, bórralos al terminar."
    ;;
  *)
    sed -n '3,17p' "$0"; exit 2 ;;
esac
