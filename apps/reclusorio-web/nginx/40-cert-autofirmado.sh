#!/bin/sh
# Certificado de ARRANQUE (autofirmado) si no hay uno real en /etc/nginx/certs.
#
# Su único trabajo es que nginx pueda levantar el listener 443 para que el
# servicio `certbot` consiga el certificado de verdad por http-01 (puerto 80).
# En cuanto certbot publica el par real aquí, este script ya no lo toca y
# 41-recarga-cert.sh hace que nginx lo empiece a usar.
#
# El SAN es obligatorio: los navegadores modernos IGNORAN por completo el CN
# (Chrome desde la v58), así que un certificado sin subjectAltName da
# ERR_CERT_COMMON_NAME_INVALID aunque se importe como confiable.
set -e

CERT_DIR=/etc/nginx/certs
CN="${SERVER_NAME:-reclusorio.local}"

if [ -f "$CERT_DIR/server.crt" ] && [ -f "$CERT_DIR/server.key" ]; then
  echo "[cert] Usando certificado existente en $CERT_DIR"
  exit 0
fi

# Si SERVER_NAME es una IP literal el SAN debe ser de tipo IP:, no DNS:.
if echo "$CN" | grep -qE '^[0-9]{1,3}(\.[0-9]{1,3}){3}$'; then
  SAN="IP:$CN"
elif echo "$CN" | grep -q ':'; then
  SAN="IP:$CN"           # IPv6 literal
else
  SAN="DNS:$CN"
fi

mkdir -p "$CERT_DIR"
openssl req -x509 -nodes -newkey rsa:2048 -days 825 \
  -subj "/CN=$CN/O=Plataforma Reclusorio" \
  -addext "subjectAltName=$SAN" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -addext "keyUsage=critical,digitalSignature,keyEncipherment" \
  -addext "extendedKeyUsage=serverAuth" \
  -keyout "$CERT_DIR/server.key" -out "$CERT_DIR/server.crt" 2>/dev/null
chmod 600 "$CERT_DIR/server.key"
chmod 644 "$CERT_DIR/server.crt"
echo "[cert] Autofirmado TEMPORAL generado (CN=$CN, SAN=$SAN)."
echo "[cert] El navegador lo rechazará: es solo el puente hasta que certbot emita el real."
