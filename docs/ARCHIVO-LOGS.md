# Archivo cifrado de logs (P14)

Los logs técnicos del stack se guardan en dos niveles:

| Nivel | Dónde | Cuánto | Para qué |
|---|---|---|---|
| Caliente | Loki, consultado en Grafana (`/grafana/`) | 90 días (`LOKI_RETENTION`) | Diagnóstico y búsqueda diaria |
| Archivo | Bucket S3 externo (`penal` en Contabo), **cifrado** | 1 año (`LOG_ARCHIVE_RETENTION_DAYS`) | Auditorías, requerimientos legales |

La bitácora de dominio y la auditoría de auth viven en PostgreSQL y **no**
forman parte de este proceso; las cubren los respaldos de la base.

## Cómo funciona

```
Loki ──► log-archiver (03:15 hora de CDMX) ──► bucket S3
          1. exporta el día cerrado (logcli, todos los servicios)
          2. compara el número de líneas con el conteo de Loki
          3. gzip + cifrado age con la LLAVE PÚBLICA del custodio
          4. SHA-256, sube, vuelve a descargar y compara el hash
          5. sube el manifiesto (sin él, el día NO cuenta como archivado)
          6. borra del bucket lo que tiene más de 365 días
```

- **El servidor solo tiene la llave pública.** Puede cifrar, pero no puede
  leer lo que ya archivó. Si alguien toma el servidor o el bucket, los logs
  archivados siguen ilegibles.
- La copia se hace **cada día**, no al cumplir 90 días. Si el servidor se
  pierde, en el bucket ya está todo hasta el día anterior.
- Si el archivador estuvo caído, en su siguiente pasada recupera los días
  pendientes hasta 85 días atrás (`LOG_ARCHIVE_CATCHUP_DAYS`). Si una
  pasada falla, reintenta cada hora.
- Objetos en el bucket, por día:
  `sicop/logs/AAAA/MM/sicop-logs-AAAA-MM-DD.jsonl.gz.age` y
  `...manifest.json`. El manifiesto (no cifrado, sin datos personales)
  registra fecha, intervalo, líneas, tamaños, los dos SHA-256 (del
  contenido y del archivo cifrado) y las llaves públicas usadas.
- Los días se cortan a medianoche de `America/Mexico_City`.
- Seguimiento en Grafana: `{service="log-archiver"}`. Mensajes clave:
  `Día archivado`, `Pasada de archivo completa`, y con `level="error"`
  cualquier falla.

## Llave del custodio

Custodio: **Alan Vazquez** (30/09/2026).

### Generarla (una sola vez, en TU computadora, nunca en el servidor)

```bash
./scripts/archivo-logs.sh generar-llave            # queda en ~/sicop-llave-logs/
```

Pide una frase (usa 4 palabras o más). Crea:

- `sicop-logs.key.age`: la **llave privada**, cifrada con tu frase.
  La llave en claro nunca se escribe a disco.
- `sicop-logs.pub`: la **llave pública** (`age1...`), que va al servidor.

### Dónde guardarla

- `sicop-logs.key.age` en **dos lugares fuera de línea**. Por ejemplo,
  una USB en resguardo físico (caja fuerte) y el gestor de contraseñas como
  adjunto.
- La **frase va aparte de la llave**, en el gestor de contraseñas o en papel
  sellado. Con la llave sola no se descifra nada; con la frase sola, tampoco.
- **Nunca** va en el servidor, el repositorio, el bucket, el correo ni un chat.
- Si se pierden la llave o la frase, **los logs archivados son
  irrecuperables**. Nadie puede recuperarlos, tampoco el proveedor.

### Recomendado: segunda llave de contingencia

Con un solo custodio, si le pasa algo a la llave o a la persona, se pierde
el archivo. `LOG_ARCHIVE_AGE_RECIPIENTS` acepta varias llaves públicas
separadas por espacio. Cualquiera de ellas descifra por sí sola:

```bash
./scripts/archivo-logs.sh generar-llave ~/llave-contingencia   # otra frase
# .env:  LOG_ARCHIVE_AGE_RECIPIENTS=age1...(custodio) age1...(contingencia)
```

La de contingencia se entrega en sobre sellado a quien designe la
institución.

## Configuración en el servidor

El archivador es opcional en producción: `deploy.sh` lo levanta (perfil de
Compose `archivo-logs`) solo cuando `.env` trae `LOG_ARCHIVE_S3_ENDPOINT`; sin
esa variable avisa en cada despliegue que el archivo está desactivado. Al
18/12/2026 sicop.io aún no lo tiene configurado.

