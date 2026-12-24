# SICOP — Sistema de Control Penitenciario

Monorepo Nx + pnpm con 11 microservicios NestJS. Es un proyecto REAL construido
sobre una plataforma base reutilizable; el dominio vive en `apps/reclusorio-service`.

## Fuentes de verdad (NO desviarse de ellas)

1. **Especificación de Requerimientos Funcionales v1.0** y **Modelo de Datos
   Consolidado** (documentos Word del equipo). Regla dura: NO agregar tablas,
   campos ni valores de catálogo de dominio no aprobados; nombres de tablas y
   columnas EXACTOS al modelo (camelCase: `idPersona`, `primerNombre`...).
2. `docs/PLAN-SICOP.md` — plan de fases y decisiones técnicas.
3. `docs/MATRIZ-RF-SICOP.md` — trazabilidad RF → código → verificación.
4. Ante contradicción o vacío: registrar la decisión pendiente, NO asumir.

## Estado actual (backend COMPLETO, verificado E2E)

- **F0–F9 terminadas**: esquema completo (33 tablas, 284 valores de catálogo
  sembrados), catálogos administrables/fijos, personas + domicilios + padrón de
  elementos, actividades (ingresos/movimientos/audiencias/traslados),
  incidencias, archivos (MinIO + SHA-256 + exclusividad), sesión de 30 min con
  revocación en tiempo real (WebSocket), bandeja de notificaciones, matriz RF.
- **F10 frontend hecho**: `apps/reclusorio-web` — **Angular 22 + Tailwind CSS 4**
  (P8 resuelta por el equipo). Login, layout privado, sidebar por permisos del
  JWT, aviso de expiración a 5 min con extensión, logout forzado por WebSocket
  (`session.revoked`), módulos personas/actividades/elementos/incidencias/
  catálogos/notificaciones/cuenta, errores problem+json. Proyecto Angular CLI
  completo (angular.json + package.json propios, estilo `ng new`): levantar con
  `pnpm --filter reclusorio-web start` o `cd apps/reclusorio-web && pnpm start`
  (:4200, proxy `/api`→gateway :3000 y `/socket.io`→:3009).
- **Catálogos que NO están en el backend** (son texto libre en el modelo, P9 y
  P13): país/estado/municipio en `public/catalogos/ubicaciones.json` (INEGI para
  México — 32 entidades y 2 478 municipios — y Wikidata para el resto, sin
  municipios extranjeros) y nacionalidad/ocupación en
  `core/persona-opciones.data.ts` (gentilicios de Wikipedia; CIUO-08 vía ESCO).
  Se regeneran con `python3 tools/catalogos/generar-catalogos.py`; los selects
  siguen admitiendo captura manual.
- **Adscripciones (P15, 22/12/2026)**: catálogo administrable `adscripciones`
  FUERA del modelo v1.0; `elementos.idAdscripcion` reemplazó al texto libre
  `adscripcion` (migración `1786900000000`). No hay catálogo oficial público.
- **Recordatorio de audiencias (P16, 22/12/2026)**: tablas técnicas
  `configuracion` y `alertas_audiencia` FUERA del modelo (migración
  `1787000000000`). Un cron (`@nestjs/schedule`) en reclusorio-service corre
  cada minuto y difunde «Audiencia próxima» a todos los usuarios; un admin lo
  ajusta en `/alertas` (1 a 3 avisos, por defecto 1 día antes). El reporte de
  actividades se exporta a Excel (`/reportes/actividades/excel`, sin IDs).
- **Sin conexión (P17, 23/12/2026)**: borradores automáticos y cola de envíos
  pendientes en el navegador (IndexedDB, `core/sin-conexion/`), sin tablas
  nuevas. Formularios de persona, domicilio, actividades e incidencias; se
  envían solos al volver la red, solo con el mismo usuario. Las altas del
  dominio aceptan `Idempotency-Key` (`@AltaIdempotente()`, 7 días) para que un
  reintento no duplique. Los archivos no se guardan sin conexión.
- **Pendientes P1–P7** (decisiones del equipo, ver PLAN): listados faltantes de
  3 catálogos, valores ENUM Gender/MaritalStatus, baja de personas, políticas
  de archivos y contraseñas. P5 (bitácora de dominio) APROBADA 25/09/2026.

## Arquitectura (lo esencial)

- **Producción = Docker Compose** (`docker-compose.prod.yml`, proyecto
  `reclusorio`, `./scripts/deploy.sh`); Swarm se retiró el 17/12/2026 y
  sicop.io se migró el 18/12/2026 (repo en `/opt/plataforma-reclusorio`). Solo
  80/443 publicados (nginx de `reclusorio-web`). Archivador de logs opcional
  (perfil `archivo-logs`, se activa con `LOG_ARCHIVE_*` en `.env` y llaves en
  `./secrets/`, fuera de git); sicop.io aún no lo tiene. Réplica desfasada →
  `docs/RUNBOOK-REPLICA.md`.
- **BD: todo al primario** (`defaultMode: 'master'` en `@icms/database`). La
  réplica SOLO para reportes y consultas pesadas, pedida explícitamente con
  `consultarEnReplica(dataSource, db => ...)`; hoy: `GET /reportes/actividades`,
  `reporting-service` y los dashboards de Grafana. La población por centro
  (dashboard y mapa) va al primario por decisión del equipo. No usar la
  réplica para leer lo recién escrito.
