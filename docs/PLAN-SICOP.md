# Plan de trabajo — Sistema de Control Penitenciario

**Fuentes de verdad:** `Especificacion_Requerimientos_Funcionales_Plataforma_Reclusorio.docx` (v1.0, 05/08/2026) y `Modelo_de_Datos_Consolidado_Plataforma_Reclusorio_final.docx`.
**Base técnica:** plataforma base reutilizable de microservicios (este monorepo).
**Mandato del documento:** no ampliar el esquema de dominio, trabajar por RF citando identificadores, validar en dos capas, sembrar catálogos completos, registrar decisiones pendientes sin asumirlas.

---

## 1. Mapeo dominio → arquitectura base

El modelo de datos es un **dominio cohesivo** (todas las tablas se relacionan por FK). Por integridad referencial vive completo en **un solo servicio de dominio con su propia BD**, renombrado desde la plantilla `core-domain-service`.

| Pieza del requerimiento | Servicio de la base | Trabajo |
|---|---|---|
| Personas, domicilios, elementos, ingresos/libertades, movimientos, audiencias, traslados, incidencias + 5 asociativas | **reclusorio-service** (renombra `core-domain-service`) | Implementar completo |
| Catálogos administrables (8) y fijos (9) | **reclusorio-service** (misma BD: las FKs lo exigen) | Implementar completo |
| Archivos (metadatos + exclusividad + SHA-256) | **reclusorio-service** (tabla `archivos` con FKs) + MinIO para binarios (patrón del file-service) | Implementar completo |
| Login, sesión 30 min renovable, cambio de contraseña, cuenta | **auth-service** | Ajustar TTLs + endpoint change-password + auditoría |
| Roles, permisos por módulo, reglas personalizadas (RF-SEG) | **configuration-service** (roles/permissions) + guards en cada endpoint | Ajustar/consumir |
| Revocación de sesión en tiempo real (RF-SES-009, DP-009) | **auth-service** publica evento → **realtime-service** empuja por WebSocket | Conectar |
| Notificaciones (bandeja, búsqueda, paginado, leída) | **notification-service** (persistencia propia del servicio, permitida por DP-001) | Extender |
| Entrada única, rate limit, pre-validación JWT | **gateway-service** | Ya listo |
| Reportes, exportaciones, tableros | — | **Fuera de alcance** (§2.2) |

Los patrones transversales ya resueltos por la base cubren directamente: UUID (RF-GEN-001), catálogos por referencia (RF-GEN-002/RF-CAT-010), validación en dos capas (RF-GEN-004), errores sin detalles internos RFC 9457 (RF-GEN-005), permisos en backend (RF-SEG-002), paginación server-side (DP-010), JWT (DP-002).

## 2. Decisiones técnicas fieles al documento

1. **Nombres exactos**: tablas y campos se crean con los nombres del modelo (`personas.idPersona`, `numeroExterior`…). No se renombran (instrucción §22.11).
2. **PK propias del modelo**: las entidades de dominio NO heredan la BaseEntity de la plataforma; usan su PK nombrada (`idPersona`) tal como el modelo define. Se agregan únicamente columnas técnicas de auditoría (`fechaRegistro`/`fechaActualizacion` donde el modelo ya las define; bitácora de quién-hizo-qué pendiente de modelo, línea "se registra quién realiza qué acción").
3. **Exclusividad de archivos** (RF-ARC-003): CHECK constraint en BD (exactamente 1 de las 6 FKs no nula) + validación en backend.
4. **Duplicados de catálogo** (RF-CAT-006): comparación normalizada (trim, lower, sin acentos — extensión `unaccent` de Postgres) con índice único funcional.
5. **Sesión 30 min** (RF-SES-002): TTL de sesión/refresh en Redis = 30 min renovables; el refresh rota y reinicia la vigencia. El aviso a 5 min es del frontend usando el tiempo restante expuesto en la cuenta (RF-CUE-001).
6. **Elementos**: búsqueda previa (`numeroElemento`, luego nombre+adscripción) con endpoint dedicado de coincidencias; alta condicionada (RF-ELE-001/002). PKs compuestas en asociativas impiden duplicados (RF-ELE-005).
7. **Semillas completas** (RF-CAT-007): seeds idempotentes con TODOS los valores del modelo, sin abreviar.
8. **Edad calculada** (RF-GEN-008): nunca se persiste; se expone calculada en las respuestas.
9. **Despliegue con Docker Compose** (indicación directa del equipo, 17/12/2026): producción deja Docker Swarm y corre con `docker-compose.prod.yml` (proyecto `reclusorio`, un solo servidor) vía `./scripts/deploy.sh`. Mismos servicios, volúmenes (`reclusorio_*`) y único puerto publicado (80/443) que el stack anterior. sicop.io se migró el 18/12/2026 conservando datos y certificados. PostgreSQL se detiene con SIGINT y 60 s de gracia (el SIGTERM con 10 s de Swarm provocó el apagado sucio del 10/12/2026 que desfasó la réplica) y el healthcheck de la réplica exige que esté replicando (runbook: `docs/RUNBOOK-REPLICA.md`). El archivador de logs (P14) es un perfil opcional que `deploy.sh` activa solo con `LOG_ARCHIVE_*` en `.env`. El Docker de sicop.io no tiene salida a internet (VPN, indicación del equipo 18/12/2026): las imágenes se construyen en otra máquina y se cargan con `scripts/enviar-imagenes.sh`; en el servidor, `deploy.sh --sin-build`.
10. **Réplica solo para reportes** (indicación directa del equipo, 17/12/2026): todas las lecturas y escrituras van al primario (`replication.defaultMode: 'master'` en `@icms/database`), para que cada pantalla vea al instante lo recién guardado. La réplica se usa solo de forma explícita con `consultarEnReplica()`: reporte consolidado de actividades, `reporting-service` y los dashboards de auditoría y bitácora de Grafana. La población por centro (dashboard y mapa) lee del primario por indicación del equipo (17/12/2026), para reflejar al instante cada ingreso o libertad.