1. `.env`:
   ```bash
   LOG_ARCHIVE_S3_ENDPOINT=https://usc1.contabostorage.com
   LOG_ARCHIVE_S3_BUCKET=penal
   LOG_ARCHIVE_S3_PREFIX=sicop/logs
   LOG_ARCHIVE_AGE_RECIPIENTS=age1...        # contenido de sicop-logs.pub
   LOG_ARCHIVE_RETENTION_DAYS=365
   ```
2. Credenciales del bucket como **secretos de Compose**: un archivo por llave
   en `./secrets/` (fuera de git y del contexto de build). Se escriben sin eco
   y no quedan en el historial ni en `.env`. La carpeta es 700 para que nadie
   más del servidor entre; los archivos, 644 porque el archivador los lee
   dentro del contenedor con su propio usuario:
   ```bash
   install -d -m 700 secrets
   read -rsp 'Access key: ' v && printf %s "$v" > secrets/log_archive_s3_access_key && chmod 644 secrets/log_archive_s3_access_key; unset v
   read -rsp 'Secret key: ' v && printf %s "$v" > secrets/log_archive_s3_secret_key && chmod 644 secrets/log_archive_s3_secret_key; unset v
   ```
   Llegan al contenedor como archivos en `/run/secrets/`, no como variables.
3. `./scripts/deploy.sh`: al ver `LOG_ARCHIVE_S3_ENDPOINT` activa el perfil
   `archivo-logs`, valida la llave pública y los secretos, construye
   `icms/log-archiver` y levanta todo con Docker Compose.
4. Comprobar:
   ```bash
   P="docker compose -f docker-compose.prod.yml --profile archivo-logs"
   $P exec log-archiver archivador probar      # escribe, lee y borra un objeto de prueba
   $P exec log-archiver archivador listar      # días archivados
   $P exec log-archiver archivador verificar   # SHA-256 de cada archivo contra su manifiesto
   ```

## Consultar logs archivados (restaurar)

Se hace desde la computadora del custodio. Solo requiere Docker:

```bash
./scripts/archivo-logs.sh restaurar 2026-09-29 2026-10-05 \
  --llave ~/sicop-llave-logs/sicop-logs.key.age --salida ./logs-restaurados
```

Pide las llaves del bucket y la frase una sola vez. Por cada día descarga,
comprueba el SHA-256 del archivo cifrado (detecta alteraciones), descifra y
comprueba el SHA-256 del contenido. Deja `sicop-logs-AAAA-MM-DD.jsonl`
(una línea JSON por log, con `labels`, `line` y `timestamp`) y su manifiesto.
Para buscar:

```bash
jq -r 'select(.labels.service=="auth-service") | .line' logs-restaurados/*.jsonl | grep '"username":"jperez"'
```

Los archivos restaurados están **en claro** y contienen datos personales.
Bórralos al terminar.

## Probar en desarrollo

`pnpm docker:dev` levanta también Loki (90 días, volumen propio), Alloy
(recoge los contenedores de los proyectos `icms-dev` e `icms-platform`) y
Grafana en **http://localhost:3200** (admin/admin) con el mismo dashboard
Trazabilidad que producción. Con `pnpm serve` (servicios fuera de Docker)
los logs de los servicios NestJS no llegan a Loki: solo se ve la infraestructura.

El archivador es opcional en desarrollo. Con las variables `LOG_ARCHIVE_*`
en tu `.env` (ver `.env.example`; las dos llaves del bucket incluidas):

```bash
docker compose -f docker-compose.dev.yml --profile archivo-logs up -d log-archiver
docker logs -f icms-log-archiver
```

Sube a `sicop/logs-dev/` (variable `LOG_ARCHIVE_S3_PREFIX_DEV`), nunca a
la carpeta de producción. Las llaves del bucket le llegan como secretos de
Compose (`/run/secrets/...`), no como variables del contenedor.

## Mantenimiento

- **Cambiar la llave del custodio:** genera una nueva, cambia
  `LOG_ARCHIVE_AGE_RECIPIENTS` y redespliega. Lo ya archivado sigue cifrado
  con la anterior: **consérvala hasta que venza** lo que cifró (1 año).
- **Cambiar las credenciales del bucket:** reescribe los dos archivos de
  `./secrets/` (paso 2) y reinicia el archivador:
  `docker compose -f docker-compose.prod.yml restart log-archiver`.
- **Recomendaciones del lado del bucket:** credenciales dedicadas a este
  proceso si el proveedor lo permite, y versionado o bloqueo de objetos si
  lo ofrece (protege contra borrado malicioso con las llaves del servidor).
- Probar una restauración al menos una vez por trimestre.