- `apps/reclusorio-service` (:3010, BD `reclusorio`) — TODO el dominio.
- `apps/auth-service` (:3001, BD `icms_auth`) — login/refresh/sesiones Redis/
  auditoría/JWKS. Access token RS256 10m; sesión/refresh 30m (RF-SES-002).
- `apps/notification-service` (:3005) — bandeja `user_notifications`.
- `apps/realtime-service` (:3009) — WebSocket; consume `session.revoked` y
  emite a la sala `user:{id}` (RF-SES-009).
- `apps/gateway-service` (:3000) — única entrada pública; enruta también los
  prefijos del dominio (`/api/v1/personas|catalogos|elementos|incidencias|
  archivos|audiencias|traslados|ingresos-egresos|movimientos` → :3010).
- `apps/reclusorio-web` (:4200) — frontend Angular 22 + Tailwind 4; consume
  SOLO el gateway (HTTP) y el realtime (WebSocket).
- Libs compartidas en `libs/` (@icms/*): errores RFC 9457, guards, outbox/inbox,
  idempotencia, paginación. Swagger por servicio en `/api/docs`; rutas `/api/v1`.
- Permisos: claims `permissions` en el JWT (`modulo:accion`, p.ej.
  `personas:crear`); cada endpoint usa `@RequirePermissions(...)`. Se
  administran desde el módulo `/usuarios` del frontend (alta, permisos por
  módulo, contraseñas, activar/desactivar — requiere `users:read`/`users:write`/
  `permissions:write`); cambiar permisos revoca sesiones para refrescar el JWT.
  El catálogo único vive en `CATALOGO_PERMISOS` (auth-service users.module.ts).
- Acceso por **nombre de usuario** (`users.username`, minúsculas), no correo;
  `users.nombre` (opcional, máx. 150) identifica a la persona y viaja en el JWT.
  Superusuario semilla (`DevAdminSeeder`, opt-in por `SEED_ADMIN_ENABLED=true`):
  `admin` / `Reclusorio#Dev2026`, rol `superadmin`, 27 permisos; es la cuenta
  de rescate (no se desactiva, solo otro superusuario lo modifica;
  `SEED_ADMIN_RESET_PASSWORD=true` restablece su contraseña al arrancar).
  En producción, contraseña fuerte propia, nunca la de dev.
- Trazabilidad: tabla técnica `bitacora` (reclusorio, fuera del modelo) con
  antes/después de cada cambio del dominio, escrita por `BitacoraSubscriber` en
  la misma transacción; `GET /bitacora` y `GET /audit` (auth) piden
  `auditoria:consultar`. Logs pino con `userId`/`username`/`correlationId`;
  Grafana Alloy (Promtail llegó a EOL) los manda a Loki 3 (90 días) y se ven
  en Grafana 13 (`/grafana/`): dashboards Trazabilidad, Auditoría y Bitácora
  (estos dos leen PostgreSQL con `grafana_lector`, solo SELECT, réplica);
  `log-archiver` (P14) los copia a diario, cifrados con age, al bucket
  externo `penal` (1 año) — `docs/ARCHIVO-LOGS.md`. En `pnpm docker:dev`
  también: Grafana :3200 (admin/admin) y archivador opcional
  (`--profile archivo-logs`, carpeta `sicop/logs-dev`).
- Alta y restablecimiento de contraseña dejan `must_change_password=true`:
  el JWT lleva `mustChangePassword` y el `JwtAuthGuard` responde 403
  `PASSWORD_CHANGE_REQUIRED` salvo en rutas `@AllowPendingPasswordChange()`;
  el front manda a `/cambiar-password`. `POST /auth/register` eliminado.

## Comandos

```bash
pnpm docker:dev            # infra + servicios (hot-reload) — Docker Desktop ≥8GB
pnpm infra:up && pnpm serve  # alternativa: infra en docker, servicios en host
./scripts/deploy.sh        # PRODUCCIÓN en el servidor (Docker Compose)
./scripts/enviar-imagenes.sh usuario@servidor  # sicop.io: su Docker no tiene internet;
                           # build aquí + docker load allá, luego deploy.sh --sin-build
npx nx build|test <svc>    # por servicio; pnpm lint para todo
pnpm migration:generate -d apps/reclusorio-service/src/data-source.ts src/migrations/X
```

Al correr servicios en host: exportar `JWKS_URI=http://localhost:3001/.well-known/jwks.json`
(sin él, los tokens RS256 se rechazan — en Docker ya viene en el compose).

## Convenciones del proyecto

- Validación en dos capas; el backend es la autoridad (RF-GEN-004).
- Catálogos por UUID, nunca texto; usados → desactivar, jamás borrar.
- `edad` SIEMPRE calculada, nunca persistida. Sin baja de personas (P4 bloqueado).
- Dedup de catálogos ignora espacios/mayúsculas/acentos (fn `normalizar`).
- Archivos: exactamente UNA referencia de entidad (CHECK + backend).
- Commits en español con prefijo de fase; verificar E2E antes de push.
