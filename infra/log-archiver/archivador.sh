#!/usr/bin/env bash
# =====================================================================
# Archivo de logs a largo plazo (P14).
#
#   Loki (consulta en Grafana, 90 días)  ──►  bucket S3 cifrado (1 año)
#
# Cada madrugada toma de Loki los logs de cada día cerrado que aún no esté
# en el bucket, los comprime, los cifra con la(s) llave(s) PÚBLICA(S) age
# del custodio (el servidor puede cifrar pero NO descifrar), calcula
# SHA-256, sube el archivo, lo vuelve a descargar para comprobar el hash y
# al final sube el manifiesto. Un día cuenta como archivado solo cuando su
# manifiesto existe. Después borra del bucket lo que pasó la retención.
#
# Modos:
#   daemon                  ciclo diario (lo que corre en producción)
#   ejecutar                una pasada: archivar pendientes + expirar
#   dia AAAA-MM-DD          archivar un solo día
#   listar                  días archivados (fecha, líneas, tamaño)
#   verificar [desde] [hasta]  comprueba el SHA-256 de lo archivado (sin llave)
#   probar                  escribe/lee/borra un objeto de prueba en el bucket
#   restaurar desde [hasta] descarga, verifica y descifra a $ARCHIVE_OUT_DIR (con llave)
#   generar-llave           crea el par de llaves del custodio en /salida
# =====================================================================
set -euo pipefail

: "${LOKI_URL:=http://loki:3100}"
: "${ARCHIVE_TZ:=America/Mexico_City}"
: "${ARCHIVE_HOUR:=03:15}"
: "${ARCHIVE_RETENTION_DAYS:=365}"
: "${ARCHIVE_CATCHUP_DAYS:=85}"
: "${ARCHIVE_RETRY_MINUTES:=60}"
: "${ARCHIVE_S3_PREFIX:=sicop/logs}"
: "${ARCHIVE_WORKDIR:=/tmp/archivo}"
: "${ARCHIVE_AGE_IDENTITY:=/llave/sicop-logs.key.age}"
: "${ARCHIVE_OUT_DIR:=/salida}"
export TZ="$ARCHIVE_TZ"
export RCLONE_CONFIG=/dev/null

readonly ALIAS=archivo
readonly NOMBRE=sicop-logs