## 3. Fases (siguiendo la secuencia recomendada §23)

| Fase | Contenido | RFs cubiertos | Estimación* |
|---|---|---|---|
| **F0. Provisión** | Repo del proyecto desde la base, rename `core-domain → reclusorio`, `.env`, TTL 30 min | — | 0.5 d |
| **F1. Esquema + semillas** | 9 tablas + 5 asociativas + 17 catálogos, migración inicial, seeds completos (107 delitos, 16 centros, 19 juzgados, 26 juez_juzgados, 46 destinos, 26 tipos de audiencia, 14 tipos de incidencia, 5 autoridades, 9 fijos) | RF-GEN-*, RF-CAT-007 | 1.5 d |
| **F2. Catálogos** | CRUD administrables (alta, corrección, desactivar/reactivar, dedup normalizado), fijos solo lectura | RF-CAT-001…010 | 1.5 d |
| **F3. Personas + domicilios + elementos** | CRUD + búsqueda paginada (nombre, apellidos, alias, CURP), domicilios múltiples, padrón con búsqueda previa y alta condicionada | RF-PER-*, RF-ELE-* | 2.5 d |
| **F4. Actividades de persona** | Ingresos/libertades, movimientos, audiencias (+elementos), traslados (+elementos), coherencia próxima audiencia | RF-IEG-*, RF-MOV-*, RF-AUD-*, RF-TRA-* | 3 d |
| **F5. Incidencias** | Registro independiente + asociaciones con personas/autoridades/elementos + primer respondiente | RF-INC-* | 1.5 d |
| **F6. Archivos** | Carga a MinIO, SHA-256, metadatos, exclusividad, desactivación, descarga con permiso | RF-ARC-001…007 | 2 d |
| **F7. Seguridad y sesión** | Permisos por módulo/acción en todos los endpoints, cambio de contraseña, auditoría de sesión (con IP, DP-003), revocación en tiempo real vía WebSocket | RF-SEG-*, RF-AUT-*, RF-SES-*, RF-CUE-* | 2.5 d |
| **F8. Notificaciones** | Bandeja por usuario: listar, buscar, paginar, marcar leída | RF-NOT-001…004 | 1.5 d |
| **F9. Aceptación** | Pruebas e2e de CU-01…CU-07, matriz RF → código → prueba (instrucción §22.12) | §20 completo | 2 d |
| **F10. Frontend** | `apps/reclusorio-web` — **Angular 22 + Tailwind CSS 4** (decisión del equipo, 06/08/2026): login, layout privado, sidebar por permisos del JWT, aviso de expiración a 5 min, revocación en vivo (WebSocket), módulos de personas/actividades/elementos/incidencias/catálogos/notificaciones/cuenta; errores problem+json | RF-UI-*, RF-SES-* (lado cliente) | hecho |

\* Estimaciones de esfuerzo del agente por fase; cada fase termina con build + tests + push y matriz de RFs cubiertos.

