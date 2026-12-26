/* Coste de una recarga con tarifas OCPI ya simplificadas (precios con IVA). Sin interfaz ni red.
   tarifa = [{c: [[tipo, precio]], r: {restricciones}}]; se aplica el primer elemento válido de cada tipo. */
(function (raiz, fabrica) {
  if (typeof module === 'object' && module.exports) module.exports = fabrica();
  else raiz.Costes = fabrica();
})(this, function () {
  'use strict';
  var DIAS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];
  function d2(n) { return (n < 10 ? '0' : '') + n; }

  function activo(r, x) {                // x: {fecha, kwh, min, kw} en ese instante
    if (!r) return true;
    var h = d2(x.fecha.getHours()) + ':' + d2(x.fecha.getMinutes());
    var f = x.fecha.getFullYear() + '-' + d2(x.fecha.getMonth() + 1) + '-' + d2(x.fecha.getDate());
    var a = r.start_time, b = r.end_time;
    if (a && b && a !== b) { if (a < b ? (h < a || h >= b) : (h < a && h >= b)) return false; }
    else if (a && !b && h < a) return false;
    else if (b && !a && b !== '00:00' && h >= b) return false;
    if (r.start_date && f < r.start_date) return false;
    if (r.end_date && f >= r.end_date) return false;
    if (r.day_of_week && r.day_of_week.length && r.day_of_week.indexOf(DIAS[x.fecha.getDay()]) < 0) return false;
    var L = [['min_kwh', x.kwh, 1], ['max_kwh', x.kwh, 0], ['min_power', x.kw, 1], ['max_power', x.kw, 0], ['min_duration', x.min * 60, 1], ['max_duration', x.min * 60, 0]];
    return L.every(function (l) { return r[l[0]] == null || (l[2] ? l[1] >= +r[l[0]] : l[1] < +r[l[0]]); });
  }
  function precio(tarifa, tipo, x) {
    for (var i = 0; i < tarifa.length; i++) {
      var c = tarifa[i].c.find(function (k) { return k[0] === tipo; });
      if (c && activo(tarifa[i].r, x)) return c[1];
    }
    return null;
  }
  /* pasos: [{min, kwh, kw}] de la curva de carga; kwh = energía facturada en el cargador */
  function una(tarifa, pasos, inicio) {
    var t = 0, e = 0, total = 0, hay = false;
    var x = { fecha: inicio, kwh: 0, min: 0, kw: pasos.length ? pasos[0].kw : 0 }, fijo = precio(tarifa, 'FLAT', x);
    if (fijo !== null) total += fijo;
    pasos.forEach(function (p) {
      x = { fecha: new Date(inicio.getTime() + t * 6e4), kwh: e, min: t, kw: p.kw };
      var pe = precio(tarifa, 'ENERGY', x), pt = precio(tarifa, 'TIME', x);
      if (pe !== null) { total += pe * p.kwh; hay = true; }
      if (pt !== null) { total += pt * p.min / 60; hay = true; }
      t += p.min; e += p.kwh;
    });
    return hay ? { coste: total, kwh: e, min: t, medio: e ? total / e : 0 } : null;
  }
  /* Si un conector publica varias tarifas se toma la más cara: mejor sorpresa a favor que en contra */
  function calcular(tarifas, pasos, inicio) {
    return tarifas.reduce(function (m, t) { var r = una(t, pasos, inicio); return r && (!m || r.coste > m.coste) ? r : m; }, null);
  }
  function referencia(bandas, kw) { return bandas.reduce(function (p, b) { return kw >= b[0] ? b[1] : p; }, bandas[0][1]); }
  return { calcular: calcular, activo: activo, referencia: referencia };
});
