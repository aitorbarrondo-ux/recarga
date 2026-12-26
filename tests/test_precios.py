"""Imita la API de Reve (formato de su documentación) y comprueba paginado, límite, IVA y unión con la DGT."""
import gzip, http.server, json, os, subprocess, sys, tempfile, threading, urllib.parse
R = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "scripts"); sys.path.insert(0, R)
import actualizar_cargadores as D
LOC = [dict(id=f"L{i}", cpo_name="REPSOL SOLUCIONES ENERGÉTICAS SA", coordinates=dict(latitude=str(40 + i / 1000), longitude="-3.7"), facilities=["CAFE"],
            evses=[dict(id=f"E{i}", connectors=[dict(id=f"C{i}", standard="IEC_62196_T2_COMBO", max_electric_power=150000)])]) for i in range(730)]
TAR = [dict(connector_id=f"C{i}", tariffs=[dict(id="t", currency="EUR", elements=[dict(price_components=[dict(type="ENERGY", price="0.40", vat="21.0", step_size=1)], restrictions=None)])]) for i in range(730)]
vistos = []
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        u = urllib.parse.urlparse(self.path); q = {k: v[0] for k, v in urllib.parse.parse_qs(u.query).items()}
        assert self.headers["x-api-key"] == "K"; vistos.append((u.path, q))
        if S["429"]: self.send_response(429); self.end_headers(); return
        d = LOC if u.path == "/locations" else TAR
        if "date_from" in q: d = []
        p = int(q["page"]); b = json.dumps(d[(p - 1) * 100:p * 100]).encode()
        self.send_response(200); self.send_header("total-pages", str(-(-len(d) // 100))); self.end_headers(); self.wfile.write(b)
S = {"429": False}
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
f = os.path.join(tempfile.mkdtemp(), "p.json.gz")
def corre(k="K"):
    vistos.clear(); e = dict(os.environ, REVE_URL=f"http://127.0.0.1:{srv.server_port}", REVE_API_KEY=k)
    r = subprocess.run([sys.executable, os.path.join(R, "actualizar_precios.py"), f], env=e, capture_output=True, text=True); assert r.returncode == 0, r.stderr
    return json.load(gzip.open(f, "rt")) if os.path.exists(f) else None
assert corre("") is None and not vistos
a = corre(); assert len(vistos) == 10 and len(a["conectores"]) == 500 and a["loc"]["pag"] == 6
S["429"] = True; b = corre(); assert b["loc"]["pag"] == 6 and len(b["tarifas"]) == 500; S["429"] = False
c = corre(); assert len(c["conectores"]) == len(c["tarifas"]) == 730 and c["loc"]["completo"] and len(vistos) == 6
d = corre(); assert len(vistos) == 2 and all("date_from" in q for _, q in vistos) and len(d["tarifas"]) == 730
redes = json.load(open(os.path.join(R, "..", "config.json")))["redes"]
s = [dict(o="REPSOL SOLUCIONES ENERGÉTICAS SA", lat=40.1002, lon=-3.7), dict(o="TESLA SPAIN SLU", lat=40.1, lon=-3.7), dict(o="Repsol", lat=41.5, lon=-3.7)]
t = D.unir_precios(s, d, redes)
assert t[s[0]["t"]["CCS2"]] == [[{"c": [["ENERGY", 0.484]]}]] and s[0]["s"] == ["CAFE"] and "t" not in s[1] and "t" not in s[2]
print("precios: todo correcto")