# ---------------------------------------------------------------- utilidades
# Una línea JSON por evento: Alloy toma "level" como label y el resto se
# consulta en Grafana con `| json` (igual que los logs de pino).
log() {
  local nivel=$1 msg=$2; shift 2
  local args=(--arg level "$nivel" --arg msg "$msg" --arg time "$(date -u +%FT%T.%3NZ)")
  local expr='{time: $time, level: $level, service: "log-archiver", msg: $msg}'
  while (($# >= 2)); do
    args+=(--arg "$1" "$2"); expr+=" + {\"$1\": \$$1}"; shift 2
  done
  jq -ncM "${args[@]}" "$expr" >&2
}

fallar() { log error "$@"; exit 1; }

leer_secreto() {
  local var=$1 archivo_var="${1}_FILE"
  if [[ -n "${!archivo_var:-}" ]]; then
    [[ -r "${!archivo_var}" ]] || fallar "No se puede leer el secreto" archivo "${!archivo_var}"
    tr -d '\r\n' < "${!archivo_var}"
  else
    printf %s "${!var:-}"
  fi
}

validar_fecha() {
  [[ $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] && [[ "$(date -d "$1" +%F 2>/dev/null)" == "$1" ]] \
    || fallar "Fecha inválida (formato AAAA-MM-DD)" fecha "$1"
}

# rclone responde "directorio" (y sale en 0) para rutas que no existen: se
# exige un objeto real.
existe() {
  rclone -q lsjson --stat --files-only "$1" 2>/dev/null | jq -e 'type == "object" and .IsDir == false' >/dev/null
}

base_objeto() { echo "$ARCHIVE_S3_PREFIX/${1:0:4}/${1:5:2}/$NOMBRE-$1"; }

configurar_bucket() {
  : "${ARCHIVE_S3_ENDPOINT:?falta ARCHIVE_S3_ENDPOINT}"
  : "${ARCHIVE_S3_BUCKET:?falta ARCHIVE_S3_BUCKET}"
  local ak sk
  ak="$(leer_secreto ARCHIVE_S3_ACCESS_KEY)"; sk="$(leer_secreto ARCHIVE_S3_SECRET_KEY)"
  [[ -n $ak && -n $sk ]] || fallar "Faltan las credenciales del bucket (access/secret key)"
  # Remoto rclone por variables de entorno: las llaves no se escriben a disco.
  export RCLONE_CONFIG_ARCHIVO_TYPE=s3 RCLONE_CONFIG_ARCHIVO_PROVIDER=Other \
    RCLONE_CONFIG_ARCHIVO_ENDPOINT="$ARCHIVE_S3_ENDPOINT" \
    RCLONE_CONFIG_ARCHIVO_ACCESS_KEY_ID="$ak" RCLONE_CONFIG_ARCHIVO_SECRET_ACCESS_KEY="$sk" \
    RCLONE_CONFIG_ARCHIVO_FORCE_PATH_STYLE=true RCLONE_CONFIG_ARCHIVO_NO_CHECK_BUCKET=true
  RUTA="$ALIAS:$ARCHIVE_S3_BUCKET"
}

preparar_destinatarios() {
  : "${ARCHIVE_AGE_RECIPIENTS:?falta ARCHIVE_AGE_RECIPIENTS (llave pública age del custodio)}"
  mkdir -p "$ARCHIVE_WORKDIR"
  DESTINATARIOS="$ARCHIVE_WORKDIR/destinatarios.txt"
  tr ', ' '\n\n' <<<"$ARCHIVE_AGE_RECIPIENTS" | sed '/^$/d' > "$DESTINATARIOS"
  while read -r llave; do
    [[ $llave =~ ^age1[0-9a-z]{58}$ ]] || fallar "Llave pública age inválida" llave "$llave"
  done < "$DESTINATARIOS"
}

# ----------------------------------------------------------------- archivar
archivar_dia() {
  local fecha=$1; validar_fecha "$fecha"
  local base; base="$(base_objeto "$fecha")"
  local objeto="$base.jsonl.gz.age" manifiesto="$base.manifest.json"

  # "ejecutar" ya listó el bucket: se ahorra la consulta (lenta en Contabo).
  if [[ -z "${ARCHIVE_YA_LISTADO:-}" ]] && existe "$RUTA/$manifiesto"; then
    log info "Día ya archivado" fecha "$fecha"; return 0
  fi

  local desde hasta
  desde="$(date -d "$fecha 00:00" +%FT%T%:z)"
  hasta="$(date -d "$(date -d "$fecha + 1 day" +%F) 00:00" +%FT%T%:z)"

  DIR="$(mktemp -d "$ARCHIVE_WORKDIR/dia-$fecha.XXXXXX")"
  trap 'rm -rf "$DIR"' EXIT

  # Todos los servicios del stack. Loki cuenta las líneas de cada uno en el
  # intervalo: eso dice qué exportar y sirve de control de que no falta nada.
  curl -fsS -G "$LOKI_URL/loki/api/v1/query" \
      --data-urlencode 'query=sum by (service) (count_over_time({service=~".+"}[1d]))' \
      --data-urlencode "time=$(date -d "$hasta" +%s)" \
    | jq -r '.data.result[] | "\(.metric.service)\t\(.value[1])"' | sort > "$DIR/conteo-loki.tsv" \
    || fallar "No se pudo consultar el conteo en Loki" fecha "$fecha"
  # Sin logs (p. ej. antes del primer despliegue): no se sube nada; la pasada
  # solo los cuenta en "diasSinLogs".
  [[ -s "$DIR/conteo-loki.tsv" ]] || return 3

  # Un servicio por consulta: con todos a la vez logcli omite líneas entre
  # lotes (visto con reclusorio-web: 12 756 de 13 035).
  : > "$DIR/logs.jsonl"; echo '{}' > "$DIR/servicios.json"
  local servicio esperado obtenido intento lineas=0 lineas_loki=0
  while IFS=$'\t' read -r servicio esperado; do
    for intento in 1 2; do
      logcli query "{service=\"$servicio\"}" --addr="$LOKI_URL" --from="$desde" --to="$hasta" \
        --output=jsonl --quiet --forward --include-common-labels \
        --parallel-duration=1h --parallel-max-workers=4 \
        --part-path-prefix="$DIR/parte-$servicio-$intento" --merge-parts \
        > "$DIR/servicio.jsonl" 2>"$DIR/logcli.err" \
        || fallar "Falló la exportación desde Loki" fecha "$fecha" servicio "$servicio" \
             detalle "$(tail -c 500 "$DIR/logcli.err")"
      obtenido="$(wc -l < "$DIR/servicio.jsonl")"
      [[ $obtenido == "$esperado" ]] && break
    done
    if [[ $obtenido != "$esperado" ]]; then
      log warn "El conteo de Loki no coincide con lo exportado" fecha "$fecha" \
        servicio "$servicio" lineas "$obtenido" lineasLoki "$esperado"
    fi
    cat "$DIR/servicio.jsonl" >> "$DIR/logs.jsonl"
    jq --arg s "$servicio" --argjson e "$obtenido" --argjson l "$esperado" \
      '.[$s] = {exportadas: $e, loki: $l}' "$DIR/servicios.json" > "$DIR/servicios.tmp"
    mv "$DIR/servicios.tmp" "$DIR/servicios.json"
    lineas=$((lineas + obtenido)); lineas_loki=$((lineas_loki + esperado))
  done < "$DIR/conteo-loki.tsv"
  rm -f "$DIR/servicio.jsonl"

  local sha_jsonl bytes_jsonl
  sha_jsonl="$(sha256sum "$DIR/logs.jsonl" | cut -d' ' -f1)"
  bytes_jsonl="$(stat -c %s "$DIR/logs.jsonl")"

  gzip -9 -n -c "$DIR/logs.jsonl" | age -R "$DESTINATARIOS" -o "$DIR/logs.jsonl.gz.age" \
    || fallar "Falló el cifrado" fecha "$fecha"
  rm -f "$DIR/logs.jsonl"

  local sha_cifrado bytes_cifrado
  sha_cifrado="$(sha256sum "$DIR/logs.jsonl.gz.age" | cut -d' ' -f1)"
  bytes_cifrado="$(stat -c %s "$DIR/logs.jsonl.gz.age")"

  rclone -q copyto "$DIR/logs.jsonl.gz.age" "$RUTA/$objeto" >/dev/null \
    || fallar "Falló la subida al bucket" fecha "$fecha" objeto "$objeto"

  # Lo subido se vuelve a descargar: solo cuenta si el hash coincide.
  local sha_remoto
  sha_remoto="$(rclone -q cat "$RUTA/$objeto" | sha256sum | cut -d' ' -f1)"
  if [[ $sha_remoto != "$sha_cifrado" ]]; then
    rclone -q deletefile "$RUTA/$objeto" >/dev/null 2>&1 || true
    fallar "El archivo en el bucket no coincide con el local" fecha "$fecha" \
      sha256Local "$sha_cifrado" sha256Bucket "$sha_remoto"
  fi

  jq -n \
    --arg fecha "$fecha" --arg zona "$ARCHIVE_TZ" --arg desde "$desde" --arg hasta "$hasta" \
    --argjson lineas "$lineas" --argjson lineasLoki "$lineas_loki" --slurpfile servicios "$DIR/servicios.json" \
    --argjson bytesJsonl "$bytes_jsonl" --arg sha256Jsonl "$sha_jsonl" \
    --arg objeto "$(basename "$objeto")" --argjson bytesCifrado "$bytes_cifrado" \
    --arg sha256Cifrado "$sha_cifrado" --arg generado "$(date -u +%FT%TZ)" \
    --rawfile destinatarios "$DESTINATARIOS" \
    '{
      version: 1, sistema: "sicop", fecha: $fecha, zonaHoraria: $zona,
      desde: $desde, hasta: $hasta,
      lineas: $lineas, lineasLoki: $lineasLoki, servicios: $servicios[0],
      contenido: { formato: "jsonl (logcli), agrupado por servicio y en orden cronológico dentro de cada uno, gzip",
                   bytes: $bytesJsonl, sha256: $sha256Jsonl },
      archivo: { nombre: $objeto, cifrado: "age (X25519)", bytes: $bytesCifrado, sha256: $sha256Cifrado,
                 destinatarios: ($destinatarios | split("\n") | map(select(length > 0))) },
      generado: $generado
    }' > "$DIR/manifest.json"

  rclone -q copyto "$DIR/manifest.json" "$RUTA/$manifiesto" >/dev/null \
    || fallar "Falló la subida del manifiesto" fecha "$fecha"

  log info "Día archivado" fecha "$fecha" lineas "$lineas" bytesCifrado "$bytes_cifrado" \
    sha256 "$sha_cifrado" objeto "$objeto"
}

# Fechas (AAAA-MM-DD) que ya tienen manifiesto en el bucket.
fechas_archivadas() {
  rclone -q lsf -R --files-only "$RUTA/$ARCHIVE_S3_PREFIX/" 2>/dev/null \
    | sed -nE "s/.*$NOMBRE-([0-9]{4}-[0-9]{2}-[0-9]{2})\.manifest\.json$/\1/p" | sort -u || true
}

expirar() {
  if ((ARCHIVE_RETENTION_DAYS == 0)); then return 0; fi
  local limite; limite="$(date -d "$(date +%F) - $ARCHIVE_RETENTION_DAYS day" +%F)"
  local borrados=0 clave fecha
  while read -r clave; do
    fecha="$(sed -nE "s/.*$NOMBRE-([0-9]{4}-[0-9]{2}-[0-9]{2})\..*/\1/p" <<<"$clave")"
    [[ -n $fecha && $fecha < $limite ]] || continue
    rclone -q deletefile "$RUTA/$ARCHIVE_S3_PREFIX/$clave" >/dev/null \
      || fallar "No se pudo borrar un archivo vencido" objeto "$clave"
    log info "Archivo vencido eliminado del bucket" objeto "$clave" fecha "$fecha" limite "$limite"
    borrados=$((borrados + 1))
  done < <(rclone -q lsf -R --files-only "$RUTA/$ARCHIVE_S3_PREFIX/" 2>/dev/null)
  ((borrados == 0)) || log info "Retención aplicada" borrados "$borrados" limite "$limite"
}

ejecutar() {
  configurar_bucket; preparar_destinatarios
  curl -fsS "$LOKI_URL/ready" >/dev/null || fallar "Loki no está listo" url "$LOKI_URL"
  rclone -q lsf --max-depth 1 "$RUTA" >/dev/null 2>&1 || fallar "El bucket no existe o no hay acceso" bucket "$ARCHIVE_S3_BUCKET"

  local hoy archivados i fecha rc
  local nuevos=0 fallos=0 vacios=0
  hoy="$(date +%F)"
  archivados="$(fechas_archivadas)"
  for ((i = ARCHIVE_CATCHUP_DAYS; i >= 1; i--)); do
    fecha="$(date -d "$hoy - $i day" +%F)"
    grep -qx "$fecha" <<<"$archivados" && continue
    # Proceso aparte por día: set -e funciona completo y un día fallido no
    # detiene a los demás.
    rc=0; ARCHIVE_YA_LISTADO=1 "$0" dia "$fecha" || rc=$?
    case $rc in
      0) nuevos=$((nuevos + 1)) ;;
      3) vacios=$((vacios + 1)) ;;
      *) fallos=$((fallos + 1)) ;;
    esac
  done
  expirar
  if ((fallos > 0)); then
    log error "Pasada de archivo con fallos" nuevos "$nuevos" fallos "$fallos" diasSinLogs "$vacios"
    return 1
  fi
  log info "Pasada de archivo completa" nuevos "$nuevos" diasSinLogs "$vacios" \
    totalArchivados "$(fechas_archivadas | wc -l)"
}

