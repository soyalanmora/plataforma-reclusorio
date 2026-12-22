# SICOP — Sistema de Control Penitenciario

Sistema penitenciario construido sobre la plataforma base **ICMS** de
microservicios (**NestJS + Nx**, monorepo pnpm) con frontend **Angular 22 +
Tailwind CSS 4**. Backend F0–F9 completo y verificado E2E; frontend F10
implementado (RF-UI, sesión de 30 min, revocación en tiempo real).

Fuentes de verdad del dominio: la **Especificación de Requerimientos
Funcionales v1.0** y el **Modelo de Datos Consolidado** del equipo. Plan y
trazabilidad: [`docs/PLAN-SICOP.md`](docs/PLAN-SICOP.md) y
[`docs/MATRIZ-RF-SICOP.md`](docs/MATRIZ-RF-SICOP.md).

## Arranque rápido (proyecto completo)

Requisitos: Docker Desktop (≥ 8 GB si levantas todo), Node ≥ 20, pnpm.

```bash
# 0) Dependencias y configuración
pnpm install
cp .env.example .env

# 1) BACKEND — infra + los 5 servicios que usa SICOP
docker compose -f docker-compose.dev.yml up -d \
  postgres-primary postgres-replica redis rabbitmq minio \
  auth-service gateway-service reclusorio-service \
  notification-service realtime-service

#    Espera a que respondan (la primera vez compilan dentro del contenedor):
#    curl localhost:3000/health  localhost:3001/health  localhost:3010/health
#    En el primer arranque crea la BD del dominio si no existe:
#    docker exec -e PGPASSWORD=icms icms-postgres-primary \
#      psql -U icms -d icms -c "CREATE DATABASE reclusorio OWNER icms;"
#    (esquema y las 284 semillas de catálogo se generan solos al arrancar)

# 2) FRONTEND — proyecto Angular CLI independiente
cd apps/reclusorio-web
pnpm start                 # ng serve → http://localhost:4200
```

El dev server del front ya trae proxy (`proxy.conf.json`): `/api` → gateway
(:3000) y `/socket.io` → realtime (:3009). No hay que configurar nada más.

### Superusuario (sembrado automáticamente)

El acceso es con **nombre de usuario** y contraseña (no con correo). Con
`SEED_ADMIN_ENABLED=true` (ya viene en `docker-compose.dev.yml` y en
`.env.example`), el auth-service crea/actualiza al arrancar el
**superusuario** (rol `superadmin`) con los **27 permisos**:

```
usuario:    admin
contraseña: Reclusorio#Dev2026
```

El superusuario es la cuenta de rescate: restablece contraseñas olvidadas
desde `/usuarios`, no se puede desactivar ni perder los permisos de
administración, y solo otro superusuario puede modificarlo. Si él mismo
olvida su contraseña, arrancar una vez el auth-service con
`SEED_ADMIN_RESET_PASSWORD=true` la regresa a `SEED_ADMIN_PASSWORD`.

Todo usuario creado desde `/usuarios` (o al que se le restablece la
contraseña) recibe una **contraseña temporal**: al ingresar se le lleva a
`/cambiar-password` y el backend responde `403 PASSWORD_CHANGE_REQUIRED` a
cualquier otra ruta hasta que la cambie.

Entra en **http://localhost:4200**. El menú lateral se construye con los
permisos del JWT: si quitas un permiso, el módulo desaparece (RF-SEG-001).
Los demás usuarios se crean desde el módulo `/usuarios` (`POST
/api/v1/users`, requiere `users:write`). El registro público
`/api/v1/auth/register` fue eliminado. En producción, `Reclusorio#Dev2026`
jamás: el superusuario se siembra con una contraseña fuerte propia.

### Comandos útiles

```bash
pnpm docker:dev                      # TODO en Docker (los 5 servicios de SICOP + infra)
pnpm infra:up && pnpm serve          # alternativa: infra Docker + servicios en host
npx nx build reclusorio-web          # build de producción del front
npx nx build|test <servicio>         # por servicio; pnpm lint para todo
pnpm migration:generate -d apps/reclusorio-service/src/data-source.ts src/migrations/X
```

