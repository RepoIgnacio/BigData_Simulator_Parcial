# -*- coding: utf-8 -*-
"""Generador de datos del caso Citi Bike (Jersey City y Hoboken) para las evaluaciones parciales de Big Data.

Parte de viajes reales de Citi Bike (enero a abril de 2025, red de Jersey City y Hoboken) y los lleva al periodo pedido:
cada día del periodo toma los viajes del día de 2025 con el mismo día de la semana más cercano, con las mismas horas y
duraciones. Los archivos se entregan como los deja el sistema fuente, con sus problemas de calidad.

Salida:
    staging/    viajes_AAAA-MM.csv y manifest.json
    maestros/   estaciones.csv, parametros_estacion.csv y estado_inicial.csv
    docente/    metadatos_generacion.json
    controles.json   periodo y meses del lote (el backend agrega el tamaño de los archivos exportados)

Fuente de los datos base: Citi Bike System Data (https://citibikenyc.com/system-data), Lyft Bikes and Scooters, LLC.
"""
import argparse
import hashlib
import json
import math
import os
import time
import uuid
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

VERSION = "1.0"
PERIODO_BASE = 2025
BASE = Path(__file__).resolve().parent / "base"
MESES = (1, 2, 3, 4)
FORMATOS = {1: "estandar", 2: "estandar", 3: "truncado", 4: "legado"}
COLS = ["ride_id", "rideable_type", "started_at", "ended_at", "start_station_name", "start_station_id",
        "end_station_name", "end_station_id", "start_lat", "start_lng", "end_lat", "end_lng", "member_casual"]
TASAS = {"duplicado": 0.006, "fecha_formato_eeuu": 0.015, "tipo_bicicleta_inconsistente": 0.02,
         "estacion_de_prueba": 0.003, "coordenadas_en_cero": 0.003, "termino_antes_del_inicio": 0.003}
VARIANTES_TIPO = {"electric_bike": ["Electric Bike", "ELECTRIC_BIKE", "electric"],
                  "classic_bike": ["Classic Bike", "CLASSIC_BIKE", "classic"]}
HORAS_PUNTA = (7, 8, 17, 18)


# ---------------------------------------------------------------------------------------------- base y periodo
def leer_base(mini=False):
    partes = []
    for m in MESES:
        d = pd.read_csv(BASE / f"viajes_{PERIODO_BASE}-{m:02d}.csv.gz", dtype=str, keep_default_na=False)
        if mini:
            d = d[d["started_at"].str.slice(8, 10).isin(["01", "02", "03"])]
        partes.append(d)
    return pd.concat(partes, ignore_index=True)[COLS]


def dia_origen(t):
    """Día de 2025 cuyos viajes se usan para el día t del periodo: mismo día de la semana, fecha más cercana."""
    s0 = date(PERIODO_BASE, t.month, min(t.day, 28) if t.month == 2 else t.day)
    k = ((t.weekday() - s0.weekday() + 3) % 7) - 3
    s = s0 + timedelta(days=k)
    if s < date(PERIODO_BASE, 1, 1):
        s += timedelta(days=7)
    if s > date(PERIODO_BASE, 4, 30):
        s -= timedelta(days=7)
    return s


def llevar_al_periodo(base, periodo, mini=False):
    if periodo == PERIODO_BASE:
        return base.copy()
    base = base.assign(_dia=base["started_at"].str.slice(0, 10))
    grupos = {k: g for k, g in base.groupby("_dia", sort=False)}
    partes = []
    t = date(periodo, 1, 1)
    while t <= date(periodo, 4, 30):
        if not mini or t.day <= 3:
            g = grupos.get(dia_origen(t).isoformat())
            if g is not None:
                ini = pd.to_datetime(g["started_at"], format="%Y-%m-%d %H:%M:%S")
                fin = pd.to_datetime(g["ended_at"], format="%Y-%m-%d %H:%M:%S")
                nuevo_ini = pd.Timestamp(t) + (ini - ini.dt.normalize())
                n = g.copy()
                n["started_at"] = nuevo_ini.dt.strftime("%Y-%m-%d %H:%M:%S")
                n["ended_at"] = (nuevo_ini + (fin - ini)).dt.strftime("%Y-%m-%d %H:%M:%S")
                n["ride_id"] = [hashlib.md5(f"{r}|{t}".encode()).hexdigest()[:16].upper() for r in g["ride_id"]]
                partes.append(n)
        t += timedelta(days=1)
    d = pd.concat(partes, ignore_index=True).drop(columns="_dia")
    return d.sort_values(["started_at", "ride_id"], kind="stable").reset_index(drop=True)


