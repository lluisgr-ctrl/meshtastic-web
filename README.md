# Mesh LoRa: app web para radios Meshtastic

App HTML de un solo archivo que se conecta a una radio Meshtastic por Bluetooth (Web Bluetooth) o USB (Web Serial; en la app Android, con cable OTG y el plugin propio `UsbSerialPlugin`).

## Uso
Abre `dist/meshtastic-web.html` en Chrome o Edge (escritorio o Android). En iPhone/Safari no funciona (Apple no soporta Web Bluetooth ni Web Serial).
La conexión exige un contexto seguro: archivo local, `http://localhost` o `https://`.
Botón "Probar sin radio (modo demo)" para ver la app sin hardware.

- **Simple**: conectar, todos los canales y mensajes directos, nodos con ID/hardware/SNR/saltos/posición/batería, traceroute, pedir posición, pestaña Radio (firmware, región, preset, canales, registro).
- **Advanced**: además mapa de nodos, telemetría con gráficas, configuración completa de la radio (todas las secciones y módulos que envía el firmware), editor de canales con enlace para compartir, nombre del nodo, posición fija, tabla de paquetes, mantenimiento (copia de seguridad, reiniciar, apagar, borrar nodos, restablecer de fábrica) y baudios USB.
- **Remoto** (Advanced): paso 1, activar una radio conectada guardando la clave pública de otra radio tuya como Admin key; paso 2, administrarla por radio (leer/cambiar config, canales, nombre, reiniciar, apagar, borrar nodos, GPIO). Requiere firmware 2.5+.
- **Varias radios**: botón "Añadir radio" abre otro panel (hasta 4) en pantalla partida; cada panel tiene su propia conexión. En pantallas estrechas los paneles se apilan.

## Compilar
```
npm install
node scripts/build.mjs   # genera dist/meshtastic-web.html
```
Código en `src/`: `main.js` (paneles, conexión, chat, nodos), `advanced.js` (mapa, telemetría, configuración, mantenimiento), `protoform.js` (formularios automáticos a partir de los protobuf), `index.html` (plantilla y estilos), `demo-transport.js` (radio simulada), `shims.js`.

Mapa: Leaflet + fondos vectoriales de OpenFreeMap (MapLibre), sin clave. Usa las librerías oficiales `@meshtastic/core`, `@meshtastic/transport-web-bluetooth` y `@meshtastic/transport-web-serial` (licencia GPL-3.0).

## Android (siguiente paso)
Opciones: PWA instalable desde Chrome (mismo código) o envolver con Capacitor y sustituir los transportes web por plugins nativos de BLE/USB.
