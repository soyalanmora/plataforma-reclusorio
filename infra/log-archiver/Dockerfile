# Archivador de logs (P14): Loki → bucket S3, cifrado con age.
# logcli fijo a la versión de Loki; rclone (cliente S3) del repo de Alpine.
ARG LOKI_VERSION=3.7.8

FROM grafana/logcli:${LOKI_VERSION} AS logcli

FROM alpine:3.20
RUN apk add --no-cache bash coreutils jq curl age rclone tzdata ca-certificates \
 && adduser -D -u 10001 archivador
COPY --from=logcli /usr/bin/logcli /usr/local/bin/logcli
COPY archivador.sh /usr/local/bin/archivador
RUN chmod 755 /usr/local/bin/archivador
USER archivador
ENTRYPOINT ["/usr/local/bin/archivador"]
CMD ["daemon"]
