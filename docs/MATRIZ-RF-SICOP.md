# Matriz de trazabilidad RF → implementación → verificación

Sistema de Control Penitenciario. Conforme al mandato §22.12 de la
Especificación de Requerimientos Funcionales v1.0.

Rutas relativas a `apps/`. Verificación: **E2E** = probado en vivo contra
Postgres/Redis/RabbitMQ/MinIO reales; **UT** = prueba unitaria; **BD** =
restricción verificada en la base de datos.

| RF | Implementación | Verificación |
|---|---|---|
| RF-SEG-001 | Permisos en JWT (`users.permissions` → claims); el frontend construye el menú con ellos | E2E (claims presentes en token) |
| RF-SEG-002/003 | `JwtAuthGuard` + `RolesGuard` + `PermissionsGuard` globales; `@RequirePermissions('modulo:accion')` en cada endpoint | E2E: POST sin permiso → 403 y cero filas |
| RF-GEN-001 | UUID v7 en todas las PKs (`@BeforeInsert`) | E2E |
| RF-GEN-002 / RF-CAT-010 | Tablas operativas guardan UUID de catálogo (FKs) | E2E + BD |
| RF-GEN-003 / RF-CAT-004 | Sin DELETE físico; `activo=false` | E2E |
| RF-GEN-004 | Validación DTO backend + reglas en services (autoridad final); QA 03/09 (reemplaza al 31/08): `fechaNacimiento` no admite fechas futuras — hoy sí se permite (`validarFechaNacimiento` en crear y modificar); `numeroTelefono` acotado a 10 dígitos (DTOs) | E2E (futura → 422; teléfono >10 → 400) |
| RF-GEN-005 | Errores RFC 9457 `application/problem+json` sin detalles internos | E2E + UT plataforma |
| RF-GEN-006 | 5 tablas asociativas con PK compuesta | BD + E2E |
| RF-GEN-007 / RF-ELE-001..005 | `GET /elementos/coincidencias` (número → nombre y/o `idAdscripcion`), alta condicionada, asociaciones sin duplicar; QA 31/08: catálogo DERIVADO `GET /elementos/adscripciones`, **reemplazado (P15, 22/12/2026)** por el catálogo administrable `adscripciones` (`elementos.idAdscripcion`, solo valores activos en altas/cambios, nombre en las respuestas) con select en el módulo Elementos y en el buscador de elementos | E2E 22/12: 18/18 por API (alta, dedup, búsqueda, cambio, desactivación con histórico, quitar, validaciones, bitácora); migración probada con datos (variantes unificadas + `down`) y `schema:log` sin diferencias |
| RF-GEN-008 | `Persona.edad` getter calculado; sin columna. QA 31/08: edad visible EN VIVO al capturar la fecha (`persona-form`) y respaldo calculado en cliente (`core/edad.ts`) en listado y detalle | UT + E2E (edad 36 en alta, listado y detalle) |
| RF-GEN-009 / RF-ARC-003 | Exclusividad: validación backend + `CHECK num_nonnulls(...)=1` | E2E (0 y 2 refs → 422) + BD |
| RF-GEN-010 | Esquema exacto del modelo; pendientes P1-P8 registrados sin asumir | revisión |
| RF-AUT-001..003 | `POST /auth/login` (argon2id, error genérico sin filtrar cuentas) | E2E |
| RF-SES-001..002 | Sesión Redis TTL 30 min (`JWT_REFRESH_TTL=30m`), access 10m | E2E (`expiresInSeconds`=1800) |
| RF-SES-005/008 | `POST /auth/refresh` rota y renueva vigencia 30 min | E2E (plataforma) |
| RF-SES-006/007 | `POST /auth/logout` revoca en Redis; TTL expira solo | E2E |
| RF-SES-009 / DP-009 | auth publica `session.revoked` → realtime emite a la sala `user:{id}` por WebSocket; el cierre GLOBAL (revoke-all y cambio de contraseña) también publica un evento por sesión (`AuthService.revokeAllForUser`) | E2E navegador: revoke-all expulsa la sesión abierta sin recargar |
| RF-CUE-001 | `GET /auth/session` (vigencia restante) + `GET /users/me` (datos y permisos) | E2E |
| RF-CUE-002 | `POST /auth/change-password` (verifica actual, confirma, revoca sesiones) | E2E (401/204/login viejo 401) |
| Auditoría §17 / DP-003 | `security_audit_logs`: login exitoso/fallido, logout, revocación, cambio de contraseña — con IP | E2E (filas verificadas) |
| Bitácora de dominio §4/§17 (P5) | `bitacora` (reclusorio) vía `BitacoraSubscriber` + `BitacoraInterceptor`; `GET /bitacora` con `auditoria:consultar` | E2E: alta/modificación de persona, alta/asociación/quitar/confirmar de incidencia con antes/después, usuario, IP y correlationId |
| Trazabilidad de peticiones | Logs pino con `userId`, `username` y `correlationId`; Alloy → Loki → Grafana (`/grafana/`, dashboard "Trazabilidad") en `docker-compose.prod.yml` | Cadena probada en local con las mismas configs (labels, consultas del dashboard, sub-path en nginx) |
| RF-UI-001..005 | F10 `reclusorio-web/` (Angular 22 + Tailwind 4): login (`pages/login`), layout privado (`layout/shell` + `authGuard`), sidebar construido con los claims `permissions` (RF-SEG-001) + `permisoGuard`/`*rwPermiso` por módulo, aviso de expiración a 5 min con extensión (`core/session.service`), manejo de errores problem+json (`core/problem.ts` + alertas/toasts). QA 31/08: selects y calendarios se abren hacia arriba cuando no hay espacio abajo (`shared/desplegable.ts` — antes quedaban recortados en modales con scroll); selector de fecha con máximo configurable (`[max]`) | build prod + lint; revisión manual |
| RF-SES-002/008 (cliente) | Cuenta regresiva sincronizada con `GET /auth/session`; refresh rota tokens y reinicia 30 min (`core/auth.service` single-flight; reintento ante 401 en `auth.interceptor`) | build + revisión |
| RF-SES-009 (cliente) | `core/realtime.service`: socket.io autenticado con el access token; al recibir `session.revoked` de la propia sesión fuerza logout inmediato con motivo | build + revisión |
| RF-NOT-001..004 | `GET /notifications/inbox` (búsqueda + paginación), `POST /inbox/:id/leida` | E2E completo |
| RF-PER-001..005 | `GET/POST/PATCH /personas` con búsqueda por nombre/apellidos/alias/CURP; DP-007 en validación. QA 31/08 ajustado el 03/09: selector de nacimiento sin fechas futuras (hoy permitido, `soloPasado`), teléfono a 10 dígitos, y ocupación/nacionalidad con texto libre además del catálogo (`permitirLibre` del select buscable) | E2E (sin CURP → 400; ocupación/nacionalidad libres guardadas) |
| RF-PER-006..007 | `POST /personas/:id/domicilios` (números alfanuméricos). país/estado/municipio con catálogo INEGI/Wikidata en el frontend y captura manual además del catálogo (P9) | E2E ("12-A", "S/N"; Belice/Cayo/San Ignacio fuera de catálogo) |
| RF-PER-008 / RF-ARC-004 | `POST /archivos` con `idPersona`; múltiples permitidos | E2E |
| RF-IEG-001..005 | `personas/:id/ingresos-egresos` + catálogos activos + archivos por `idIngresoEgreso` | E2E |
| RF-MOV-001..005 | `personas/:id/movimientos` (tipo/motivo fijos, origen/destino centros) | E2E |
| RF-AUD-001..008 | `personas/:id/audiencias`, coherencia próxima audiencia, `audiencias/:id/elementos`. QA 31/08: jueces en orden natural "menor a mayor" (backend `ORDER BY` numérico inicial + `Intl.Collator numeric` en frontend) y etiqueta «Nombre del juez» sin "(texto)" | E2E (NO+fecha → 422; duplicado → 422; jueces 1..12 en orden) |
| Recordatorio de audiencias (P16) | `reclusorio-service/src/app/alertas`: cron cada minuto (`@nestjs/schedule`) → «Audiencia próxima» a todos los usuarios vía `NotificadorDominio`; tablas `configuracion` y `alertas_audiencia` (migración `1787000000000`); `GET/PUT /audiencias/alertas/configuracion` (`catalogos:administrar`); pantalla `pages/alertas-audiencia` (`/alertas`); el enlace abre `?pestana=audiencias` del expediente | E2E 22/12 por API con el cron real: validaciones (7 casos → 400; sin token → 401); agendada y fecha siguiente → 1 aviso cada una (con 2 marcas: 1 día y 2 h); mismo evento por las dos vías → 1 aviso; fecha siguiente superada, descartada y fuera de ventana → 0; desactivado → 0; reactivado → 1; sin duplicados en vueltas siguientes. Migración + `schema:log` sin diferencias + `down`. UT (`cuantoFalta`, hora local) |
| Reporte de actividades y Excel | `GET /reportes/actividades` (réplica) y `GET /reportes/actividades/excel` (`reportes/reporte-excel.ts`, exceljs): hoja Resumen (periodo, generado por, conteo por módulo y estado) + una hoja por módulo con sus columnas, sin identificadores, fechas reales en la zona del navegador (`zona`), encabezado fijo, autofiltro, estados con color, listo para imprimir en horizontal. Reemplaza al CSV de `pages/reportes` | E2E 22/12 (200 + tipo xlsx; zona inválida → 422; sin `desde` → 400); UT: sin UUID en todo el libro, hojas por módulo, totales, hora local |
| RF-TRA-001..007 | `personas/:id/traslados` (tipo/**centro de origen**/destino/estatus — P12), `traslados/:id/elementos` | E2E |
| RF-INC-001..009 | `POST /incidencias` sin personas + asociaciones (personas/autoridades/elementos con `primerRespondiente`); `GET /incidencias?idPersona=` alimenta el tab Incidencias del expediente (consulta + asociación de elementos desde ahí). QA 31/08: personas, autoridades de apoyo y archivos capturables EN el alta (módulo Incidencias y expediente) — se asocian/suben al crear el registro | E2E completo (crear + persona + autoridad + elemento + archivo; detalle regresa todo) |
| RF-ARC-001..002 | Subida a MinIO, metadatos completos, SHA-256. QA 31/08: descripción POR ARCHIVO desde la captura integrada (`shared/archivos-captura.component` en ingresos/movimientos/audiencias/traslados/incidencias) y columna Descripción en el panel de archivos | E2E (hash local = hash servidor; `descripcion` persistida desde la captura) |
| RF-ARC-005..007 | Listado por entidad, URL presignada, desactivación bloquea | E2E |
| RF-CAT-001..007 | CRUD catálogos administrables, dedup normalizado, semillas completas (284 valores). QA 31/08: listados de administrables en orden natural (número inicial primero, `substring ^[0-9]+` en el `ORDER BY`) | E2E + UT (`normalizar`) |
| RF-CAT-008..009 | Fijos solo lectura; sin endpoint de edición | E2E + revisión |
| DP-010 | `PaginationQueryDto` en todos los listados | E2E |

Las anotaciones «QA 31/08» corresponden a la ronda de observaciones del equipo
(commit `705b82e`, verificación E2E 20/20); las decisiones tomadas en esa ronda
(teléfono a 10 dígitos, catálogo derivado de adscripciones —sustituido por P15—) están registradas
en `docs/PLAN-SICOP.md` §4 «Ajustes de la ronda de QA».

## Pendientes que siguen requiriendo decisión del equipo

P1 obligatoriedad en esquema · P2 listados completos de centros/destinos/tipos de audiencia · P3 valores de Gender/MaritalStatus · P4 baja de personas · P6 política de archivos · P7 política de contraseñas completa · P8 framework del frontend (F10). Detalle en `docs/PLAN-SICOP.md`.
