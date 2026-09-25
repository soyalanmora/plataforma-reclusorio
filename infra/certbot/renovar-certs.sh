#!/bin/sh
# =====================================================================
# Certificado TLS real — emisión + renovación continua.
#
# Con ACME_DOMAINS (p. ej. "sicop.io,www.sicop.io") se emite un certificado
# normal de dominio (90 días); el primer dominio da nombre al linaje. Sin
# ACME_DOMAINS se cae al modo IP (ACME_IP) descrito abajo.
#
# Let's Encrypt emite certificados para direcciones IP (sin dominio) desde
# enero de 2026, con dos condiciones que marcan todo el diseño:
#   1. Obligan al perfil 'shortlived' → 160 h de validez (~6.6 días).
#   2. Solo admiten los retos http-01 y tls-alpn-01 (dns-01 no aplica,
#      no hay zona DNS que firmar).
# Se usa http-01 por webroot: nginx ya escucha en el 80 y sirve
# /.well-known/acme-challenge/ desde el volumen compartido, así que no hay
# que parar nada para renovar.
#
# Con 160 h de validez la renovación NO puede ser un cron mensual: certbot
# renueva cuando queda menos de 1/3 de vida (~53 h) y este bucle le da la
# oportunidad cada 6 h, o sea ~9 intentos dentro de la ventana. Si uno falla
# (red, CA caída) quedan 8 más antes de que el certificado expire.
# =====================================================================
set -u

DOMINIOS="${ACME_DOMAINS:-}"
IP="${ACME_IP:-}"
if [ -n "$DOMINIOS" ]; then
  NOMBRE="${DOMINIOS%%,*}"
  PERFIL=""
elif [ -n "$IP" ]; then
  NOMBRE="$IP"
  PERFIL="--preferred-profile shortlived"   # obligatorio para certificados de IP
else
  echo "[certbot] define ACME_DOMAINS (dominio) o ACME_IP (IP pública)" >&2
  exit 1
fi
WEBROOT="${ACME_WEBROOT:-/var/www/certbot}"
DESTINO="${ACME_DESTINO:-/certs-nginx}"
INTERVALO="${ACME_RENEW_INTERVAL:-21600}"      # 6 h
LIVE="/etc/letsencrypt/live/$NOMBRE"

if [ "${ACME_STAGING:-0}" = "1" ]; then
  SERVIDOR="--staging"
  echo "[certbot] MODO STAGING: el certificado NO será de confianza."
else
  SERVIDOR=""
fi

if [ -n "${ACME_EMAIL:-}" ]; then
  CUENTA="--email $ACME_EMAIL"
else
  CUENTA="--register-unsafely-without-email"
fi

mkdir -p "$WEBROOT" "$DESTINO"

# Copia el par al volumen que lee nginx SOLO si cambió. Importante: nginx
# recarga al detectar un mtime distinto, así que copiar en cada vuelta
# provocaría una recarga inútil cada 6 h.
publicar() {
  [ -f "$LIVE/fullchain.pem" ] || return 0
  if cmp -s "$LIVE/fullchain.pem" "$DESTINO/server.crt"; then
    return 0
  fi
  # Escritura atómica: nginx no debe poder leer un .crt a medio copiar.
  cp "$LIVE/fullchain.pem" "$DESTINO/.server.crt.tmp"
  cp "$LIVE/privkey.pem"   "$DESTINO/.server.key.tmp"
  chmod 644 "$DESTINO/.server.crt.tmp"
  chmod 600 "$DESTINO/.server.key.tmp"
  mv "$DESTINO/.server.crt.tmp" "$DESTINO/server.crt"
  mv "$DESTINO/.server.key.tmp" "$DESTINO/server.key"
  echo "[certbot] certificado publicado para nginx ($(date -u '+%Y-%m-%d %H:%M:%SZ'))"
  openssl x509 -in "$DESTINO/server.crt" -noout -subject -issuer -enddate 2>/dev/null || true
}

emitir() {
  if [ -n "$DOMINIOS" ]; then
    echo "[certbot] emitiendo certificado para $DOMINIOS..."
    IDENTIDAD="--domains $DOMINIOS"
  else
    echo "[certbot] emitiendo certificado para la IP $IP (perfil shortlived)..."
    IDENTIDAD="--ip-address $IP"
  fi
  certbot certonly \
    --non-interactive --agree-tos $CUENTA $SERVIDOR \
    $PERFIL $IDENTIDAD \
    --cert-name "$NOMBRE" \
    --key-type ecdsa \
    --webroot --webroot-path "$WEBROOT"
}

renovar() {
  # --cert-name: renovar solo el linaje en uso, no los que queden viejos.
  certbot renew \
    --non-interactive --cert-name "$NOMBRE" \
    $PERFIL \
    --webroot --webroot-path "$WEBROOT"
}

while true; do
  if [ -f "$LIVE/fullchain.pem" ]; then
    renovar || echo "[certbot] la renovación falló; se reintenta en ${INTERVALO}s"
  else
    emitir  || echo "[certbot] la emisión falló; se reintenta en ${INTERVALO}s"
  fi
  publicar
  sleep "$INTERVALO"
done
