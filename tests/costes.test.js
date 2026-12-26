const { test } = require('node:test'), A = require('node:assert'), K = require('../costes.js'), P = require('../planificador.js'), C = require('../config.json');
const v = C.vehiculos[1], coche = { bateria: 79, consumo: 22, curva: v.curva, eficiencia: C.motor.eficienciaCarga };
const pasos = P.pasosCarga(coche, 250, 10, 80), t = P.tablaCarga(coche, 250), mie = (h, m = 0) => new Date(2026, 11, 23, h, m);
const cerca = (a, b, e = 1e-6) => A.ok(Math.abs(a - b) < e, `${a} vs ${b}`);
test('energía y tiempo cuadran con el planificador', () => {
  const r = K.calcular([[{ c: [['ENERGY', .5]] }]], pasos, mie(12));
  cerca(r.min, t[160] - t[20]); cerca(r.kwh, 79 * .7 / .93); cerca(r.coste, 79 * .7 / .93 * .5);
});
test('a menos potencia, más tiempo y mismo coste por kWh', () => {
  const l = P.pasosCarga(coche, 50, 10, 80), a = K.calcular([[{ c: [['ENERGY', .5]] }]], l, mie(12)); cerca(a.min, 79 * .7 / .93 / 50 * 60); A.ok(a.min > 60);
});
test('franja horaria: cambia el precio a mitad de la carga', () => {
  const T = [[{ c: [['ENERGY', 1]], r: { start_time: '18:00', end_time: '22:00' } }, { c: [['ENERGY', 0]] }]];
  const p = [{ min: 10, kwh: 10, kw: 60 }, { min: 10, kwh: 10, kw: 60 }];
  cerca(K.calcular(T, p, mie(17, 50)).coste, 10); cerca(K.calcular(T, p, mie(12)).coste, 0); cerca(K.calcular(T, p, mie(19)).coste, 20);
});
test('franja que cruza la medianoche, día de la semana y fechas', () => {
  const x = (d) => ({ fecha: d, kwh: 0, min: 0, kw: 50 }), r = { start_time: '22:00', end_time: '06:00' };
  A.ok(K.activo(r, x(mie(23)))); A.ok(K.activo(r, x(mie(3)))); A.ok(!K.activo(r, x(mie(12))));
  A.ok(K.activo({ day_of_week: ['WEDNESDAY'] }, x(mie(12)))); A.ok(!K.activo({ day_of_week: ['SUNDAY'] }, x(mie(12)))); A.ok(!K.activo({ end_date: '2026-12-23' }, x(mie(12))));
});
test('fijo por sesión, por tiempo, varias tarifas y sin precio', () => {
  const p = [{ min: 30, kwh: 20, kw: 40 }];
  cerca(K.calcular([[{ c: [['FLAT', 1], ['ENERGY', .4], ['TIME', 6]] }]], p, mie(1)).coste, 1 + 8 + 3);
  cerca(K.calcular([[{ c: [['ENERGY', .3]] }], [{ c: [['ENERGY', .6]] }]], p, mie(1)).coste, 12);
  A.equal(K.calcular([[{ c: [['FLAT', 1]] }]], p, mie(1)), null); A.equal(K.calcular([], p, mie(1)), null);
});
test('referencia por tramo de potencia', () => { const b = [[0, .45], [51, .54], [221, .67]]; A.deepEqual([50, 150, 250].map((k) => K.referencia(b, k)), [.45, .54, .67]); });
