// App Android (Capacitor): el WebView no trae Web Bluetooth ni notificaciones web.
// Aquí se imita la parte de navigator.bluetooth que usa la app (y el transporte de @meshtastic)
// encima del Bluetooth nativo (@capacitor-community/bluetooth-le), y Notification encima de
// notificaciones locales. También arranca un servicio con aviso fijo para seguir conectada en segundo plano.
import { Capacitor, registerPlugin } from "@capacitor/core";
import { BleClient, BluetoothLe, hexStringToDataView, dataViewToHexString } from "@capacitor-community/bluetooth-le";
import { LocalNotifications } from "@capacitor/local-notifications";
import { Filesystem, Directory } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { FilePicker } from "@capawesome/capacitor-file-picker";

export const isNative = !!Capacitor.isNativePlatform?.();
const KeepAlive = registerPlugin("KeepAlive");

class Emitter {
  constructor() { this._l = {}; }
  addEventListener(t, f) { (this._l[t] ||= new Set()).add(f); }
  removeEventListener(t, f) { this._l[t]?.delete(f); }
  _emit(t, ev = {}) { for (const f of [...(this._l[t] || [])]) try { f({ type: t, target: this, ...ev }); } catch {} }
}

const devices = new Map(), discL = new Map();
let inited = null;
const init = () => (inited ||= BleClient.initialize({ androidNeverForLocation: true }));

// Una cola por radio (BleClient usa una sola para todas): con dos radios, o con una lectura lenta,
// los envíos de una ya no esperan a lo que hace la otra.
const makeQueue = () => { let cur = Promise.resolve(); return (fn) => new Promise((res, rej) => { cur = cur.then(() => fn()).then(res, rej); }); };
const toDV = (v) => (typeof v === "string" ? hexStringToDataView(v) : v instanceof DataView ? v : new DataView(new ArrayBuffer(0)));
class Char extends Emitter {
  constructor(dev, svc, uuid) { super(); this.dev = dev; this.svc = String(svc).toLowerCase(); this.uuid = String(uuid).toLowerCase(); this.value = null; }
  get _a() { return { deviceId: this.dev.id, service: this.svc, characteristic: this.uuid }; }
  async readValue() { const v = await this.dev.q(async () => toDV((await BluetoothLe.read({ ...this._a, timeout: 10000 })).value)); this.value = v; return v; }
  async writeValue(buf) {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf.buffer ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf);
    const hex = dataViewToHexString(new DataView(u8.buffer, u8.byteOffset, u8.byteLength));
    await this.dev.q(() => BluetoothLe.write({ ...this._a, value: hex, timeout: 10000 }));
  }
  async startNotifications() {
    const key = `notification|${this.dev.id}|${this.svc}|${this.uuid}`;
    await this.dev.q(async () => {
      try { await discL.get(key)?.remove(); } catch {}
      discL.set(key, await BluetoothLe.addListener(key, (ev) => { this.value = toDV(ev?.value); this._emit("characteristicvaluechanged"); }));
      await BluetoothLe.startNotifications(this._a);
    });
    return this;
  }
  async stopNotifications() {
    const key = `notification|${this.dev.id}|${this.svc}|${this.uuid}`;
    try { await this.dev.q(async () => { try { await discL.get(key)?.remove(); } catch {} discL.delete(key); await BluetoothLe.stopNotifications(this._a); }); } catch {}
    return this;
  }
}
class Service {
  constructor(dev, uuid) { this.dev = dev; this.uuid = uuid; }
  async getCharacteristic(uuid) { return new Char(this.dev, this.uuid, uuid); }
}
class Gatt {
  constructor(dev) { this.device = dev; this.connected = false; }
  // Conectar y desconectar van directos al plugin, sin la cola única de BleClient: si no, un intento de
  // reconexión a una radio apagada (20 s por intento) o una lectura colgada retrasaban el selector y las conexiones.
  async connect() {
    await init();
    const id = this.device.id, key = "disconnected|" + id;
    try { await discL.get(key)?.remove(); } catch {}
    discL.set(key, await BluetoothLe.addListener(key, () => { this.connected = false; this.device._emit("gattserverdisconnected"); KeepAlive.update?.({}).catch?.(() => {}); }));
    await BluetoothLe.connect({ deviceId: id, timeout: 20000 });
    this.connected = true;
    try { await BluetoothLe.requestConnectionPriority({ deviceId: this.device.id, connectionPriority: 1 }); } catch {}
    return this;
  }
  disconnect() { this.connected = false; BluetoothLe.disconnect({ deviceId: this.device.id }).catch(() => {}); }
  async getPrimaryService(uuid) { return new Service(this.device, uuid); }
}
class Device extends Emitter {
  constructor(id, name) { super(); this.id = id; this.name = name || ""; this.gatt = new Gatt(this); this.q = makeQueue(); }
}
const devOf = (d) => { let x = devices.get(d.deviceId); if (!x) devices.set(d.deviceId, (x = new Device(d.deviceId, d.name))); else if (d.name) x.name = d.name; return x; };

