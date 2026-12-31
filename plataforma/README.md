# Centro de datos Asignatura Big Data (BIY7131): evaluaciones parciales

Aplicación web que entrega a los estudiantes los datos de las **evaluaciones parciales 2 (procesamiento batch) y 3 (procesamiento streaming)** en AWS Academy Learner Lab. Las dos usan **un solo caso**: **Citi Bike**, el sistema de bicicletas compartidas de Jersey City y Hoboken (Nueva Jersey, Estados Unidos). Es una plataforma distinta de la de las actividades semanales (caso Cordillera Retail): cada una tiene su propia instancia y su propio bucket.

- **Batch (parcial 2):** viajes de enero a abril del periodo anterior al actual, un archivo CSV por mes, y los maestros de estaciones (código, identificador GBFS, nombre, ciudad, coordenadas y capacidad) y de parámetros de estación (demanda en hora punta y umbrales de vacía y llena). Los viajes parten de los datos reales que publica Citi Bike y se entregan como los deja el sistema fuente, con problemas de calidad. No todos los meses llegan en el mismo formato.
- **Streaming (parcial 3):** eventos `viaje_iniciado` y `estado_estacion`, este último con los nombres del feed GBFS `station_status`. Simulador con escenarios normal y hora punta, rebalanceo de estaciones, opción de defectos, CRUD de eventos, feed para el productor de CloudShell y publicación opcional en Kinesis Data Streams.
- **Bloqueo de streaming:** al levantar el entorno solo está habilitado batch. Streaming se desbloquea con un **código que entrega el docente** (ver [`unlockingStreaming`](unlockingStreaming/README.md)). La clave de acceso (CRUD y exportaciones) es otra cosa y la define el estudiante al crear la pila.
- **Superset:** no está en la pila. Los estudiantes lo despliegan como en las actividades semanales (carpeta [`superset/`](superset/)).

## Arquitectura
```
generador (Python, una vez) ──/datos──▶ backend (Node.js + Express) ──▶ PostgreSQL (db)
Navegador ──80──▶ frontend (nginx) ──/api──▶ backend ──▶ Amazon S3 · Kinesis (LabInstanceProfile)
Superset (lo despliega el estudiante) ──▶ Athena sobre S3  (o db en solo lectura, usuario superset_ro)
```
Todo corre en **una EC2** con Docker Compose, en la VPC por defecto del laboratorio, creada con **CloudFormation**.

| Contenedor | Función |
|---|---|
| `generador` | Lleva los viajes base (`generador/base/`, Citi Bike enero a abril de 2025) al periodo de los datos y escribe los archivos del lote. Se ejecuta una vez y termina |
| `db` | PostgreSQL 16. Guarda los datos fuente, el estado de las estaciones y las vistas |
| `backend` | API, carga inicial, exportaciones CSV y Parquet, simulador de eventos, publicación en Kinesis |
| `frontend` | nginx con las tres páginas y proxy hacia `/api` |

## El periodo de los datos
El histórico batch corresponde al **periodo anterior al actual** (el año anterior al de hoy) y se calcula solo al crear el entorno. Cada día del periodo toma los viajes del día de 2025 con el mismo día de la semana más cercano, con las mismas horas y duraciones; con el periodo 2025 los viajes son los reales. Se puede fijar con el parámetro `PeriodoDatos` de la plantilla o con `PERIODO_DATOS` en `.env`. Con el mismo periodo, todas las instancias reciben exactamente los mismos archivos. El streaming usa siempre la fecha real.

La página batch muestra **Valores de control de tu entorno** (`GET /api/batch/controles`) solo con el tamaño y las líneas de los archivos exportados, para que el estudiante compruebe su ingesta. Las cifras de limpieza y de negocio son parte de lo que se evalúa y no están en la instancia ni en este repositorio.

## Páginas
1. **Centro de datos Asignatura Big Data · Evaluaciones parciales** (`index.html`): bienvenida, estado del entorno y acceso a los dos parciales.
2. **Parcial 2: procesamiento batch** (`batch.html`): el caso, archivos disponibles, exportación a `export_batch/`, últimos 10 registros y agregar viajes.
3. **Parcial 3: procesamiento streaming** (`streaming.html`): fuente de eventos, últimos 10 eventos, CRUD, estaciones que necesitan rebalanceo, archivos del parcial (productor, Lambda, SQL) y exportación a `export_streaming/`.

## Puesta en marcha local
```bash
cp .env.example .env            # define las claves
docker compose up -d --build    # primera vez: el generador y la carga inicial demoran unos minutos
# para probar S3 sin AWS:
docker compose -f docker-compose.yml -f docker-compose.s3-local.yml up -d
```
Abre `http://localhost:8082` (el puerto `PUERTO_WEB` de tu `.env`; en AWS es el 80). Usa puertos distintos de la plataforma semanal (8081), así que ambas pueden correr a la vez. Pruebas del backend: `cd backend && npm test` (necesita un PostgreSQL de prueba; ver `backend/test/helpers.js`). Pruebas del generador: `cd generador && python -m unittest test_generador`.

## Despliegue en AWS
Plantilla `cloudformation/centro-datos-bigdata-parcial.yaml`. Crea la instancia `centro-datos-big-data-parcial` y el bucket `centro-datos-bigdata-parcial-bucket-<sufijo>`, clona el repositorio indicado en `RepositorioGit` y levanta la aplicación de la carpeta `CarpetaApp` (por defecto `plataforma`). Guía paso a paso: [`docs/guia_estudiante.md`](docs/guia_estudiante.md). Para desplegar Superset desde la consola, la pila debe crearse con `AbrirSSH = si`.

## Códigos de desbloqueo
`GET /api/sistema/fases` informa qué partes están habilitadas y `POST /api/sistema/desbloquear` recibe el código (no exige la clave de acceso; limita a 10 los intentos por minuto y por IP). Mientras esté bloqueado, todas las rutas `/api/streaming/*` responden 423. El estado queda en la tabla `configuracion` y no se vuelve a bloquear. Los códigos son un pool de 10 por plataforma que solo tienen los docentes: la aplicación guarda únicamente sus hashes (`unlockingStreaming/codigos.json`, montado en el contenedor `backend`) y no puede recuperarlos. Un código de la plataforma semanal no sirve aquí.

## Datos
Los viajes y estaciones base provienen de **Citi Bike System Data** (https://citibikenyc.com/system-data), publicados por Lyft Bikes and Scooters, LLC, y se usan con fines educativos. Tres estaciones con viajes ya no figuran en el feed GBFS actual (entre ellas HB102, Hoboken Terminal): sus datos se derivan de los viajes y su capacidad es estimada.

## Documentación
- [`docs/guia_estudiante.md`](docs/guia_estudiante.md): cómo crear el Centro de datos.
- [`unlockingStreaming/README.md`](unlockingStreaming/README.md): cómo funcionan los códigos de desbloqueo.
- [`superset/README.md`](superset/README.md): despliegue y conexiones de Superset.