segundos_hasta() {
  local ahora objetivo
  ahora="$(date +%s)"; objetivo="$(date -d "today $1" +%s)"
  ((objetivo > ahora)) || objetivo="$(date -d "tomorrow $1" +%s)"
  echo $((objetivo - ahora))
}

daemon() {
  ((ARCHIVE_CATCHUP_DAYS >= 1)) || fallar "ARCHIVE_CATCHUP_DAYS debe ser al menos 1"
  if ((ARCHIVE_RETENTION_DAYS != 0 && ARCHIVE_RETENTION_DAYS <= ARCHIVE_CATCHUP_DAYS)); then
    fallar "ARCHIVE_RETENTION_DAYS debe ser mayor que ARCHIVE_CATCHUP_DAYS (o 0 = no borrar)"
  fi
  trap 'log info "Archivador detenido"; exit 0' TERM INT
  log info "Archivador iniciado" hora "$ARCHIVE_HOUR" zona "$ARCHIVE_TZ" \
    bucket "${ARCHIVE_S3_BUCKET:-}" prefijo "$ARCHIVE_S3_PREFIX" \
    retencionDias "$ARCHIVE_RETENTION_DAYS" diasRecuperables "$ARCHIVE_CATCHUP_DAYS"
  local espera
  while true; do
    # Primera pasada al arrancar: recupera lo pendiente tras una caída.
    if "$0" ejecutar; then
      espera="$(segundos_hasta "$ARCHIVE_HOUR")"
    else
      espera=$((ARCHIVE_RETRY_MINUTES * 60))
      log warn "Se reintenta más tarde" minutos "$ARCHIVE_RETRY_MINUTES"
    fi
    sleep "$espera" & wait $!
  done
}

