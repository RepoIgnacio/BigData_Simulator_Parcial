"""Transformación de eventos de Citi Bike (Jersey City y Hoboken) para Amazon Data Firehose.

Recibe dos tipos de evento:
  viaje_iniciado   un viaje que comienza en una estación
  estado_estacion  bicicletas y anclajes de una estación, con los nombres del feed GBFS station_status
Rechaza (ProcessingFailed) los registros que no cumplen las reglas y deja los válidos con fecha y hora en UTC.
"""
import base64
import json
import re
from datetime import timezone, datetime

TIPOS = ("viaje_iniciado", "estado_estacion")
TIPOS_BICICLETA = ("classic_bike", "electric_bike")
TIPOS_USUARIO = ("member", "casual")
# Identificador de estación de GBFS: un UUID o, en algunas estaciones nuevas, un número largo
RE_STATION_ID = re.compile(r"^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9]{6,20})$")
RE_RIDE_ID = re.compile(r"^[0-9A-F]{16}$")
MAX_EPOCH = 253402300799  # 9999-12-31 23:59:59 UTC


def _entero(valor):
    if isinstance(valor, bool):
        raise ValueError("no es un entero")
    if isinstance(valor, int):
        return valor
    if isinstance(valor, str) and re.fullmatch(r"-?\d+", valor.strip()):
        return int(valor.strip())
    raise ValueError("no es un entero")


def transformar(evento):
    if not isinstance(evento, dict) or evento.get("tipo_evento") not in TIPOS:
        raise ValueError("tipo_evento no permitido")
    tipo = evento["tipo_evento"]
    if not isinstance(evento.get("station_id"), str) or not RE_STATION_ID.match(evento["station_id"]):
        raise ValueError("station_id inválido")

    salida = {
        "tipo_evento": tipo,
        "station_id": evento["station_id"],
        "ride_id": None,
        "rideable_type": None,
        "member_casual": None,
        "num_bikes_available": None,
        "num_ebikes_available": None,
        "num_docks_available": None,
        "is_renting": None,
        "is_returning": None,
    }

    if tipo == "viaje_iniciado":
        if not isinstance(evento.get("ride_id"), str) or not RE_RIDE_ID.match(evento["ride_id"]):
            raise ValueError("ride_id inválido")
        if evento.get("rideable_type") not in TIPOS_BICICLETA:
            raise ValueError("rideable_type inválido")
        if evento.get("member_casual") not in TIPOS_USUARIO:
            raise ValueError("member_casual inválido")
        fecha = datetime.fromisoformat(evento["started_at"].replace("Z", "+00:00"))
        if fecha.tzinfo is None:
            raise ValueError("Falta zona horaria")
        salida.update({
            "ride_id": evento["ride_id"],
            "rideable_type": evento["rideable_type"],
            "member_casual": evento["member_casual"],
        })
    else:
        bicicletas = _entero(evento["num_bikes_available"])
        electricas = _entero(evento["num_ebikes_available"])
        anclajes = _entero(evento["num_docks_available"])
        if bicicletas < 0 or electricas < 0 or anclajes < 0:
            raise ValueError("Cantidad negativa")
        if electricas > bicicletas:
            raise ValueError("Más eléctricas que bicicletas")
        renta = _entero(evento["is_renting"])
        devuelve = _entero(evento["is_returning"])
        if renta not in (0, 1) or devuelve not in (0, 1):
            raise ValueError("is_renting o is_returning inválido")
        segundos = _entero(evento["last_reported"])  # GBFS: segundos desde 1970 (epoch)
        if segundos <= 0 or segundos > MAX_EPOCH:
            raise ValueError("last_reported inválido")
        fecha = datetime.fromtimestamp(segundos, tz=timezone.utc)
        salida.update({
            "num_bikes_available": bicicletas,
            "num_ebikes_available": electricas,
            "num_docks_available": anclajes,
            "is_renting": renta,
            "is_returning": devuelve,
        })

    fecha = fecha.astimezone(timezone.utc)
    salida.update({
        "fecha_utc": fecha.date().isoformat(),
        "hora_utc": fecha.strftime("%H:%M:%S"),
        "minuto_utc": fecha.strftime("%Y-%m-%d %H:%M"),
        "evento_utc": fecha.isoformat(),
        "ingesta_utc": evento.get("ingesta_utc"),
    })
    return salida


def lambda_handler(event, context):
    resultados = []
    for registro in event["records"]:
        salida = {"recordId": registro["recordId"], "data": registro["data"]}
        try:
            original = base64.b64decode(registro["data"], validate=True)
            evento = transformar(json.loads(original))
            linea = json.dumps(evento, allow_nan=False, ensure_ascii=False) + "\n"
            salida["data"] = base64.b64encode(linea.encode("utf-8")).decode("ascii")
            salida["result"] = "Ok"
        except (KeyError, ValueError, AttributeError, TypeError, OverflowError, OSError) as error:
            print("Registro inválido", registro["recordId"], type(error).__name__, error)
            salida["result"] = "ProcessingFailed"
        resultados.append(salida)
    return {"records": resultados}