if (isNative) {
  const bluetooth = {
    async requestDevice(opts) {
      await init();
      const services = (opts?.filters || []).flatMap((f) => f.services || []).map((u) => String(u).toLowerCase());
      // Directo al plugin: el selector sale al momento aunque haya otra operación Bluetooth en curso.
      const d = await BluetoothLe.requestDevice({ services, optionalServices: services });
      return devOf(d);
    },
    // Radios ya usadas (para reconectar solas al volver a abrir la app).
    async getDevices() {
      await init();
      let ids = [];
      try { ids = (JSON.parse(localStorage.getItem("mesh.bleIds"))?.ids || []).filter(Boolean); } catch {}
      if (!ids.length) return [];
      try { return (await BleClient.getDevices(ids)).map(devOf); } catch { return ids.map((id) => devOf({ deviceId: id })); }
    },
    getAvailability: async () => true,
  };
  try { Object.defineProperty(navigator, "bluetooth", { value: bluetooth, configurable: true }); } catch { navigator.bluetooth = bluetooth; }

  // USB: imita la parte de navigator.serial que usa TransportWebSerial, encima de UsbSerialPlugin.java.
  const Usb = registerPlugin("UsbSerial");
  const serial = new Emitter(), open = new Map();
  let nextId = 1;
  const usbError = (e) => (e?.code === "CANCELLED" ? new DOMException("cancelado", "NotFoundError")
    : new Error(e?.code === "NO_DEVICE" ? "no veo ninguna radio en el USB. Usa un cable de datos y, si tu móvil lo pide, activa OTG en sus Ajustes" : e?.message || String(e)));
  class UsbPort {
    constructor(dev) { this.dev = dev; this.id = 0; this.readable = this.writable = null; }
    present() { return Usb.present(this.dev).then((r) => !!r.present).catch(() => false); }
    async open({ baudRate }) {
      const id = nextId++;
      let ctrl;
      const readable = new ReadableStream({ start: (c) => { ctrl = c; } });
      open.set(id, { port: this, ctrl });
      try { await Usb.open({ ...this.dev, id, baudRate }); } catch (e) { open.delete(id); throw usbError(e); }
      this.id = id;
      this.readable = readable;
      this.writable = new WritableStream({ write: (u8) => Usb.write({ id, data: btoa(String.fromCharCode(...u8)) }) });
    }
    async close() {
      const id = this.id;
      this.id = 0; this.readable = this.writable = null;
      open.delete(id);
      if (id) await Usb.close({ id });
    }
  }
  Usb.addListener("usb", (ev) => {
    const o = open.get(ev.id);
    if (!o) return;
    if (ev.type === "data") return o.ctrl.enqueue(Uint8Array.from(atob(ev.data), (c) => c.charCodeAt(0)));
    open.delete(ev.id);
    o.port.id = 0; o.port.readable = o.port.writable = null;
    serial._emit("disconnect", { port: o.port });
  }).catch?.(() => {});
  serial.requestPort = async () => { try { return new UsbPort(await Usb.pick()); } catch (e) { throw usbError(e); } };
  try { Object.defineProperty(navigator, "serial", { value: serial, configurable: true }); } catch { navigator.serial = serial; }

  // Notificaciones de mensajes nuevos.
  let perm = "default", nid = 1;
  LocalNotifications.checkPermissions().then((p) => (perm = p.display === "granted" ? "granted" : "default")).catch(() => {});
  class NativeNotification {
    constructor(title, opts = {}) {
      if (perm !== "granted") return;
      LocalNotifications.schedule({ notifications: [{ id: nid++ % 100000, title, body: opts.body || "", smallIcon: "ic_stat_mesh", channelId: "mensajes" }] }).catch(() => {});
    }
    static get permission() { return perm; }
    static async requestPermission() { const p = await LocalNotifications.requestPermissions().catch(() => ({})); perm = p.display === "granted" ? "granted" : "denied"; return perm; }
  }
  LocalNotifications.createChannel?.({ id: "mensajes", name: "Mensajes", importance: 4, visibility: 1, vibration: true }).catch(() => {});
  window.Notification = NativeNotification;
}