# -------------------------------------------------------------- consulta
listar() {
  configurar_bucket
  printf '%-12s %10s %12s  %s\n' FECHA LINEAS BYTES SHA256
  local fecha
  while read -r fecha; do
    [[ -n $fecha ]] || continue
    rclone -q cat "$RUTA/$(base_objeto "$fecha").manifest.json" \
      | jq -r '[.fecha, .lineas, .archivo.bytes, .archivo.sha256] | @tsv' \
      | awk -F'\t' '{printf "%-12s %10s %12s  %s\n", $1, $2, $3, $4}'
  done < <(fechas_archivadas)
}

verificar() {
  configurar_bucket
  local desde=${1:-0000-00-00} hasta=${2:-9999-99-99} fecha base esperado real ok=0 malos=0
  while read -r fecha; do
    [[ -n $fecha && ! $fecha < $desde && ! $fecha > $hasta ]] || continue
    base="$(base_objeto "$fecha")"
    esperado="$(rclone -q cat "$RUTA/$base.manifest.json" 2>/dev/null | jq -er .archivo.sha256 2>/dev/null)" \
      || esperado="(manifiesto ilegible)"
    real="$(rclone -q cat "$RUTA/$base.jsonl.gz.age" 2>/dev/null | sha256sum | cut -d' ' -f1)"
    if [[ $real == "$esperado" ]]; then
      ok=$((ok + 1)); echo "OK      $fecha  $real"
    else
      malos=$((malos + 1)); echo "FALLA   $fecha  esperado $esperado, en bucket $real"
    fi
  done < <(fechas_archivadas)
  echo "Verificados: $ok correctos, $malos con falla."
  ((malos == 0))
}