# ---------------------------------------------------------------------------------------------- maestros
def estaciones(viajes):
    """Maestro con las estaciones de Jersey City y Hoboken que tienen viajes. Datos de GBFS cuando existen."""
    gbfs = pd.read_csv(BASE / "estaciones_gbfs.csv", dtype=str).set_index("short_name")
    sal = viajes.groupby("start_station_id")
    ids = sorted(i for i in sal.groups if i.startswith(("JC", "HB")))
    dias = viajes["started_at"].str.slice(0, 10).nunique()
    filas = []
    for i in ids:
        g = sal.get_group(i)
        if i in gbfs.index and int(gbfs.at[i, "capacidad"]) > 0:
            x = gbfs.loc[i]
            fila = [i, x["station_id"], x["nombre"], float(x["lat"]), float(x["lon"]), int(x["capacidad"])]
        else:  # estación que ya no figura en GBFS: se describe con sus viajes y se estima su capacidad
            nombre = g["start_station_name"].mode().iloc[0]
            cap = int(min(60, max(15, round(len(g) / max(dias, 1) * 0.6))))
            fila = [i, str(uuid.uuid5(uuid.NAMESPACE_URL, f"citibike-jc/{i}")), nombre,
                    round(pd.to_numeric(g["start_lat"]).median(), 6), round(pd.to_numeric(g["start_lng"]).median(), 6), cap]
        filas.append(fila + ["Hoboken" if i.startswith("HB") else "Jersey City"])
    return pd.DataFrame(filas, columns=["id_estacion", "station_id", "nombre_estacion", "latitud", "longitud", "capacidad", "ciudad"])