## 4. Decisiones pendientes que el equipo debe confirmar

Registradas conforme al mandato §22.10 (no asumir silenciosamente):

| # | Tema | Detalle | Propuesta |
|---|---|---|---|
| P1 | **Obligatoriedad de campos de persona** | El modelo marca `primerNombre`, `curp`, `fechaNacimiento` como *opcionales*; DP-007 dice que deben ser *obligatorios* | Esquema fiel al modelo (nullable) + obligatoriedad en la validación del backend (DTO), reversible sin migración |
| P2 | **Conteos de catálogo inconsistentes** | El doc declara `centros (30)` pero lista 16; `destino_traslado (60)` lista 46; `tipo_audiencia (30)` lista 26 | Sembrar exactamente los valores listados y pedir el listado faltante |
| P3 | **Valores de ENUM Gender / MaritalStatus** | El modelo los declara ENUM sin definir valores | Pedir valores oficiales; mientras, VARCHAR con validación de lista configurable |
| P4 | **Baja de personas** (DP-005) | Sin campo de estado en `personas`; no debe inventarse | Bloquear la baja hasta aprobación; DP-005 sugiere borrado lógico — requiere aprobar el campo |
| P5 | **Modelo de bitácora de dominio** (§4 línea final y §17) | "Queda pendiente el modelo de bitácora" | **APROBADA (25/09/2026, indicación directa del equipo):** tabla técnica `bitacora` en la BD `reclusorio`, FUERA de las 33 tablas del Modelo de Datos (migración `1786800000000-Bitacora`). Una fila por cada alta, modificación o baja de asociación en cualquier tabla del dominio, escrita por un subscriber de TypeORM en la MISMA transacción del cambio: `idUsuario`, `usuario`, `accion` (CREAR/MODIFICAR/QUITAR/CONFIRMAR/DESCARTAR/DESACTIVAR/REACTIVAR), `entidad`, `idRegistro`, `cambios` (jsonb con antes/después), `operacion` (método + ruta), `ip`, `correlationId`. Solo inserción; seeders y migraciones no se registran. Consulta `GET /bitacora` (filtros entidad/idRegistro/idUsuario/accion/desde/hasta) con el permiso `auditoria:consultar`, que también protege la auditoría de seguridad `GET /audit` del auth-service |
| P6 | **Política de archivos** (DP-006) | Tamaño máximo, MIME permitidos, antivirus, retención | Configurable por env; valores por confirmar |
| P7 | **Política de contraseñas** (DP-004) | Longitud, complejidad, historial, bloqueo | Mínimo 12 caracteres + verificación de contraseña actual (RF-CUE-002); resto por confirmar |
| P8 | **Framework del frontend** | La spec define comportamiento (RF-UI-*) pero no tecnología | **RESUELTA (06/08/2026): el equipo eligió Angular.** Implementado en F10 como `apps/reclusorio-web` (Angular 22 + Tailwind CSS 4, app del monorepo detrás del gateway) |
| P10 | **Validación inicial Confirmar/Descartar** | El modelo no define estado de revisión en registros operativos | **APROBADA (11/08/2026, indicación directa del equipo):** columna `estadoRevision` (PENDIENTE/CONFIRMADO/DESCARTADO) en `ingreso_egreso`, `movimientos`, `audiencias`, `traslados` e `incidencias`; endpoints `/:id/confirmar` y `/:id/descartar` aplicables UNA sola vez (los registros no se modifican después — la validación actúa como control inicial y el estado queda visible en la interfaz y persistido) |
| P11 | **Asistente de voz del mapa Penitenciarios** | §2.2 deja reportes/tableros fuera de alcance; el asistente requiere conteos de incidencias por centro | **APROBADA (13/08/2026, indicación directa del equipo):** asistente de voz en `/penitenciarios` — dictado y respuesta hablada con las APIs del navegador (Web Speech, es-MX; nada sale del sistema), intérprete de intenciones por reglas en el front (`asistente-intents.ts`, enchufable a LLM después) y endpoint de agregación `GET /incidencias/resumen-por-centro` (permiso `incidencias:consultar`, excluye DESCARTADOS de P10, sin tablas ni campos nuevos). Comandos: enfocar centro, población, incidencias por centro/periodo con capa en el mapa, resumen |
| P9 | **Coordenadas y catálogos de ubicación en domicilios y centros** | El Modelo de Datos v1.0 no define `latitud`/`longitud` ni catálogos de país/estado/municipio | **APROBADA (11/08/2026, indicación directa del equipo):** columnas `latitud`/`longitud` (double precision, nulas) en `domicilios` Y en `centros`, capturadas desde el mapa (Leaflet + geocodificación Nominatim/OSM). Los centros penitenciarios se ubican al editarlos en Catálogos y se visualizan en el módulo Penitenciarios (mapa general); coordenadas iniciales aproximadas sembradas por el seeder (solo cuando faltan). País/estado/municipio son selects en el frontend alimentados por `apps/reclusorio-web/public/catalogos/ubicaciones.json` (22/09/2026): 196 países con ISO 3166-1 y 3 611 divisiones de primer nivel desde Wikidata, y para México las 32 entidades con sus 2 478 municipios y demarcaciones del servicio de catálogos geoestadísticos del INEGI. Se regenera con `python3 tools/catalogos/generar-catalogos.py`. NO hay municipios de países extranjeros (ninguna fuente pública los cubre con calidad pareja), por eso los selects admiten captura manual. Los valores siguen guardándose como texto en `domicilios`: mover estos catálogos al backend requiere aprobar tablas nuevas, que sigue pendiente |
| P12 | **Centro de origen en traslados** | El Modelo de Datos v1.0 no define un centro de origen en `traslados`; el origen se INFERÍA del último INGRESO de la persona, solo para pintar el mapa (P11) | **APROBADA (18/09/2026, indicación directa del equipo):** columna `idCentroOrigen` (uuid, NOT NULL) en `traslados`, capturada con un select del catálogo `centros` en el alta y validada en el backend como catálogo activo. Migración `1786700000000-TrasladoCentroOrigen`: rellena los registros existentes con el centro del último ingreso/egreso no descartado de cada persona y ABORTA (sin aplicar nada, misma transacción) si algún traslado pertenece a una persona sin ingreso registrado. `GET /traslados/mapa` pasa a leer la columna en vez de inferir el origen. El alta precarga el select con el centro donde está la persona (`idCentroActual`, derivado, expuesto en `GET /personas/:id`) |
| P13 | **Catálogos de nacionalidad y ocupación** | El Modelo de Datos v1.0 declara `nacionalidad` y `ocupacion` como texto libre y no define catálogo; los selects se llenaban con ~10 y ~19 valores de muestra | **RESUELTA en el frontend (22/09/2026):** `apps/reclusorio-web/src/app/core/persona-opciones.data.ts` trae 195 nacionalidades (gentilicio femenino de los países con ISO 3166-1, ficha de Wikipedia en español) y 436 ocupaciones (grupos unitarios de la CIUO-08/ISCO-08 vía la API de ESCO, la clasificación en la que se basa el SINCO del INEGI). Se regenera con `python3 tools/catalogos/generar-catalogos.py --solo persona`. Las columnas siguen siendo texto y los selects siguen admitiendo captura manual: no se creó tabla de catálogo, que requeriría aprobación del equipo |
| P14 | **Conservación de logs más allá de 90 días** | Loki borra los logs técnicos a los 90 días (`LOKI_RETENTION`); se pidió no perderlos | **APROBADA (30/09/2026, indicación directa del equipo):** Loki conserva 90 días para consulta en Grafana; el servicio `log-archiver` copia a diario cada día cerrado a un bucket S3 externo (`penal`, Contabo `usc1`), comprimido y cifrado con age usando solo la llave PÚBLICA del custodio (Alan Vazquez; la privada nunca está en el servidor), con SHA-256 verificado tras la subida y manifiesto por día. Retención en el bucket: 365 días desde la fecha del log (`LOG_ARCHIVE_RETENTION_DAYS`). Credenciales del bucket como secretos (originalmente de Swarm; desde el 17/12/2026, archivos en `./secrets/` montados como secretos de Docker Compose). Operación y restauración en `docs/ARCHIVO-LOGS.md`. **Pendiente:** al 18/12/2026 sicop.io no tiene `LOG_ARCHIVE_*` ni las llaves del bucket, así que el archivo está desactivado (solo los 90 días de Loki). Recomendado y pendiente de decidir: segunda llave de contingencia |
| P15 | **Catálogo de adscripciones de elementos** | El Modelo de Datos v1.0 define `elementos.adscripcion` como texto libre (VARCHAR 255) y no tiene tabla de adscripciones. Tampoco hay un catálogo público oficial (consulta del 22/12/2026): el IPH del SESNSP solo cataloga el TIPO de institución (Guardia Nacional, Policía Estatal, Policía Municipal...) y deja la adscripción en texto libre; el INEGI (CNSPE/CNGMD) publica nombres de unidades capturados por cada gobierno, sin normalizar | **APROBADA (22/12/2026, indicación directa del equipo):** catálogo administrable `adscripciones` (estructura común §5: `idAdscripcion`, `nombre`, `descripcion`, `activo`, fechas) y columna `elementos.idAdscripcion` (uuid, nula, con índice, sin llave foránea como el resto del esquema) que REEMPLAZA a `elementos.adscripcion`. Migración `1786900000000-AdscripcionesCatalogo`, en una transacción: siembra el catálogo con lo ya capturado en el padrón —un valor por nombre equivalente (ignora mayúsculas, acentos y espacios; conserva la escritura más usada y, en empate, la acentuada y con mayúscula inicial)—, liga cada elemento y elimina la columna de texto; `down()` la restaura desde el catálogo. Se administra en Catálogos › Adscripciones (`catalogos:administrar`). El alta/edición del módulo Elementos y el buscador de elementos de actividades/incidencias ofrecen solo valores ACTIVOS (backend: `ValidadorCatalogos`); un elemento conserva su adscripción si esta se desactiva después. Las respuestas de elementos incluyen `adscripcion` {idAdscripcion, nombre, activo} para pintar el nombre. Se retiraron `GET /elementos/adscripciones` (catálogo derivado del 31/08) y la captura libre: una adscripción nueva la da de alta quien administra catálogos |

