// 🌐 Internet por el móvil: la radio usa el móvil para llegar al servidor MQTT (MQTT «client proxy»).
// La radio manda sus publicaciones a la app (FromRadio.mqttClientProxyMessage) y la app las publica;
// lo que llega del servidor (canales con bajada y PKI) se lo pasa a la radio (ToRadio.mqttClientProxyMessage).
// Solo APK: el WebView no abre conexiones TCP, lo hace TcpSocketPlugin.java.
import { create, toBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { Capacitor, registerPlugin } from "@capacitor/core";

export const proxyAvailable = !!Capacitor.isNativePlatform?.();
const Tcp = proxyAvailable ? registerPlugin("TcpSocket") : null;

const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const str = (s) => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
const remLen = (n) => { const o = []; do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; o.push(d); } while (n); return o; };
const frame = (type, body) => new Uint8Array([type, ...remLen(body.length), ...body]);

// Cliente MQTT 3.1.1 mínimo (QoS 0): CONNECT, SUBSCRIBE, PUBLISH, PINGREQ.
export class MiniMqtt {
  constructor({ host, port, user, pass, clientId, onMessage, onState, open, write, close }) {
    Object.assign(this, { host, port, user, pass, clientId, onMessage, onState });
    this.io = { open, write, close }; this.buf = new Uint8Array(0); this.mid = 1; this.ok = false;
  }
  async start(topics) {
    this.topics = topics;
    this.sock = await this.io.open(this.host, this.port, (d) => this.feed(d), (e) => this.closed(e));
    let flags = 0x02; const pay = [...str(this.clientId)];
    if (this.user) { flags |= 0x80; pay.push(...str(this.user)); }
    if (this.pass) { flags |= 0x40; pay.push(...str(this.pass)); }
    this.send(frame(0x10, [...str("MQTT"), 4, flags, 0, 60, ...pay]));
    this.ping = setInterval(() => this.send(frame(0xc0, [])), 45e3);
  }
  send(u8) { if (this.sock != null) this.io.write(this.sock, u8).catch((e) => this.closed(e)); }
  publish(topic, data, retain) {
    if (!this.ok) return false;
    this.send(new Uint8Array([0x30 | (retain ? 1 : 0), ...remLen(2 + enc.encode(topic).length + data.length), ...str(topic), ...data]));
    return true;
  }
  feed(chunk) {
    const b = new Uint8Array(this.buf.length + chunk.length); b.set(this.buf); b.set(chunk, this.buf.length); this.buf = b;
    for (;;) {
      if (this.buf.length < 2) return;
      let len = 0, mul = 1, i = 1, d;
      do { if (i >= this.buf.length) return; d = this.buf[i++]; len += (d & 127) * mul; mul *= 128; } while (d & 128);
      if (this.buf.length < i + len) return;
      const type = this.buf[0], body = this.buf.subarray(i, i + len); this.buf = this.buf.slice(i + len);
      this.packet(type, body);
    }
  }
  packet(type, body) {
    const t = type >> 4;
    if (t === 2) { // CONNACK
      if (body[1] !== 0) { this.onState?.("error", body[1] === 4 || body[1] === 5 ? "usuario o clave del servidor MQTT no válidos" : "el servidor MQTT rechazó la conexión (" + body[1] + ")"); this.stop(); return; }
      this.ok = true; this.onState?.("on");
      const pay = []; for (const tp of this.topics) pay.push(...str(tp), 0);
      const id = this.mid++; this.send(frame(0x82, [id >> 8, id & 255, ...pay]));
    } else if (t === 3) { // PUBLISH
      const tl = (body[0] << 8) | body[1], topic = dec.decode(body.subarray(2, 2 + tl));
      let p = 2 + tl; const qos = (type >> 1) & 3;
      if (qos) { const id = (body[p] << 8) | body[p + 1]; p += 2; if (qos === 1) this.send(frame(0x40, [id >> 8, id & 255])); }
      this.onMessage?.(topic, body.slice(p), !!(type & 1));
    }
  }
  closed(e) {
    if (this.sock == null) return;
    this.sock = null; this.ok = false; clearInterval(this.ping);
    this.onState?.("off", e ? String(e?.message || e) : "");
  }
  stop() { const s = this.sock; this.closed(); this.stopped = true; if (s != null) this.io.close(s).catch(() => {}); }
}

