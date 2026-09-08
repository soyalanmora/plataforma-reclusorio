#!/bin/sh
# Recarga nginx cuando el certificado cambia en disco.
#
# Con certificados de 6 días la rotación pasa de ser un evento anual a algo
# rutinario (cada ~2 días), así que no sirve "reiniciar el contenedor cuando
# toque": nginx tiene que recoger el par nuevo solo. El servicio `certbot`
# escribe server.crt/server.key en el volumen compartido y este bucle detecta
# el cambio de inode/mtime y ejecuta `nginx -s reload` (recarga en caliente,
# sin cortar conexiones en curso).
#
# Se lanza en segundo plano: el entrypoint oficial de nginx ejecuta los
# scripts de /docker-entrypoint.d en serie y ESPERA a que terminen, así que
# un bucle en primer plano impediría que nginx llegue a arrancar.
CERT=/etc/nginx/certs/server.crt
INTERVALO="${CERT_WATCH_INTERVAL:-300}"

huella() {
  # mtime + tamaño: cambia con cualquier renovación real.
  stat -c '%Y-%s' "$CERT" 2>/dev/null || echo "ausente"
}

(
  previa=$(huella)
  while sleep "$INTERVALO"; do
    actual=$(huella)
    [ "$actual" = "$previa" ] && continue
    previa=$actual
    # -t primero: un certificado a medio escribir no debe tumbar nginx.
    if nginx -t >/dev/null 2>&1; then
      nginx -s reload && echo "[cert-watch] certificado nuevo detectado: nginx recargado"
    else
      echo "[cert-watch] config/certificado inválido, recarga omitida"
    fi
  done
) &

echo "[cert-watch] vigilando $CERT cada ${INTERVALO}s para recargar en caliente"
