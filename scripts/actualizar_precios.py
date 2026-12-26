#!/usr/bin/env python3
"""Acumula ubicaciones y tarifas de la API oficial de Reve (Red Eléctrica), que admite 5 consultas por hora.

Se ejecuta cada hora: avanza unas páginas, guarda por dónde va y, cuando termina, pide solo los cambios.
La clave se lee de REVE_API_KEY. Sin clave no hace nada. Uso: actualizar_precios.py estado.json.gz
"""
import datetime as dt, gzip, json, os, sys, urllib.error, urllib.parse, urllib.request

BASE = os.environ.get("REVE_URL", "https://www.mapareve.es/api/external/v1")
CONSULTAS, LIMITE, DIAS_COMPLETO = 5, 100, 30
CODIGOS = {"IEC_62196_T2_COMBO": "CCS2", "IEC_62196_T2": "T2"}
FASES = (("loc", "/locations", {"only_dynamic_info": "true"}), ("tar", "/connectors/tariffs", {}))


def lista(x):
    return x if isinstance(x, list) else [] if x is None else [x]


def ahora():
    return dt.datetime.now(dt.timezone.utc)


def simplificar(tarifas):
    """Tarifas en euros con IVA. La API da el precio sin IVA y el porcentaje aparte."""
    salida = []
    for t in lista(tarifas):
        fin = t.get("end_date_time")
        if t.get("currency") != "EUR" or (fin and dt.datetime.fromisoformat(fin.replace("Z", "+00:00")) < ahora()):
            continue
        elems = []
        for e in lista(t.get("elements")):
            r = {k: v for k, v in (next(iter(lista(e.get("restrictions"))), None) or {}).items() if v not in (None, "", [])}
            if "reservation" in r:
                continue
            c = [[p["type"], round(float(p["price"]) * (1 + float(p.get("vat") or 0) / 100), 5)]
                 for p in lista(e.get("price_components")) if p.get("type") in ("ENERGY", "TIME", "FLAT")]
            if c:
                elems.append({"c": c, **({"r": r} if r else {})})
        if elems:
            salida.append(elems)
    return salida


def guardar_loc(est, loc):
    for ev in lista(loc.get("evses")):
        for c in lista(ev.get("connectors")):
            cod = CODIGOS.get(c.get("standard"))
            if cod:
                est["conectores"][c["id"]] = [round(float(loc["coordinates"]["latitude"]), 5), round(float(loc["coordinates"]["longitude"]), 5),
                                              loc.get("cpo_name") or "", cod, (c.get("max_electric_power") or 0) / 1000, loc.get("facilities") or []]


def guardar_tar(est, x):
    est["tarifas"][x["connector_id"]] = simplificar(x.get("tariffs"))


def pedir(ruta, params, clave):
    pet = urllib.request.Request(f"{BASE}{ruta}?{urllib.parse.urlencode(params)}", headers={"x-api-key": clave, "Accept": "application/json"})
    with urllib.request.urlopen(pet, timeout=60) as r:
        return json.load(r), int(r.headers.get("total-pages") or 0)


def avanzar(est, fase, ruta, extra, clave):
    f = est[fase]
    if f["completo"] and (ahora() - dt.datetime.fromisoformat(f["completo"])).days >= DIAS_COMPLETO:
        f.update(pag=1, desde=None, completo=None)
    for _ in range(CONSULTAS):
        if f["pag"] == 1:
            f["inicio"] = ahora().isoformat(timespec="seconds")
        params = {"page": f["pag"], "limit": LIMITE, **extra, **({"date_from": f["desde"]} if f["desde"] else {})}
        try:
            datos, paginas = pedir(ruta, params, clave)
        except urllib.error.HTTPError as e:
            print(f"{ruta}: HTTP {e.code}" + (" (límite de consultas, sigue en la próxima hora)" if e.code == 429 else ""))
            if e.code in (401, 403):
                sys.exit("La clave REVE_API_KEY no es válida")
            return
        except OSError as e:
            print(f"{ruta}: {e}")
            return
        malos = 0
        for x in datos:
            try:
                (guardar_loc if fase == "loc" else guardar_tar)(est, x)
            except (KeyError, TypeError, ValueError, AttributeError):
                malos += 1
        if datos and malos > len(datos) / 2:
            sys.exit(f"{ruta}: formato no reconocido, no se guarda nada")
        if len(datos) < LIMITE or (paginas and f["pag"] >= paginas):
            if not f["desde"]:
                f["completo"] = f["inicio"]
            f.update(pag=1, desde=f["inicio"])
            return
        f["pag"] += 1


def main():
    destino, clave = sys.argv[1], os.environ.get("REVE_API_KEY", "").strip()
    if not clave:
        print("Sin REVE_API_KEY: la app usará precios orientativos")
        return
    nuevo = {"pag": 1, "desde": None, "inicio": None, "completo": None}
    est = {"loc": dict(nuevo), "tar": dict(nuevo), "conectores": {}, "tarifas": {}}
    if os.path.exists(destino):
        with gzip.open(destino, "rt", encoding="utf-8") as f:
            est = json.load(f)
    for fase, ruta, extra in FASES:
        avanzar(est, fase, ruta, extra, clave)
    est["fecha"] = ahora().isoformat(timespec="seconds")
    os.makedirs(os.path.dirname(destino) or ".", exist_ok=True)
    with gzip.open(destino + ".tmp", "wt", encoding="utf-8") as f:
        json.dump(est, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(destino + ".tmp", destino)
    print(f"Conectores {len(est['conectores'])}, tarifas {len(est['tarifas'])}; ubicaciones " +
          ("completas" if est["loc"]["completo"] else f"en página {est['loc']['pag']}") + ", tarifas " + ("completas" if est["tar"]["completo"] else f"en página {est['tar']['pag']}"))


if __name__ == "__main__":
    main()
