# Recarga en ruta

App personal: traza una ruta por España, propone dónde y cuánto cargar, muestra los servicios de cada parada y la envía al Tesla. Sin servidor propio, sin claves y sin coste.

## Puesta en marcha (una vez, desde el PC)

1. Crea una cuenta en github.com, si no la tienes, y un repositorio **público** llamado `recarga`.
2. Descomprime el ZIP. En el repositorio pulsa **uploading an existing file** y arrastra todo el contenido de la carpeta, incluida `.github`. Confirma con **Commit changes**.
3. Ve a **Settings > Pages** y en **Source** elige **GitHub Actions**.
4. Ve a **Actions > Actualizar cargadores y publicar > Run workflow**.
5. Al terminar, abre `https://TU-USUARIO.github.io/recarga/` en el móvil y elige **Añadir a pantalla de inicio**.

Si no ves la carpeta `.github` en el PC, activa los elementos ocultos en el explorador de archivos.

El repositorio público contiene el código y los datos oficiales. Tus ajustes se quedan en el móvil. Origen, destino y paradas se consultan en los servicios públicos de abajo.

## Enviar al Tesla

Instala la app de Tesla en el móvil, con tu cuenta, y permite el acceso. Pulsa **Enviar al Tesla** y elige **Tesla** en el menú Compartir. Si el coche no reconoce el destino, cambia **Ajustes > Envío al Tesla**, o abre la parada en Google Maps y compártela desde allí.

## Precios y coste

La app usa, por este orden:

1. **Tu tarifa**, si la escribes en Ajustes > Redes de carga (con IVA).
2. **El precio oficial** del cargador en Reve, el mapa de Red Eléctrica. Le suma el IVA y aplica las franjas horarias según tu hora de llegada.
3. **Una media orientativa** de la red, marcada como tal. Está en `config.json`, con fecha y fuentes.

En Tesla se usa la media para propietarios, porque no está comprobado si Reve publica ese precio o el de otras marcas. Para cambiarlo, quita `usarReferencia` de Tesla en `config.json`.

El tiempo sale de la curva de carga del coche, limitada por la potencia del cargador. El coste es la energía que marca el cargador, pérdidas incluidas, por su precio.

### Activar los precios oficiales (gratis)

1. Pide una clave en https://www.mapareve.es/api-contacto.
2. En GitHub ve a **Settings > Secrets and variables > Actions > New repository secret**. Nombre: `REVE_API_KEY`. Valor: la clave. No la pongas en ningún fichero.
3. Ve a **Actions > Precios de Reve > Run workflow**.

Reve admite 5 consultas por hora, así que la primera carga completa tarda varios días. Los precios se incorporan con la publicación diaria. Hasta entonces verás medias orientativas.

## Batería al llegar

En la pestaña Viaje eliges con cuánto quieres llegar al destino como mínimo, en % de batería o en km de autonomía. Los km se calculan con tu consumo más el margen de seguridad. Si no es posible, la app indica el máximo alcanzable.

## Cómo decide

Minimiza conducción + desvío + carga + gestión + coste de las recargas, convertido en minutos según **Tiempo o ahorro** (2 minutos por euro al empezar; "Lo más rápido" ignora el dinero). Para ello usa el precio a la hora aproximada de paso; el coste que muestra se calcula después con la hora de cada parada. Una red neutra lleva una penalización igual a los "minutos extra", así que una preferida gana si no cuesta más que eso por parada. Las excluidas nunca se usan. El desvío de las paradas elegidas se mide por carretera y el plan se recalcula hasta que no cambia.

## Dónde se cambia cada cosa

| Qué | Dónde |
|---|---|
| Valores del viaje, coche y redes | Pestaña Ajustes |
| Coches, curvas, redes, categorías de servicios, valores iniciales | `config.json` |
| Hora de actualización | `.github/workflows/publicar.yml` |

## Límites

- No muestra si el cargador está ocupado.
- El coste no incluye recargos por ocupar la plaza ni por congestión.
- El consumo es constante: no distingue desnivel, viento, frío ni velocidad. Para eso está el margen de seguridad.
- La potencia es la máxima declarada; puede repartirse entre coches.
- Los servicios cercanos dependen de lo que esté dado de alta en OpenStreetMap, y la distancia es en línea recta.
- Sin cobertura se abre la app, pero no se calculan rutas nuevas.
- GitHub puede pausar la actualización diaria tras 60 días sin cambios en el repositorio. La app avisa si los datos tienen más de 3 días; se reactiva en **Actions**.

## Fuentes

Cargadores: DGT / MITERD. Rutas: OSRM en FOSSGIS. Precios oficiales: Reve / Red Eléctrica. Mapa, lugares y servicios: © colaboradores de OpenStreetMap (Nominatim y Overpass). Batería: ev-database.org. Curva de carga: evkx.net. Mapa web: Leaflet.

## Pruebas

`node --test tests/*.test.js`, `python3 tests/test_cargadores.py` y `python3 tests/test_precios.py`
