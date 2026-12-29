import { enumValues } from "./protoform.js";
// Ayudas (icono ℹ️) de la pantalla Configuración. Clave "sección.campo" o solo "campo".
// ENUM_HELP explica cada opción de las listas desplegables.

export const HELP = {
  // ---- Campos que faltaban (Remoto y pantallas de la radio) ----
  "ch.index": "Hueco del canal en la radio (0 = principal, 1 a 7 = secundarios). No se cambia aquí.",
  "ch.settings": "Ajustes del canal: nombre, clave y lo que se comparte.",
  "ch.channelNum": "Antiguo número de canal de frecuencia. Déjalo en 0: la frecuencia la marcan la región y el canal principal.",
  "ch.id": "Identificador interno del canal. No hace falta tocarlo.",
  "ch.uplinkEnabled": "Envía a internet (servidor MQTT) los mensajes de este canal. Solo funciona si la radio tiene WiFi/Ethernet o el móvil hace de puente y MQTT está activado.",
  "ch.downlinkEnabled": "Trae desde internet (MQTT) mensajes de este canal y los emite por radio.",
  "ch.moduleSettings": "Opciones extra del canal: precisión de la posición y silenciar el aviso.",
  "isClientMuted": "Si está activado, la radio no pita ni avisa por los mensajes de este canal (se siguen recibiendo).",
  "user.macaddr": "Dirección MAC de la radio. Solo informativa.",
  "user.role": "Papel de la radio en la red (lo mismo que Dispositivo › Rol).",
  "user.publicKey": "Clave pública de la radio, la que usan los demás para mandarle mensajes privados cifrados. No se cambia aquí.",
  "user.isUnmessagable": "Marca la radio como «no admite mensajes» (repetidores, sensores). Las apps no ofrecen escribirle.",
  "deviceUi.version": "Versión del formato de ajustes de pantalla. No tocar.",
  "deviceUi.calibrationData": "Datos de calibración de la pantalla táctil. No tocar salvo que el táctil falle.",
  "deviceUi.nodeFilter": "Qué nodos enseña la lista de la pantalla de la radio.",
  "unknownSwitch": "Oculta los nodos sin nombre (desconocidos).",
  "offlineSwitch": "Oculta los nodos que no se oyen desde hace tiempo.",
  "publicKeySwitch": "Muestra solo los nodos de los que conoces la clave pública (se les puede escribir en privado cifrado).",
  "hopsAway": "Muestra solo los nodos a como mucho estos saltos (0 = sin límite).",
  "nodeFilter.positionSwitch": "Muestra solo los nodos que tienen posición.",
  "nodeFilter.nodeName": "Muestra solo los nodos cuyo nombre contenga este texto.",
  "nodeFilter.channel": "Muestra solo los nodos oídos en este canal.",
  "deviceUi.nodeHighlight": "Qué nodos resalta en color la lista de la pantalla de la radio.",
  "chatSwitch": "Resalta los nodos con los que tienes chat.",
  "nodeHighlight.positionSwitch": "Resalta los nodos que tienen posición.",
  "telemetrySwitch": "Resalta los nodos que envían telemetría (batería, sensores).",
  "iaqSwitch": "Resalta los nodos con sensor de calidad del aire.",
  "nodeHighlight.nodeName": "Resalta los nodos cuyo nombre contenga este texto.",
  "deviceUi.mapData": "Ajustes del mapa de la pantalla de la radio.",
  "mapData.home": "Punto inicial del mapa al abrirlo en la radio.",
  "zoom": "Nivel de zoom inicial del mapa de la radio.",
  "latitude": "Latitud del punto inicial del mapa (grados).",
  "longitude": "Longitud del punto inicial del mapa (grados).",
  "mapData.style": "Estilo de mapa (nombre de la carpeta de mapas en la tarjeta SD).",
  "followGps": "El mapa de la radio se mueve siguiendo su GPS.",
  // ---- Usuario / canales (formularios hechos a mano) ----
  "user.longName": "Nombre completo de tu radio, el que ven los demás en su lista de nodos (máx. 39 caracteres).",
  "user.shortName": "Nombre corto de hasta 4 caracteres. Es el que se ve en pantallas pequeñas, en el mapa y en esta app.",
  "user.isLicensed": "Solo para radioaficionados con licencia. Desactiva el cifrado (la ley no permite cifrar en bandas de radioaficionado) y permite más potencia. Si no tienes licencia, déjalo apagado.",
  "user.id": "Identificador único de la radio (!xxxxxxxx). No se puede cambiar.",
  "user.hwModel": "Modelo de hardware que dice la radio. Solo informativo.",
  "ch.role": "Primario: el canal 0, el principal (también define la frecuencia). Secundario: canales extra que comparten la misma frecuencia. Desactivado: el hueco está vacío.",
  "ch.name": "Nombre del canal (máx. 11). Todas las radios que quieran hablar en él deben tener el mismo nombre y la misma clave.",
  "ch.psk": "Clave de cifrado en base64. Vacía = sin cifrar. AQ== = clave pública por defecto (todo el mundo puede leerla). Clave propia de 16 o 32 bytes = privada. Todos los del grupo deben tener exactamente la misma.",
  "ch.up": "Envía a internet (servidor MQTT) los mensajes de este canal. Solo funciona si la radio tiene WiFi/Ethernet o el móvil hace de puente y MQTT está activado.",
  "ch.down": "Trae desde internet (MQTT) mensajes de este canal y los emite por radio.",
  "ch.prec": "Cuánta precisión de tu posición se comparte en este canal. 0 = no se comparte. 32 = posición exacta. Valores intermedios la redondean (p. ej. 13 ≈ 3 km, 16 ≈ 350 m).",

  // ---- Dispositivo ----
  "device.role": "Qué papel tiene la radio en la red. Para uso normal con móvil: Cliente. Los roles Router/Repetidor son para radios fijas en sitios altos.",
  "device.serialEnabled": "Permite hablar con la radio por el puerto USB/serie (consola y API). Si lo apagas, la app no podrá conectarse por USB.",
  "device.buttonGpio": "Pin (GPIO) del botón de usuario, si es distinto del que trae la placa. 0 = el de fábrica.",
  "device.buzzerGpio": "Pin (GPIO) del zumbador, si es distinto del de fábrica. 0 = el de fábrica.",
  "device.rebroadcastMode": "Qué mensajes de otros repite esta radio para ayudar a que lleguen lejos.",
  "device.nodeInfoBroadcastSecs": "Cada cuántos segundos anuncia su nombre y datos a la red. Por defecto 10800 (3 h). Valores bajos gastan aire y batería.",
  "device.doubleTapAsButtonPress": "Si la placa tiene acelerómetro, dar dos golpecitos equivale a pulsar el botón.",
  "device.isManaged": "Obsoleto: ahora está en Seguridad.",
  "device.disableTripleClick": "Desactiva el triple clic del botón (que enciende/apaga el GPS).",
  "device.tzdef": "Zona horaria en formato POSIX, para que la pantalla de la radio muestre la hora local. España peninsular: CET-1CEST,M3.5.0,M10.5.0/3",
  "device.ledHeartbeatDisabled": "Apaga el LED que parpadea para indicar que la radio está viva (ahorra un poco de batería).",
  "device.buzzerMode": "Cuándo pita el zumbador de la radio.",

  // ---- Posición ----
  "position.positionBroadcastSecs": "Cada cuántos segundos envía tu posición a la red (si no hay posición inteligente). Por defecto 900 (15 min).",
  "position.positionBroadcastSmartEnabled": "Envía la posición solo cuando te has movido lo suficiente, en vez de a intervalos fijos. Ahorra aire y batería.",
  "position.fixedPosition": "Usa una posición fija guardada en vez del GPS. Útil para radios fijas en casa o en un repetidor. Se configura en \"Posición fija\".",
  "position.gpsEnabled": "Obsoleto: usa \"Modo GPS\".",
  "position.gpsUpdateInterval": "Cada cuántos segundos enciende el GPS para leer la posición. Más alto = menos batería.",
  "position.gpsAttemptTime": "Obsoleto. Tiempo máximo intentando conseguir señal GPS.",
  "position.positionFlags": "Qué datos extra se incluyen con la posición (altitud, velocidad, rumbo, nº de satélites…). Es una suma de bits; déjalo como está si no sabes qué es.",
  "position.rxGpio": "Pin RX del GPS si es un módulo externo. 0 = el de fábrica.",
  "position.txGpio": "Pin TX del GPS si es un módulo externo. 0 = el de fábrica.",
  "position.broadcastSmartMinimumDistance": "Con posición inteligente: metros que tienes que moverte para enviar una nueva posición.",
  "position.broadcastSmartMinimumIntervalSecs": "Con posición inteligente: segundos mínimos entre dos envíos aunque te muevas mucho.",
  "position.gpsEnGpio": "Pin que enciende/apaga el GPS en placas con GPS externo. 0 = el de fábrica.",
  "position.gpsMode": "Si la radio usa su GPS.",

  // ---- Energía ----
  "power.isPowerSaving": "Modo ahorro: duerme todo lo posible (apaga pantalla y Bluetooth). Pensado para routers/sensores con batería o solar. En un cliente con móvil hace que el Bluetooth se corte.",
  "power.onBatteryShutdownAfterSecs": "Apaga la radio si lleva este tiempo funcionando con batería (sin cargador). 0 = nunca.",
  "power.adcMultiplierOverride": "Corrección de la lectura de voltaje de la batería. Solo si el % de batería sale mal. 0 = el de fábrica.",
  "power.waitBluetoothSecs": "En ahorro de energía: segundos que espera con Bluetooth encendido sin conexión antes de apagarlo.",
  "power.sdsSecs": "En ahorro de energía: segundos antes de pasar a sueño profundo (super deep sleep).",
  "power.lsSecs": "En ahorro de energía (solo ESP32): segundos de sueño ligero entre despertares.",
  "power.minWakeSecs": "En ahorro de energía: segundos mínimos despierta tras recibir un paquete.",
  "power.deviceBatteryInaAddress": "Dirección I2C de un sensor INA para medir la batería. 0 = no hay.",
  "power.powermonEnables": "Opciones de depuración de consumo. Déjalo en 0.",

  // ---- Red ----
  "network.wifiEnabled": "Conecta la radio a una red WiFi (solo ESP32). Ojo: en ESP32, con WiFi activo el Bluetooth se apaga.",
  "network.wifiSsid": "Nombre de la red WiFi.",
  "network.wifiPsk": "Contraseña de la red WiFi.",
  "network.ntpServer": "Servidor de hora por internet. Por defecto meshtastic.pool.ntp.org.",
  "network.ethEnabled": "Usa el puerto Ethernet (solo placas que lo tienen).",
  "network.addressMode": "Cómo obtiene la dirección IP.",
  "network.ipv4Config": "Dirección IP, puerta de enlace, máscara y DNS. Solo si el modo es IP estática.",
  "network.rsyslogServer": "Servidor syslog donde enviar los registros (ip:puerto). Para depuración.",
  "network.enabledProtocols": "Protocolos de red extra. 1 = difusión UDP de la malla por la red local.",
  "network.ipv6Enabled": "Activa IPv6.",
  "ip": "Dirección IP fija de la radio (como número). Solo con IP estática.",
  "gateway": "Puerta de enlace (router).",
  "subnet": "Máscara de subred.",
  "dns": "Servidor DNS.",

  // ---- Pantalla ----
  "display.screenOnSecs": "Segundos que la pantalla queda encendida tras pulsar un botón o recibir algo. 0 = por defecto (60 s).",
  "display.gpsFormat": "Formato con el que la pantalla de la radio muestra las coordenadas.",
  "display.autoScreenCarouselSecs": "Pasa las pantallas solas cada estos segundos. 0 = no.",
  "display.compassNorthTop": "La brújula de la pantalla siempre con el norte arriba.",
  "display.flipScreen": "Gira la pantalla 180°.",
  "display.units": "Unidades de distancia y altura.",
  "display.oled": "Tipo de pantalla OLED. Automático casi siempre va bien.",
  "display.displaymode": "Estilo de la pantalla.",
  "display.headingBold": "Títulos de la pantalla en negrita.",
  "display.wakeOnTapOrMotion": "Enciende la pantalla al tocar o mover la radio (si tiene acelerómetro).",
  "display.compassOrientation": "Ajusta la orientación de la brújula según cómo esté montado el sensor.",
  "display.use12hClock": "Reloj de 12 horas (AM/PM) en vez de 24 h.",

  // ---- LoRa ----
  "lora.usePreset": "Usa un preset de módem (recomendado). Si lo apagas tienes que poner a mano ancho de banda, SF y coding rate. Todas las radios que quieran hablarse deben tener los mismos ajustes.",
  "lora.modemPreset": "Combinación de velocidad y alcance. Todas las radios del grupo deben usar el mismo. Por defecto Long Fast.",
  "lora.bandwidth": "Ancho de banda en kHz (sin preset). Menor = más alcance pero más lento. Valores típicos: 62, 125, 250, 500.",
  "lora.spreadFactor": "Spreading factor (sin preset), de 7 a 12. Más alto = más alcance pero mucho más lento.",
  "lora.codingRate": "Coding rate (sin preset), de 5 a 8. Más alto = más corrección de errores pero más lento.",
  "lora.frequencyOffset": "Corrección fina de frecuencia en Hz para cristales desviados. Normalmente 0.",
  "lora.region": "Región legal de frecuencias. En España: EU_868. Sin región la radio no transmite.",
  "lora.hopLimit": "Cuántas veces puede repetirse un mensaje tuyo por otras radios. Por defecto 3, máximo 7. Más alto llega más lejos pero satura la red.",
  "lora.txEnabled": "Permite transmitir. Si lo apagas la radio solo escucha.",
  "lora.txPower": "Potencia de transmisión en dBm. 0 = la máxima legal de la región.",
  "lora.channelNum": "Slot de frecuencia dentro de la región. 0 = calculado a partir del nombre del canal primario. Todos deben coincidir.",
  "lora.overrideDutyCycle": "Ignora el límite legal de tiempo de transmisión (10 % en EU_868). No lo actives salvo que sepas lo que haces.",
  "lora.sx126xRxBoostedGain": "Ganancia extra de recepción en chips SX126x. Mejora un poco la sensibilidad a cambio de algo más de consumo.",
  "lora.overrideFrequency": "Frecuencia exacta en MHz, ignorando región y slot. 0 = no usar. Todos los del grupo deben poner la misma.",
  "lora.paFanDisabled": "Apaga el ventilador del amplificador (solo placas que lo tienen).",
  "lora.ignoreIncoming": "Lista de números de nodo cuyos paquetes se ignoran.",
  "lora.ignoreMqtt": "Ignora los paquetes que vienen de internet (MQTT) a través de otras radios.",
  "lora.configOkToMqtt": "Permite que tus mensajes se suban a MQTT por radios de otros. Si está apagado, pides que no se suban.",

  // ---- Bluetooth ----
  "bluetooth.enabled": "Activa el Bluetooth (para conectar el móvil o el PC).",
  "bluetooth.mode": "Cómo se empareja. Si el PC (Windows) no consigue emparejar, prueba Sin PIN.",
  "bluetooth.fixedPin": "PIN de 6 cifras cuando el modo es PIN fijo. Por defecto 123456.",

  // ---- Seguridad ----
  "security.publicKey": "Clave pública de la radio (se comparte con los demás). Se genera sola a partir de la privada.",
  "security.privateKey": "Clave privada de la radio. Sirve para los mensajes directos cifrados. No la compartas. Si la cambias, los demás tendrán que volver a conocer tu radio.",
  "security.adminKey": "Claves públicas de las radios que pueden mandar órdenes remotas a esta (hasta 3). Es lo que usa \"Radio que manda ➜ Radio que obedece\".",
  "security.isManaged": "La radio solo se puede configurar de forma remota con las claves de administrador. Cuidado: no se puede configurar desde la app conectada. Si te equivocas, puedes quedarte sin acceso.",
  "security.serialEnabled": "Permite la consola y la API por USB/serie.",
  "security.debugLogApiEnabled": "Envía los registros de depuración a la app conectada. Solo para depurar.",
  "security.adminChannelEnabled": "Permite la administración remota antigua por el canal \"admin\" (sin claves). Inseguro; mejor usar claves de administrador.",

  // ---- Pantalla táctil (MUI) ----
  "deviceUi.screenBrightness": "Brillo de la pantalla táctil (T-Deck, etc.).",
  "deviceUi.screenTimeout": "Segundos hasta que se apaga la pantalla.",
  "deviceUi.screenLock": "Bloquea la pantalla con PIN.",
  "deviceUi.settingsLock": "Bloquea los ajustes de la pantalla con PIN.",
  "deviceUi.pinCode": "PIN para el bloqueo de pantalla/ajustes.",
  "deviceUi.theme": "Tema de colores de la pantalla.",
  "deviceUi.alertEnabled": "Avisos (sonido) al recibir mensajes en la interfaz de pantalla.",
  "deviceUi.bannerEnabled": "Muestra una ventanita al recibir mensajes.",
  "deviceUi.ringToneId": "Tono de llamada para los avisos.",
  "deviceUi.language": "Idioma de la interfaz de pantalla.",

  // ---- MQTT ----
  "mqtt.enabled": "Conecta la malla con un servidor de internet (MQTT). Necesita WiFi/Ethernet en la radio o el móvil como puente.",
  "mqtt.address": "Servidor MQTT. Vacío = el público de Meshtastic (mqtt.meshtastic.org).",
  "mqtt.username": "Usuario del servidor MQTT.",
  "mqtt.password": "Contraseña del servidor MQTT.",
  "mqtt.encryptionEnabled": "Sube los paquetes cifrados (recomendado). Si está apagado se suben descifrados.",
  "mqtt.jsonEnabled": "Publica también una versión JSON legible (no en nRF52).",
  "mqtt.tlsEnabled": "Conexión segura (TLS) con el servidor.",
  "mqtt.root": "Tema raíz donde se publica. Por defecto msh/EU_868 según región.",
  "mqtt.proxyToClientEnabled": "Usa la conexión a internet del móvil/app como puente para MQTT.",
  "mqtt.mapReportingEnabled": "Publica tu nodo en el mapa público de Meshtastic.",
  "mqtt.mapReportSettings": "Cada cuánto y con qué precisión se publica en el mapa.",
  "publishIntervalSecs": "Cada cuántos segundos se publica en el mapa.",
  "positionPrecision": "Precisión de la posición publicada (bits, 32 = exacta).",
  "shouldReportLocation": "Consentimiento para publicar tu posición en el mapa.",

  // ---- Serie ----
  "serial.enabled": "Módulo serie: envía/recibe mensajes por unos pines serie (para conectar otro aparato). No tiene que ver con el USB de la app.",
  "serial.echo": "Devuelve por el puerto lo que envías.",
  "serial.rxd": "Pin de recepción.",
  "serial.txd": "Pin de transmisión.",
  "serial.baud": "Velocidad del puerto serie.",
  "serial.timeout": "Milisegundos de espera antes de dar un envío por terminado.",
  "serial.mode": "Formato de los datos por el puerto.",
  "serial.overrideConsoleSerialPort": "Usa el puerto de consola para este módulo (se pierde la consola).",

  // ---- Notificación externa ----
  "externalNotification.enabled": "Activa avisos con LED, vibrador o zumbador al recibir mensajes.",
  "externalNotification.outputMs": "Duración del aviso en milisegundos.",
  "externalNotification.output": "Pin del LED/salida de aviso. 0 = el de fábrica.",
  "externalNotification.outputVibra": "Pin del vibrador.",
  "externalNotification.outputBuzzer": "Pin del zumbador.",
  "externalNotification.active": "La salida se activa en alto (encendido = 1). Si tu LED funciona al revés, cámbialo.",
  "externalNotification.alertMessage": "Avisar con la salida/LED al recibir un mensaje.",
  "externalNotification.alertMessageVibra": "Vibrar al recibir un mensaje.",
  "externalNotification.alertMessageBuzzer": "Pitar al recibir un mensaje.",
  "externalNotification.alertBell": "Avisar con la salida/LED al recibir un timbre (🔔).",
  "externalNotification.alertBellVibra": "Vibrar al recibir un timbre.",
  "externalNotification.alertBellBuzzer": "Pitar al recibir un timbre.",
  "externalNotification.usePwm": "Usa el zumbador por PWM (tonos) en vez de encendido/apagado.",
  "externalNotification.nagTimeout": "Repite el aviso durante estos segundos hasta que pulses un botón. 0 = una vez.",
  "externalNotification.useI2sAsBuzzer": "Usa el altavoz I2S (T-Deck, Cardputer) como zumbador.",

  // ---- Store & Forward ----
  "storeForward.enabled": "Guarda mensajes para entregarlos después a quien no estaba conectado. Necesita una radio con PSRAM que haga de servidor.",
  "storeForward.heartbeat": "El servidor anuncia que está disponible.",
  "storeForward.records": "Cuántos mensajes guarda como máximo. 0 = automático.",
  "storeForward.historyReturnMax": "Máximo de mensajes que devuelve al pedir el historial.",
  "storeForward.historyReturnWindow": "Minutos hacia atrás del historial que devuelve.",
  "storeForward.isServer": "Esta radio hace de servidor (guarda los mensajes).",

  // ---- Prueba de alcance ----
  "rangeTest.enabled": "Activa la prueba de alcance: una radio envía mensajes numerados y la otra los apunta con la posición.",
  "rangeTest.sender": "Segundos entre envíos en la radio que emite. 0 = esta radio solo recibe.",
  "rangeTest.save": "Guarda los resultados en un CSV dentro de la radio (solo ESP32).",

  // ---- Telemetría ----
  "telemetry.deviceUpdateInterval": "Cada cuántos segundos envía batería, voltaje y uso del canal. Por defecto 1800 (30 min).",
  "telemetry.environmentUpdateInterval": "Cada cuántos segundos envía datos de sensores ambientales (temperatura, humedad…).",
  "telemetry.environmentMeasurementEnabled": "Lee y envía datos de sensores ambientales conectados.",
  "telemetry.environmentScreenEnabled": "Muestra los datos ambientales en la pantalla de la radio.",
  "telemetry.environmentDisplayFahrenheit": "Temperatura en °F en vez de °C.",
  "telemetry.airQualityEnabled": "Lee y envía datos de un sensor de calidad del aire.",
  "telemetry.airQualityInterval": "Cada cuántos segundos envía calidad del aire.",
  "telemetry.powerMeasurementEnabled": "Lee y envía datos de un sensor de consumo (INA).",
  "telemetry.powerUpdateInterval": "Cada cuántos segundos envía datos de consumo.",
  "telemetry.powerScreenEnabled": "Muestra el consumo en la pantalla.",
  "telemetry.healthMeasurementEnabled": "Lee y envía datos de un sensor de salud (pulso, etc.).",
  "telemetry.healthUpdateInterval": "Cada cuántos segundos envía datos de salud.",
  "telemetry.healthScreenEnabled": "Muestra los datos de salud en la pantalla.",

  // ---- Mensajes predefinidos ----
  "cannedMessage.enabled": "Permite enviar mensajes predefinidos desde la radio con botones o rueda, sin móvil.",
  "cannedMessage.rotary1Enabled": "Usa un codificador rotatorio (rueda) para elegir.",
  "cannedMessage.inputbrokerPinA": "Pin A de la rueda.",
  "cannedMessage.inputbrokerPinB": "Pin B de la rueda.",
  "cannedMessage.inputbrokerPinPress": "Pin del pulsador de la rueda.",
  "cannedMessage.inputbrokerEventCw": "Qué hace girar la rueda a la derecha.",
  "cannedMessage.inputbrokerEventCcw": "Qué hace girar la rueda a la izquierda.",
  "cannedMessage.inputbrokerEventPress": "Qué hace pulsar la rueda.",
  "cannedMessage.updown1Enabled": "Usa botones arriba/abajo para elegir.",
  "cannedMessage.allowInputSource": "Qué teclado/entrada se usa (p. ej. \"cardkb\", \"rotEnc1\", \"_any\").",
  "cannedMessage.sendBell": "Añade un timbre 🔔 a los mensajes enviados (hace sonar la radio del otro).",

  // ---- Audio ----
  "audio.codec2Enabled": "Mensajes de voz por LoRa con Codec2 (experimental, solo ESP32 con audio).",
  "audio.pttPin": "Pin del botón para hablar (PTT).",
  "audio.bitrate": "Calidad de la voz. Más bits = mejor sonido pero más aire.",
  "audio.i2sWs": "Pin I2S WS.", "audio.i2sSd": "Pin I2S SD.", "audio.i2sDin": "Pin I2S DIN.", "audio.i2sSck": "Pin I2S SCK.",

  // ---- Hardware remoto ----
  "remoteHardware.enabled": "Permite leer/escribir pines de la radio de forma remota.",
  "remoteHardware.allowUndefinedPinAccess": "Permite tocar cualquier pin, no solo los de la lista. Peligroso.",
  "remoteHardware.availablePins": "Pines que se pueden controlar remotamente.",

  // ---- Info de vecinos ----
  "neighborInfo.enabled": "Envía la lista de radios que oye directamente (vecinos), para dibujar la red.",
  "neighborInfo.updateInterval": "Cada cuántos segundos la envía.",
  "neighborInfo.transmitOverLora": "La envía también por radio LoRa (si no, solo por MQTT).",

  // ---- Iluminación ----
  "ambientLighting.ledState": "Enciende el LED RGB de la placa.",
  "ambientLighting.current": "Corriente del LED (brillo).",
  "ambientLighting.red": "Componente rojo (0-255).", "ambientLighting.green": "Componente verde (0-255).", "ambientLighting.blue": "Componente azul (0-255).",

  // ---- Sensor de detección ----
  "detectionSensor.enabled": "Envía un aviso cuando un sensor conectado a un pin se activa (puerta, movimiento…).",
  "detectionSensor.minimumBroadcastSecs": "Segundos mínimos entre dos avisos.",
  "detectionSensor.stateBroadcastSecs": "Envía el estado cada estos segundos aunque no cambie. 0 = solo al cambiar.",
  "detectionSensor.sendBell": "Añade timbre 🔔 al aviso.",
  "detectionSensor.name": "Nombre del sensor que aparece en el aviso.",
  "detectionSensor.monitorPin": "Pin al que está conectado el sensor.",
  "detectionSensor.detectionTriggerType": "Qué cambio en el pin cuenta como detección.",
  "detectionSensor.usePullup": "Activa la resistencia interna de pull-up del pin.",

  // ---- Paxcounter ----
  "paxcounter.enabled": "Cuenta los móviles WiFi/Bluetooth cercanos (cuánta gente hay) y lo envía.",
  "paxcounter.paxcounterUpdateInterval": "Cada cuántos segundos envía el recuento.",
  "paxcounter.wifiThreshold": "Señal WiFi mínima (dBm) para contar un dispositivo.",
  "paxcounter.bleThreshold": "Señal Bluetooth mínima (dBm) para contar un dispositivo.",
};

