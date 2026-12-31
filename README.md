# Centro de datos Asignatura Big Data (BIY7131) · Plataforma de evaluaciones parciales

**Plataforma de datos para las evaluaciones parciales 2 y 3 de la asignatura Big Data de Duoc UC.** Es una aplicación web que cada estudiante levanta en su propia cuenta de **AWS Academy Learner Lab**. De aquí salen todos los datos de los parciales: no hace falta buscar archivos ni depender de APIs públicas.

## Para qué sirve
En las evaluaciones parciales trabajarás con un caso nuevo, **Citi Bike**: el sistema de bicicletas compartidas de Jersey City y Hoboken (Nueva Jersey, Estados Unidos). Sus estaciones se vacían o se llenan según la hora, y operaciones necesita saber dónde llevar bicicletas. El Centro de datos te entrega, sobre ese caso:

| Parcial | Qué te entrega | Qué haces con ello |
|---|---|---|
| **Parcial 2 · Batch** | Viajes de enero a abril del periodo anterior al actual (se calcula solo al crear tu entorno) y los maestros de estaciones y de parámetros de estación. Los viajes parten de los datos reales de Citi Bike y llegan con los problemas de calidad de un sistema real | Los exportas a tu bucket de S3 y los llevas por ingesta, limpieza, data lake, procesamiento y visualización |
| **Parcial 3 · Streaming** | Viajes que comienzan y el estado de cada estación en vivo, con el formato del feed GBFS | Los envías a Kinesis, los validas con Lambda, los guardas con Firehose y los cruzas con el batch |

> Esta plataforma es **distinta** de la de las actividades semanales (caso Cordillera Retail): se crea en otra instancia, con otro bucket. No reutilices la pila semanal.

## Antes de empezar
1. Descarga la plantilla [`centro-datos-bigdata-parcial.yaml`](https://raw.githubusercontent.com/RepoIgnacio/BigData_Simulator_Parcial/main/plataforma/cloudformation/centro-datos-bigdata-parcial.yaml) (clic derecho, *Guardar enlace como*).
2. Inventa una **clave de acceso** de 8 a 40 caracteres y anótala. Se pide para exportar y para editar datos. Compruébala con **Ingresar clave** al abrir el Centro de datos: no se puede recuperar.

## Crear tu entorno
1. En AWS Academy abre el **Learner Lab**, pulsa **Start Lab** y entra a la consola de AWS.
2. **CloudFormation** → **Create stack** → **With new resources** → **Upload a template file** → elige `centro-datos-bigdata-parcial.yaml`.
3. Nombre de la pila: `centro-datos-big-data-parcial`. Escribe tu **ClaveAcceso**. Deja **PeriodoDatos** en `auto`: carga los datos del periodo anterior al que cursas la asignatura. **NombreParDeClaves** ya viene en `vockey`, el par de claves del Learner Lab: déjalo así (puedes descargarlo en **AWS Details** de AWS Academy). **AbrirSSH** ya viene en `si` (lo necesitas para instalar Superset): déjalo así. Deja lo demás igual.
4. En **Configurar opciones de pila** → **Permisos** → **Rol de IAM**, selecciona **LabRole**. Luego **Next** → **Submit**.
5. Espera **CREATE_COMPLETE** (8 a 15 minutos).
6. En la pestaña **Outputs** abre **UrlDashboard** (con `http://`) y anota **NombreBucket**.
7. En la página de inicio pulsa **Ingresar clave**, escribe tu clave y comprueba el acceso a S3. Debe decir *Accesible*.

Se crea una instancia EC2, un bucket de S3 **propio** (el de tu plataforma de evaluaciones parciales, con un nombre del tipo `centro-datos-bigdata-parcial-bucket-a1b2c3d4`), un grupo de seguridad y una IP elástica. Todo en tu cuenta. El paso a paso completo está en [`plataforma/docs/guia_estudiante.md`](plataforma/docs/guia_estudiante.md).

## Cómo se usa
- **Parcial 2 (batch):** disponible desde el inicio.
- **Parcial 3 (streaming):** aparece con un candado. Tu docente te entregará un **código de desbloqueo** cuando corresponda. No es tu clave de acceso.
- Lo que construyas en AWS (Glue, DataBrew, Athena, Kinesis, Lambda, Firehose, Superset) lo haces tú, siguiendo el enunciado de cada parcial.

## Al terminar
Detén el simulador de streaming y, si no vas a seguir, elimina la pila desde CloudFormation. El bucket se conserva: vacíalo y elimínalo si ya no lo necesitas. **No pulses Reset** en el Learner Lab: borra todo.

## Examen final transversal
El examen final transversal (EFT) tiene su propia plataforma y su propio repositorio: [`BigData_Simulator_EFT`](https://github.com/RepoIgnacio/BigData_Simulator_EFT). No se crea con esta plantilla.

## Estado
Probado en local (Docker) y en AWS Academy Learner Lab.

## Datos
Los viajes y estaciones provienen de **Citi Bike System Data** (https://citibikenyc.com/system-data), de Lyft Bikes and Scooters, LLC, adaptados con fines educativos.

## Autor
Desarrollado por **Ignacio Andrés Pastenet Muñoz**. Docente y Coordinador de Línea Cloud, DuocUC.
