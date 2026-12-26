/* Planificador de paradas. Sin interfaz ni red: se puede probar por separado. */
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.Planificador = fabrica();
})(this, function () {
  'use strict';
  var PASO = 0.5, N = 200;              // la batería se discretiza en pasos de 0,5 %
  var RAD = Math.PI / 180;

  function km(a, b) {                    // [lat, lon]
    var dLat = (b[0] - a[0]) * RAD, dLon = (b[1] - a[1]) * RAD;
    var h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.pow(Math.sin(dLon / 2), 2);
    return 12742 * Math.asin(Math.sqrt(h));
  }

  /* r: respuesta OSRM con geometries=geojson, overview=full, annotations=duration,distance */
  function crearRuta(r) {
    var pts = r.geometry.coordinates.map(function (c) { return [c[1], c[0]]; });
    var dur = [];
    (r.legs || []).forEach(function (l) { if (l.annotation) dur = dur.concat(l.annotation.duration); });
    var K = [0], T = [0], i;
    var conT = dur.length === pts.length - 1;
    for (i = 1; i < pts.length; i++) {
      var d = km(pts[i - 1], pts[i]);
      K.push(K[i - 1] + d);
      T.push(T[i - 1] + (conT ? dur[i - 1] : d));
    }
    var u = pts.length - 1, fk = r.distance / 1000 / (K[u] || 1), ft = r.duration / 60 / (T[u] || 1);
    for (i = 0; i <= u; i++) { K[i] *= fk; T[i] *= ft; }
    return { pts: pts, km: K, min: T, totalKm: r.distance / 1000, totalMin: r.duration / 60 };
  }

  function enKm(ruta, k) {               // posición, minuto y rumbo en el km k
    var K = ruta.km, a = 0, b = K.length - 1;
    k = Math.max(0, Math.min(ruta.totalKm, k));
    while (b - a > 1) { var m = (a + b) >> 1; if (K[m] <= k) a = m; else b = m; }
    var f = K[b] > K[a] ? (k - K[a]) / (K[b] - K[a]) : 0, p = ruta.pts[a], q = ruta.pts[b];
    var rumbo = Math.atan2((q[1] - p[1]) * Math.cos(p[0] * RAD), q[0] - p[0]) / RAD;
    return { lat: p[0] + f * (q[0] - p[0]), lon: p[1] + f * (q[1] - p[1]),
      min: ruta.min[a] + f * (ruta.min[b] - ruta.min[a]), rumbo: Math.round((rumbo + 360) % 360) % 360 };
  }

  /* Añade a cada cargador su km de ruta y la distancia (línea recta) al trazado */
  function enPasillo(ruta, sitios, maxKm) {
    var P = ruta.pts, bloques = [], B = 40, i, j;
    for (i = 0; i < P.length - 1; i += B) {
      var fin = Math.min(i + B, P.length - 1), c = [i, fin, 90, -90, 180, -180];
      for (j = i; j <= fin; j++) {
        c[2] = Math.min(c[2], P[j][0]); c[3] = Math.max(c[3], P[j][0]);
        c[4] = Math.min(c[4], P[j][1]); c[5] = Math.max(c[5], P[j][1]);
      }
      bloques.push(c);
    }
    var mLat = maxKm / 110, out = [];
    sitios.forEach(function (s) {
      var cos = Math.cos(s.lat * RAD), mLon = mLat / cos, mejor = Infinity, donde = 0;
      bloques.forEach(function (b) {
        if (s.lat < b[2] - mLat || s.lat > b[3] + mLat || s.lon < b[4] - mLon || s.lon > b[5] + mLon) return;
        for (var j = b[0]; j < b[1]; j++) {
          var ax = (P[j][1] - s.lon) * cos * 111.19, ay = (P[j][0] - s.lat) * 111.19;
          var bx = (P[j + 1][1] - s.lon) * cos * 111.19, by = (P[j + 1][0] - s.lat) * 111.19;
          var dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
          var t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
          var x = ax + t * dx, y = ay + t * dy, d = Math.sqrt(x * x + y * y);
          if (d < mejor) { mejor = d; donde = ruta.km[j] + t * (ruta.km[j + 1] - ruta.km[j]); }
        }
      });
      if (mejor <= maxKm) out.push(Object.assign({}, s, { km: donde, dist: mejor }));
    });
    return out.sort(function (a, b) { return a.km - b.km; });
  }

  function potencia(curva, soc) {
    for (var i = 1; i < curva.length; i++) if (soc <= curva[i][0]) {
      var a = curva[i - 1], b = curva[i];
      return a[1] + (b[1] - a[1]) * (soc - a[0]) / (b[0] - a[0]);
    }
    return curva[curva.length - 1][1];
  }

  /* minutos acumulados de carga desde 0 % en un cargador de kw */
  function tablaCarga(coche, kw) {
    var t = new Float64Array(N + 1), e = coche.bateria * PASO / 100;
    for (var i = 1; i <= N; i++) t[i] = t[i - 1] + 60 * e / Math.min(kw, potencia(coche.curva, (i - 0.5) * PASO)) / (coche.eficiencia || 1);
    return t;
  }

  /* Detalle de una carga entre dos niveles: minutos, kWh facturados y potencia de cada paso */
  function pasosCarga(coche, kw, llega, sale) {
    var out = [], ef = coche.eficiencia || 1, e = coche.bateria * PASO / 100 / ef;
    for (var i = Math.round(llega / PASO) + 1; i <= Math.round(sale / PASO); i++) {
      var p = Math.min(kw, potencia(coche.curva, (i - 0.5) * PASO));
      out.push({ min: 60 * e / p, kwh: e, kw: p });
    }
    return out;
  }

  function desvioRapido(s, vel) { return { min: 2 * s.dist / vel * 60, km: 2 * s.dist, real: false }; }

  /* coche: {bateria, consumo (kWh/100 km, margen incluido), curva, eficiencia (parte de la potencia que llega a la batería)}
     o: {socInicial, socMinParada, socMinDestino, socMaxCarga, minutosPorParada, minutosPreferencia, velocidad, kmTramo, porTramo}
     cand: cargadores de enPasillo con kw y nivel; desvios: {id: {min, km, real}} */
  function planificar(ruta, cand, coche, o, desvios) {
    var total = ruta.totalKm, tablas = {};
    var niv = function (km) { return Math.ceil(km * coche.consumo / coche.bateria / PASO - 1e-9); };
    var nodos = cand.filter(function (s) { return s.nivel !== 'excluida'; }).map(function (s) {
      var d = desvios[s.id] || desvioRapido(s, o.velocidad);
      if (!tablas[s.kw]) tablas[s.kw] = tablaCarga(coche, s.kw);
      var fijo = d.min + o.minutosPorParada + (s.nivel === 'preferida' ? 0 : o.minutosPreferencia) - (s.fija ? 1e4 : 0);   // las elegidas a mano pesan más que nada
      // g: minutos equivalentes al dinero que cuesta subir un nivel de batería (s.precio en €/kWh facturado)
      var g = (o.minutosPorEuro || 0) * (s.precio || 0) * coche.bateria * PASO / 100 / (coche.eficiencia || 1), t = tablas[s.kw];
      return { s: s, km: s.km, d: d, fijo: fijo, t: t, g: g, nota: fijo + t[120] - t[20] + g * 100 };
    });
    // Se quedan los mejores de cada tramo de ruta: mismo resultado práctico, mucho menos cálculo
    var tramos = {};
    nodos.forEach(function (n) { var k = Math.floor(n.km / o.kmTramo); (tramos[k] = tramos[k] || []).push(n); });
    nodos = [];
    Object.keys(tramos).forEach(function (k) {
      nodos = nodos.concat(tramos[k].sort(function (a, b) { return a.nota - b.nota; }).slice(0, o.porTramo));
    });
    nodos.sort(function (a, b) { return a.km - b.km; });

    var M = nodos.length, ini = Math.floor(o.socInicial / PASO + 1e-9);
    var minP = Math.ceil(o.socMinParada / PASO), minD = Math.ceil(o.socMinDestino / PASO), max = Math.floor(o.socMaxCarga / PASO);
    var coste = [], previo = [], lejos = 0, i, j, a, s;
    for (i = 0; i < M; i++) { coste.push(new Float64Array(N + 1).fill(Infinity)); previo.push(new Array(N + 1)); }
    var fin = Infinity, finPrev = null;

    function salir(kmSal, extra, lvl, c, prev, desde) {
      // devuelve nada: relaja todos los destinos alcanzables saliendo con lvl
      var q = lvl - niv(total - kmSal + extra);
      if (q >= minD && c < fin) { fin = c; finPrev = prev; finPrev.llega = q; }
      for (var j = desde; j < M; j++) {
        var n = nodos[j], ll = lvl - niv(n.km - kmSal + extra + n.d.km / 2);
        if (ll < minP) { if (lvl - niv(n.km - kmSal + extra) < minP) break; continue; }
        if (n.km > lejos) lejos = n.km;
        if (c + n.fijo < coste[j][ll]) { coste[j][ll] = c + n.fijo; previo[j][ll] = prev; }
      }
    }
    salir(0, 0, ini, 0, { i: -1 }, 0);
    for (i = 0; i < M; i++) {
      var C = coste[i], t = nodos[i].t, g = nodos[i].g, mejor = Infinity, de = -1;
      for (s = 0; s <= max; s++) {                    // s = nivel al salir
        if (mejor < Infinity) salir(nodos[i].km, nodos[i].d.km / 2, s, mejor + t[s] + g * s, { i: i, llegada: de, salida: s }, i + 1);
        if (C[s] - t[s] - g * s < mejor) { mejor = C[s] - t[s] - g * s; de = s; }
      }
    }
    if (fin === Infinity) return { ok: false, alcanceKm: lejos, candidatos: M };

    var paradas = [], p = finPrev;
    while (p.i >= 0) {
      var n = nodos[p.i];
      paradas.unshift({ s: n.s, km: n.km, llega: p.llegada * PASO, sale: p.salida * PASO, desvio: n.d,
        carga: n.t[p.salida] - n.t[p.llegada], kwh: (p.salida - p.llegada) * PASO / 100 * coche.bateria });
      p = previo[p.i][p.llegada];
    }
    var carga = 0, desv = 0, desvKm = 0;
    paradas.forEach(function (x) { carga += x.carga; desv += x.desvio.min; desvKm += x.desvio.km; });
    return { ok: true, paradas: paradas, llegaDestino: finPrev.llega * PASO, objetivo: fin, km: total + desvKm,
      minConduccion: ruta.totalMin + desv, minCarga: carga, minGestion: paradas.length * o.minutosPorParada,
      minTotal: ruta.totalMin + desv + carga + paradas.length * o.minutosPorParada };
  }

  return { crearRuta: crearRuta, enKm: enKm, enPasillo: enPasillo, planificar: planificar,
    tablaCarga: tablaCarga, pasosCarga: pasosCarga, potencia: potencia, desvioRapido: desvioRapido, km: km };
});
