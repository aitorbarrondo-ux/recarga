(function () {
  'use strict';
  var P = window.Planificador, K = window.Costes, C, datos, est, ruta = null, enRuta = [], plan = null, evitar = {}, fijar = {}, desvios = {}, lugares = {}, cola = Promise.resolve();
  var mapa, capaCarg, capaRuta, capaPlan, entorno = {};
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  var num = function (n, d) { return n.toLocaleString('es-ES', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0, useGrouping: 'always' }); };
  var pct = function (n) { return num(n, 2) + '\u00a0%'; };
  var kwT = function (n) { return num(n, n % 1 ? 1 : 0) + ' kW'; };
  var eur = function (n) { return num(n, C.formato.decimalesCoste) + '\u00a0€'; };
  var hora = function (d) { return d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }); };
  var dur = function (m) { m = Math.round(m); var h = Math.floor(m / 60); return h ? h + ' h ' + (m % 60) + '\u00a0min' : m + '\u00a0min'; };
  function leer(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function guardar(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sin almacenamiento */ } }
  function aviso(t) { $('aviso').hidden = !t; $('aviso').textContent = t || ''; }

  // Los servicios públicos piden como mucho 1 petición por segundo: van en fila
  function pedir(url, op) {
    var r = cola.then(function () {
      var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 25000);
      return fetch(url, Object.assign({ signal: ctl.signal }, op)).then(function (x) {
        if (!x.ok) throw new Error('HTTP ' + x.status);
        return x.json();
      }).finally(function () { clearTimeout(t); });
    });
    cola = r.catch(function () {}).then(function () { return new Promise(function (ok) { setTimeout(ok, C.servicios.pausaMs); }); });
    return r;
  }

  function red(op) {
    return C.redes.find(function (r) { return r.patron && new RegExp(r.patron, 'i').test(op); }) || C.redes[C.redes.length - 1];
  }
  function preparar() {                  // aplica conector, potencia, puntos y nivel de red
    return datos.sitios.reduce(function (a, s) {
      var kw = 0, n = 0;
      s.p.forEach(function (g) {
        var k = g[1][est.conector] || 0;
        if (k && k >= est.potenciaMin) { kw = Math.max(kw, k); n += g[0]; }
      });
      if (n < est.puntosMin) return a;
      var r = red(s.o), nivel = est.redes[r.id];
      if (nivel !== 'excluida') a.push(Object.assign({}, s, { kw: kw, num: n, nivel: nivel, redId: r.id, red: r.patron ? r.nombre : (s.o || 'Red sin identificar') }));
      return a;
    }, []);
  }

  /* ---------- precio, coste y tiempo de una recarga ---------- */
  function recarga(s, llega, sale, inicio) {
    var r = C.redes.find(function (x) { return x.id === s.redId; }), mia = est.tarifas[s.redId], pasos = P.pasosCarga(coche(), s.kw, llega, sale), i = s.t && s.t[est.conector];
    var plana = function (p, o) { return Object.assign(K.calcular([[{ c: [['ENERGY', p]] }]], pasos, inicio) || { coste: 0, kwh: 0, min: 0 }, { medio: p, origen: o }); };
    if (mia > 0) return plana(mia, 'tu tarifa');
    if (i !== undefined && !r.usarReferencia) { var c = K.calcular(datos.tarifas[i], pasos, inicio); if (c) return Object.assign(c, { origen: 'oficial, Reve' }); }
    return plana(K.referencia(r.referencia || C.preciosReferencia.general, s.kw), r.referencia ? (r.notaReferencia || 'media de la red') + ', orientativo' : 'media de España, orientativo');
  }
  function tipo(s) {                     // misma recarga para todos, para poder comparar
    return recarga(s, est.socMinParada, est.socMaxCarga, new Date(Date.now() + (ruta ? P.enKm(ruta, s.km).min : 0) * 6e4));
  }
  function textoPrecio(r) { return '<span class="precio">' + num(r.medio, C.formato.decimalesPrecio) + '\u00a0€/kWh</span> <span class="nota">(' + r.origen + ')</span>'; }
  function lineaTipo(s) {
    var r = tipo(s);
    return '<p>' + textoPrecio(r) + '<br>Del ' + pct(est.socMinParada) + ' al ' + pct(est.socMaxCarga) + ': unos ' + eur(r.coste) + ' y ' + dur(r.min) + '</p>';
  }
  function opciones(p) {                 // otros cargadores para la misma parada, cubriendo el mismo viaje
    var c = coche(), cpk = c.consumo / c.bateria;
    return enRuta.filter(function (s) { return s.id !== p.s.id && !evitar[s.id] && Math.abs(s.km - p.km) <= C.motor.kmAlternativas; }).map(function (s) {
      var d = desvios[s.id] || P.desvioRapido(s, C.motor.velocidadDesvioKmh), dif = (s.km - p.km) * cpk;
      var llega = p.llega - dif - (d.km - p.desvio.km) / 2 * cpk, sale = p.sale - dif + (d.km - p.desvio.km) / 2 * cpk;
      return { s: s, d: d, llega: llega, sale: sale };
    }).filter(function (x) { return x.llega >= est.socMinParada && x.sale <= est.socMaxCarga && x.sale > x.llega; }).map(function (x) {
      x.r = recarga(x.s, x.llega, x.sale, p.hora); return x;
    }).sort(function (a, b) { return a.r.coste - b.r.coste; }).slice(0, C.motor.maxAlternativas);
  }
  function htmlOpciones(p, i) {
    var o = opciones(p);
    if (!o.length) return '<p class="nota">No hay otra opción válida a menos de ' + num(C.motor.kmAlternativas) + ' km.</p>';
    return '<details><summary>Comparar con ' + (o.length === 1 ? 'otra opción' : 'otras ' + o.length + ' opciones') + '</summary><ul class="alt">' + o.map(function (x) {
      var f = Math.pow(10, C.formato.decimalesCoste), de = (Math.round(x.r.coste * f) - Math.round(p.r.coste * f)) / f, dt = Math.round(x.r.min + x.d.min - p.r.min - p.desvio.min);
      var sg = function (n, t, igual) { return n ? (n > 0 ? '+' : '−') + t : igual; };
      return '<li><b>' + esc(x.s.n || x.s.m) + '</b><br><span class="red ' + x.s.nivel + '">' + (x.s.nivel === 'preferida' ? '★ ' : '') + esc(x.s.red) + '</span> · ' + kwT(x.s.kw) + ' · km ' + num(x.s.km) + '<br>' + textoPrecio(x.r) +
        '<br>Unos ' + eur(x.r.coste) + ' y ' + dur(x.r.min) + ' de carga (' + sg(de, eur(Math.abs(de)), 'mismo coste') + ' y ' + sg(dt, dur(Math.abs(dt)), 'mismo tiempo') + ' que la propuesta, con desvío)<div class="acc"><button data-usar="' + esc(x.s.id) + '" data-por="' + esc(p.s.id) + '">Usar esta</button></div></li>';
    }).join('') + '</ul></details>';
  }

  /* ---------- mapa ---------- */
  function pintar() {
    capaCarg.clearLayers();
    var base = preparar();
    enRuta = ruta ? P.enPasillo(ruta, base, est.distanciaMax) : base;
    enRuta.forEach(function (s) {
      var pref = s.nivel === 'preferida';
      L.circleMarker([s.lat, s.lon], { radius: ruta ? (pref ? 6 : 5) : 4, weight: 1.5, color: '#fff', fillOpacity: 0.95, fillColor: pref ? '#0b6b58' : '#5b6fb5' })
        .bindPopup(function () { return ficha(s); }, opPopup()).addTo(capaCarg);
    });
    lista();
  }
  // Si la app carga en segundo plano el mapa mide 0: se encuadra cuando tenga tamaño
  var encuadre = null;
  function encuadrar() {
    mapa.invalidateSize({ animate: false });
    var t = mapa.getSize();
    if (encuadre && t.x > 60 && t.y > 60) { mapa.fitBounds(encuadre, { padding: [24, 24], animate: false }); encuadre = null; }
  }
  function ir(s) { return 'https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=' + s.lat + ',' + s.lon; }
  function cabecera(s) {
    return '<h3>' + esc(s.n || s.m || 'Cargador') + '</h3><p><span class="red ' + s.nivel + '">' + (s.nivel === 'preferida' ? '★ ' : '') + esc(s.red) + '</span> · ' +
      kwT(s.kw) + ' · ' + s.num + (s.num === 1 ? ' punto' : ' puntos') + '</p><p class="nota">' + esc([s.d, s.m].filter(Boolean).join(', ')) +
      '<br>Horario: ' + esc(s.h || 'no indicado') + '</p>';
  }
  function opPopup() { return { maxHeight: Math.max(160, $('mapa').clientHeight - 90), maxWidth: 290, minWidth: 250 }; }
  function ficha(s) {
    var d = document.createElement('div');
    d.innerHTML = cabecera(s) + lineaTipo(s) + '<div data-serv="' + esc(s.id) + '">' + htmlServicios(s) + '</div><div class="acc"><button class="tesla" data-tesla="' + esc(s.id) + '">Enviar al Tesla</button><button data-ver="' + esc(s.id) + '">Ver servicios</button>' +
      '<a class="boton" target="_blank" rel="noopener" href="' + ir(s) + '">Google Maps</a>' + (ruta ? '<button data-evitar="' + esc(s.id) + '">Evitar</button>' : '') + '</div>';
    return d;
  }
  // Abre el menú Compartir del móvil; al elegir la app de Tesla, el destino llega al coche
  function enviarTesla(s) {
    var v = { nombre: s.n || s.red, direccion: [s.d, s.m].filter(Boolean).join(', ') || s.lat + ',' + s.lon, lat: s.lat, lon: s.lon };
    var txt = C.envioTesla[est.envioTesla].replace(/\{(\w+)\}/g, function (_, k) { return v[k]; });
    if (navigator.share) return navigator.share({ text: txt }).catch(function (e) { if (e.name !== 'AbortError') aviso('No se ha podido abrir el menú Compartir. Abre la parada en Google Maps y compártela desde allí con la app de Tesla.'); });
    var copia = navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject();
    copia.then(function () { aviso('Este navegador no permite compartir. Destino copiado: pégalo en el buscador de la app de Tesla.'); }, function () { aviso('Este navegador no permite compartir. Abre la app desde el móvil.'); });
  }
  function lista() {
    var max = 60, orden = ruta ? enRuta : [];
    if (ruta && est.orden !== 'km') {
      var val = { precio: function (r) { return r.medio; }, coste: function (r) { return r.coste; }, tiempo: function (r) { return r.min; } }[est.orden];
      orden = enRuta.map(function (s) { return [val ? val(tipo(s)) : -s.kw, s]; }).sort(function (a, b) { return a[0] - b[0] || a[1].km - b[1].km; }).map(function (x) { return x[1]; });
    }
    $('cuenta').textContent = ruta ? num(enRuta.length) + ' cargadores a menos de ' + num(est.distanciaMax) + ' km de la ruta.' + (enRuta.length > max ? ' Se listan los ' + max + ' primeros; el resto está en el mapa.' : '')
      : num(enRuta.length) + ' cargadores cumplen los filtros. Calcula un viaje para verlos en lista.';
    $('cargadores').innerHTML = orden.slice(0, max).map(function (s) {
      return '<li>' + cabecera(s) + '<p>Km ' + num(s.km) + ' de la ruta, a ' + num(s.dist, 1) + ' km en línea recta</p>' + lineaTipo(s) + '<div data-serv="' + esc(s.id) + '">' + htmlServicios(s) +
        '</div><div class="acc"><button class="tesla" data-tesla="' + esc(s.id) + '">Enviar al Tesla</button><button data-ver="' + esc(s.id) + '">Ver servicios</button><button data-mapa="' + esc(s.id) + '">En el mapa</button></div></li>';
    }).join('');
  }

  /* ---------- servicios del cargador y su entorno ---------- */
  function clave(id) { return id + '|' + est.radioServicios; }
  function htmlServicios(s) {
    var h = '', e = entorno[clave(s.id)];
    if (s.s && s.s.length) h += '<p><b>En el cargador:</b> ' + s.s.map(function (x) { return esc(C.serviciosDeclarados[x] || x); }).join(', ') + '</p>';
    if (!e) return h;
    if (e.error) return h + '<p class="nota">No se han podido consultar los servicios cercanos. Prueba de nuevo en unos minutos.</p>';
    var cat = C.categorias.filter(function (c) { return e.v[c.id]; });
    if (!cat.length) return h + '<p class="nota">OpenStreetMap no recoge servicios a menos de ' + num(est.radioServicios) + ' m.</p>';
    return h + '<ul class="serv" aria-label="Servicios cercanos">' + cat.map(function (c) {
      var v = e.v[c.id];
      return '<li>' + c.icono + ' <b>' + esc(c.nombre) + ':</b> ' + v.slice(0, 3).map(function (x) { return (x[0] ? esc(x[0]) + ', ' : '') + num(x[1]) + ' m'; }).join('; ') +
        (v.length > 3 ? ' y ' + (v.length - 3) + ' más' : '') + '</li>';
    }).join('') + '</ul>';
  }
  function repintarServicios() {
    document.querySelectorAll('[data-serv]').forEach(function (d) { var s = buscar(d.dataset.serv); if (s) d.innerHTML = htmlServicios(s); });
  }
  function buscar(id) { return enRuta.find(function (s) { return s.id === id; }) || (plan && plan.ok && (plan.paradas.find(function (p) { return p.s.id === id; }) || {}).s); }
  function cargarServicios(sitios) {     // una sola consulta para todos los sitios
    var faltan = sitios.filter(function (s) { var e = entorno[clave(s.id)]; return !e || e.error || Date.now() - e.t > C.motor.diasCacheServicios * 864e5; });
    if (!faltan.length) return Promise.resolve(repintarServicios());
    var R = est.radioServicios, porEtiqueta = {};
    C.categorias.forEach(function (c) { Object.keys(c.osm).forEach(function (k) { porEtiqueta[k] = (porEtiqueta[k] ? porEtiqueta[k] + '|' : '') + c.osm[k]; }); });
    var q = '[out:json][timeout:20];(' + faltan.map(function (s) {
      return Object.keys(porEtiqueta).map(function (k) { return 'nwr(around:' + R + ',' + s.lat + ',' + s.lon + ')["' + k + '"~"^(' + porEtiqueta[k] + ')$"];'; }).join('');
    }).join('') + ');out center tags;';
    var urls = C.servicios.entorno, intento = function (i) {
      return pedir(urls[i], { method: 'POST', body: new URLSearchParams({ data: q }) }).then(function (r) {
        if (r.remark && /error/i.test(r.remark)) throw new Error(r.remark);
        return r;
      }).catch(function (e) { if (i + 1 < urls.length) return intento(i + 1); throw e; });
    };
    return intento(0).then(function (r) {
      faltan.forEach(function (s) {
        var v = {};
        r.elements.forEach(function (x) {
          var la = x.lat || (x.center && x.center.lat), lo = x.lon || (x.center && x.center.lon), t = x.tags || {};
          if (!la) return;
          var m = Math.round(P.km([s.lat, s.lon], [la, lo]) * 100) * 10;
          if (m > R * 1.2) return;
          C.categorias.forEach(function (c) {
            if (Object.keys(c.osm).some(function (k) { return new RegExp('^(' + c.osm[k] + ')$').test(t[k] || ''); })) (v[c.id] = v[c.id] || []).push([t.name || '', m]);
          });
        });
        Object.keys(v).forEach(function (k) { v[k].sort(function (a, b) { return a[1] - b[1]; }); });
        entorno[clave(s.id)] = { t: Date.now(), v: v };
      });
      guardar('recarga.entorno', entorno);
    }).catch(function () { faltan.forEach(function (s) { entorno[clave(s.id)] = { error: true }; }); }).then(repintarServicios);
  }

  /* ---------- lugares y rutas ---------- */
  function lugar(txt) {
    if (lugares[txt]) return Promise.resolve(lugares[txt]);
    return pedir(C.servicios.lugares + '?' + new URLSearchParams({ q: txt, format: 'jsonv2', countrycodes: 'es', limit: 1, 'accept-language': 'es' })).then(function (r) {
      if (!r.length) throw new Error('No encuentro "' + txt + '". Prueba añadiendo la provincia.');
      return (lugares[txt] = { lat: +r[0].lat, lon: +r[0].lon, nombre: r[0].display_name.split(',').slice(0, 2).join(',') });
    });
  }
  function gps() {
    return new Promise(function (ok, no) {
      if (!navigator.geolocation) return no(new Error('Este navegador no da la ubicación. Escribe el origen.'));
      navigator.geolocation.getCurrentPosition(function (p) {
        lugares['Mi ubicación'] = { lat: p.coords.latitude, lon: p.coords.longitude, nombre: 'Mi ubicación' };
        $('origen').value = 'Mi ubicación'; ok();
      }, function () { no(new Error('No tengo permiso o señal para ver tu ubicación. Actívala o escribe el origen.')); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
    });
  }
  function osrm(pts, rumbos, extra) {
    return pedir(C.servicios.rutas + pts.map(function (p) { return p.lon.toFixed(5) + ',' + p.lat.toFixed(5); }).join(';') + '?' + extra + (rumbos ? '&bearings=' + encodeURIComponent(rumbos) : ''))
      .then(function (r) { if (r.code !== 'Ok') throw new Error('No hay ruta por carretera entre esos puntos.'); return r.routes[0]; });
  }
  function medirDesvio(s) {              // ruta real: salir de la carretera, cargador y volver
    var a = P.enKm(ruta, s.km - C.motor.kmVerificacion), b = P.enKm(ruta, s.km + C.motor.kmVerificacion);
    var ka = Math.max(0, s.km - C.motor.kmVerificacion), kb = Math.min(ruta.totalKm, s.km + C.motor.kmVerificacion);
    return osrm([a, s, b], a.rumbo + ',45;;' + b.rumbo + ',45', 'overview=false&continue_straight=false').then(function (r) {
      desvios[s.id] = { min: Math.max(0, r.duration / 60 - (b.min - a.min)), km: Math.max(0, r.distance / 1000 - (kb - ka)), real: true };
    }).catch(function () { desvios[s.id] = Object.assign(P.desvioRapido(s, C.motor.velocidadDesvioKmh), { fallo: true }); });
  }
  function coche() {
    var v = C.vehiculos.find(function (x) { return x.id === est.vehiculo; });
    return { bateria: est.bateriaUtilKwh, consumo: est.consumo * (1 + est.margenPct / 100), curva: v.curva, eficiencia: C.motor.eficienciaCarga };
  }
  // Batería y km de autonomía son la misma cosa vista con el consumo (margen incluido)
  function aKm(p) { var c = coche(); return p / 100 * c.bateria / c.consumo * 100; }
  function socLlegada() { return est.llegadaUnidad === 'km' ? est.llegadaValor / aKm(1) : est.llegadaValor; }
  function pintarLlegada() {
    var u = est.llegadaUnidad;
    $('llegada').max = C.limites.llegada[u]; $('llegada').value = est.llegadaValor;
    $('llegadaUnidad').innerHTML = C.opciones.llegadaUnidad.map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === u ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('');
    equivale();
  }
  function equivale() { $('equivale').textContent = est.llegadaUnidad === 'km' ? 'Equivale al ' + pct(socLlegada()) + ' de batería.' : 'Equivale a unos ' + num(aKm(est.llegadaValor)) + ' km de autonomía.'; }
  function maxLlegada() {                // si el objetivo no es posible, busca el mayor que sí lo es
    var a = 0, b = Math.floor(Math.min(100, socLlegada())), m;
    if (!calcularPlan(0).ok) return null;
    while (b - a > 1) { m = (a + b) >> 1; if (calcularPlan(m).ok) a = m; else b = m; }
    return a;
  }
  var precios = {};                      // €/kWh medio de cada cargador, a la hora aproximada de paso
  function precioDe(s) { return s.id in precios ? precios[s.id] : (precios[s.id] = tipo(s).medio); }
  function valorar(p, reloj) {           // hora de llegada y coste de cada parada; la hora decide la franja
    var pasado = 0, r = { coste: 0, orient: false };
    p.paradas.forEach(function (x) {
      x.hora = new Date(reloj + (P.enKm(ruta, x.km).min + pasado + x.desvio.min / 2) * 6e4);
      x.r = recarga(x.s, x.llega, x.sale, x.hora);
      pasado += x.desvio.min + x.carga + est.minutosPorParada; r.coste += x.r.coste; r.orient = r.orient || /orient/.test(x.r.origen);
    });
    return r;
  }
  function calcularPlan(soc, mpe) {
    var cand = enRuta.filter(function (s) { return !evitar[s.id]; }).map(function (s) { return Object.assign({}, s, { fija: !!fijar[s.id], precio: precioDe(s) }); });
    return P.planificar(ruta, cand, coche(), Object.assign({ velocidad: C.motor.velocidadDesvioKmh, kmTramo: C.motor.kmTramo, porTramo: C.motor.candidatosPorTramo }, est, { socMinDestino: soc === undefined ? socLlegada() : soc, minutosPorEuro: mpe === undefined ? est.minutosPorEuro : mpe }), desvios);
  }
  function afinar(n) {                   // calcula, mide el desvío real de las paradas elegidas y repite hasta que no cambia
    plan = calcularPlan();
    if (!plan.ok) return Promise.resolve();
    var falta = plan.paradas.find(function (p) { return !desvios[p.s.id]; });
    if (!falta || n >= C.motor.maxVerificaciones) return Promise.resolve();
    $('calcular').textContent = 'Comprobando desvíos reales…';
    return medirDesvio(falta.s).then(function () { return afinar(n + 1); });
  }
  function ocupado(si) { $('calcular').disabled = si; $('calcular').textContent = si ? 'Calculando ruta…' : 'Calcular paradas'; }
  var trabajando = false;
  function viaje(nueva) {
    if (trabajando) return;
    if (!validos()) return;
    trabajando = true; precios = {}; aviso(''); ocupado(true);
    var p = Promise.resolve();
    var o = lugares[$('origen').value.trim()], de = lugares[$('destino').value.trim()];
    if (nueva && ruta && o && de && ruta.a === o && ruta.b === de) nueva = false;   // mismo trayecto: conserva ruta y evitados
    if (nueva) p = lugar($('origen').value.trim()).then(function (a) {
      return lugar($('destino').value.trim()).then(function (b) {
        return osrm([a, b], null, 'overview=full&geometries=geojson&annotations=duration,distance').then(function (r) {
          ruta = P.crearRuta(r); ruta.a = a; ruta.b = b; desvios = {}; evitar = {}; fijar = {};
        });
      });
    });
    p.then(function () { pintar(); return afinar(0); }).then(mostrar).catch(function (e) {
      aviso(/HTTP|fetch|abort|network|load/i.test(e.message + e.name) ? 'El servicio de mapas no responde. Comprueba la cobertura y vuelve a intentarlo.' : e.message);
    }).then(function () { trabajando = false; ocupado(false); });
  }
  function validos() {
    if (!$('origen').value.trim() || !$('destino').value.trim()) { aviso('Indica el origen y el destino.'); return false; }
    var mal = document.querySelector('[data-p]:invalid, #llegada:invalid');
    if (mal) { aviso('Revisa el valor de "' + (document.querySelector('label[for="' + mal.id + '"]') || {}).textContent + '".'); return false; }
    if (est.socMaxCarga <= est.socMinParada) { aviso('En Ajustes, el máximo de carga debe ser mayor que el mínimo al llegar a una parada.'); return false; }
    if (socLlegada() > C.limites.llegada.pct) { aviso('Llegar con ' + num(est.llegadaValor) + ' km pide un ' + pct(socLlegada()) + ' de batería. Elige un valor menor.'); return false; }
    return true;
  }

  /* ---------- resultado ---------- */
  function bat(a, b) { return '<span class="bat" aria-hidden="true"><i style="width:' + b + '%"></i><b style="width:' + a + '%"></b></span>'; }
  function mostrar() {
    capaRuta.clearLayers(); capaPlan.clearLayers();
    var linea = L.polyline(ruta.pts, { color: '#1c3fae', weight: 5, opacity: 0.8, interactive: false }).addTo(capaRuta);
    encuadre = linea.getBounds(); encuadrar();
    var tope = plan.ok ? null : maxLlegada();
    if (tope !== null) {
      $('resultado').innerHTML = '<p class="total">No puedes llegar con tanta batería</p><p>Pides llegar con ' + pct(socLlegada()) + '. Con estos ajustes, lo máximo es ' + pct(tope) + ', unos ' + num(aKm(tope)) +
        ' km de autonomía.</p><p>Baja ese valor o, en Ajustes, sube el máximo de carga por parada (ahora ' + pct(est.socMaxCarga) + ').</p>' + pieEvitar();
      return;
    }
    if (!plan.ok) {
      $('resultado').innerHTML = '<p class="total">No hay plan posible</p><p>' + (plan.alcanceKm ? 'Con estos ajustes se llega como mucho a un cargador en el km ' + num(plan.alcanceKm) + ' de ' + num(ruta.totalKm) + '.' : 'No hay ningún cargador válido a tu alcance.') +
        '</p><p>Baja la potencia mínima, amplía la distancia a la ruta o revisa la batería de salida y las redes excluidas.</p>' + pieEvitar();
      return;
    }
    var reloj = Date.now(), v = valorar(plan, reloj), coste = v.coste, orient = v.orient;
    var perdida = Object.keys(fijar).some(function (id) { return !plan.paradas.some(function (p) { return p.s.id === id; }); });
    if (perdida) aviso('La opción elegida no permite completar el viaje con tus ajustes. Se mantiene el mejor plan posible.');
    var otras = plan.paradas.filter(function (p) { return p.s.nivel !== 'preferida'; }).length, eta = new Date(reloj + plan.minTotal * 6e4);
    var h = '<p class="total">' + dur(plan.minTotal) + '</p><p>' + num(plan.km) + ' km · ' + (plan.paradas.length ? plan.paradas.length + (plan.paradas.length === 1 ? ' parada' : ' paradas') : 'sin paradas') +
      '<br>Conducción ' + dur(plan.minConduccion) + (plan.paradas.length ? ', carga ' + dur(plan.minCarga) + ', gestión ' + dur(plan.minGestion) : '') +
      '<br>Si sales ahora llegas a las ' + hora(eta) + '</p>';
    if (plan.paradas.length) h += '<p><b>Recargas en ruta: unos ' + eur(coste) + '</b>' + (orient ? '<br><span class="nota">Incluye precios orientativos: confirma en la app del operador.</span>' : '') + '</p>';
    if (otras) h += '<p class="nota">' + (otras === 1 ? 'Una parada no es' : otras + ' paradas no son') + ' de tus redes preferidas: usarlas costaría más de ' + num(est.minutosPreferencia) + ' min extra por parada, no hay ninguna al alcance, sale más barato o la has elegido tú.</p>';
    if (est.minutosPorEuro && plan.paradas.length) {   // qué se gana y qué se paga por ahorrar
      var rap = calcularPlan(undefined, 0), cr = Math.round(valorar(rap, reloj).coste), mas = Math.round(plan.minTotal - rap.minTotal), ah = cr - Math.round(coste);
      h += '<p class="nota">' + (ah > 0 ? 'Frente al plan más rápido ahorras unos ' + eur(ah) + (mas > 0 ? ' y tardas ' + dur(mas) + ' más.' : ' sin tardar más.') : 'El plan más rápido ya es el que compensa.') + '</p>';
    }
    h += '<ol class="via"><li>' + bat(est.socInicial, est.socInicial) + '<h3>' + esc(ruta.a.nombre) + '</h3><p>Sales con ' + pct(est.socInicial) + '</p></li>';
    plan.paradas.forEach(function (p, i) {
      h += '<li>' + bat(p.llega, p.sale) + cabecera(p.s) + '<p>Km ' + num(p.km) + ', sobre las ' + hora(p.hora) + '. Llegas con ' + pct(p.llega) + ' y cargas ' + dur(Math.max(1, p.carga)) + ' hasta ' + pct(p.sale) + ' (' + num(p.kwh) + ' kWh)</p><p>' + textoPrecio(p.r) + '<br><b>Coste estimado: unos ' + eur(p.r.coste) + '</b></p><p class="nota">Desvío: ' +
        dur(p.desvio.min) + ' y ' + num(p.desvio.km, 1) + ' km' + (p.desvio.real ? '' : ' (estimado)') + '</p><div data-serv="' + esc(p.s.id) + '">' + (htmlServicios(p.s) || '<p class="nota">Buscando servicios cercanos…</p>') +
        '</div><div class="acc"><button class="tesla" data-tesla="' + esc(p.s.id) + '">Enviar al Tesla</button><a class="boton" target="_blank" rel="noopener" href="' + ir(p.s) + '">Google Maps</a><button data-evitar="' + esc(p.s.id) + '">Evitar</button></div>' + htmlOpciones(p, i) + '</li>';
      L.marker([p.s.lat, p.s.lon], { title: 'Parada ' + (i + 1), icon: L.divIcon({ className: 'pin', html: String(i + 1), iconSize: [32, 32] }) }).bindPopup(function () { return ficha(p.s); }, opPopup()).addTo(capaPlan);
    });
    h += '<li>' + bat(plan.llegaDestino, plan.llegaDestino) + '<h3>' + esc(ruta.b.nombre) + '</h3><p>Llegas con ' + pct(plan.llegaDestino) + ', unos ' + num(aKm(plan.llegaDestino)) + ' km de autonomía</p></li></ol>' + pieEvitar();
    h += '<button id="reubicar" class="pri">Recalcular desde aquí</button><p class="nota">Tiempos estimados, sin tráfico ni ocupación, con la batería ya caliente. El coste incluye las pérdidas de carga (' + pct(100 - C.motor.eficienciaCarga * 100) + ') y no los recargos por ocupar la plaza.</p>';
    $('resultado').innerHTML = h;
    $('panel').scrollTop = $('resultado').offsetTop - $('panel').offsetTop - 60;
    [ruta.a, ruta.b].forEach(function (x) { L.circleMarker([x.lat, x.lon], { radius: 7, color: '#fff', weight: 2, fillColor: '#12241f', fillOpacity: 1 }).bindTooltip(esc(x.nombre)).addTo(capaPlan); });
    cargarServicios(plan.paradas.map(function (p) { return p.s; }));
  }
  function pieEvitar() { var n = Object.keys(evitar).length; return n ? '<p class="nota">' + n + (n === 1 ? ' cargador evitado. ' : ' cargadores evitados. ') + '<button data-perdonar>Volver a admitirlos</button></p>' : ''; }

  /* ---------- formularios ---------- */
  var FILTROS = [['potenciaMin', 'Potencia mínima', function (v) { return v ? num(v) + ' kW' : 'Cualquiera'; }], ['distanciaMax', 'Distancia a la ruta', function (v) { return num(v) + ' km'; }],
    ['conector', 'Conector'], ['puntosMin', 'Puntos por sitio', function (v) { return 'Al menos ' + v; }]];
  function selector(k, tit, f) {
    return '<div><label for="s-' + k + '">' + tit + '</label><select id="s-' + k + '" data-p="' + k + '">' + C.opciones[k].map(function (o) {
      var v = Array.isArray(o) ? o[0] : o; return '<option value="' + v + '"' + (v === est[k] ? ' selected' : '') + '>' + esc(Array.isArray(o) ? o[1] : f(o)) + '</option>';
    }).join('') + '</select></div>';
  }
  function campo(k, tit, min, max, paso) {
    return '<div><label for="n-' + k + '">' + tit + '</label><input id="n-' + k + '" data-p="' + k + '" type="number" inputmode="decimal" required min="' + min + '" max="' + max + '" step="' + paso + '" value="' + est[k] + '"></div>';
  }
  function ajustes() {
    $('soc').value = est.socInicial; pintarLlegada();
    $('filtros').innerHTML = FILTROS.map(function (f) { return selector.apply(null, f); }).join('');
    $('prioridad').innerHTML = selector('minutosPorEuro', 'Tiempo o ahorro');
    $('ordenar').innerHTML = selector('orden', 'Ordenar por');
    $('t-ajustes').innerHTML = '<fieldset><legend>Coche</legend><label for="s-veh">Versión</label><select id="s-veh">' + C.vehiculos.map(function (v) { return '<option value="' + v.id + '"' + (v.id === est.vehiculo ? ' selected' : '') + '>' + esc(v.nombre) + '</option>'; }).join('') + '</select><div class="rejilla">' +
      campo('bateriaUtilKwh', 'Batería útil (kWh)', 20, 150, 0.5) + campo('consumo', 'Consumo (kWh/100 km)', 8, 45, 0.1) + campo('margenPct', 'Margen de seguridad (%)', 0, 60, 1) + '</div></fieldset>' +
      '<fieldset><legend>Paradas</legend><div class="rejilla">' + campo('socMinParada', 'Mínimo al llegar a parada (%)', 0, 60, 1) + campo('socMaxCarga', 'Cargar como máximo hasta (%)', 30, 100, 1) +
      campo('minutosPorParada', 'Gestión por parada (min)', 0, 60, 1) + selector('radioServicios', 'Servicios a menos de', function (v) { return num(v) + ' m'; }) + selector('envioTesla', 'Envío al Tesla') + '</div></fieldset>' +
      '<fieldset><legend>Redes de carga</legend>' + campo('minutosPreferencia', 'Minutos extra por usar una preferida', 0, 60, 1) + '<p class="nota">Si tienes una tarifa propia o suscripción, escribe su precio con IVA. Vacío: precio oficial o media de la red.</p><div class="redes"><span class="cab">Red</span><span class="cab">Preferencia</span><span class="cab">€/kWh</span>' + C.redes.map(function (r) {
        return '<label for="r-' + r.id + '">' + esc(r.nombre) + '</label><select id="r-' + r.id + '" data-red="' + r.id + '">' + ['preferida', 'neutra', 'excluida'].map(function (n) { return '<option value="' + n + '"' + (est.redes[r.id] === n ? ' selected' : '') + '>' + n[0].toUpperCase() + n.slice(1) + '</option>'; }).join('') + '</select><input type="number" inputmode="decimal" min="0" max="3" step="0.001" aria-label="Tu precio en ' + esc(r.nombre) + '" data-tarifa="' + r.id + '" value="' + (est.tarifas[r.id] || '') + '">';
      }).join('') + '</div></fieldset><button id="restablecer">Restablecer ajustes</button><p class="nota">Cargadores: DGT/MITERD, datos del ' + (datos.fecha ? new Date(datos.fecha).toLocaleDateString('es-ES') : 'día no indicado') + '. Precios oficiales: ' + (datos.fechaPrecios ? 'Reve / Red Eléctrica, ' + new Date(datos.fechaPrecios).toLocaleDateString('es-ES') : 'sin activar') + '. Precios orientativos: medias publicadas a ' + new Date(C.preciosReferencia.fecha).toLocaleDateString('es-ES') + ' (Kargit, Ladar, guiaenergia.online). Rutas: OSRM/FOSSGIS. Lugares y servicios: © colaboradores de OpenStreetMap.</p>';
  }
  function inicial() {
    var e = Object.assign({}, C.porDefecto, { redes: {}, tarifas: {} });
    C.redes.forEach(function (r) { e.redes[r.id] = r.nivel; });
    return e;
  }
  function pestana(t) {
    document.querySelectorAll('nav button').forEach(function (b) { b.setAttribute('aria-selected', b.dataset.tab === t); });
    ['viaje', 'lista', 'ajustes'].forEach(function (x) { $('t-' + x).hidden = x !== t; }); $('panel').scrollTop = 0;
  }
  var pendiente = false;
  function cambio(ev) {
    var t = ev.target, d = t.dataset;
    if (t.id === 's-veh') { est.vehiculo = t.value; est.bateriaUtilKwh = C.vehiculos.find(function (v) { return v.id === t.value; }).bateriaUtilKwh; ajustes(); }
    else if (t.id === 'llegadaUnidad') {
      var antes = socLlegada(); est.llegadaUnidad = t.value;
      est.llegadaValor = Math.round(t.value === 'km' ? aKm(antes) : antes); pintarLlegada();
    } else if (t.id === 'llegada') { if (!t.checkValidity()) return; est.llegadaValor = +t.value; equivale(); }
    else if (d.tarifa) { if (!t.checkValidity()) { aviso('El precio debe estar entre 0 y 3 €/kWh.'); return; } if (t.value) est.tarifas[d.tarifa] = +t.value; else delete est.tarifas[d.tarifa]; }
    else if (d.red) est.redes[d.red] = t.value;
    else if (d.p) { if (!t.checkValidity() || t.value === '') return; est[d.p] = isNaN(+t.value) ? t.value : +t.value; }
    else return;
    guardar('recarga.ajustes', est); equivale();
    if (t.id === 'llegada' || t.id === 'llegadaUnidad' || d.p === 'socInicial' || d.p === 'minutosPorEuro') return;
    if (d.p === 'envioTesla') return;
    if (d.p === 'orden') { lista(); return; }
    if (d.tarifa) { lista(); if (plan && plan.ok) mostrar(); return; }
    if (d.p === 'radioServicios') { if (plan && plan.ok) cargarServicios(plan.paradas.map(function (p) { return p.s; })); return; }
    if (d.red || ['potenciaMin', 'distanciaMax', 'conector', 'puntosMin'].indexOf(d.p) >= 0) pintar();
    if (ruta) pendiente = true;
  }
  function eventos() {
    $('f-viaje').addEventListener('submit', function (e) { e.preventDefault(); pendiente = false; viaje(true); });
    $('gps').addEventListener('click', function () { gps().then(function () { aviso(''); }, function (e) { aviso(e.message); }); });
    document.addEventListener('change', cambio);
    document.addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return; var d = b.dataset, s;
      if (d.tab) { pestana(d.tab); if (d.tab === 'viaje' && pendiente) { pendiente = false; viaje(false); } }
      else if (d.ver && (s = buscar(d.ver))) { b.disabled = true; b.textContent = 'Buscando…'; cargarServicios([s]).then(function () { b.disabled = false; b.textContent = 'Ver servicios'; }); }
      else if (d.tesla && (s = buscar(d.tesla))) enviarTesla(s);
      else if (d.mapa && (s = buscar(d.mapa))) { mapa.setView([s.lat, s.lon], 15); L.popup(opPopup()).setLatLng([s.lat, s.lon]).setContent(ficha(s)).openOn(mapa); }
      else if (d.evitar) { evitar[d.evitar] = 1; delete fijar[d.evitar]; mapa.closePopup(); pestana('viaje'); viaje(false); }
      else if (d.usar) { delete fijar[d.por]; fijar[d.usar] = 1; viaje(false); }
      else if ('perdonar' in d) { evitar = {}; viaje(false); }
      else if (b.id === 'reubicar') { gps().then(function () { $('panel').scrollTop = 0; $('soc').focus(); $('soc').select(); aviso('Ubicación actualizada. Pon la batería que marca el coche y pulsa Calcular paradas.'); }, function (e) { aviso(e.message); $('panel').scrollTop = 0; }); }
      else if (b.id === 'restablecer') { est = inicial(); guardar('recarga.ajustes', est); ajustes(); pintar(); if (ruta) pendiente = true; }
    });
  }

  function json(u) { return fetch(u).then(function (r) { if (!r.ok) throw new Error(u); return r.json(); }); }
  Promise.all([json('config.json'), json('datos/cargadores.json')]).then(function (r) {
    C = r[0]; datos = r[1];
    var g = leer('recarga.ajustes') || {}, base = inicial();
    est = Object.assign({}, base, g); est.redes = Object.assign({}, base.redes, g.redes); est.tarifas = Object.assign({}, g.tarifas);
    entorno = leer('recarga.entorno') || {};
    Object.keys(entorno).forEach(function (k) { if (entorno[k].error) delete entorno[k]; });
    mapa = L.map('mapa', { preferCanvas: true }).setView([40.2, -3.6], 5);
    L.tileLayer(C.servicios.mapa, { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · Rutas FOSSGIS/OSRM · Cargadores DGT' }).addTo(mapa);
    if (window.ResizeObserver) new ResizeObserver(encuadrar).observe($('mapa'));
    capaRuta = L.layerGroup().addTo(mapa); capaCarg = L.layerGroup().addTo(mapa); capaPlan = L.layerGroup().addTo(mapa);
    ajustes(); eventos(); pintar();
    var dias = (Date.now() - new Date(datos.fecha)) / 864e5;
    if (dias > C.motor.diasAvisoDatos) aviso('Los datos de cargadores tienen ' + num(Math.floor(dias)) + ' días. Revisa la actualización automática en GitHub.');
  }).catch(function (e) { aviso('No se han podido cargar los datos (' + e.message + '). Comprueba la conexión y recarga la página.'); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
})();