probar() {
  configurar_bucket
  local prueba="$ARCHIVE_S3_PREFIX/.prueba-conexion-$(date +%s)" contenido="prueba $(date -u +%FT%TZ)"
  rclone -q lsf --max-depth 1 "$RUTA" >/dev/null || fallar "El bucket no existe o no hay acceso" bucket "$ARCHIVE_S3_BUCKET"
  printf %s "$contenido" | rclone -q rcat "$RUTA/$prueba" >/dev/null || fallar "No se pudo escribir en el bucket"
  [[ "$(rclone -q cat "$RUTA/$prueba")" == "$contenido" ]] || fallar "Lo leído no coincide con lo escrito"
  rclone -q deletefile "$RUTA/$prueba" >/dev/null || fallar "No se pudo borrar el objeto de prueba"
  echo "Conexión correcta: escritura, lectura y borrado en $ARCHIVE_S3_ENDPOINT/$ARCHIVE_S3_BUCKET"
}

# ------------------------------------------------- herramientas del custodio
restaurar() {
  local desde=${1:?uso: restaurar AAAA-MM-DD [AAAA-MM-DD]} hasta=${2:-$1}
  validar_fecha "$desde"; validar_fecha "$hasta"
  [[ -r $ARCHIVE_AGE_IDENTITY ]] || fallar "No encuentro la llave privada" ruta "$ARCHIVE_AGE_IDENTITY"
  configurar_bucket
  mkdir -p "$ARCHIVE_WORKDIR" "$ARCHIVE_OUT_DIR"

  # La llave se descifra UNA vez (pide la frase) y vive solo en memoria del
  # contenedor (/tmp es tmpfs); se borra al terminar.
  local llave="$ARCHIVE_WORKDIR/llave.txt"
  trap "rm -f '$llave'; rm -rf '$ARCHIVE_WORKDIR'/rest.*" EXIT
  if grep -q '^AGE-SECRET-KEY-' "$ARCHIVE_AGE_IDENTITY"; then
    cp "$ARCHIVE_AGE_IDENTITY" "$llave"
  else
    echo "Frase de la llave privada:" >&2
    age -d -o "$llave" "$ARCHIVE_AGE_IDENTITY" || fallar "No se pudo abrir la llave privada"
  fi
  chmod 600 "$llave"

  local fecha="$desde" base tmp restaurados=0
  while [[ ! $fecha > $hasta ]]; do
    base="$(base_objeto "$fecha")"
    if ! existe "$RUTA/$base.manifest.json"; then
      echo "--      $fecha  no está en el archivo"
    else
      tmp="$(mktemp -d "$ARCHIVE_WORKDIR/rest.XXXXXX")"
      rclone -q cat "$RUTA/$base.manifest.json" > "$tmp/manifest.json"
      rclone -q copyto "$RUTA/$base.jsonl.gz.age" "$tmp/logs.age" >/dev/null
      [[ "$(sha256sum "$tmp/logs.age" | cut -d' ' -f1)" == "$(jq -r .archivo.sha256 "$tmp/manifest.json")" ]] \
        || fallar "El archivo cifrado no coincide con su manifiesto (posible alteración)" fecha "$fecha"
      age -d -i "$llave" "$tmp/logs.age" 2>/dev/null | gunzip -c > "$tmp/logs.jsonl" \
        || fallar "No se pudo descifrar: la llave no corresponde a este archivo" fecha "$fecha"
      [[ "$(sha256sum "$tmp/logs.jsonl" | cut -d' ' -f1)" == "$(jq -r .contenido.sha256 "$tmp/manifest.json")" ]] \
        || fallar "El contenido descifrado no coincide con su manifiesto" fecha "$fecha"
      mv "$tmp/logs.jsonl" "$ARCHIVE_OUT_DIR/$NOMBRE-$fecha.jsonl"
      cp "$tmp/manifest.json" "$ARCHIVE_OUT_DIR/$NOMBRE-$fecha.manifest.json"
      rm -rf "$tmp"
      restaurados=$((restaurados + 1))
      echo "OK      $fecha  $(wc -l < "$ARCHIVE_OUT_DIR/$NOMBRE-$fecha.jsonl") líneas, integridad verificada"
    fi
    fecha="$(date -d "$fecha + 1 day" +%F)"
  done
  echo "Restaurados: $restaurados día(s) en la carpeta de salida."
}

