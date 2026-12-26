const { test } = require('node:test'), A = require('node:assert'), P = require('../planificador.js');
const curva = require('../config.json').vehiculos[0].curva;
const coche = { bateria: 75, consumo: 22, curva, eficiencia: require('../config.json').motor.eficienciaCarga };
const O = { socInicial: 90, socMinParada: 10, socMinDestino: 15, socMaxCarga: 80, minutosPorParada: 5, minutosPreferencia: 2, velocidad: 60, kmTramo: 5, porTramo: 50 };
const recta = (km) => ({ totalKm: km, totalMin: km / 110 * 60 });
let sem = 7; const rnd = () => (sem = sem * 16807 % 2147483647) / 2147483647;
const c = (id, km, kw, nivel, dist = 0) => ({ id, km, kw, nivel, dist });

test('curva: 10-80 % coincide con la referencia publicada (31 min 47 s)', () => {
  const t = P.tablaCarga(coche, 250); A.ok(Math.abs(t[160] - t[20] - 31.78) < 0.5, String(t[160] - t[20]));
});
test('sin paradas si la batería alcanza; imposible si no hay cargadores', () => {
  const r = P.planificar(recta(200), [], coche, O, {}); A.equal(r.paradas.length, 0);
  A.ok(Math.abs(r.llegaDestino - (90 - 200 * .22 / 75 * 100)) <= .5);
  A.equal(P.planificar(recta(500), [], coche, O, {}).ok, false);
});
test('preferencia: gana si cuesta hasta 2 min más, pierde si cuesta más', () => {
  const f = (d) => P.planificar(recta(400), [c('pref', 200, 250, 'preferida'), c('neu', 200, 250, 'neutra')], coche, O, { pref: { min: d, km: 0 }, neu: { min: 0, km: 0 } }).paradas[0].s.id;
  A.equal(f(1.9), 'pref'); A.equal(f(2.1), 'neu');
});
test('una red excluida no se usa nunca', () => {
  A.equal(P.planificar(recta(400), [c('x', 200, 250, 'excluida')], coche, O, {}).ok, false);
});
for (const mpe of [0, 2]) test('óptimo frente a fuerza bruta en 60 casos, y balance de energía; min por euro: ' + mpe, () => {
  let conPlan = 0;
  for (let k = 0; k < 60; k++) {
    const L = 250 + rnd() * 450, o = Object.assign({}, O, { minutosPorEuro: mpe, socInicial: 40 + Math.floor(rnd() * 60) });
    const cs = Array.from({ length: 5 }, (_, i) => c('c' + i, rnd() * L, [50, 100, 150, 250][Math.floor(rnd() * 4)], rnd() < .5 ? 'preferida' : 'neutra', rnd() * 3)).sort((a, b) => a.km - b.km).map((s) => Object.assign(s, { precio: .3 + rnd() * .5 }));
    const G = cs.map((s) => mpe * s.precio * 75 * .005 / coche.eficiencia);
    const niv = (km) => Math.ceil(km * coche.consumo / coche.bateria * 2 - 1e-9), T = cs.map((s) => P.tablaCarga(coche, s.kw));
    let mejor = Infinity;
    (function rec(i, km, ex, lvl, coste) {        // i = última parada
      if (coste >= mejor) return;
      const sal = (l, cc) => {
        if (l - niv(L - km + ex) >= 30) mejor = Math.min(mejor, cc);
        for (let j = i + 1; j < 5; j++) {
          const d = P.desvioRapido(cs[j], 60), ll = l - niv(cs[j].km - km + ex + d.km / 2);
          if (ll >= 20) rec(j, cs[j].km, d.km / 2, ll, cc + d.min + 5 + (cs[j].nivel === 'preferida' ? 0 : 2));
        }
      };
      if (i < 0) sal(lvl, 0); else for (let s = lvl + 1; s <= 160; s++) sal(s, coste + T[i][s] - T[i][lvl] + G[i] * (s - lvl));
    })(-1, 0, 0, o.socInicial * 2, 0);
    const r = P.planificar(recta(L), cs, coche, o, {});
    if (mejor === Infinity) { A.equal(r.ok, false, 'caso ' + k); continue; }
    conPlan++; A.ok(Math.abs(r.objetivo - mejor) < 1e-6, `caso ${k}: ${r.objetivo} vs ${mejor}`);
    const e = (o.socInicial - r.llegaDestino) / 100 * 75 + r.paradas.reduce((a, p) => a + p.kwh, 0), teor = r.km * .22;
    A.ok(e >= teor - 1e-6 && e - teor < .4 * (r.paradas.length + 1), `energía ${e} vs ${teor}`);
    r.paradas.forEach((p) => { A.ok(p.llega >= 10 && p.sale <= 80 && p.sale > p.llega); });
  }
  A.ok(conPlan > 20); console.log('casos con plan:', conPlan);
});
test('ahorro: cambia al cargador barato solo si compensa', () => {
  const f = (mpe, dif) => P.planificar(recta(400), [Object.assign(c('caro', 200, 250, 'neutra'), { precio: .3 + dif }), Object.assign(c('barato', 200, 250, 'neutra'), { precio: .3 })], coche, Object.assign({}, O, { minutosPorEuro: mpe }), { caro: { min: 0, km: 0 }, barato: { min: 6, km: 0 } }).paradas[0].s.id;
  A.equal(f(0, .4), 'caro'); A.equal(f(2, .4), 'barato'); A.equal(f(2, .02), 'caro');
});
test('pasillo: distancia y km correctos', () => {
  const pts = Array.from({ length: 1001 }, (_, i) => [-3 + i / 1000, 40]);
  const d = P.km([40, -3], [40, -2]), r = P.crearRuta({ geometry: { coordinates: pts }, distance: d * 1000, duration: 3600, legs: [] });
  const s = P.enPasillo(r, [{ id: 'a', lat: 40.01, lon: -2.5 }, { id: 'b', lat: 40.2, lon: -2.5 }], 2);
  A.equal(s.length, 1); A.ok(Math.abs(s[0].dist - 1.112) < .01); A.ok(Math.abs(s[0].km - d / 2) < .1); A.equal(P.enKm(r, d / 2).rumbo, 90);
});
test('rendimiento: 600 km y 1.500 candidatos', () => {
  const cs = Array.from({ length: 1500 }, (_, i) => c('p' + i, i * .4, 100 + (i % 4) * 50, i % 3 ? 'neutra' : 'preferida', i % 3)), t = Date.now();
  A.ok(P.planificar(recta(600), cs, coche, Object.assign({}, O, { porTramo: 4 }), {}).ok); console.log('ms:', Date.now() - t);
});
