#!/usr/bin/env python3
"""Descarga los puntos de recarga oficiales (DGT, DATEX II v3) y genera un JSON compacto.

Si algo falla o el resultado no es creíble, termina con error y NO toca el JSON anterior.
Uso: python3 actualizar_cargadores.py --salida datos/cargadores.json [--entrada fichero.xml]
"""
import argparse, gzip, json, math, os, re, sys, tempfile, time, urllib.request
import unicodedata
import xml.etree.ElementTree as ET

URLS = [
    "https://nap.dgt.es/datex2/v3/miterd/EnergyInfrastructureTablePublication/electrolineras.xml",
    "https://infocar.dgt.es/datex2/v3/miterd/EnergyInfrastructureTablePublication/electrolineras.xml",
]
CONECTORES = {"iec62196T2COMBO": "CCS2", "iec62196T2": "T2", "chademo": "CHAdeMO"}
LAT, LON = (27.0, 44.5), (-18.5, 4.6)      # España, islas incluidas
KW = (1.0, 1000.0)                          # fuera de este rango es un error del origen
MAX_BYTES = 400 * 1024 * 1024


def loc(el):
    return el.tag.rsplit("}", 1)[-1]


def hijos(el, nombre):
    return [c for c in el if loc(c) == nombre]


def limpio(t):
    return " ".join((t or "").split()).strip(" ,")


def valor(el):
    """Primer texto <value> no vacío (los textos DATEX van por idioma)."""
    if el is not None:
        for v in el.iter():
            if loc(v) == "value" and limpio(v.text):
                return limpio(v.text)
        return limpio(" ".join(el.itertext()))
    return ""


def primero(el, nombre):
    h = hijos(el, nombre)
    return h[0] if h else None


DIAS = ("lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo")


def horario(t):
    """'Martes (09:00 - 21:00) Lunes (09:00 - 21:00)...' (desordenado en origen) -> 'L-D 09:00-21:00'."""
    dias, actual = {}, None
    for dia, a, b in re.findall(r"([A-Za-zÁÉÍÓÚáéíóú]+)|\((\d\d:\d\d) - (\d\d:\d\d)\)", t):
        if dia:
            n = norm(dia)
            if n not in DIAS:
                return t
            actual = DIAS.index(n)
        elif actual is not None:
            dias.setdefault(actual, []).append((a, b))
    if not dias:
        return t
    tramos = {d: "24 h" if ("00:00", "23:59") in v else " y ".join(f"{a}-{b}" for a, b in sorted(v)) for d, v in dias.items()}
    if len(tramos) == 7 and set(tramos.values()) == {"24 h"}:
        return "24 h"
    salida, d = [], 0
    while d < 7:
        fin = d
        while fin < 6 and tramos.get(fin + 1) == tramos.get(d):
            fin += 1
        if d in tramos:
            salida.append("LMXJVSD"[d] + ("-" + "LMXJVSD"[fin] if fin > d else "") + " " + tramos[d])
        d = fin + 1
    return ", ".join(salida)


def leer_sitio(s):
    lat = lon = None
    direccion = {}
    for el in s.iter():
        n = loc(el)
        if n == "latitude" and lat is None:
            lat = float(el.text)
        elif n == "longitude" and lon is None:
            lon = float(el.text)
        elif n == "addressLine":
            k, sep, v = valor(el).partition(":")
            if sep:
                direccion[k.strip().casefold()] = limpio(v)
    if lat is None or lon is None or not (LAT[0] <= lat <= LAT[1] and LON[0] <= lon <= LON[1]):
        return None
    grupos = {}
    for est in hijos(s, "energyInfrastructureStation"):
        for punto in hijos(est, "refillPoint"):
            con = {}
            for c in hijos(punto, "connector"):
                tipo, pot = primero(c, "connectorType"), primero(c, "maxPowerAtSocket")
                if tipo is None or pot is None:
                    continue
                try:
                    kw = round(float(pot.text) / 1000, 1)   # el origen publica vatios
                except (TypeError, ValueError):
                    continue
                cod = CONECTORES.get(limpio(tipo.text))
                if cod and KW[0] <= kw <= KW[1]:
                    con[cod] = max(con.get(cod, 0), kw)
            if con:
                clave = tuple(sorted(con.items()))
                grupos[clave] = grupos.get(clave, 0) + 1
    if not grupos:
        return None
    # Servicios declarados: se guarda el código tal cual; la app lo traduce si lo conoce
    servicios = sorted({limpio(t.text) for f in s.iter() if loc(f) == "supplementalFacility"
                        for t in f if loc(t).endswith("Type") and limpio(t.text)})
    horas = primero(s, "operatingHours")
    etiqueta = primero(horas, "label") if horas is not None else None
    return {
        "id": s.get("id") or f"{lat},{lon}",
        "n": valor(primero(s, "name")),
        "o": valor(primero(s, "operator")),
        "d": direccion.get("dirección", ""),
        "m": direccion.get("municipio", ""),
        "h": horario(limpio(etiqueta.text)) if etiqueta is not None else "",
        "lat": round(lat, 5), "lon": round(lon, 5),
        "p": [[n, dict(c)] for c, n in grupos.items()],
        **({"s": servicios} if servicios else {}),
    }


def transformar(flujo):
    fecha, sitios, total = "", {}, 0
    for _, el in ET.iterparse(flujo, events=("end",)):
        n = loc(el)
        if n == "publicationTime" and not fecha:
            fecha = limpio(el.text)
        elif n == "energyInfrastructureSite":
            total += 1
            try:
                r = leer_sitio(el)
            except (TypeError, ValueError):
                r = None
            if r:
                sitios[r["id"]] = r
            el.clear()
    return fecha, list(sitios.values()), total