// Explicación de las opciones de cada lista. Clave: nombre corto del tipo enum.
export const ENUM_HELP = {
  CompassOrientation: { DEGREES_0: "Brújula sin girar.", DEGREES_90: "Girada 90°.", DEGREES_180: "Girada 180°.", DEGREES_270: "Girada 270°.", DEGREES_0_INVERTED: "Sin girar y en espejo (sensor montado al revés).", DEGREES_90_INVERTED: "90° y en espejo.", DEGREES_180_INVERTED: "180° y en espejo.", DEGREES_270_INVERTED: "270° y en espejo." },
  Role: {
    DISABLED: "Canal: hueco vacío, no se usa.", PRIMARY: "Canal principal (el 0). Marca la frecuencia y es por donde salen posición y telemetría.", SECONDARY: "Canal extra en la misma frecuencia, con su propia clave.",
    CLIENT: "Uso normal con móvil. Envía, recibe y repite mensajes de otros si hace falta. Recomendado.",
    CLIENT_MUTE: "Como Cliente pero NO repite mensajes de otros. Para cuando hay muchas radios juntas.",
    ROUTER: "Radio fija en un sitio alto para dar cobertura. Siempre repite, se ve en la red como infraestructura. No para uso con móvil.",
    ROUTER_CLIENT: "Obsoleto. Mezcla de router y cliente.",
    REPEATER: "Solo repite, no aparece en la lista de nodos. Para repetidores puros.",
    TRACKER: "Prioriza enviar su posición GPS. Para localizar cosas o personas.",
    SENSOR: "Prioriza enviar datos de sensores (telemetría).",
    TAK: "Optimizado para usar con ATAK (aplicación militar/emergencias).",
    CLIENT_HIDDEN: "Envía lo mínimo para pasar desapercibido y ahorrar batería.",
    LOST_AND_FOUND: "Envía su posición a menudo al canal principal para poder encontrar la radio perdida.",
    TAK_TRACKER: "Como TAK pero envía posición automáticamente.",
    ROUTER_LATE: "Router que repite solo si nadie más lo ha hecho. Para rellenar huecos de cobertura.",
    CLIENT_BASE: "Base de cliente: radio fija (balcón, tejado) que se comporta como Cliente con todos, pero repite con prioridad, como un router, lo que envían o reciben tus favoritos. Para el nodo de casa. Firmware 2.7 o más nuevo.",
  },
  RebroadcastMode: {
    ALL: "Repite todo lo que oye, incluso de otras redes con otra clave. Recomendado.",
    ALL_SKIP_DECODING: "Repite todo sin intentar descifrarlo. Solo para Repetidor.",
    LOCAL_ONLY: "Solo repite mensajes de tus canales (con tu misma clave).",
    KNOWN_ONLY: "Solo repite mensajes de nodos que ya conoce.",
    NONE: "No repite nada. Solo para roles Sensor/Tracker.",
    CORE_PORTNUMS_ONLY: "Solo repite los tipos básicos (texto, posición, telemetría, nodos).",
  },
  BuzzerMode: {
    ALL_ENABLED: "Pita para todo (mensajes, botones, sistema).",
    DISABLED: "Nunca pita.",
    NOTIFICATIONS_ONLY: "Solo pita al recibir mensajes.",
    SYSTEM_ONLY: "Solo pita para avisos del sistema (arranque, apagado), no por mensajes.",
  },
  GpsMode: { DISABLED: "GPS apagado (ahorra batería).", ENABLED: "GPS encendido.", NOT_PRESENT: "La placa no tiene GPS." },
  AddressMode: { DHCP: "IP automática del router (lo normal).", STATIC: "IP fija escrita a mano en Ipv4 Config." },
  GpsCoordinateFormat: {
    DEC: "Grados decimales (41.3851, 2.1734).", DMS: "Grados, minutos y segundos (41°23'6\").",
    UTM: "Coordenadas UTM.", MGRS: "Sistema militar MGRS.", OLC: "Open Location Code (Plus Codes).", OSGR: "Cuadrícula del Reino Unido.",
  },
  DisplayUnits: { METRIC: "Metros y kilómetros.", IMPERIAL: "Pies y millas." },
  OledType: { OLED_AUTO: "Detecta el tipo solo (recomendado)." },
  DisplayMode: { DEFAULT: "Normal.", TWOCOLOR: "Pantallas de dos colores.", INVERTED: "Colores invertidos.", COLOR: "Pantallas a color (TFT)." },
  ModemPreset: {
    LONG_FAST: "Por defecto. Buen alcance y velocidad razonable. Es el que usa casi todo el mundo.",
    LONG_SLOW: "Más alcance pero mucho más lento. Obsoleto en firmware nuevo.",
    VERY_LONG_SLOW: "Máximo alcance, lentísimo. Obsoleto.",
    MEDIUM_SLOW: "Alcance medio, algo más rápido que Long Fast.",
    MEDIUM_FAST: "Alcance medio, rápido. Bueno para redes con muchos nodos.",
    SHORT_SLOW: "Corto alcance, rápido.",
    SHORT_FAST: "Corto alcance, muy rápido. Para redes urbanas densas.",
    LONG_MODERATE: "Largo alcance, más robusto que Long Fast pero más lento.",
    SHORT_TURBO: "El más rápido y de menos alcance (500 kHz, no legal en todas las regiones).",
  },
  RegionCode: {
    UNSET: "Sin región: la radio NO transmite hasta que elijas una.",
    EU_868: "Europa 868 MHz. La de España.",
    EU_433: "Europa 433 MHz.", US: "Estados Unidos 915 MHz.", LORA_24: "2,4 GHz (mundial, poco alcance).",
  },
  PairingMode: {
    RANDOM_PIN: "La radio muestra un PIN distinto cada vez en su pantalla. Solo para radios con pantalla.",
    FIXED_PIN: "PIN fijo (el de \"PIN fijo\", por defecto 123456).",
    NO_PIN: "Sin PIN: se conecta sin emparejar. Más fácil (y lo que funciona en Windows), pero cualquiera cerca puede conectarse.",
  },
  Theme: { DARK: "Oscuro.", LIGHT: "Claro.", RED: "Rojo (visión nocturna)." },
  Serial_Mode: {
    DEFAULT: "Por defecto.", SIMPLE: "Texto tal cual: lo que entra por el puerto se envía a la malla y al revés.",
    PROTO: "Protocolo API de Meshtastic.", TEXTMSG: "Mensajes de texto con nombre del remitente.",
    NMEA: "Envía posiciones en formato NMEA (como un GPS).", CALTOPO: "Formato para CalTopo.",
    WS85: "Estación meteorológica WS85.", VE_DIRECT: "Reguladores solares Victron.",
  },
  InputEventChar: { NONE: "Nada.", UP: "Arriba.", DOWN: "Abajo.", LEFT: "Izquierda.", RIGHT: "Derecha.", SELECT: "Seleccionar.", BACK: "Atrás.", CANCEL: "Cancelar." },
  TriggerType: {
    LOGIC_LOW: "Se detecta cuando el pin está en bajo.", LOGIC_HIGH: "Se detecta cuando el pin está en alto.",
    FALLING_EDGE: "Al pasar de alto a bajo.", RISING_EDGE: "Al pasar de bajo a alto.",
    EITHER_EDGE_ACTIVE_LOW: "En cualquier cambio (activo en bajo).", EITHER_EDGE_ACTIVE_HIGH: "En cualquier cambio (activo en alto).",
  },
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Devuelve el HTML de la ayuda de un campo (o "" si no hay nada que decir).
export function helpHtml(key, field, enumDesc) {
  const [sec, name] = key.includes(".") ? key.split(".") : ["", key];
  // En Remoto los ajustes del canal van dentro de «settings»: se buscan como «ch.…».
  const txt = HELP[key] || (sec === "settings" ? HELP["ch." + name] : "") || (sec === "moduleSettings" ? HELP["ch.prec"] && name === "positionPrecision" && HELP["ch.prec"] : "") || HELP[name] || "";
  let opts = "";
  if (enumDesc) {
    const short = enumDesc.typeName.split(".").pop();
    const eh = ENUM_HELP[short] || {};
    const rows = enumValues(enumDesc).filter((v) => eh[v.name]).map((v) => `<li><b>${esc(v.name)}</b>: ${esc(eh[v.name])}</li>`);
    if (rows.length) opts = `<ul>${rows.join("")}</ul>`;
  }
  if (!txt && !opts) return "";
  return `${txt ? `<p>${esc(txt)}</p>` : ""}${opts}`;
}

// Crea el botón ℹ️ y su caja de ayuda. Devuelve [boton, caja] o null.
export function helpButton(key, enumDesc) {
  const html = helpHtml(key, null, enumDesc);
  if (!html) return null;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "info";
  btn.textContent = "ℹ️";
  btn.title = "¿Qué es esto?";
  const box = document.createElement("div");
  box.className = "helpbox";
  box.hidden = true;
  box.innerHTML = html;
  btn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); box.hidden = !box.hidden; };
  return [btn, box];
}

// Añade ℹ️ a filas .frow hechas a mano: cada fila con data-help="clave".
export function attachHelp(root) {
  root.querySelectorAll("[data-help]").forEach((row) => {
    if (row.querySelector(":scope > span > .info")) return;
    const h = helpButton(row.dataset.help);
    if (!h) return;
    row.querySelector(":scope > span")?.append(" ", h[0]);
    row.after(h[1]);
  });
}
