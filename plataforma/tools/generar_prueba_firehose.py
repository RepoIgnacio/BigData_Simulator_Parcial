#!/usr/bin/env python3
"""Genera frontend/public/insumos/streaming/prueba_firehose.json, el evento de prueba de la función Lambda.

Resultados esperados: r1 Ok (viaje), r2 ProcessingFailed (tipo de bicicleta no válido), r3 Ok (viaje repetido: la
Lambda no lo detecta, se descarta después en Athena), r4 Ok (estado de estación), r5 ProcessingFailed (bicicletas
negativas).
"""
import base64
import json
from pathlib import Path

SID = "782dd21c-d751-50fd-baa5-0ffb8a6c5c89"  # HB102, Hoboken Terminal - River St & Hudson Pl
viaje = {
    "tipo_evento": "viaje_iniciado", "station_id": SID, "ride_id": "6B10405DA9D9A760", "rideable_type": "electric_bike",
    "member_casual": "member", "started_at": "2026-05-04T12:05:32.350Z", "ingesta_utc": "2026-05-04T12:05:32.900+00:00",
}
estado = {
    "tipo_evento": "estado_estacion", "station_id": SID, "num_bikes_available": 12, "num_ebikes_available": 7,
    "num_docks_available": 48, "is_renting": 1, "is_returning": 1, "last_reported": 1777896332,
    "ingesta_utc": "2026-05-04T12:05:33.100+00:00",
}
registros = [
    ("r1", viaje),
    ("r2", {**viaje, "ride_id": "E0FFCF6AAA7EFD5E", "rideable_type": "scooter"}),
    ("r3", dict(viaje)),
    ("r4", estado),
    ("r5", {**estado, "num_bikes_available": -1}),
]
salida = {"records": [
    {"recordId": rid, "data": base64.b64encode((json.dumps(ev, ensure_ascii=False) + "\n").encode("utf-8")).decode("ascii")}
    for rid, ev in registros
]}
destino = Path(__file__).resolve().parent.parent / "frontend" / "public" / "insumos" / "streaming" / "prueba_firehose.json"
destino.write_text(json.dumps(salida, indent=2) + "\n", encoding="utf-8")
print("escrito", destino)