> Servicios en host (opción híbrida): exporta
> `JWKS_URI=http://localhost:3001/.well-known/jwks.json` o los tokens RS256
> se rechazan (en Docker ya viene en el compose).

## Despliegue a producción (Docker Compose)

Un solo comando en el servidor (requiere Docker con el plugin Compose v2):

```bash
git clone <repo> && cd plataforma-reclusorio
./scripts/deploy.sh
```

La primera corrida crea `.env` desde `.env.docker.example` y se detiene para
que **cambies los secretos** (`JWT_SECRET`, `POSTGRES_PASSWORD`,
`RABBITMQ_PASSWORD`, `S3_ACCESS_KEY/SECRET_KEY`). Después construye las
imágenes (5 servicios + frontend) y levanta `docker-compose.prod.yml` como el
proyecto de Compose `reclusorio`. El archivo cifrado de logs (P14) es
opcional: se activa al poner `LOG_ARCHIVE_*` en `.env` y las llaves del bucket
en `./secrets/` ([docs/ARCHIVO-LOGS.md](docs/ARCHIVO-LOGS.md)); sin eso el
script avisa y los logs solo quedan los 90 días de Loki.

**Servidor sin salida a internet desde Docker** (sicop.io, tras VPN): el
build no puede instalar dependencias ahí. Se construye en otra máquina con
Docker e internet, en el mismo commit que el servidor, y se cargan las imágenes
por SSH; luego se levanta sin construir:

```bash
./scripts/enviar-imagenes.sh usuario@sicop.io       # en tu máquina
./scripts/deploy.sh --sin-build                     # en el servidor
```

Si solo cambió el front, se manda únicamente su imagen (~90 MB en vez de
~3.8 GB): `./scripts/enviar-imagenes.sh usuario@sicop.io /opt/plataforma-reclusorio reclusorio-web`.
Una pestaña abierta desde antes del despliegue se recarga sola al navegar
(`core/version-nueva.ts`), porque los `chunk-*.js` viejos ya no existen.

Los mapas necesitan `MAPBOX_ACCESS_TOKEN=pk.*` en `.env`: el script genera con
él `apps/reclusorio-web/public/mapbox-config.js` (fuera de Git) antes de
construir la imagen del frontend. Sin token la app funciona, pero los paneles
de mapa muestran un aviso en lugar de dibujarse.

Qué queda corriendo:

- **`reclusorio-web`** (nginx) — ÚNICO servicio expuesto (80→443). Sirve la
  SPA Angular y proxyea `/api` → gateway y `/socket.io` → realtime dentro de
  la red interna de Docker (mismo contrato que `proxy.conf.json` en dev). TLS:
  el servicio **`certbot`** emite y renueva el certificado de Let's Encrypt
  para `ACME_DOMAINS` (o para la IP con `ACME_IP`) por el reto http-01; hasta
  que lo emite, nginx arranca con un autofirmado. `SERVER_NAME` es el dominio
  canónico: otros Host se redirigen a él.
- Los 5 servicios de SICOP + postgres (primario y réplica), Redis,
  RabbitMQ y MinIO, sin puertos publicados al exterior.
- Las BD (incluida `reclusorio`) se crean solas al inicializar postgres
  (`infra/postgres/initdb`, montado en el contenedor); esquema y
  semillas de catálogo se generan al arrancar el servicio.

Primer despliegue: sembrar el superusuario (`SEED_ADMIN_ENABLED=true`,
`SEED_ADMIN_USERNAME` y una `SEED_ADMIN_PASSWORD` fuerte, nunca la de
desarrollo) y crear al resto desde el módulo `/usuarios`. Ya no existe el
registro público `POST /api/v1/auth/register`. Operación diaria:
`docker compose -f docker-compose.prod.yml ps` y `... logs -f <servicio>`;
re-desplegar = `git pull` y volver a correr el script (Compose solo recrea los
contenedores que cambiaron; cada uno se reinicia con un corte de segundos).

**Migrar un servidor que venía de Swarm** (sicop.io se migró así el
18/12/2026): el script se detiene mientras exista el stack `reclusorio`. Los
volúmenes (`reclusorio_*`) se conservan y Compose los reutiliza con el mismo
nombre. Para no repetir el apagado sucio del 10/12/2026 (Swarm detiene
PostgreSQL con SIGTERM y lo mata a los 10 s):