generar_llave() {
  mkdir -p /salida
  local privada=/salida/$NOMBRE.key.age publica=/salida/$NOMBRE.pub
  [[ ! -e $privada ]] || fallar "Ya existe $privada: no se sobrescribe"
  echo "Se generará la llave del custodio. Elige una frase larga (4+ palabras);"
  echo "sin ella la llave no sirve, y sin la llave los logs archivados no se pueden leer."
  # La llave privada en claro solo pasa por la tubería: al disco llega cifrada.
  age-keygen 2>"$ARCHIVE_WORKDIR.pub" | age -p -a -o "$privada"
  sed -n 's/^Public key: //p' "$ARCHIVE_WORKDIR.pub" > "$publica"; rm -f "$ARCHIVE_WORKDIR.pub"
  chmod 600 "$privada"
  echo
  echo "Llave privada (cifrada con tu frase): $(basename "$privada")"
  echo "Llave pública (va en el .env del servidor): $(cat "$publica")"
}

# --------------------------------------------------------------- entrada
modo=${1:-daemon}; shift || true
case $modo in
  daemon)        daemon ;;
  ejecutar)      ejecutar ;;
  dia)           configurar_bucket; preparar_destinatarios; archivar_dia "${1:?uso: dia AAAA-MM-DD}" ;;
  listar)        listar ;;
  verificar)     verificar "$@" ;;
  probar)        probar ;;
  restaurar)     restaurar "$@" ;;
  generar-llave) generar_llave ;;
  *) echo "Modo desconocido: $modo (daemon|ejecutar|dia|listar|verificar|probar|restaurar|generar-llave)" >&2; exit 2 ;;
esac
