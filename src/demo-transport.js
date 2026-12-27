// Transporte simulado: imita una radio Meshtastic para probar la app sin hardware.
// Habla el mismo protocolo (protobufs FromRadio/ToRadio) que una radio real.
import { create, toBinary, fromBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";

const M = Protobuf.Mesh;
const BROADCAST = 0xffffffff;
let demoCount = 0;
const FAKE_NODES = [
  { num: 0x0badc0de, longName: "Base Montaña", shortName: "BASE", hw: 9, lat: 40.4168, lon: -3.7038, bat: 87, snr: 6.5, hops: 0, role: 11 },
  { num: 0x12345678, longName: "Coche Luis", shortName: "COCH", hw: 43, lat: 40.43, lon: -3.69, bat: 54, snr: -3.25, hops: 1, role: 0 },
  { num: 0x0f00ba12, longName: "Repetidor Norte", shortName: "RPN", hw: 4, lat: 40.5, lon: -3.65, bat: 101, snr: -9, hops: 2, role: 2 },
];
const FAKE_LINES = ["¿Alguien me copia?", "Llegando al punto de encuentro", "Batería al 50%, todo bien", "Recibido 👍", "@YO1 ¿me oyes desde ahí?"];

export class DemoTransport {
  constructor(n) {
    this._closed = false;
    this.n = n || ++demoCount; // al reconectar la demo vuelve la misma radio
    this.pubKey = crypto.getRandomValues(new Uint8Array(32));
    this.privKey = crypto.getRandomValues(new Uint8Array(32));
    this.myNum = 0x1a2b3c40 + this.n;
    this.fromDevice = new ReadableStream({
      start: (c) => {
        this._ctl = c;
        c.enqueue({ type: "status", data: { status: 5 } }); // DeviceConnected
      },
    });
    this.toDevice = new WritableStream({ write: (chunk) => this._onToRadio(chunk) });
  }

  _emit(fromRadio) {
    if (this._closed) return;
    this._ctl.enqueue({ type: "packet", data: toBinary(M.FromRadioSchema, create(M.FromRadioSchema, fromRadio)) });
  }

  _onToRadio(bytes) {
    const msg = fromBinary(M.ToRadioSchema, bytes);
    if (msg.payloadVariant.case === "wantConfigId") {
      setTimeout(() => this._sendConfig(msg.payloadVariant.value), 300);
    } else if (msg.payloadVariant.case === "packet") {
      const p = msg.payloadVariant.value;
      if (p.payloadVariant.case === "decoded" && p.to !== this.myNum && p.to !== BROADCAST) {
        if (p.payloadVariant.value.portnum === 6) setTimeout(() => this._remoteAdmin(p), 1200);
        if (p.payloadVariant.value.portnum === 2) setTimeout(() => this._remoteHw(p), 1000);
        if ([3, 67, 70].includes(p.payloadVariant.value.portnum) && p.to !== 0x0abc0001) setTimeout(() => this._reply(p), 1600);
      }
      if (p.payloadVariant.case === "decoded" && p.to === this.myNum && p.payloadVariant.value.portnum === 6) setTimeout(() => this._localAdmin(p), 300);
      // Demo: filtro de casa (PRIVATE_APP «HOMEF…» a la propia radio), como el firmware propio.
      if (p.payloadVariant.case === "decoded" && p.to === this.myNum && p.payloadVariant.value.portnum === 256) {
        const q = new TextDecoder().decode(p.payloadVariant.value.payload);
        const m = /^HOMEF=(\d),([0-9a-f]+),(-?\d+)/i.exec(q);
        if (m) this._hf = { on: +m[1], home: m[2].padStart(8, "0"), cut: +m[3] };
        const h = this._hf || { on: 0, home: "00000000", cut: -7 };
        if (q.startsWith("HOMEF")) setTimeout(() => this._emit({ payloadVariant: { case: "packet", value: { from: this.myNum, to: this.myNum, id: rand(), channel: 0,
          payloadVariant: { case: "decoded", value: { portnum: 256, payload: new TextEncoder().encode(`HOMEF:${h.on},${h.home},${h.cut},${h.on},3,42`) } } } } }), 300);
        return;
      }
      setTimeout(() => this._ack(p), 700 + Math.random() * 800);
      // Demo: alguien reacciona 👍 a los textos que mandas (como la app oficial: emoji=1 + replyId).
      const d = p.payloadVariant.case === "decoded" ? p.payloadVariant.value : null;
      if (d?.portnum === 1 && !d.emoji) {
        const n = p.to !== BROADCAST && FAKE_NODES.find((x) => x.num === p.to) || FAKE_NODES[0];
        setTimeout(() => this._emit({ payloadVariant: { case: "packet", value: {
          from: n.num, to: p.to === BROADCAST ? BROADCAST : this.myNum, id: rand(), channel: p.channel, rxTime: Math.trunc(Date.now() / 1000), rxSnr: n.snr, hopStart: 3, hopLimit: 3 - n.hops,
          payloadVariant: { case: "decoded", value: { portnum: 1, payload: new TextEncoder().encode("👍"), replyId: p.id, emoji: 1 } },
        } } }), 2500);
      }
    }
  }

  // Respuesta de un nodo falso a traceroute (70) o petición de posición (3).
  _reply(p) {
    const n = FAKE_NODES.find((x) => x.num === p.to);
    if (!n) return;
    const port = p.payloadVariant.value.portnum;
    const relays = FAKE_NODES.filter((x) => x.num !== n.num && x.hops === 0).slice(0, n.hops).map((x) => x.num);
    const payload = port === 70
      ? toBinary(M.RouteDiscoverySchema, create(M.RouteDiscoverySchema, { route: relays, routeBack: relays, snrTowards: [...relays, 0].map(() => Math.round((Math.random() * 20 - 12) * 4)), snrBack: [...relays, 0].map(() => Math.round((Math.random() * 20 - 12) * 4)) }))
      : port === 67 ? toBinary(Protobuf.Telemetry.TelemetrySchema, create(Protobuf.Telemetry.TelemetrySchema, { time: Math.trunc(Date.now() / 1000), variant: { case: "deviceMetrics", value: { batteryLevel: n.bat || 77, voltage: 3.3 + (n.bat || 77) / 100, uptimeSeconds: 3600 * 5 } } }))
      : toBinary(M.PositionSchema, create(M.PositionSchema, { latitudeI: Math.round(n.lat * 1e7), longitudeI: Math.round(n.lon * 1e7), time: Math.trunc(Date.now() / 1000) }));
    this._emit({ payloadVariant: { case: "packet", value: { from: n.num, to: this.myNum, id: rand(), channel: 0, rxSnr: n.snr, payloadVariant: { case: "decoded", value: { portnum: port, payload, requestId: p.id } } } } });
  }

  _sendConfig(configId) {
    this._emit({ payloadVariant: { case: "myInfo", value: { myNodeNum: this.myNum } } });
    const me = { num: this.myNum, longName: "Mi radio demo " + this.n, shortName: "YO" + this.n, hw: 43, lat: 40.42, lon: -3.7, bat: 92, snr: 0, hops: 0 };
    for (const n of [me, ...FAKE_NODES]) {
      this._emit({ payloadVariant: { case: "nodeInfo", value: {
        num: n.num,
        user: { id: "!" + n.num.toString(16).padStart(8, "0"), longName: n.longName, shortName: n.shortName, hwModel: n.hw, role: n.role || 0 },
        position: { latitudeI: Math.round(n.lat * 1e7), longitudeI: Math.round(n.lon * 1e7) },
        deviceMetrics: { batteryLevel: n.bat },
        snr: n.snr, hopsAway: n.hops, isFavorite: n.num === 0x0badc0de,
        lastHeard: this._clk() - Math.floor(Math.random() * 900),
      } } });
    }
    // Nodos antiguos (inactivos) para probar el filtro
    for (const [num, name, sn, ago, mqtt] of [[0x0abc0001, "Nodo Viejo Sur", "VSUR", 3 * 86400, false], [0x0abc0002, "Gateway MQTT", "GWMQ", 1800, true]]) {
      this._emit({ payloadVariant: { case: "nodeInfo", value: { num, user: { longName: name, shortName: sn, hwModel: 9 }, lastHeard: this._clk() - ago, snr: -14.5, hopsAway: 4, viaMqtt: mqtt } } });
    }
    this._emit({ payloadVariant: { case: "metadata", value: { firmwareVersion: "2.6.11.demo", hwModel: 43 } } });
    for (const f of Protobuf.Config.ConfigSchema.oneofs[0].fields) {
      const value = f.localName === "lora" ? { region: 3, modemPreset: 0, usePreset: true, hopLimit: 3, txEnabled: true } : f.localName === "device" ? { nodeInfoBroadcastSecs: 10800 } : f.localName === "security" ? { publicKey: this.pubKey, privateKey: this.privKey } : {};
      this._emit({ payloadVariant: { case: "config", value: { payloadVariant: { case: f.localName, value: create(f.message, value) } } } });
    }
    for (const f of Protobuf.ModuleConfig.ModuleConfigSchema.oneofs[0].fields) {
      const value = f.localName === "mqtt" ? { address: "mqtt.meshtastic.org", username: "meshdev", root: "msh/EU_868" } : f.localName === "telemetry" ? { deviceUpdateInterval: 1800 } : {};
      this._emit({ payloadVariant: { case: "moduleConfig", value: { payloadVariant: { case: f.localName, value: create(f.message, value) } } } });
    }
    this._emit({ payloadVariant: { case: "channel", value: { index: 0, role: 1, settings: { name: "" } } } });
    if (!localStorage.getItem("mesh.demoMissingCh")) this._emit({ payloadVariant: { case: "channel", value: { index: 1, role: 2, settings: { name: "Familia" } } } });
    if (!localStorage.getItem("mesh.demoNoComplete")) this._emit({ payloadVariant: { case: "configCompleteId", value: configId } });
    this._timer = setInterval(() => this._fakeIncoming(), 15000);
    this._timer2 = setInterval(() => this._fakeTelemetry(), 4000);
    // Demo: el «Coche Luis» se mueve y manda su posición (para ver el rastro en el mapa).
    this._timer3 = setInterval(() => {
      const c = FAKE_NODES.find((x) => x.shortName === "COCH"); if (!c) return;
      c.lat += 0.0012 + Math.random() * 0.0005; c.lon += (Math.random() - 0.3) * 0.0012;
      const pos = create(M.PositionSchema, { latitudeI: Math.round(c.lat * 1e7), longitudeI: Math.round(c.lon * 1e7), time: Math.trunc(Date.now() / 1000) });
      this._emit({ payloadVariant: { case: "packet", value: { from: c.num, to: BROADCAST, id: rand(), channel: 0, rxSnr: c.snr, hopStart: 3, hopLimit: 2, payloadVariant: { case: "decoded", value: { portnum: 3, payload: toBinary(M.PositionSchema, pos) } } } } });
    }, 3000);
    for (let i = 0; i < 4; i++) this._fakeTelemetry();
    this._selfTelemetry();
    setTimeout(() => this._fakeIncoming(), 2500);
    // Demo: RPN pulsa su botón de aviso (módulo Detection Sensor, puerto 10, con campanita).
    setTimeout(() => {
      const n = FAKE_NODES[2];
      this._emit({ payloadVariant: { case: "packet", value: { from: n.num, to: BROADCAST, id: rand(), channel: 0, rxTime: Math.trunc(Date.now() / 1000), rxSnr: n.snr, hopStart: 3, hopLimit: 1,
        payloadVariant: { case: "decoded", value: { portnum: 10, payload: new TextEncoder().encode("Puerta refugio detected\u0007") } } } } });
    }, 8000);
    // Demo: COCH manda un mensaje largo partido en dos trozos («1/2 …», «2/2 …»), como hacen las apps al pasar de 200 bytes.
    [["1/2 Salimos a las ocho desde Badalona hacia el Montnegre para revisar el nodo solar.", 4000], ["2/2 Llevad agua y una radio cargada; quien venga que avise antes de las diez.", 6500]].forEach(([t, ms]) => setTimeout(() => {
      const n = FAKE_NODES[1];
      this._emit({ payloadVariant: { case: "packet", value: { from: n.num, to: BROADCAST, id: rand(), channel: 0, rxTime: Math.trunc(Date.now() / 1000), rxSnr: n.snr, hopStart: 3, hopLimit: 2,
        payloadVariant: { case: "decoded", value: { portnum: 1, payload: new TextEncoder().encode(t) } } } } });
    }, ms));
    // Demo: BASE marca un punto en el mapa (waypoint) como haría la app oficial.
    setTimeout(() => {
      const wp = create(M.WaypointSchema, { id: 4242, latitudeI: 404200000, longitudeI: -37000000, name: "Fuente", description: "Punto de encuentro", icon: 0x1f6a9, expire: Math.floor(Date.now() / 1000) + 86400 });
      this._emit({ payloadVariant: { case: "packet", value: { from: FAKE_NODES[0].num, to: BROADCAST, id: rand(), channel: 0, rxSnr: 6, hopStart: 3, hopLimit: 3, payloadVariant: { case: "decoded", value: { portnum: 8, payload: toBinary(M.WaypointSchema, wp) } } } } });
    }, 4000);
  }

  _ack(p) {
    if (!p.wantAck) return;
    const unreachable = p.to === 0x0abc0001; // "Nodo Viejo Sur" nunca responde (MAX_RETRANSMIT)
    const routing = toBinary(M.RoutingSchema, create(M.RoutingSchema, { variant: { case: "errorReason", value: unreachable ? M.Routing_Error.MAX_RETRANSMIT : 0 } }));
    this._emit({ payloadVariant: { case: "packet", value: {
      from: p.to === BROADCAST || unreachable || localStorage.getItem("mesh.demoRelay") ? this.myNum : p.to, to: this.myNum, id: rand(), channel: p.channel,
      payloadVariant: { case: "decoded", value: { portnum: 5, payload: routing, requestId: p.id } },
    } } });
  }

  _fakeIncoming() {
    const n = FAKE_NODES[Math.floor(Math.random() * FAKE_NODES.length)];
    const direct = Math.random() < 0.3;
    this._emit({ payloadVariant: { case: "packet", value: {
      from: n.num, to: direct ? this.myNum : BROADCAST, id: rand(), channel: 0,
      rxTime: Math.trunc(Date.now() / 1000), rxSnr: n.snr + (Math.random() * 2 - 1), hopStart: 3, hopLimit: 3 - n.hops, relayNode: n.hops ? (FAKE_NODES.find((x) => x.hops === 0 && x.num !== n.num)?.num & 0xff) : 0,
      payloadVariant: { case: "decoded", value: { portnum: 1, payload: new TextEncoder().encode(FAKE_LINES[Math.floor(Math.random() * FAKE_LINES.length)]) } },
    } } });
  }

  // Reloj de la radio simulada; con localStorage mesh.demoBadClock=1 imita una radio sin hora (segundos desde el arranque).
  _clk() { return localStorage.getItem("mesh.demoBadClock") ? 900000 : Math.trunc(Date.now() / 1000); }

  // Simula un nodo remoto que acepta administración (tiene nuestra clave como admin).
  _remoteAdmin(p) {
    const A = Protobuf.Admin;
    const req = fromBinary(A.AdminMessageSchema, p.payloadVariant.value.payload);
    const n = FAKE_NODES.find((x) => x.num === p.to);
    if (!n) return;
    const C = Protobuf.Config.ConfigSchema.oneofs[0].fields, Mo = Protobuf.ModuleConfig.ModuleConfigSchema.oneofs[0].fields;
    let resp = null;
    const v = req.payloadVariant;
    if (v.case === "getDeviceMetadataRequest") resp = { case: "getDeviceMetadataResponse", value: { firmwareVersion: "2.6.10.demo", hwModel: n.hw, role: 0 } };
    else if (v.case === "getOwnerRequest") resp = { case: "getOwnerResponse", value: { id: "!" + n.num.toString(16).padStart(8, "0"), longName: n.longName, shortName: n.shortName, hwModel: n.hw } };
    n.rcfg ||= {}; n.rmod ||= {};
    if (v.case === "storeUiConfig") n.rui = v.value;
    else if (v.case === "getUiConfigRequest") resp = { case: "getUiConfigResponse", value: n.rui || { alertEnabled: true, bannerEnabled: true } };
    else if (v.case === "setConfig") n.rcfg[v.value.payloadVariant.case] = v.value.payloadVariant.value;
    else if (v.case === "setModuleConfig") n.rmod[v.value.payloadVariant.case] = v.value.payloadVariant.value;
    else if (v.case === "getConfigRequest") { const f = C[v.value]; resp = { case: "getConfigResponse", value: { payloadVariant: { case: f.localName, value: n.rcfg[f.localName] || create(f.message, f.localName === "lora" ? { region: 3, usePreset: true, hopLimit: 3, txEnabled: true } : {}) } } }; }
    else if (v.case === "getModuleConfigRequest") { const f = Mo[v.value]; resp = { case: "getModuleConfigResponse", value: { payloadVariant: { case: f.localName, value: n.rmod[f.localName] || create(f.message, {}) } } }; }
    else if (v.case === "getChannelRequest") resp = { case: "getChannelResponse", value: { index: v.value - 1, role: v.value === 1 ? 1 : 0, settings: { name: v.value === 1 ? "" : "", psk: new Uint8Array([1]) } } };
    if (!resp) return; // los "set" solo reciben ACK
    const payload = toBinary(A.AdminMessageSchema, create(A.AdminMessageSchema, { payloadVariant: resp, sessionPasskey: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) }));
    this._emit({ payloadVariant: { case: "packet", value: { from: n.num, to: this.myNum, id: rand(), channel: 0, rxSnr: n.snr, payloadVariant: { case: "decoded", value: { portnum: 6, payload, requestId: p.id } } } } });
  }

  // Petición de administración a mi propia radio (solo getChannel, para la demo).
  _localAdmin(p) {
    const A = Protobuf.Admin;
    const req = fromBinary(A.AdminMessageSchema, p.payloadVariant.value.payload);
    if (req.payloadVariant.case === "setChannel") { (this._chs ||= {})[req.payloadVariant.value.index] = req.payloadVariant.value; return; }
    if (req.payloadVariant.case === "setModuleConfig") { (this._mods ||= {})[req.payloadVariant.value.payloadVariant.case] = req.payloadVariant.value; return; }
    if (req.payloadVariant.case === "getModuleConfigRequest") {
      const names = Protobuf.ModuleConfig.ModuleConfigSchema.oneofs[0].fields.map((f) => f.localName), k = names[req.payloadVariant.value];
      const mc = this._mods?.[k] || create(Protobuf.ModuleConfig.ModuleConfigSchema, { payloadVariant: { case: k, value: {} } });
      const payload = toBinary(A.AdminMessageSchema, create(A.AdminMessageSchema, { payloadVariant: { case: "getModuleConfigResponse", value: mc } }));
      return this._emit({ payloadVariant: { case: "packet", value: { from: this.myNum, to: this.myNum, id: rand(), channel: 0, payloadVariant: { case: "decoded", value: { portnum: 6, payload, requestId: p.id } } } } });
    }
    const answer = (c, value) => { const payload = toBinary(A.AdminMessageSchema, create(A.AdminMessageSchema, { payloadVariant: { case: c, value } })); this._emit({ payloadVariant: { case: "packet", value: { from: this.myNum, to: this.myNum, id: rand(), channel: 0, payloadVariant: { case: "decoded", value: { portnum: 6, payload, requestId: p.id } } } } }); };
    if (req.payloadVariant.case === "setCannedMessageModuleMessages") { this._canned = req.payloadVariant.value; return; }
    if (req.payloadVariant.case === "setRingtoneMessage") { this._ring = req.payloadVariant.value; return; }
    if (req.payloadVariant.case === "getCannedMessageModuleMessagesRequest") return answer("getCannedMessageModuleMessagesResponse", this._canned ?? "Hola|Voy|OK|Llego tarde");
    if (req.payloadVariant.case === "getRingtoneRequest") return answer("getRingtoneResponse", this._ring ?? "24:d=32,o=5,b=565:f6,p,f6");
    if (req.payloadVariant.case === "setConfig") { (this._cfgs ||= {})[req.payloadVariant.value.payloadVariant.case] = req.payloadVariant.value; return; }
    if (req.payloadVariant.case === "getConfigRequest") {
      const k = Protobuf.Config.ConfigSchema.oneofs[0].fields[req.payloadVariant.value]?.localName;
      if (!k) return;
      const cfg = this._cfgs?.[k] || create(Protobuf.Config.ConfigSchema, { payloadVariant: { case: k, value: k === "lora" ? { region: 3, modemPreset: 0, usePreset: true, hopLimit: 3, txEnabled: true } : k === "security" ? { publicKey: this.pubKey, privateKey: this.privKey } : {} } });
      const payload = toBinary(A.AdminMessageSchema, create(A.AdminMessageSchema, { payloadVariant: { case: "getConfigResponse", value: cfg } }));
      return this._emit({ payloadVariant: { case: "packet", value: { from: this.myNum, to: this.myNum, id: rand(), channel: 0, payloadVariant: { case: "decoded", value: { portnum: 6, payload, requestId: p.id } } } } });
    }
    if (req.payloadVariant.case !== "getChannelRequest") return;
    const i = req.payloadVariant.value - 1;
    const ch = this._chs?.[i] ? this._chs[i] : i === 0 ? { index: 0, role: 1, settings: { name: "" } } : i === 1 ? { index: 1, role: 2, settings: { name: "Familia" } } : { index: i, role: 0 };
    const payload = toBinary(A.AdminMessageSchema, create(A.AdminMessageSchema, { payloadVariant: { case: "getChannelResponse", value: ch } }));
    this._emit({ payloadVariant: { case: "packet", value: { from: this.myNum, to: this.myNum, id: rand(), channel: 0, payloadVariant: { case: "decoded", value: { portnum: 6, payload, requestId: p.id } } } } });
  }

  _remoteHw(p) {
    const H = Protobuf.RemoteHardware;
    const req = fromBinary(H.HardwareMessageSchema, p.payloadVariant.value.payload);
    if (req.type !== H.HardwareMessage_Type.READ_GPIOS) return;
    const payload = toBinary(H.HardwareMessageSchema, create(H.HardwareMessageSchema, { type: H.HardwareMessage_Type.READ_GPIOS_REPLY, gpioMask: req.gpioMask, gpioValue: Math.random() < 0.5 ? req.gpioMask : 0n }));
    this._emit({ payloadVariant: { case: "packet", value: { from: p.to, to: this.myNum, id: rand(), channel: 0, payloadVariant: { case: "decoded", value: { portnum: 2, payload, requestId: p.id } } } } });
  }

  _selfTelemetry() {
    const payload = toBinary(Protobuf.Telemetry.TelemetrySchema, create(Protobuf.Telemetry.TelemetrySchema, { time: Math.trunc(Date.now() / 1000), variant: { case: "deviceMetrics", value: { batteryLevel: 92, voltage: 4.08, channelUtilization: 8 + Math.random() * 6, airUtilTx: 0.5 + Math.random(), uptimeSeconds: 7200 } } }));
    this._emit({ payloadVariant: { case: "packet", value: { from: this.myNum, to: BROADCAST, id: rand(), channel: 0, payloadVariant: { case: "decoded", value: { portnum: 67, payload } } } } });
  }

  _fakeTelemetry() {
    if (Math.random() < 0.25) this._selfTelemetry();
    const n = FAKE_NODES[Math.floor(Math.random() * FAKE_NODES.length)];
    n.bat = Math.max(5, Math.min(100, n.bat + (Math.random() < 0.5 ? -1 : 1)));
    const tel = Math.random() < 0.6
      ? { case: "deviceMetrics", value: { batteryLevel: n.bat, voltage: 3.3 + n.bat / 100, channelUtilization: 5 + Math.random() * 15, airUtilTx: Math.random() * 3, uptimeSeconds: 3600 * 5 + Math.floor(Math.random() * 100) } }
      : { case: "environmentMetrics", value: { temperature: 14 + Math.random() * 6, relativeHumidity: 50 + Math.random() * 20, barometricPressure: 1008 + Math.random() * 10 } };
    const payload = toBinary(Protobuf.Telemetry.TelemetrySchema, create(Protobuf.Telemetry.TelemetrySchema, { time: Math.trunc(Date.now() / 1000), variant: tel }));
    this._emit({ payloadVariant: { case: "packet", value: {
      from: n.num, to: BROADCAST, id: rand(), channel: 0, rxTime: Math.trunc(Date.now() / 1000), rxSnr: n.snr, rxRssi: -90 - Math.floor(Math.random() * 30),
      payloadVariant: { case: "decoded", value: { portnum: 67, payload } },
    } } });
  }

  async disconnect() {
    clearInterval(this._timer);
    clearInterval(this._timer2); clearInterval(this._timer3);
    if (this._closed) return;
    this._ctl.enqueue({ type: "status", data: { status: 2, reason: "user" } });
    this._closed = true;
    this._ctl.close();
  }
}

function rand() {
  return Math.floor(Math.random() * 0xfffffff) + 1;
}