```bash
docker compose -f docker-compose.prod.yml build      # con el stack aún en línea (o enviar-imagenes.sh)
for s in gateway-service auth-service reclusorio-service notification-service \
         realtime-service reclusorio-web grafana; do
  docker service scale reclusorio_$s=0 --detach=false  # nadie conectado a la BD
done
docker exec $(docker ps -qf name=reclusorio_postgres-primary) sh -c \
  'PGPASSWORD=$POSTGRESQL_PASSWORD psql -h 127.0.0.1 -U $POSTGRESQL_USERNAME -d postgres -c CHECKPOINT'
docker service scale reclusorio_postgres-replica=0 reclusorio_postgres-primary=0 --detach=false
docker stack rm reclusorio                            # espera a que se vaya la red reclusorio_icms
./scripts/deploy.sh                                   # --sin-build si las imágenes se enviaron
```

Si había archivo de logs, copia antes las llaves del bucket desde el
contenedor del archivador (`/run/secrets/`) a `./secrets/`: los secretos de
Swarm no se pueden leer de otra forma. En Compose PostgreSQL ya se detiene con
SIGINT (apagado rápido y limpio) y 60 s de gracia.

### Trazabilidad: quién hizo qué

- **Bitácora del dominio** (`GET /api/v1/bitacora`): cada alta, modificación,
  confirmación/descarte o asociación quitada queda con usuario, fecha, IP,
  `correlationId` y los valores antes/después. Filtros: `entidad`,
  `idRegistro`, `idUsuario`, `accion`, `desde`, `hasta`.
- **Auditoría de seguridad** (`GET /api/v1/audit`): logins, sesiones,
  contraseñas y administración de usuarios.
- Ambas requieren el permiso `auditoria:consultar` (módulo "Auditoría y
  bitácora" en `/usuarios`).
- **Logs de peticiones**: cada línea JSON trae `userId`, `username` y
  `correlationId`. En producción, Grafana Alloy los manda a Loki (retención
  `LOKI_RETENTION`, 90 días por defecto) y se consultan en
  **https://<servidor>/grafana/** (usuario `GRAFANA_ADMIN_USER`, contraseña
  `GRAFANA_ADMIN_PASSWORD` del `.env`), dashboard **Trazabilidad**: filtros
  por servicio, usuario, correlation ID y ruta. Con el `correlationId` que
  devuelve cualquier respuesta o error se sigue una petición por todos los
  servicios.
- **Auditoría y bitácora en Grafana**: dashboards **Auditoría de seguridad** y
  **Bitácora del dominio** (antes/después, filtro por `correlationId`). Grafana
  lee de la réplica con el usuario `grafana_lector` (contraseña
  `GRAFANA_DB_PASSWORD`), que solo puede hacer SELECT sobre esas tablas y sobre
  `users(id, username, nombre)`; lo crea `infra/postgres/grafana-lector.sh`.
- **Archivo cifrado de logs** (opcional, con `LOG_ARCHIVE_*` en `.env`): el
  servicio `log-archiver` copia cada día los logs del día anterior, cifrados
  con la llave pública del custodio, a un bucket S3 externo donde se
  conservan 1 año ([docs/ARCHIVO-LOGS.md](docs/ARCHIVO-LOGS.md)).

### Base de datos: primario y réplica

Todos los servicios leen y escriben en el **primario**, así cada pantalla ve
al instante lo que se acaba de guardar. La **réplica** (streaming) solo atiende
reportes y consultas pesadas, pedidas explícitamente con `consultarEnReplica()`
de `@icms/database`: el reporte consolidado de actividades
(`GET /reportes/actividades`), los reportes de `reporting-service` y los
dashboards de auditoría y bitácora de Grafana. La población por centro del
dashboard y el mapa lee del primario para reflejar al instante cada ingreso
o libertad. Si la réplica deja de replicar (su healthcheck lo detecta), se
reconstruye sin tocar el primario: [docs/RUNBOOK-REPLICA.md](docs/RUNBOOK-REPLICA.md).

## Arquitectura