// Servicio en primer plano: mientras haya una radio conectada, Android no cierra la app en segundo plano.
let kaOn = false;
export function keepAlive(on, text) {
  if (!isNative) return;
  if (on) { KeepAlive.start({ title: "MeshOS", text: text || "Conectada a la radio" }).then(() => (kaOn = true)).catch(() => {}); }
  else if (kaOn) { KeepAlive.stop().catch(() => {}); kaOn = false; }
}


// En la APK el WebView no descarga archivos: se guarda en la caché de la app y se abre «Compartir»
// para que elijas dónde dejarlo (Archivos/Descargas, Drive, WhatsApp…).
export async function nativeSave(blob, name) {
  const b64 = await new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = ko; r.readAsDataURL(blob); });
  const w = await Filesystem.writeFile({ path: name, data: b64, directory: Directory.Cache });
  await Share.share({ title: name, url: w.uri, dialogTitle: "Guardar " + name });
}

// En la APK el selector de archivos del WebView a veces no deja leer el archivo elegido
// (NotReadableError con archivos de Descargas/Drive/WhatsApp). Se usa el selector nativo, que lee los datos él mismo.
export async function nativePick() {
  const r = await FilePicker.pickFiles({ limit: 1, readData: true });
  const f = r.files?.[0];
  if (!f) return null;
  const bin = atob(f.data || ""), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], f.name || "archivo", { type: f.mimeType || "application/octet-stream" });
}

// Android Auto: avisos de mensaje con formato de mensajería (el coche los lee y deja responder dictando).
const CarMsg = registerPlugin("CarMsg");
const NativeInput = registerPlugin("NativeInput");
// Cuadro de escribir nativo (ver NativeInputPlugin.java). Devuelve { text, send }.
export const nativeAsk = (o) => (isNative ? NativeInput.ask(o).catch(() => null) : Promise.resolve(null));
export function carNotify(o) { if (isNative) CarMsg.notify(o).catch(() => {}); }
export function carSetConvs(d) { if (isNative) CarMsg.setConversations(d).catch(() => {}); }
export const carDiag = () => (isNative ? CarMsg.status().catch(() => null) : Promise.resolve(null));
export const carTest = () => (isNative ? CarMsg.test().catch(() => {}) : Promise.resolve());
export function carClear(key) { if (isNative) CarMsg.clear({ key }).catch(() => {}); }
// cb({ type: "reply"|"read", key, text }) para respuestas dictadas / «marcar como leído».
export function onCar(cb) {
  if (!isNative) return;
  CarMsg.addListener("car", cb).catch?.(() => {});
  CarMsg.takePending().then((r) => (r?.events || []).forEach(cb)).catch(() => {});
}
