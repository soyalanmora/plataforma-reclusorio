# Runbook — réplica de PostgreSQL desfasada

Desde el 17/12/2026 todo SICOP lee y escribe en el primario; la réplica solo
atiende reportes (`GET /reportes/actividades`, `reporting-service`) y los
dashboards de auditoría y bitácora de Grafana. Una réplica desfasada ya no
rompe la captura, pero esos reportes muestran datos viejos.

## Síntomas

- `docker compose -f docker-compose.prod.yml ps`: `postgres-replica` en
  `(unhealthy)`. El healthcheck comprueba que exista el `walreceiver`
  conectado al primario, no solo que el puerto responda.
- El reporte de actividades o los dashboards de Grafana no muestran lo
  capturado en los últimos minutos/días.
- Logs de la réplica en bucle: `record with incorrect prev-link … waiting for WAL`.

## Diagnóstico

```bash
C="docker compose -f docker-compose.prod.yml"
$C exec postgres-replica sh -c 'PGPASSWORD=$POSTGRESQL_PASSWORD psql -h 127.0.0.1 -U $POSTGRESQL_USERNAME -d postgres -Atc \
  "select count(*) from pg_stat_wal_receiver where pid is not null; select now()-pg_last_xact_replay_timestamp();"'
$C logs --tail 20 postgres-replica
```

`0` en la primera consulta significa que no hay replicación. La segunda dice
cuánto hace que la réplica aplicó la última transacción (si no se ha escrito
nada en el primario, también crece: no es por sí sola señal de falla). Causa
típica: el primario se detuvo de forma no limpia, perdió WAL que la réplica
ya había recibido y las dos copias divergieron. La réplica NO se recupera sola.

## Reconstrucción (solo afecta a la réplica; el primario no se toca)

```bash
C="docker compose -f docker-compose.prod.yml"
$C stop postgres-replica && $C rm -f postgres-replica
docker volume rm reclusorio_postgres_replica_data
$C up -d postgres-replica
$C logs --tail 5 postgres-replica   # "started streaming WAL from primary"
```

Bitnami hace un `pg_basebackup` desde el primario al ver el volumen vacío
(segundos con ~100 MB). Los servicios reconectan solos a la réplica en la
siguiente consulta de reporte.

## Prevención

- PostgreSQL se detiene con `SIGINT` (apagado rápido y limpio) y 60 s de
  gracia (`stop_signal` / `stop_grace_period` en `docker-compose.prod.yml`).
  Con el `SIGTERM` de la imagen, PostgreSQL espera a que se desconecten todos
  los clientes y Docker lo mataba a los 10 s.
- No borrar ni recrear a mano el contenedor del primario con `docker rm -f`
  ni `docker kill`: usar `docker compose stop|restart postgres-primary`.

## Incidente 10–16/12/2026 (aún con Swarm)

El primario se reinició de forma no limpia el 10/12 a las 23:53 (despliegue de
observabilidad). La réplica divergió y estuvo 5 días y 15 horas sin replicar,
con el healthcheck `pg_isready` en "healthy". Mientras tanto la captura leía de
la réplica: "se guardó, pero … no se pudo asociar: X con id … no encontrado" y
lo recién capturado no aparecía en los listados. Se reconstruyó el 16/12 y
`reclusorio-service` pasó a leer del primario. El 17/12 todas las lecturas se
movieron al primario (`defaultMode: 'master'` en `@icms/database`) y el 18/12,
al migrar a Docker Compose, se cambió la señal de apagado de PostgreSQL.
Conviene revisar si hubo capturas duplicadas de usuarios que volvieron a
registrar algo que "no aparecía" entre el 10 y el 16/12.