```
 Navegador ──▶ reclusorio-web (:4200, Angular 22)
                 │  /api (proxy)                 │ /socket.io (proxy)
                 ▼                               ▼
        gateway-service (:3000)          realtime-service (:3009)
        único punto público HTTP         WebSocket: session.revoked
                 │
   ┌─────────────┼──────────────────┐
   ▼             ▼                  ▼
 auth (:3001)  reclusorio (:3010)  notification (:3005)
 sesiones 30m  TODO el dominio     bandeja del usuario
 Redis+JWKS    BD `reclusorio`     BD `icms_notification`
```

| Pieza | Puerto | Responsabilidad |
| --- | --- | --- |
| `apps/reclusorio-web` | 4200 | Frontend Angular 22 + Tailwind 4 (proyecto Angular CLI completo, estilo `ng new`): login, layout privado, sidebar por permisos, aviso de expiración a 5 min, módulos de personas/actividades/elementos/incidencias/catálogos/notificaciones/cuenta. |
| `gateway-service` | 3000 | Única entrada pública: enruta (incluye los prefijos del dominio → :3010), rate limit, JWT preliminar, correlationId. |
| `auth-service` | 3001 | Login (argon2id), JWT RS256 + JWKS, sesión/refresh de 30 min renovables en Redis con rotación, cambio de contraseña, auditoría con IP. |
| `reclusorio-service` | 3010 | TODO el dominio (BD `reclusorio`): personas, domicilios, elementos, ingresos/libertades, movimientos, audiencias, traslados, incidencias, archivos (MinIO + SHA-256 + exclusividad), 17 catálogos con semillas completas. |
| `notification-service` | 3005 | Bandeja `user_notifications`: listar, buscar, paginar, marcar leída. |
| `realtime-service` | 3009 | WebSocket (socket.io): consume `session.revoked` y lo emite a la sala `user:{id}` — el front cierra la sesión al instante (RF-SES-009). |
| resto (`configuration`, `core-domain`, `reporting`, `integration`, `file`, `scheduler`) | 3002–3008 | Servicios de la plataforma base; no participan en el flujo de SICOP hoy. |

Librerías compartidas en `libs/` (`@icms/*`): errores RFC 9457
(`application/problem+json`), guards de permisos, TypeORM (primario +
réplica solo para reportes),
mensajería RabbitMQ (outbox/inbox), idempotencia, paginación estándar.
Swagger de cada servicio en `/api/docs`; rutas de negocio bajo `/api/v1/...`.

## Convenciones del proyecto

- Validación en dos capas; **el backend es la autoridad** (RF-GEN-004).
- Catálogos por UUID, nunca texto; usados → desactivar, jamás borrar.
- `edad` SIEMPRE calculada, nunca persistida (RF-GEN-008).
- Archivos: exactamente UNA referencia de entidad (CHECK + backend, RF-ARC-003).
- Dedup de catálogos ignora espacios/mayúsculas/acentos (RF-CAT-006).
- Permisos `modulo:accion` en claims del JWT; cada endpoint usa
  `@RequirePermissions(...)`; el front solo decide qué MOSTRAR.
- Commits en español con prefijo de fase; verificar E2E antes de push.
- Decisiones pendientes del equipo (P1–P7): ver
  [`docs/PLAN-SICOP.md`](docs/PLAN-SICOP.md) §4 — no se asumen.

## Estructura del repositorio

```
apps/
  reclusorio-web/         # frontend Angular 22 (angular.json + package.json propios)
  reclusorio-service/     # dominio completo de SICOP (NestJS)
  gateway-service/        # entrada pública
  auth-service/           # identidad y sesión de 30 min
  notification-service/   # bandeja de notificaciones
  realtime-service/       # WebSocket de revocación
  ...                     # resto de la plataforma base (3002–3008)
libs/                     # núcleo compartido (@icms/*)
infra/                    # docker-compose de infraestructura
docs/                     # PLAN-SICOP.md · MATRIZ-RF-SICOP.md · guías
docker-compose.dev.yml    # dev: infra + servicios con hot-reload
docker-compose.prod.yml   # prod: SICOP con imágenes compiladas (scripts/deploy.sh)
CLAUDE.md                 # contexto del proyecto para nuevas sesiones
```
