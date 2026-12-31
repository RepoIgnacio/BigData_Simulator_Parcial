# -*- coding: utf-8 -*-
"""Pruebas del generador del caso Citi Bike: periodo de los datos, determinismo y archivos con defectos.
Uso (desde esta carpeta, con numpy y pandas instalados):  python -m unittest test_generador -v
Usa el preajuste «mini» (días 1 a 3 de cada mes), que genera en pocos segundos.
"""
import gzip
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

import pandas as pd

AQUI = Path(__file__).resolve().parent
sys.path.insert(0, str(AQUI))
import generar_datos_citibike as gen  # noqa: E402


def generar(salida, periodo=None):
    cmd = [sys.executable, str(AQUI / "generar_datos_citibike.py"), "--preset", "mini", "--salida", str(salida)]
    if periodo is not None:
        cmd += ["--periodo", str(periodo)]
    subprocess.run(cmd, check=True, capture_output=True, text=True)


def huella(carpeta, relativo):
    return hashlib.sha256((Path(carpeta) / relativo).read_bytes()).hexdigest()


def controles(carpeta):
    return json.loads((Path(carpeta) / "controles.json").read_text(encoding="utf-8"))


class PruebasGenerador(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        base = Path(cls.tmp.name)
        cls.a2025, cls.a2026, cls.a2026b = base / "a2025", base / "a2026", base / "a2026b"
        generar(cls.a2025, 2025)
        generar(cls.a2026, 2026)
        generar(cls.a2026b, 2026)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def test_mismo_periodo_mismos_datos(self):
        for rel in ("staging/viajes_2026-01.csv", "staging/viajes_2026-04.csv", "maestros/estaciones.csv",
                    "maestros/parametros_estacion.csv", "controles.json"):
            self.assertEqual(huella(self.a2026, rel), huella(self.a2026b, rel), rel)

    def test_otro_periodo_otras_fechas_y_mismos_dias_de_la_semana(self):
        self.assertFalse((self.a2026 / "staging" / "viajes_2025-01.csv").exists())
        c26 = controles(self.a2026)
        self.assertEqual(c26["periodo"], 2026)
        self.assertTrue(all(m.startswith("2026-") for m in c26["meses"]))
        for t in (date(2026, 1, 1), date(2026, 2, 28), date(2026, 4, 30), date(2028, 2, 29)):
            s = gen.dia_origen(t)
            self.assertEqual((s.year, s.weekday()), (2025, t.weekday()), t)
            self.assertLessEqual(abs((s - date(2025, t.month, min(t.day, 28))).days), 7)

    def test_periodo_2025_conserva_los_viajes_reales(self):
        real = pd.read_csv(gzip.open(AQUI / "base" / "viajes_2025-01.csv.gz", "rt", encoding="utf-8"), dtype=str, keep_default_na=False)
        real = real[real["started_at"].str.slice(8, 10).isin(["01", "02", "03"])]
        gen01 = pd.read_csv(self.a2025 / "staging" / "viajes_2025-01.csv", dtype=str, keep_default_na=False)
        self.assertTrue(set(real["ride_id"]) <= set(gen01["ride_id"]), "todos los viajes reales deben estar")
        limpio = gen01.drop_duplicates()
        sin_defecto = limpio[limpio["ride_id"].isin(real["ride_id"])].merge(real, on="ride_id", suffixes=("", "_r"))
        iguales = (sin_defecto["started_at"] == sin_defecto["started_at_r"]).mean()
        self.assertGreater(iguales, 0.97, "fuera de los defectos agregados, las fechas son las reales")

    def test_las_estaciones_no_cambian_entre_periodos(self):
        a = pd.read_csv(self.a2025 / "maestros" / "estaciones.csv")
        b = pd.read_csv(self.a2026 / "maestros" / "estaciones.csv")
        self.assertEqual(set(a["id_estacion"]), set(b["id_estacion"]))
        self.assertTrue(a["station_id"].is_unique and (a["capacidad"] > 0).all())

    def test_sin_periodo_usa_el_periodo_anterior(self):
        with tempfile.TemporaryDirectory() as d:
            generar(Path(d) / "auto")
            self.assertEqual(controles(Path(d) / "auto")["periodo"], date.today().year - 1)

    def test_la_instancia_no_guarda_las_respuestas(self):
        c = controles(self.a2026)
        self.assertEqual(set(c), {"periodo", "meses", "version_controles"})
        self.assertEqual(sorted(x.name for x in (self.a2026 / "docente").iterdir()), ["metadatos_generacion.json"])

if __name__ == "__main__":
    unittest.main()
