# syntax=docker/dockerfile:1
# =====================================================================
# Imagen de PRODUCCIÓN del frontend — build Angular + nginx con TLS.
#   docker build -f apps/reclusorio-web/Dockerfile -t icms/reclusorio-web .
# (contexto = raíz del monorepo: necesita pnpm-lock.yaml y libs de Nx)
#
# El nginx cumple en producción el papel del proxy.conf.json de dev:
#   /api        → gateway-service:3000
#   /socket.io  → realtime-service:3009 (WebSocket)
#   resto       → estáticos Angular con fallback a index.html
# TLS: certificado real de Let's Encrypt para el dominio (SERVER_NAME),
# emitido y renovado por el servicio `certbot` de docker-compose.prod.yml.
# Al arrancar sin certificado genera uno autofirmado como puente
# (ver nginx/40-cert-autofirmado.sh) y lo sustituye en caliente
# (ver nginx/41-recarga-cert.sh).
# =====================================================================
ARG NODE_IMAGE=node:22-bookworm-slim

# ---------- Stage 1: build Angular ----------
FROM ${NODE_IMAGE} AS build
RUN corepack enable
WORKDIR /workspace

# Cachea la instalación: manifests del workspace + lockfile.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/reclusorio-web/package.json apps/reclusorio-web/
RUN pnpm install --frozen-lockfile

COPY . .
RUN ./node_modules/.bin/nx build reclusorio-web --configuration=production

# ---------- Stage 2: nginx ----------
FROM nginx:1.27-alpine AS runtime

# openssl para el certificado autofirmado de respaldo.
RUN apk add --no-cache openssl

# Plantilla: el entrypoint oficial la renderiza con envsubst (SERVER_NAME)
# en /etc/nginx/conf.d/default.conf al arrancar.
RUN rm -f /etc/nginx/conf.d/default.conf
COPY apps/reclusorio-web/nginx/default.conf.template /etc/nginx/templates/default.conf.template
# El entrypoint oficial de nginx ejecuta los scripts de /docker-entrypoint.d.
#   40 → certificado de arranque autofirmado (puente hasta el real)
#   41 → recarga en caliente cuando certbot renueva (cada ~2 días)
COPY --chmod=755 apps/reclusorio-web/nginx/40-cert-autofirmado.sh /docker-entrypoint.d/
COPY --chmod=755 apps/reclusorio-web/nginx/41-recarga-cert.sh /docker-entrypoint.d/

# Webroot del reto ACME http-01 (se monta como volumen compartido con certbot).
RUN mkdir -p /var/www/certbot

COPY --from=build /workspace/apps/reclusorio-web/dist/reclusorio-web/browser/ /usr/share/nginx/html/
# Los workers de nginx corren como usuario `nginx`: cualquier archivo que
# llegue sin permiso de lectura para "otros" (p. ej. mapbox-config.js, que
# el despliegue genera fuera de Git) se sirve como 403 en vez de 200.
RUN chmod -R a+rX /usr/share/nginx/html

EXPOSE 80 443