### Ajustes de la ronda de QA (31/08/2026)

Observaciones del equipo atendidas sin tocar el esquema del modelo:

- **fechaNacimiento**: bloqueadas las fechas futuras; el día en curso SÍ se permite (QA 03/09, reemplaza al "máximo ayer" del 31/08; selector con `soloPasado` + validación en backend, RF-GEN-004). La edad se muestra calculada en vivo en el formulario y como respaldo en listado/detalle.
- **numeroTelefono**: acotado a **10 dígitos** (numeración nacional) en frontend y DTOs; la columna sigue VARCHAR(50) fiel al modelo. *Si el equipo requiere teléfonos internacionales (>10), ajustar el límite.*
- **Captura manual en selects** (`permitirLibre` del select buscable): ocupación, nacionalidad y país/estado/municipio de domicilio aceptan texto libre además del catálogo (los campos ya eran texto en el modelo). Sigue siendo necesario: el catálogo de ubicaciones no incluye municipios de países extranjeros (P9).
- **Adscripción de elementos**: catálogo **derivado** del padrón (`GET /elementos/adscripciones`, valores distintos ya capturados) + escritura libre. *Reemplazado el 22/12/2026 por el catálogo administrable `adscripciones` (P15).*
- **Desplegables recortados**: los selects y calendarios se abren hacia arriba cuando no hay espacio abajo (modales con scroll).
- **Orden natural de catálogos** ("menor a mayor"): valores con número inicial (JUEZ 1..21) se ordenan numéricamente en backend y frontend.
- **Archivos con descripción en la captura integrada**: componente `rw-archivos-captura` (descripción por archivo ANTES de guardar) en ingresos, movimientos, audiencias, traslados e incidencias; columna Descripción visible en el panel de archivos.
- **Incidencias**: personas, autoridades de apoyo y archivos ahora se capturan EN el alta (módulo Incidencias y pestaña del expediente); se asocian/suben al crear el registro, igual que los elementos.
- Etiqueta «Nombre del juez (texto)» → «Nombre del juez».

## 5. Definiciones ya resueltas por la base

- DP-001 (usuarios/roles/sesiones/notificaciones fuera del dominio) → microservicios auth/configuration/notification ✓
- DP-002 (JWT) → RS256 + JWKS ✓
- DP-003 (lugar = IP) → se registra IP en auditoría de sesión ✓
- DP-009 (canal en tiempo real) → realtime-service (socket.io + Redis) ✓
- DP-010 (paginación server-side) → PaginationQueryDto estándar ✓

## 6. Flujo de trabajo por fase (mandato §22)

Cada iteración: (1) citar los RF a resolver, (2) enumerar tablas/campos involucrados, (3) implementar backend + validaciones, (4) pruebas unitarias de reglas + integración de persistencia/autorización, (5) reportar matriz RF → archivos → pruebas ejecutadas. Sin migraciones que agreguen tablas/campos no aprobados.