// Socket nativo (APK).
const handlers = new Map();
let listening = false;
async function tcpOpen(host, port, onData, onClose) {
  if (!listening) {
    listening = true;
    await Tcp.addListener("tcp", (ev) => { const h = handlers.get(ev.id); if (!h) return; if (ev.type === "data") h.d(unb64(ev.data)); else { handlers.delete(ev.id); h.c(ev.error || "cerrada"); } });
  }
  const { id } = await Tcp.open({ host, port });
  handlers.set(id, { d: onData, c: onClose });
  return id;
}
const tcpWrite = (id, u8) => Tcp.write({ id, data: b64(u8) });
const tcpClose = (id) => Tcp.close({ id });

// Puente de un panel (una radio). ctx = app del panel (state, addLog, toast, renderAll).
export class MqttBridge {
  constructor(ctx, io) { this.ctx = ctx; this.io = io || { open: tcpOpen, write: tcpWrite, close: tcpClose }; this.state = "off"; this.tries = 0; this.sent = 0; this.recv = 0; }
  topics() {
    const s = this.ctx.state, m = s.moduleConfig?.mqtt || {};
    const root = (m.root || "msh").replace(/\/+$/, "") + "/2/e/";
    const t = new Set([root + "PKI/+"]);
    for (const c of s.channelsRaw?.values?.() || []) if (c.role && c.settings?.downlinkEnabled) t.add(root + (c.settings.name || "LongFast") + "/+");
    return [...t];
  }
  start() {
    if (this.client || this.stopped === false) return;
    this.stopped = false;
    this.connect();
  }
  connect() {
    const s = this.ctx.state, m = s.moduleConfig?.mqtt || {};
    const [host, port] = String(m.address || "mqtt.meshtastic.org").split(":");
    const P = Number(port) || (m.tlsEnabled ? 8883 : 1883);
    if (m.tlsEnabled) { this.set("error", "el servidor MQTT usa TLS y el puente no lo admite"); return; }
    this.client = new MiniMqtt({ host, port: P, user: m.username || "", pass: m.password || "", clientId: "MeshLoRa-" + (s.myNum >>> 0).toString(16) + "-" + Math.random().toString(36).slice(2, 6),
      ...this.io, onMessage: (topic, data, retained) => this.toRadio(topic, data, retained), onState: (st, why) => this.onState(st, why) });
    this.set("connecting");
    this.client.start(this.topics()).catch((e) => this.onState("off", e?.message || String(e)));
  }
  onState(st, why) {
    if (st === "on") { this.tries = 0; this.set("on"); this.ctx.addLog("🌐 Internet por el móvil: conectado a " + (this.ctx.state.moduleConfig?.mqtt?.address || "mqtt.meshtastic.org")); return; }
    this.client = null;
    if (st === "error") { this.set("error", why); this.ctx.addLog("🌐 " + why); return; }
    if (this.stopped) { this.set("off"); return; }
    this.set("retry", why);
    this.ctx.addLog("🌐 Internet por el móvil: sin conexión" + (why ? " (" + why + ")" : "") + "; reintento");
    const wait = Math.min(60e3, 5e3 * 2 ** Math.min(this.tries++, 4));
    clearTimeout(this.rt); this.rt = setTimeout(() => !this.stopped && !this.client && this.connect(), wait);
  }
  set(st, why) { this.state = st; this.why = why || ""; this.ctx.renderAll?.(); }
  stop() { this.stopped = true; clearTimeout(this.rt); this.client?.stop(); this.client = null; this.set("off"); }
  // De la radio al servidor.
  fromRadio(msg) {
    this.fromRadioN = (this.fromRadioN || 0) + 1;
    if (this.fromRadioN <= 3) this.ctx.addLog("🌐 La radio pasa a la app para internet: " + msg.topic);
    const data = msg.payloadVariant?.case === "data" ? msg.payloadVariant.value : msg.payloadVariant?.case === "text" ? enc.encode(msg.payloadVariant.value) : null;
    if (!data || !this.client?.publish(msg.topic, data, !!msg.retained)) { this.lost = (this.lost || 0) + 1; return; }
    this.sent++;
  }
  // Del servidor a la radio.
  toRadio(topic, data, retained) {
    const d = this.ctx.state.device;
    if (!d || data.length > 400) return;
    if (topic.endsWith("/!" + (this.ctx.state.myNum >>> 0).toString(16).padStart(8, "0"))) return; // eco de lo que publicó esta radio
    const P = Protobuf.Mesh;
    const m = create(P.MqttClientProxyMessageSchema, { topic, retained, payloadVariant: { case: "data", value: data } });
    d.sendRaw(toBinary(P.ToRadioSchema, create(P.ToRadioSchema, { payloadVariant: { case: "mqttClientProxyMessage", value: m } }))).catch(() => {});
    this.recv++;
  }
}