def parametros(est, viajes):
    """Demanda en hora punta y umbrales de alerta por estación (como el punto de reorden de un inventario)."""
    ini = pd.to_datetime(viajes["started_at"], format="%Y-%m-%d %H:%M:%S")
    fin = pd.to_datetime(viajes["ended_at"], format="%Y-%m-%d %H:%M:%S")
    laborales = ini.dt.day_of_week < 5
    n_horas = ini[laborales].dt.date.nunique() * len(HORAS_PUNTA)
    sal = viajes[laborales & ini.dt.hour.isin(HORAS_PUNTA)].groupby("start_station_id").size() / n_horas
    lleg = viajes[(fin.dt.day_of_week < 5) & fin.dt.hour.isin(HORAS_PUNTA)].groupby("end_station_id").size() / n_horas
    filas = []
    for r in est.itertuples():
        s, l = float(sal.get(r.id_estacion, 0.0)), float(lleg.get(r.id_estacion, 0.0))
        vacia = max(2, math.ceil(s))
        llena = r.capacidad - max(2, math.ceil(l))
        if llena <= vacia:
            vacia, llena = max(1, r.capacidad // 4), r.capacidad - max(1, r.capacidad // 4)
        filas.append([r.id_estacion, round(s, 2), round(l, 2), vacia, llena])
    return pd.DataFrame(filas, columns=["id_estacion", "salidas_hora_punta", "llegadas_hora_punta", "umbral_vacia", "umbral_llena"])


def estado_inicial(est):
    bicis = (est["capacidad"] * 0.55).round().astype(int)
    elec = (bicis * 0.6).round().astype(int)
    return pd.DataFrame({"id_estacion": est["id_estacion"], "bicicletas_clasicas": bicis - elec, "bicicletas_electricas": elec})


# ---------------------------------------------------------------------------------------------- defectos
def fecha_eeuu(serie):
    return pd.to_datetime(serie, format="%Y-%m-%d %H:%M:%S").dt.strftime("%m/%d/%Y %H:%M")


def con_defectos(d, rng):
    """Agrega los defectos a un mes. Devuelve el archivo resultante y la cantidad de filas de cada defecto."""
    d = d.reset_index(drop=True).copy()
    n = len(d)
    perm = rng.permutation(n)
    cant = {k: int(round(n * v)) for k, v in TASAS.items()}
    pos, sel = 0, {}
    for k in ["fecha_formato_eeuu", "tipo_bicicleta_inconsistente", "estacion_de_prueba", "coordenadas_en_cero", "termino_antes_del_inicio"]:
        sel[k] = np.sort(perm[pos:pos + cant[k]])
        pos += cant[k]

    i = sel["termino_antes_del_inicio"]
    d.loc[i, ["started_at", "ended_at"]] = d.loc[i, ["ended_at", "started_at"]].to_numpy()
    i = sel["fecha_formato_eeuu"]
    d.loc[i, "started_at"] = fecha_eeuu(d.loc[i, "started_at"]).to_numpy()
    d.loc[i, "ended_at"] = fecha_eeuu(d.loc[i, "ended_at"]).to_numpy()
    i = sel["tipo_bicicleta_inconsistente"]
    d.loc[i, "rideable_type"] = [VARIANTES_TIPO.get(t, [t])[int(rng.integers(0, 3))] for t in d.loc[i, "rideable_type"]]
    i = sel["estacion_de_prueba"]
    d.loc[i, "start_station_id"] = "TEST-" + d.loc[i, "start_station_id"].str.slice(0, 2) + "01"
    d.loc[i, "start_station_name"] = "Depot Test Station"
    i = sel["coordenadas_en_cero"]
    d.loc[i, ["start_lat", "start_lng"]] = "0.0"

    dup = np.sort(rng.choice(n, size=cant["duplicado"], replace=False))
    d["_orden"] = np.arange(n, dtype=float)
    copias = d.loc[dup].copy()
    copias["_orden"] = copias["_orden"] + 0.5  # cada copia queda justo después de su original
    d = pd.concat([d, copias]).sort_values("_orden", kind="stable").drop(columns="_orden").reset_index(drop=True)
    return d, cant


# ---------------------------------------------------------------------------------------------- principal
def generar(out, periodo, mini=False, semilla=20250101):
    """Genera los datos del periodo en la carpeta out. Devuelve el registro de defectos de cada archivo
    (no se escribe en la instancia: lo usa la herramienta de pauta del docente)."""
    t0 = time.time()
    out = Path(out)
    for sub in ("staging", "maestros", "docente"):
        (out / sub).mkdir(parents=True, exist_ok=True)

    print(f"[1/4] Viajes base ({PERIODO_BASE}) llevados al periodo {periodo}")
    viajes = llevar_al_periodo(leer_base(mini), periodo, mini)

    print("[2/4] Maestros de estaciones")
    est = estaciones(viajes)
    est.to_csv(out / "maestros" / "estaciones.csv", index=False)
    parametros(est, viajes).to_csv(out / "maestros" / "parametros_estacion.csv", index=False)
    estado_inicial(est).to_csv(out / "maestros" / "estado_inicial.csv", index=False)

    print("[3/4] Archivos mensuales")
    rng = np.random.default_rng([semilla, periodo])
    manifiesto, registro, filas = [], [], {}
    mes = viajes["started_at"].str.slice(5, 7).astype(int)
    for m in MESES:
        archivo = f"viajes_{periodo}-{m:02d}.csv"
        d, cant = con_defectos(viajes[mes == m], rng)
        d.to_csv(out / "staging" / archivo, index=False, lineterminator="\n")
        manifiesto.append({"archivo": archivo, "dataset": "viajes", "formato": FORMATOS[m]})
        registro += [[archivo, k, v] for k, v in cant.items()]
        filas[archivo] = len(d)
    (out / "staging" / "manifest.json").write_text(json.dumps(manifiesto, indent=1), encoding="utf-8")

    print("[4/4] Metadatos")
    meses = [x["archivo"][len("viajes_"):-len(".csv")] for x in manifiesto]
    (out / "controles.json").write_text(json.dumps({"periodo": periodo, "meses": meses, "version_controles": 2}, indent=1), encoding="utf-8")
    meta = dict(version_generador=VERSION, preset="mini" if mini else "curso", periodo=periodo, periodo_base=PERIODO_BASE,
                fuente="Citi Bike System Data (Jersey City y Hoboken), https://citibikenyc.com/system-data",
                estaciones=len(est), filas=filas, segundos=round(time.time() - t0, 1))
    (out / "docente" / "metadatos_generacion.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"      Listo en {round(time.time() - t0, 1)} s. Periodo de los datos: {periodo}. Viajes: {sum(filas.values())}")
    return registro


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--salida", default="../salida/curso")
    ap.add_argument("--preset", choices=["curso", "mini"], default="curso", help="mini: solo los días 1 a 3 de cada mes (pruebas)")
    ap.add_argument("--semilla", type=int, default=20250101)
    ap.add_argument("--periodo", type=int, default=int(os.environ["PERIODO_DATOS"]) if os.environ.get("PERIODO_DATOS") else None,
                    help="periodo de los datos (por defecto, el periodo anterior al actual: el año anterior a hoy)")
    args = ap.parse_args()
    generar(args.salida, args.periodo or (date.today().year - 1), args.preset == "mini", args.semilla)


if __name__ == "__main__":
    main()