def norm(t):
    t = unicodedata.normalize("NFD", t or "").encode("ascii", "ignore").decode().casefold()
    return re.sub(r"[^a-z0-9]+", " ", t).strip()


def metros(a, b):
    return 111190 * math.hypot(a[0] - b[0], (a[1] - b[1]) * math.cos(math.radians(a[0])))


def unir_precios(sitios, est, redes, max_m=150):
    """Asigna a cada sitio la tarifa Reve del mismo operador a menos de max_m. Si hay duda, no asigna precio."""
    def marca(op):
        return next((r["id"] for r in redes if r["patron"] and re.search(r["patron"], op, re.I)), None) or norm(op)
    rejilla, tarifas, indice, n = {}, [], {}, 0
    for cid, c in est["conectores"].items():
        rejilla.setdefault((round(c[0], 2), round(c[1], 2)), []).append((cid, c))
    for s in sitios:
        m, cerca = marca(s["o"]), []
        for i in (-1, 0, 1):
            for j in (-1, 0, 1):
                for cid, c in rejilla.get((round(round(s["lat"], 2) + i / 100, 2), round(round(s["lon"], 2) + j / 100, 2)), []):
                    d = metros((s["lat"], s["lon"]), c)
                    if d <= max_m and marca(c[2]) == m:
                        cerca.append((cid, c, d))
        serv = {x for _, c, _ in cerca for x in c[5]}
        if serv:
            s["s"] = sorted(serv | set(s.get("s", [])))
        for cod in ("CCS2", "T2"):
            con = [(c[4], -d, est["tarifas"][cid]) for cid, c, d in cerca if c[3] == cod and est["tarifas"].get(cid)]
            if con:                                       # la del conector más potente, que es el que usa la app
                t = max(con, key=lambda x: x[:2])[2]
                clave = json.dumps(t, sort_keys=True)
                if clave not in indice:
                    indice[clave] = len(tarifas)
                    tarifas.append(t)
                s.setdefault("t", {})[cod] = indice[clave]
        n += "t" in s
    print(f"Con precio oficial: {n} de {len(sitios)}")
    return tarifas


def controles(sitios, total, minimo):
    """Cuadres: si el origen cambia de formato, es mejor no publicar que publicar mal."""
    n = len(sitios)
    fallos = []
    if n < minimo:
        fallos.append(f"solo {n} emplazamientos válidos (mínimo {minimo})")
    if n:
        if sum(1 for s in sitios if not s["o"]) / n > 0.05:
            fallos.append("falta el operador en más del 5 %")
        if not any("CCS2" in c for s in sitios for _, c in s["p"]):
            fallos.append("ningún conector CCS: ha cambiado la codificación")
        for marca in ("tesla", "iberdrola", "repsol"):
            if minimo > 100 and not any(marca in s["o"].casefold() for s in sitios):
                fallos.append(f"no aparece ningún cargador de {marca}")
    if fallos:
        sys.exit("ERROR, no se publica:\n - " + "\n - ".join(fallos))
    print(f"Leídos {total}, válidos {n}, con servicios declarados {sum(1 for s in sitios if s.get('s'))}")


def descargar(destino):
    errores = []
    for url in URLS:
        for intento in range(1, 4):
            try:
                pet = urllib.request.Request(url, headers={"User-Agent": "recarga-en-ruta/1.0 (uso personal)"})
                with urllib.request.urlopen(pet, timeout=180) as r, open(destino, "wb") as f:
                    tam = 0
                    while bloque := r.read(1 << 20):
                        tam += len(bloque)
                        if tam > MAX_BYTES:
                            raise OSError("fichero demasiado grande")
                        f.write(bloque)
                return
            except OSError as e:
                errores.append(f"{url} intento {intento}: {e}")
                time.sleep(5 * intento)
    sys.exit("ERROR de descarga:\n" + "\n".join(errores))


def main():
    a = argparse.ArgumentParser()
    a.add_argument("--salida", required=True)
    a.add_argument("--entrada")
    a.add_argument("--precios")
    a.add_argument("--config", default=os.path.join(os.path.dirname(__file__), "..", "config.json"))
    a.add_argument("--minimo", type=int, default=9000)
    a = a.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        xml = a.entrada or os.path.join(tmp, "dgt.xml")
        if not a.entrada:
            descargar(xml)
        with open(xml, "rb") as f:
            if b"<!DOCTYPE" in f.read(4096):
                sys.exit("ERROR: XML con DOCTYPE, no se procesa")
        with open(xml, "rb") as f:
            fecha, sitios, total = transformar(f)
    controles(sitios, total, a.minimo)
    extra = {}
    if a.precios and os.path.exists(a.precios):
        with gzip.open(a.precios, "rt", encoding="utf-8") as f:
            est = json.load(f)
        with open(a.config, encoding="utf-8") as f:
            extra = {"tarifas": unir_precios(sitios, est, json.load(f)["redes"]), "fechaPrecios": est["fecha"]}
    os.makedirs(os.path.dirname(a.salida) or ".", exist_ok=True)
    prov = a.salida + ".tmp"
    with open(prov, "w", encoding="utf-8") as f:
        json.dump({"fecha": fecha, **extra, "sitios": sitios}, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(prov, a.salida)


if __name__ == "__main__":
    main()
