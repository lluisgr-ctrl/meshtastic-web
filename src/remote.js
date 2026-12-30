import { HW_MODELS } from "./hwmodels.js";
// Administración remota de nodos (modo Advanced).
// Envía AdminMessage por radio a otro nodo. Requisitos en el nodo remoto (firmware 2.5+):
// tener la clave pública de MI radio en Configuración → Seguridad → Admin key.
// Alternativa antigua: un canal llamado "admin" con la misma clave en ambos nodos.
import { create, clone, toBinary, fromBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { renderForm, readForm, b64 } from "./protoform.js";
import { helpButton } from "./help.js";
import { renderButtonWizard } from "./buttonwiz.js";
import { openBaseCmds } from "./basecmds.js";

const P = Protobuf;
const ADMIN = P.Portnums.PortNum.ADMIN_APP;
const RHW = P.Portnums.PortNum.REMOTE_HARDWARE_APP;
const CFG_FIELDS = P.Config.ConfigSchema.oneofs[0].fields; // mismo orden que AdminMessage_ConfigType
const MOD_FIELDS = P.ModuleConfig.ModuleConfigSchema.oneofs[0].fields; // mismo orden que AdminMessage_ModuleConfigType
const CFG_LABELS = { device: "Dispositivo", position: "Posición", power: "Energía", network: "Red", display: "Pantalla", lora: "LoRa", bluetooth: "Bluetooth", security: "Seguridad" };
const MOD_LABELS = { mqtt: "MQTT", serial: "Serie", externalNotification: "Notificación externa", storeForward: "Store & Forward", rangeTest: "Prueba de alcance", telemetry: "Telemetría", cannedMessage: "Mensajes predefinidos", audio: "Audio", remoteHardware: "Hardware remoto", neighborInfo: "Info de vecinos", ambientLighting: "Iluminación", detectionSensor: "Sensor de detección", paxcounter: "Paxcounter" };
const SESSION_MS = 250e3; // la clave de sesión del firmware dura 300 s

function rstate(ctx, num) {
  const s = ctx.state;
  s.remote ||= new Map();
  if (!s.remote.has(num)) s.remote.set(num, { passkey: null, passkeyT: 0, config: {}, module: {}, channels: new Map(), owner: null, metadata: null, waiters: [], log: [], gpio: null });
  return s.remote.get(num);
}

// ---------- Recepción ----------
export function subscribeRemote(ctx, d) {
  d.events.onMeshPacket.subscribe((p) => {
    const s = ctx.state;
    if (p.payloadVariant.case !== "decoded" || p.from === s.myNum) return;
    const dec = p.payloadVariant.value;
    if (dec.portnum === ADMIN) {
      // Evita que la librería mezcle la config del nodo remoto con la de mi radio.
      s.suppressAdmin = true;
      queueMicrotask(() => (s.suppressAdmin = false));
      let msg;
      try { msg = fromBinary(P.Admin.AdminMessageSchema, dec.payload); } catch { return; }
      onAdmin(ctx, p.from, msg);
    } else if (dec.portnum === RHW) {
      let hw;
      try { hw = fromBinary(P.RemoteHardware.HardwareMessageSchema, dec.payload); } catch { return; }
      const r = rstate(ctx, p.from);
      if (hw.type === P.RemoteHardware.HardwareMessage_Type.READ_GPIOS_REPLY || hw.type === P.RemoteHardware.HardwareMessage_Type.GPIOS_CHANGED) {
        r.gpio = { mask: hw.gpioMask, value: hw.gpioValue, t: Date.now() };
        rlog(ctx, p.from, `GPIO: máscara ${hw.gpioMask.toString(2)} valor ${hw.gpioValue.toString(2)}`);
      }
      refresh(ctx, p.from);
    }
  });
}

function onAdmin(ctx, from, msg) {
  const r = rstate(ctx, from);
  if (msg.sessionPasskey?.length) { r.passkey = msg.sessionPasskey; r.passkeyT = Date.now(); }
  const v = msg.payloadVariant;
  switch (v.case) {
    case "getConfigResponse": if (v.value.payloadVariant.case) r.config[v.value.payloadVariant.case] = v.value.payloadVariant.value;
      if (v.value.payloadVariant.case === "security") { learnPairs(ctx, from, v.value.payloadVariant.value); if (ctx.state.tab === "remote") renderRemoteTab(ctx); } break;
    case "getModuleConfigResponse": if (v.value.payloadVariant.case) r.module[v.value.payloadVariant.case] = v.value.payloadVariant.value; break;
    case "getOwnerResponse": r.owner = v.value; break;
    case "getChannelResponse": r.channels.set(v.value.index, v.value); break;
    case "getDeviceMetadataResponse": r.metadata = v.value; break;
    case "getUiConfigResponse": r.ui = v.value; break;
  }
  for (const w of [...r.waiters]) if (w.pred(msg)) { r.waiters.splice(r.waiters.indexOf(w), 1); w.resolve(msg); }
  refresh(ctx, from);
}

// ---------- Envío ----------
function adminChannel(ctx) {
  if (!ctx.remoteLegacy) return 0;
  const ch = [...ctx.state.channels.values()].find((c) => c.name.toLowerCase() === "admin");
  if (!ch) throw new Error('No hay ningún canal llamado "admin" en tu radio');
  return ch.index;
}

async function send(ctx, num, kase, value, { session = false } = {}) {
  const r = rstate(ctx, num);
  if (session && (!r.passkey || Date.now() - r.passkeyT > SESSION_MS)) {
    await request(ctx, num, "getDeviceMetadataRequest", true, (m) => m.payloadVariant.case === "getDeviceMetadataResponse");
    if (!r.passkey) throw new Error("el nodo no devolvió clave de sesión (¿tiene tu clave como admin?)");
  }
  const msg = create(P.Admin.AdminMessageSchema, { payloadVariant: { case: kase, value }, sessionPasskey: r.passkey || new Uint8Array() });
  return ctx.state.device.sendPacket(toBinary(P.Admin.AdminMessageSchema, msg), ADMIN, num, adminChannel(ctx), true, true);
}

async function request(ctx, num, kase, value, pred, timeout = 30000) {
  try { return await request1(ctx, num, kase, value, pred, timeout); }
  catch (e) {
    if (/Tiempo|tiempo|no confirmó/.test(errText(e)) || e?.error !== undefined) { rlog(ctx, num, "sin respuesta, reintento…"); return request1(ctx, num, kase, value, pred, timeout); }
    throw e;
  }
}

function request1(ctx, num, kase, value, pred, timeout) {
  const r = rstate(ctx, num);
  return new Promise((resolve, reject) => {
    const w = { pred, resolve };
    r.waiters.push(w);
    const t = setTimeout(() => { r.waiters.splice(r.waiters.indexOf(w), 1); reject(new Error("sin respuesta del nodo (tiempo agotado)")); }, timeout);
    w.resolve = (m) => { clearTimeout(t); resolve(m); };
    send(ctx, num, kase, value).catch((e) => { clearTimeout(t); r.waiters.splice(r.waiters.indexOf(w), 1); reject(e); });
  });
}

function errText(e) {
  if (e?.error !== undefined) {
    const name = P.Mesh.Routing_Error[e.error];
    return { MAX_RETRANSMIT: "el nodo no confirmó", NO_RESPONSE: "el nodo no respondió", ADMIN_PUBLIC_KEY_UNAUTHORIZED: "el nodo no tiene tu clave como admin", ADMIN_BAD_SESSION_KEY: "sesión caducada, vuelve a intentarlo", NOT_AUTHORIZED: "no autorizado", PKI_FAILED: "fallo de cifrado PKI", PKI_UNKNOWN_PUBKEY: "el nodo no conoce tu clave pública" }[name] || name || "error " + e.error;
  }
  return e?.message || String(e);
}

function rlog(ctx, num, t) {
  const r = rstate(ctx, num);
  r.log.push(new Date().toLocaleTimeString() + "  " + t);
  if (r.log.length > 100) r.log.shift();
  ctx.addLog(`[Admin ${ctx.nodeName(num)}] ${t}`);
}

// Las órdenes a un mismo nodo van en fila: por LoRa, varias a la vez se pisan y se pierden.
function act(ctx, num, label, fn) {
  const r = rstate(ctx, num);
  const pending = r.inflight > 0;
  r.inflight = (r.inflight || 0) + 1;
  r.busy = (r.busy || Promise.resolve()).then(async () => {
    rlog(ctx, num, label + "…");
    refresh(ctx, num);
    // La radio que manda tiene que estar conectada. Si se está reconectando, se espera hasta 30 s.
    if (!(ctx.state.device && ctx.state.status === 7)) {
      rlog(ctx, num, "La radio que manda no está conectada; esperando a que se reconecte…");
      const t0 = Date.now();
      while (!(ctx.state.device && ctx.state.status === 7) && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 500));
      if (!(ctx.state.device && ctx.state.status === 7)) {
        rlog(ctx, num, label + ": ✗ la radio que manda está desconectada. Pulsa 🔄 Reconectar y repite la orden.");
        ctx.toast(label + ": la radio que manda está desconectada");
        r.inflight--; refresh(ctx, num); return false;
      }
    }
    try { await fn(); rlog(ctx, num, label + ": ✓ hecho"); ctx.toast(label + ": hecho"); return true; }
    catch (e) { rlog(ctx, num, label + ": ✗ " + errText(e)); ctx.toast(label + ": " + errText(e)); return false; }
    finally { r.inflight--; refresh(ctx, num); }
  });
  if (pending) rlog(ctx, num, label + ": en cola, espera a la orden anterior");
  return r.busy;
}

// Asistente del botón de aviso para la radio que obedece (en una ventana aparte).
async function openRemoteButton(ctx, num) {
  const r = rstate(ctx, num);
  const ok = await act(ctx, num, "Leer botón de aviso", async () => {
    r.module.detectionSensor = await readSection(ctx, num, "mod", "detectionSensor");
    try { r.config.position = await readSection(ctx, num, "cfg", "position"); } catch {}
    try { await request(ctx, num, "getChannelRequest", 1, (m) => m.payloadVariant.case === "getChannelResponse" && m.payloadVariant.value.index === 0); } catch {}
  });
  if (!ok) return;
  document.querySelector(".bwOverlay")?.remove();
  const ov = document.createElement("div");
  ov.className = "bwOverlay";
  ov.innerHTML = `<div class="bwBox"><button class="small bwClose" style="float:right">✕</button><div class="bwIn"></div></div>`;
  document.body.append(ov);
  ov.querySelector(".bwClose").onclick = () => ov.remove();
  const ch0 = r.channels.get(0)?.settings, psk = ch0?.psk;
  const node = ctx.state.nodes.get(num) || {};
  renderButtonWizard(ov.querySelector(".bwIn"), {
    who: ctx.nodeName(num), cur: r.module.detectionSensor || null, hw: r.metadata?.hwModel ?? node.hwModel,
    primary: ch0?.name, primaryDefault: !!psk && psk.length === 1 && psk[0] === 1 && !ch0?.name,
    save: async (cfg, gpsOff) => {
      let err = null;
      await act(ctx, num, "Guardar botón de aviso", async () => {
        try {
          await send(ctx, num, "setModuleConfig", create(P.ModuleConfig.ModuleConfigSchema, { payloadVariant: { case: "detectionSensor", value: cfg } }), { session: true });
          if (gpsOff && r.config.position && r.config.position.gpsMode !== P.Config.Config_PositionConfig_GpsMode.NOT_PRESENT) {
            const pos = clone(P.Config.Config_PositionConfigSchema, r.config.position);
            pos.gpsMode = P.Config.Config_PositionConfig_GpsMode.NOT_PRESENT;
            await send(ctx, num, "setConfig", create(P.Config.ConfigSchema, { payloadVariant: { case: "position", value: pos } }), { session: true });
          }
        } catch (e) { err = e; throw e; }
      });
      if (err) throw err;
    },
    reread: async () => {
      let v = null;
      const ok2 = await act(ctx, num, "Comprobar botón de aviso", async () => { v = await readSection(ctx, num, "mod", "detectionSensor"); r.module.detectionSensor = v; });
      if (!ok2) throw new Error("no contestó");
      return v;
    },
  });
}

// Pide la telemetría del dispositivo (batería, voltaje, canal) y espera la respuesta del nodo.
function askBattery(ctx, num) {
  const d = ctx.state.device;
  const req = create(P.Telemetry.TelemetrySchema, { variant: { case: "deviceMetrics", value: create(P.Telemetry.DeviceMetricsSchema, {}) } });
  return new Promise((ok, ko) => {
    let off;
    const done = (fn) => { clearTimeout(t); try { off?.(); } catch {} fn(); };
    const t = setTimeout(() => done(() => ko(new Error("no contestó en 40 s (fuera de alcance o firmware antiguo)"))), 40000);
    off = d.events.onTelemetryPacket.subscribe((p) => {
      if (p.from !== num || p.data.variant.case !== "deviceMetrics") return;
      const m = p.data.variant.value, bat = m.batteryLevel;
      const txt = `🔋 ${bat > 100 ? "enchufada (USB)" : bat != null ? bat + " %" : "?"}${m.voltage ? " · " + m.voltage.toFixed(2) + " V" : ""}${m.channelUtilization != null ? " · canal " + m.channelUtilization.toFixed(1) + " %" : ""}${m.airUtilTx != null ? " · TX " + m.airUtilTx.toFixed(1) + " %" : ""}${m.uptimeSeconds ? " · encendida hace " + Math.round(m.uptimeSeconds / 3600) + " h" : ""}`;
      const node = ctx.state.nodes.get(num); if (node && bat) node.battery = bat;
      rlog(ctx, num, txt);
      done(ok);
    });
    d.sendPacket(toBinary(P.Telemetry.TelemetrySchema, req), P.Portnums.PortNum.TELEMETRY_APP, num, 0, true, true).catch(() => {});
  });
}

// ---------- Interfaz ----------
export function openRemote(ctx, num) {
  if (ctx.state.status !== 7) return ctx.toast("Conecta una radio primero");
  ctx.remoteNum = num;
  ctx.remoteSel ||= "owner";
  render(ctx);
  // Ya no lee el estado sola al abrir (luis: bloqueaba las órdenes que se mandaban en ese momento).
  // Para leerlo: botón 🔎 Estado.
}

function refresh(ctx, num) { if (ctx.remoteNum === num) render(ctx, true); }

function close(ctx) { ctx.remoteNum = null; ctx.q(".rmodal")?.remove(); }

function render(ctx, keepForm = false) {
  const num = ctx.remoteNum;
  if (num == null) return;
  const r = rstate(ctx, num);
  let el = ctx.q(".rmodal");
  if (el && keepForm) { // solo refresca estado, registro y GPIO sin perder lo que se está editando
    el.querySelector(".rsess").innerHTML = sessHtml(ctx, r);
    el.querySelector(".rlog").textContent = r.log.join("\n");
    el.querySelector(".rgpio-res").textContent = gpioText(r, Number(el.querySelector(".rpin").value));
    if (!el.querySelector(".rform").dataset.dirty) renderEditor(ctx, el, r);
    syncQset(el, r);
    return;
  }
  el?.remove();
  el = document.createElement("div");
  el.className = "rmodal";
  const myKey = myPubKey(ctx);
  const sel = [["owner", "Usuario (nombre)"], ...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ["ch:" + i, "Canal " + i]), ...CFG_FIELDS.filter((f) => CFG_LABELS[f.localName]).map((f) => ["cfg:" + f.localName, "Radio · " + CFG_LABELS[f.localName]]), ...MOD_FIELDS.map((f) => ["mod:" + f.localName, "Módulo · " + MOD_LABELS[f.localName]])];
  el.innerHTML = `<div class="rbox">
    <div class="rhead"><b>🛠️ Administrar ${ctx.esc(ctx.nodeName(num))}</b> <small>${ctx.hexId(num)}</small><span style="flex:1"></span><button class="small rclose">✕</button></div>
    <div class="rbody">
      <details class="rreq"><summary>ℹ️ Requisito: activarlo antes en ese nodo</summary>
        <p>Conecta <b>ese</b> nodo en local (por USB o Bluetooth) y en <i>Configuración → Seguridad</i> pega en <b>Admin key</b> la clave pública de tu radio. Necesita firmware 2.5 o superior. Hay que hacerlo una sola vez.</p>
        <p>Clave pública de tu radio:<br><code class="mono rkey">${myKey?.length ? b64(myKey) : "(todavía no recibida)"}</code> <button class="small rcopy">Copiar</button></p>
        <label class="check"><input type="checkbox" class="rlegacy" ${ctx.remoteLegacy ? "checked" : ""}> Usar canal "admin" compartido (método antiguo, firmware &lt; 2.5)</label>
      </details>
      <div class="rsess">${sessHtml(ctx, r)}</div>
      <h4>⚡ Acciones rápidas</h4>
      <div class="qgrid">
        <button data-q="status">🔎<span>Estado</span></button>
        <button data-q="pos">📍<span>Pedir posición</span></button>
        <button data-q="button" title="Configura un pulsador en la radio que obedece para enviar un aviso">🔘<span>Botón de aviso</span></button>
        <button data-q="bat" title="Pide a la radio que obedece su batería, voltaje y uso del canal">🔋<span>Batería</span></button>
        <button data-cmd="fav" title="La radio que obedece marca un nodo como favorito (las bases MeshTerminal solo obedecen órdenes de sus favoritos)">⭐<span>Favorito…</span></button>
        <button data-q="mute">🔕<span>Silenciar sonido</span></button>
        <button data-q="name">🏷️<span>Cambiar nombre</span></button>
        <button data-cmd="reboot">🔄<span>Reiniciar</span></button>
        <button data-cmd="forgetme" title="La radio que obedece borra de su lista a la radio que manda (útil si guarda una clave antigua y los privados fallan)">🧽<span>Olvidar a ${ctx.esc(ctx.nodeName(ctx.state.myNum))}</span></button>
        <button data-cmd="forget" title="La radio que obedece borra un nodo concreto de su lista">🗑️<span>Olvidar un nodo…</span></button>
        <button data-cmd="nodedb">🧹<span>Borrar lista de nodos</span></button>
        <button data-base="/lna" title="Amplificador de recepción (Heltec V4 con BASE 1.6 o posterior). La respuesta llega al chat">🎚️<span>Amplificador</span></button>
        <button data-base="/actualiza" title="Cambiar el firmware por WiFi (Heltec V4 con BASE 1.6 o posterior). La respuesta llega al chat">⬆️<span>Actualizar por WiFi</span></button>
        <button data-base="" title="Todas las órdenes para bases MeshTerminal. La respuesta llega al chat">⚡<span>Órdenes de la base</span></button>
        <button data-cmd="shutdown" class="qdanger">⏻<span>Apagar</span></button>
      </div>
      <div class="qset">${QSET.map((q, i) => `<div class="qrow"><span>${q.label}</span><select data-qsel="${i}"><option value="">— sin leer —</option>${q.opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select><button class="small" data-qread="${i}" title="Leer el valor actual del nodo">📥 Leer</button> <button class="small primary" data-qset="${i}">Aplicar</button><small class="mut"></small></div>`).join("")}
        <p class="note">Al aplicar, primero se lee la configuración actual del nodo y solo se cambia ese dato. Algunos cambios hacen que el nodo se reinicie.</p></div>
      <details class="rmore"><summary><b>Más comandos y configuración completa</b></summary>
      <div class="btns">
        <button class="small" data-cmd="info">🔎 Leer info</button>
        <button class="small" data-cmd="rmfixed">📍 Quitar posición fija</button>
        <button class="small danger" data-cmd="factory">⚠️ Restablecer su configuración</button>
      </div>
      <h4>Leer y cambiar configuración</h4>
      <div class="btns"><select class="rsel">${sel.map(([k, t]) => `<option value="${k}" ${k === ctx.remoteSel ? "selected" : ""}>${t}</option>`).join("")}</select><button class="small primary rread">Leer del nodo</button></div>
      <div class="rform"></div>
      <details class="rgpio-box" ${ctx.remoteGpioOpen ? "open" : ""}><summary><b>Pines GPIO</b> <small class="mut">(avanzado: encender/apagar salidas del nodo)</small></summary>
      <p class="mut">Requiere el módulo <i>Hardware remoto</i> activado en ese nodo y el pin permitido en su configuración.</p>
      <div class="btns"><label>Pin <input type="number" class="rpin" min="0" max="63" value="${ctx.remotePin ?? 2}" style="width:70px"></label>
        <button class="small" data-gpio="read">Leer</button><button class="small" data-gpio="1">Poner a 1</button><button class="small" data-gpio="0">Poner a 0</button>
        <span class="rgpio-res mut"></span></div>
      </details>
      </details>
      <h4>Registro</h4>
      <div class="log rlog"></div>
    </div></div>`;
  ctx.root.append(el);
  el.querySelector(".rlog").textContent = r.log.join("\n");
  el.querySelector(".rgpio-res").textContent = gpioText(r, ctx.remotePin ?? 2);
  el.querySelector(".rclose").onclick = () => close(ctx);
  el.onclick = (e) => { if (e.target === el) close(ctx); };
  el.querySelector(".rcopy").onclick = () => myKey?.length ? copyAndStore(ctx, b64(myKey), ctx.nodeName(ctx.state.myNum), ctx.state.myNum) : ctx.toast("Aún no se ha recibido la clave de tu radio");
  el.querySelector(".rlegacy").onchange = (e) => (ctx.remoteLegacy = e.target.checked);
  el.querySelector(".rgpio-box").ontoggle = (e) => (ctx.remoteGpioOpen = e.target.open);
  el.querySelector(".rpin").oninput = (e) => (ctx.remotePin = Number(e.target.value));
  el.querySelector(".rsel").onchange = (e) => { ctx.remoteSel = e.target.value; el.querySelector(".rform").dataset.dirty = ""; renderEditor(ctx, el, r); };
  el.querySelector(".rread").onclick = () => readSel(ctx, num);
  el.querySelectorAll("[data-base]").forEach((b) => (b.onclick = () => openBaseCmds(ctx, num, { cmd: b.dataset.base, onSend: () => close(ctx) })));
  el.querySelectorAll("[data-cmd]").forEach((b) => (b.onclick = () => command(ctx, num, b.dataset.cmd)));
  el.querySelectorAll("[data-q]").forEach((b) => (b.onclick = () => quick(ctx, num, b.dataset.q)));
  // ℹ️ en cada ajuste rápido, con la misma explicación que en Configuración.
  el.querySelectorAll(".qrow").forEach((row, i) => {
    const q = QSET[i], [sec, name] = (q.help || "").split(".");
    const fd = q.kind === "mod" ? null : P.Config.ConfigSchema.fields.find((f) => f.localName === sec)?.message?.fields.find((f) => f.localName === name);
    const hb = q.help && helpButton(q.help, fd?.fieldKind === "enum" ? fd.enum : null);
    if (hb) { row.querySelector("span").append(" ", hb[0]); row.after(hb[1]); }
  });
  syncQset(el, r);
  el.querySelectorAll("[data-qsel]").forEach((x) => (x.onchange = () => { x.dataset.touched = "1"; syncQset(el, r); }));
  el.querySelectorAll("[data-qread]").forEach((b) => (b.onclick = () => { const q = QSET[Number(b.dataset.qread)]; act(ctx, num, "Leer " + q.label.replace(/^\S+\s/, ""), () => readSection(ctx, num, q.kind, q.sec)); }));
  el.querySelectorAll("[data-qset]").forEach((b) => (b.onclick = () => quickSet(ctx, num, QSET[Number(b.dataset.qset)], el.querySelector(`[data-qsel="${b.dataset.qset}"]`).value)));
  el.querySelector(".rmore").open = !!ctx.remoteMoreOpen;
  el.querySelector(".rmore").ontoggle = (e) => (ctx.remoteMoreOpen = e.target.open);
  el.querySelectorAll("[data-gpio]").forEach((b) => (b.onclick = () => gpio(ctx, num, b.dataset.gpio)));
  renderEditor(ctx, el, r);
}

function sessHtml(ctx, r) {
  const ok = r.passkey && Date.now() - r.passkeyT < SESSION_MS;
  const m = r.metadata;
  return `<p>${ok ? "🟢 Sesión de administración activa" : "⚪ Sin sesión (se abre sola al enviar el primer comando)"}${m ? ` · firmware <b>${ctx.esc(m.firmwareVersion)}</b> · ${(HW_MODELS[m.hwModel] || P.Mesh.HardwareModel[m.hwModel]) || ""} · rol ${P.Config.Config_DeviceConfig_Role[m.role] || ""}` : ""}</p>`;
}

function gpioText(r, pin) {
  if (!r.gpio) return "";
  const bit = (r.gpio.value >> BigInt(pin)) & 1n;
  return `Pin ${pin} = ${bit} (leído ${new Date(r.gpio.t).toLocaleTimeString()})`;
}

// ---------- Acciones rápidas ----------
const RoleE = P.Config.Config_DeviceConfig_Role;
const PresetE = P.Config.Config_LoRaConfig_ModemPreset;
const GpsE = P.Config.Config_PositionConfig_GpsMode;
const BuzE = P.Config.Config_DeviceConfig_BuzzerMode;
const iv = [[0, "Por defecto"], [900, "15 min"], [1800, "30 min"], [3600, "1 hora"], [10800, "3 horas"], [43200, "12 horas"], [86400, "24 horas"]];
// Cada ajuste: dónde vive (cfg/mod + sección), cómo leerlo y cómo cambiarlo.
const QSET = [
  { label: "🎭 Rol", help: "device.role", kind: "cfg", sec: "device", warn: "Cambiar el rol hace que el nodo se reinicie.",
    opts: [[RoleE.CLIENT, "Cliente (normal)"], [RoleE.CLIENT_MUTE, "Cliente silencioso (no repite)"], [RoleE.ROUTER, "Router (repetidor fijo)"], [RoleE.ROUTER_LATE, "Router tardío"], [12, "Base de cliente (repite para tus favoritos)"], [RoleE.TRACKER, "Localizador (tracker)"], [RoleE.SENSOR, "Sensor"], [RoleE.CLIENT_HIDDEN, "Oculto"]].filter(([v]) => v !== undefined),
    cur: (r) => r.config.device?.role ?? r.metadata?.role, set: (c, v) => (c.role = Number(v)) },
  { label: "📶 Preset LoRa", help: "lora.modemPreset", kind: "cfg", sec: "lora", warn: "⚠️ Si el nodo remoto cambia de preset y tu radio no, DEJARÁS DE OÍRLO y perderás el control remoto hasta cambiar el tuyo igual.",
    opts: [[PresetE.LONG_FAST, "Long Fast (por defecto)"], [PresetE.MEDIUM_FAST, "Medium Fast"], [PresetE.MEDIUM_SLOW, "Medium Slow"], [PresetE.LONG_MODERATE, "Long Moderate"], [PresetE.LONG_SLOW, "Long Slow"], [PresetE.SHORT_FAST, "Short Fast"], [PresetE.SHORT_SLOW, "Short Slow"]].filter(([v]) => v !== undefined),
    cur: (r) => (r.config.lora ? (r.config.lora.usePreset ? r.config.lora.modemPreset : "custom") : undefined), set: (c, v) => { c.usePreset = true; c.modemPreset = Number(v); } },
  { label: "🛰️ GPS", help: "position.gpsMode", kind: "cfg", sec: "position",
    opts: [[GpsE.ENABLED, "Activado"], [GpsE.DISABLED, "Desactivado"], [GpsE.NOT_PRESENT, "No tiene GPS"]],
    cur: (r) => r.config.position?.gpsMode, set: (c, v) => (c.gpsMode = Number(v)) },
  { label: "📍 Enviar posición cada", help: "position.positionBroadcastSecs", kind: "cfg", sec: "position",
    opts: iv, cur: (r) => r.config.position?.positionBroadcastSecs, set: (c, v) => (c.positionBroadcastSecs = Number(v)) },
  { label: "🔋 Ahorro de energía", help: "power.isPowerSaving", kind: "cfg", sec: "power",
    opts: [["1", "Activado"], ["0", "Desactivado"]], cur: (r) => (r.config.power ? (r.config.power.isPowerSaving ? "1" : "0") : undefined), set: (c, v) => (c.isPowerSaving = v === "1") },
  { label: "🔕 Sonido (zumbador)", help: "device.buzzerMode", kind: "cfg", sec: "device", mute: true, warn: "Controla todos los pitidos del nodo (firmware 2.7 o superior). En firmware más antiguo no hace nada: usa el botón Silenciar sonido.",
    opts: [[BuzE.ALL_ENABLED, "Con sonido (todo)"], [BuzE.DISABLED, "Silenciado (nada)"], [BuzE.NOTIFICATIONS_ONLY, "Solo avisos de mensajes"], [BuzE.SYSTEM_ONLY, "Solo sonidos del sistema"]],
    cur: (r) => r.config.device?.buzzerMode, set: (c, v) => (c.buzzerMode = Number(v)) },
  { label: "📴 Emisión (TX)", help: "lora.txEnabled", kind: "cfg", sec: "lora", warn: "⚠️ Con la emisión apagada el nodo ya NO podrá contestarte: perderás el control remoto y solo se podrá volver a activar desde el propio nodo (su app, USB o pantalla). Úsalo solo si hay alguien allí, p. ej. para cambiar la antena. La radio se reiniciará.",
    opts: [["1", "Activada (normal)"], ["0", "Apagada (solo escucha)"]], cur: (r) => (r.config.lora ? (r.config.lora.txEnabled === false ? "0" : "1") : undefined), set: (c, v) => (c.txEnabled = v === "1") },
  { label: "📶 WiFi", help: "network.wifiEnabled", kind: "cfg", sec: "network", warn: "La radio se reiniciará. En ESP32 (Heltec, T-Deck) con la WiFi encendida el Bluetooth se apaga. Necesita tener guardados el nombre y la clave de la red (Configuración › Red).",
    opts: [["1", "Encendida"], ["0", "Apagada"]], cur: (r) => (r.config.network ? (r.config.network.wifiEnabled ? "1" : "0") : undefined), set: (c, v) => (c.wifiEnabled = v === "1") },
  { label: "🔵 Bluetooth", help: "bluetooth.enabled", kind: "cfg", sec: "bluetooth", warn: "La radio se reiniciará. Apagado, nadie podrá conectarle el móvil hasta volver a encenderlo (por Remoto o por cable).",
    opts: [["1", "Encendido"], ["0", "Apagado"]], cur: (r) => (r.config.bluetooth ? (r.config.bluetooth.enabled ? "1" : "0") : undefined), set: (c, v) => (c.enabled = v === "1") },
  { label: "📊 Enviar telemetría cada", help: "telemetry.deviceUpdateInterval", kind: "mod", sec: "telemetry",
    opts: iv, cur: (r) => r.module.telemetry?.deviceUpdateInterval, set: (c, v) => (c.deviceUpdateInterval = Number(v)) },
];

// Pone en cada desplegable el valor real del nodo (si ya se leyó) y marca si lo elegido es distinto.
function syncQset(el, r) {
  QSET.forEach((q, i) => {
    const sel = el.querySelector(`[data-qsel="${i}"]`), btn = el.querySelector(`[data-qset="${i}"]`), info = sel.parentElement.querySelector("small");
    const cur = q.cur(r), known = cur !== undefined;
    const curTxt = known ? q.opts.find(([v]) => String(v) === String(cur))?.[1] ?? (cur === "custom" ? "Personalizado (BW/SF propios)" : String(cur)) : null;
    sel.options[0].hidden = known;
    if (known && !sel.dataset.touched) sel.value = q.opts.some(([v]) => String(v) === String(cur)) ? String(cur) : "";
    if (known && sel.value === "" && !q.opts.some(([v]) => String(v) === String(cur))) sel.options[0].textContent = "Otro: " + curTxt;
    const changed = known && sel.value !== "" && sel.value !== String(cur);
    btn.disabled = sel.value === "" || (known && !changed);
    info.textContent = !known ? "sin leer" : changed ? "ahora: " + curTxt : "✓ es el actual";
    info.style.color = changed ? "var(--warn)" : "";
  });
}

function readSection(ctx, num, kind, sec) {
  const isMod = kind === "mod";
  const idx = (isMod ? MOD_FIELDS : CFG_FIELDS).findIndex((f) => f.localName === sec);
  return request(ctx, num, isMod ? "getModuleConfigRequest" : "getConfigRequest", idx,
    (m) => m.payloadVariant.case === (isMod ? "getModuleConfigResponse" : "getConfigResponse") && m.payloadVariant.value.payloadVariant.case === sec)
    .then((m) => m.payloadVariant.value.payloadVariant.value);
}

function quickSet(ctx, num, q, v) {
  if (q.mute && Number(v) === BuzE.DISABLED) return muteAll(ctx, num); // silenciar de verdad: zumbador + altavoz + pantalla
  const name = ctx.nodeName(num);
  const txt = q.opts.find(([o]) => String(o) === String(v))?.[1] ?? v;
  if (!confirm(`¿Cambiar "${q.label.replace(/^\S+\s/, "")}" de ${name} a "${txt}"?${q.warn ? "\n\n" + q.warn : ""}`)) return;
  if (q.sec === "lora" && !confirm("¿Seguro? Si te equivocas tendrás que ir al nodo en persona.")) return;
  const isMod = q.kind === "mod";
  act(ctx, num, `${q.label.replace(/^\S+\s/, "")} → ${txt}`, async () => {
    const cur = await readSection(ctx, num, q.kind, q.sec);
    const nv = clone((isMod ? MOD_FIELDS : CFG_FIELDS).find((f) => f.localName === q.sec).message, cur);
    q.set(nv, v);
    const parent = isMod ? P.ModuleConfig.ModuleConfigSchema : P.Config.ConfigSchema;
    let sendErr = null;
    try { await send(ctx, num, isMod ? "setModuleConfig" : "setConfig", create(parent, { payloadVariant: { case: q.sec, value: nv } }), { session: true }); }
    catch (e) { sendErr = e; }
    // Comprueba leyendo otra vez: a veces el cambio se aplica aunque el ACK se pierda.
    await new Promise((res) => setTimeout(res, 1500));
    let now;
    try { now = await readSection(ctx, num, q.kind, q.sec); } catch { if (sendErr) throw sendErr; throw new Error("enviado, pero no se pudo comprobar (el nodo no respondió a la lectura)"); }
    const r = rstate(ctx, num);
    if (String(q.cur(r)) !== String(v)) {
      // un nodo que se reinicia por el cambio puede tardar en reflejarlo
      if (sendErr) throw sendErr;
      throw new Error("el nodo respondió pero el valor sigue siendo el anterior");
    }
    if (sendErr) rlog(ctx, num, "el ACK se perdió, pero el valor ya está cambiado en el nodo");
  });
}

// Silenciar de verdad: en firmware 2.7+ manda el "modo zumbador" (Dispositivo → buzzer_mode = Silenciado);
// además apaga el pitido de Notificación externa (lo único que existe en firmware antiguo). Comprueba leyendo.
function muteAll(ctx, num) {
  const name = ctx.nodeName(num);
  if (!confirm(`¿Silenciar todos los pitidos de ${name}?`)) return;
  return act(ctx, num, "Silenciar sonido", async () => {
    const r = rstate(ctx, num), done = [];
    const dev = clone(P.Config.Config_DeviceConfigSchema, await readSection(ctx, num, "cfg", "device"));
    if (dev.buzzerMode !== BuzE.DISABLED) {
      dev.buzzerMode = BuzE.DISABLED;
      await send(ctx, num, "setConfig", create(P.Config.ConfigSchema, { payloadVariant: { case: "device", value: dev } }), { session: true }).catch(() => {});
    }
    const ext = clone(P.ModuleConfig.ModuleConfig_ExternalNotificationConfigSchema, await readSection(ctx, num, "mod", "externalNotification"));
    // La Cardputer y otras placas con altavoz suenan por I2S (useI2sAsBuzzer), no por zumbador.
    if (ext.alertMessageBuzzer || ext.alertBellBuzzer || ext.useI2sAsBuzzer || ext.nagTimeout) {
      ext.alertMessageBuzzer = false; ext.alertBellBuzzer = false; ext.useI2sAsBuzzer = false; ext.nagTimeout = 0;
      await send(ctx, num, "setModuleConfig", create(P.ModuleConfig.ModuleConfigSchema, { payloadVariant: { case: "externalNotification", value: ext } }), { session: true }).catch(() => {});
    }
    // Placas con pantalla táctil/teclado (Cardputer, T-Deck…) usan la interfaz "MUI", que tiene su propio
    // "sonido al recibir mensaje" (DeviceUIConfig.alertEnabled). Si el nodo no la tiene, no responde.
    let ui = null;
    try { ui = (await request1(ctx, num, "getUiConfigRequest", true, (m) => m.payloadVariant.case === "getUiConfigResponse", 20000)).payloadVariant.value; }
    catch { rlog(ctx, num, "Sin pantalla MUI (o no respondió): se omite su sonido propio"); }
    if (ui && ui.alertEnabled) {
      const nu = clone(ui.$typeName ? P.Admin.AdminMessageSchema.fields.find((f) => f.localName === "storeUiConfig").message : null, ui);
      nu.alertEnabled = false;
      await send(ctx, num, "storeUiConfig", nu, { session: true }).catch(() => {});
    }
    await new Promise((res) => setTimeout(res, 1500));
    if (ui) {
      try {
        const u2 = (await request1(ctx, num, "getUiConfigRequest", true, (m) => m.payloadVariant.case === "getUiConfigResponse", 20000)).payloadVariant.value;
        rlog(ctx, num, `Pantalla MUI: sonido al recibir mensaje = ${u2.alertEnabled ? "SÍ" : "no"}`);
        if (!u2.alertEnabled) done.push("sonido de la pantalla apagado");
      } catch { rlog(ctx, num, "No se pudo comprobar el sonido de la pantalla"); }
    }
    const d2 = await readSection(ctx, num, "cfg", "device");
    const e2 = await readSection(ctx, num, "mod", "externalNotification");
    if (d2.buzzerMode === BuzE.DISABLED) done.push("modo zumbador = silenciado");
    if (!e2.alertMessageBuzzer && !e2.alertBellBuzzer && !e2.useI2sAsBuzzer) done.push("pitido de mensajes y altavoz apagados");
    rlog(ctx, num, `Leído: modo zumbador=${BuzE[d2.buzzerMode] ?? d2.buzzerMode}, notif.externa activa=${e2.enabled}, pitido msg=${e2.alertMessageBuzzer}, pitido campana=${e2.alertBellBuzzer}, altavoz I2S=${e2.useI2sAsBuzzer}, LED msg=${e2.alertMessage}, repetir=${e2.nagTimeout}s`);
    rlog(ctx, num, "Comprobado en el nodo: " + (done.join(", ") || "nada cambió"));
    if (d2.buzzerMode !== BuzE.DISABLED) throw new Error(r.metadata?.firmwareVersion && !/^2\.[0-6]\./.test(r.metadata.firmwareVersion) ? "el nodo no guardó el modo silencio" : "este firmware no tiene modo silencio general; solo se apagó el pitido de mensajes");
  });
}

async function quick(ctx, num, what) {
  const r = rstate(ctx, num);
  if (what === "status") {
    await act(ctx, num, "Leer estado", async () => {
      await request(ctx, num, "getDeviceMetadataRequest", true, (m) => m.payloadVariant.case === "getDeviceMetadataResponse");
      const fails = [];
      for (const [kind, sec] of [["cfg", "device"], ["cfg", "lora"], ["cfg", "position"], ["cfg", "power"], ["mod", "externalNotification"], ["mod", "telemetry"]]) {
        try { await readSection(ctx, num, kind, sec); refresh(ctx, num); } catch { fails.push((kind === "mod" ? MOD_LABELS : CFG_LABELS)[sec]); }
      }
      if (fails.length) throw new Error("no respondió a: " + fails.join(", ") + ". Pulsa Estado para reintentar");
    });
    return refresh(ctx, num);
  }
  if (what === "button") return openRemoteButton(ctx, num);
  if (what === "bat") return act(ctx, num, "Pedir batería", () => askBattery(ctx, num));
  if (what === "mute") return muteAll(ctx, num);
  if (what === "pos") return act(ctx, num, "Pedir posición", () => ctx.state.device.requestPosition(num));
  if (what === "name") {
    let owner = r.owner;
    if (!owner) {
      await act(ctx, num, "Leer nombre", () => request(ctx, num, "getOwnerRequest", true, (m) => m.payloadVariant.case === "getOwnerResponse"));
      owner = r.owner;
      if (!owner) return;
    }
    const ln = prompt("Nombre largo del nodo:", owner.longName);
    if (ln === null) return;
    const sn = prompt("Nombre corto (máx. 4 caracteres):", owner.shortName);
    if (sn === null) return;
    const nv = clone(P.Mesh.UserSchema, owner);
    nv.longName = ln.trim() || owner.longName;
    nv.shortName = (sn.trim() || owner.shortName).slice(0, 4);
    act(ctx, num, `Cambiar nombre → ${nv.longName}`, async () => { await send(ctx, num, "setOwner", nv, { session: true }); r.owner = nv; });
  }
}

function command(ctx, num, cmd) {
  const name = ctx.nodeName(num);
  const C = {
    info: ["Leer info", () => request(ctx, num, "getDeviceMetadataRequest", true, (m) => m.payloadVariant.case === "getDeviceMetadataResponse")],
    reboot: ["Reiniciar", () => send(ctx, num, "rebootSeconds", 5, { session: true }), `¿Reiniciar ${name}?`],
    shutdown: ["Apagar", () => send(ctx, num, "shutdownSeconds", 5, { session: true }), `¿Apagar ${name}? Alguien tendrá que encenderlo a mano.`],
    rmfixed: ["Quitar posición fija", () => send(ctx, num, "removeFixedPosition", true, { session: true }), `¿Quitar la posición fija de ${name}?`],
    forgetme: ["Olvidar a " + ctx.nodeName(ctx.state.myNum), () => (ctx.cardMark?.(num, { bad: Date.now() }), send(ctx, num, "removeByNodenum", ctx.state.myNum, { session: true })), `¿Que ${name} olvide a ${ctx.nodeName(ctx.state.myNum)}?\n\nLa borrará de su lista de nodos (con su clave guardada). Después, haced un Ping para que se vuelvan a presentar con la clave nueva.`],
    nodedb: ["Borrar lista de nodos", () => send(ctx, num, "nodedbReset", 1, { session: true }), `¿Borrar la lista de nodos de ${name}?`],
    factory: ["Restablecer configuración", () => send(ctx, num, "factoryResetConfig", 1, { session: true }), `¿Restablecer TODA la configuración de ${name}? Perderá canales y claves, y podrías perder el acceso remoto.`, true],
  }[cmd];
  if (cmd === "fav") {
    const q = prompt(`¿Qué nodo debe ser favorito de ${name}? Escribe su nombre corto o su ID (!xxxxxxxx):`);
    if (!q) return;
    const t = q.trim().toLowerCase().replace(/^!/, "");
    const hit = [...ctx.state.nodes.values()].find((n) => (n.shortName || "").toLowerCase() === t || ctx.hexId(n.num).toLowerCase().replace(/^!/, "") === t || (n.longName || "").toLowerCase() === t);
    if (!hit) return ctx.toast("No encuentro ese nodo en mi lista");
    return act(ctx, num, `${ctx.nodeName(hit.num)} favorito de ${name}`, () => send(ctx, num, "setFavoriteNode", hit.num, { session: true }));
  }
  if (cmd === "forget") {
    const q = prompt(`¿Qué nodo debe olvidar ${name}? Escribe su nombre corto o su ID (!xxxxxxxx):`);
    if (!q) return;
    const t = q.trim().toLowerCase().replace(/^!/, "");
    const hit = [...ctx.state.nodes.values()].find((n) => (n.shortName || "").toLowerCase() === t || ctx.hexId(n.num).toLowerCase().replace(/^!/, "") === t || (n.longName || "").toLowerCase() === t);
    if (!hit) return ctx.toast("No encuentro ese nodo en mi lista");
    if (!confirm(`¿Que ${name} olvide a ${ctx.nodeName(hit.num)} (${ctx.hexId(hit.num)})?`)) return;
    return act(ctx, num, "Olvidar a " + ctx.nodeName(hit.num), () => send(ctx, num, "removeByNodenum", hit.num, { session: true }));
  }
  if (C[2] && !confirm(C[2])) return;
  if (C[3] && !confirm("¿Seguro? No se puede deshacer.")) return;
  act(ctx, num, C[0], C[1]);
}

function readSel(ctx, num) {
  const sel = ctx.remoteSel;
  const [kind, key] = sel.split(":");
  const form = ctx.q(".rmodal .rform");
  form.dataset.dirty = "";
  if (kind === "owner") return act(ctx, num, "Leer usuario", () => request(ctx, num, "getOwnerRequest", true, (m) => m.payloadVariant.case === "getOwnerResponse"));
  if (kind === "ch") return act(ctx, num, "Leer canal " + key, () => request(ctx, num, "getChannelRequest", Number(key) + 1, (m) => m.payloadVariant.case === "getChannelResponse" && m.payloadVariant.value.index === Number(key)));
  if (kind === "cfg") {
    const idx = CFG_FIELDS.findIndex((f) => f.localName === key);
    return act(ctx, num, "Leer " + CFG_LABELS[key], () => request(ctx, num, "getConfigRequest", idx, (m) => m.payloadVariant.case === "getConfigResponse" && m.payloadVariant.value.payloadVariant.case === key));
  }
  const idx = MOD_FIELDS.findIndex((f) => f.localName === key);
  return act(ctx, num, "Leer " + MOD_LABELS[key], () => request(ctx, num, "getModuleConfigRequest", idx, (m) => m.payloadVariant.case === "getModuleConfigResponse" && m.payloadVariant.value.payloadVariant.case === key));
}

function renderEditor(ctx, el, r) {
  const num = ctx.remoteNum;
  const box = el.querySelector(".rform");
  box.innerHTML = "";
  const [kind, key] = ctx.remoteSel.split(":");
  let schema, value, save;
  if (kind === "owner") {
    if (!r.owner) return (box.innerHTML = `<p class="mut">Pulsa "Leer del nodo" para traer su nombre.</p>`);
    schema = P.Mesh.UserSchema; value = r.owner;
    save = (nv) => send(ctx, num, "setOwner", nv, { session: true });
  } else if (kind === "ch") {
    const ch = r.channels.get(Number(key));
    if (!ch) return (box.innerHTML = `<p class="mut">Pulsa "Leer del nodo" para traer este canal.</p>`);
    schema = P.Channel.ChannelSchema; value = ch;
    save = (nv) => { nv.index = Number(key); return send(ctx, num, "setChannel", nv, { session: true }); };
  } else {
    const isMod = kind === "mod";
    const field = (isMod ? MOD_FIELDS : CFG_FIELDS).find((f) => f.localName === key);
    value = (isMod ? r.module : r.config)[key];
    if (!value) return (box.innerHTML = `<p class="mut">Pulsa "Leer del nodo" para traer esta sección.</p>`);
    schema = field.message;
    const parent = isMod ? P.ModuleConfig.ModuleConfigSchema : P.Config.ConfigSchema;
    save = (nv) => send(ctx, num, isMod ? "setModuleConfig" : "setConfig", create(parent, { payloadVariant: { case: key, value: nv } }), { session: true });
  }
  const form = document.createElement("form");
  form.className = "pform";
  renderForm(form, schema, value, { path: kind === "owner" ? "user" : kind === "ch" ? "ch" : key, readOnly: ["id", "hwModel", "index", "publicKey", "isUnmessagable"] });
  form.oninput = () => (box.dataset.dirty = "1");
  box.append(form);
  const b = document.createElement("button");
  b.className = "primary small";
  b.textContent = "Guardar en el nodo remoto";
  b.onclick = () => {
    if (!confirm(`¿Enviar estos cambios a ${ctx.nodeName(num)}? Puede reiniciarse.`)) return;
    const nv = readForm(form, schema, value);
    box.dataset.dirty = "";
    act(ctx, num, "Guardar " + ctx.remoteSel, () => save(nv));
  };
  box.append(b);
}

async function gpio(ctx, num, what) {
  const pin = Number(ctx.q(".rmodal .rpin").value);
  if (!(pin >= 0 && pin < 64)) return ctx.toast("Pin no válido");
  const T = P.RemoteHardware.HardwareMessage_Type;
  const mask = 1n << BigInt(pin);
  const msg = what === "read"
    ? create(P.RemoteHardware.HardwareMessageSchema, { type: T.READ_GPIOS, gpioMask: mask })
    : create(P.RemoteHardware.HardwareMessageSchema, { type: T.WRITE_GPIOS, gpioMask: mask, gpioValue: what === "1" ? mask : 0n });
  if (what !== "read" && !confirm(`¿Poner el pin ${pin} de ${ctx.nodeName(num)} a ${what}?`)) return;
  act(ctx, num, what === "read" ? `Leer pin ${pin}` : `Pin ${pin} → ${what}`, () => ctx.state.device.sendPacket(toBinary(P.RemoteHardware.HardwareMessageSchema, msg), RHW, num, adminChannel(ctx), true, what === "read"));
}

// ---------- Ayuda en Configuración → Seguridad ----------
export function securityHelper(ctx, form) {
  const myKey = myPubKey(ctx);
  const box = document.createElement("div");
  box.className = "card";
  box.innerHTML = `<b>Administración remota</b>
    <p class="mut">Para controlar <b>esta</b> radio desde otra, pega aquí la clave pública de la otra radio (la ves en su ventana "Administrar" o en Seguridad) y guarda. Máximo 3 claves.</p>
    <div class="btns"><input class="mono addkey" placeholder="Clave pública en base64 (44 caracteres)" style="flex:1;min-width:220px"><button type="button" class="small addkeybtn">Añadir como admin</button></div>
    <p class="mut">Clave pública de esta radio: <code class="mono">${myKey?.length ? b64(myKey) : "—"}</code> <button type="button" class="small copykey">Copiar</button></p>`;
  box.querySelector(".copykey").onclick = () => myKey?.length && copyAndStore(ctx, b64(myKey), ctx.nodeName(ctx.state.myNum), ctx.state.myNum);
  box.querySelector(".addkeybtn").onclick = () => {
    const k = box.querySelector(".addkey").value.trim();
    let bytes;
    try { bytes = Uint8Array.from(atob(k), (c) => c.charCodeAt(0)); } catch { return ctx.toast("La clave no es base64 válido"); }
    if (bytes.length !== 32) return ctx.toast("La clave debe tener 32 bytes (44 caracteres en base64)");
    const inp = form.querySelector('[data-field="adminKey"]');
    const list = inp.value.split(",").map((x) => x.trim()).filter(Boolean);
    if (list.includes(k)) return ctx.toast("Esa clave ya está");
    if (list.length >= 3) return ctx.toast("Ya hay 3 claves admin; borra una primero");
    list.push(k);
    inp.value = list.join(", ");
    box.querySelector(".addkey").value = "";
    ctx.toast('Clave añadida. Pulsa "Guardar en la radio" para aplicarla.');
  };
  return box;
}

// =====================================================================
// Pestaña "Remoto": 1) activar una radio conectada para control remoto,
// 2) mandar comandos a radios ya activadas cuando no están conectadas.
// =====================================================================
const LS_MINE = "mesh.myRadios";   // claves públicas de mis radios: { num: { name, key } }
const LS_REMOTES = "mesh.remotes"; // radios activadas para control remoto: { num: { name, t, by: [num] } }
const lsGet = (k) => { try { return JSON.parse(localStorage.getItem(k)) || {}; } catch { return {}; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

// Recuerda la clave pública de cada radio que se conecta, para ofrecerla al activar otras.
// Copia una clave al portapapeles y la guarda en "Claves guardadas" (para reutilizarla al autorizar).
function copyAndStore(ctx, key, name, id) {
  const mine = lsGet(LS_MINE);
  const existing = Object.entries(mine).find(([, v]) => v.key === key);
  mine[existing?.[0] ?? id] = { name: existing?.[1].name || name, key, saved: Date.now() };
  lsSet(LS_MINE, mine);
  const done = () => ctx.toast(`Clave copiada y guardada como "${existing?.[1].name || name}"`);
  navigator.clipboard?.writeText(key).then(done, done);
}

export function rememberMyRadio(ctx) {
  const s = ctx.state, key = myPubKey(ctx);
  if (!s.myNum || !key?.length) return;
  const mine = lsGet(LS_MINE);
  const prev = mine[s.myNum]?.name;
  mine[s.myNum] = { ...mine[s.myNum], name: prev && !prev.startsWith("!") ? prev : ctx.nodeName(s.myNum), key: b64(key) };
  lsSet(LS_MINE, mine);
}

// Permisos "radio que manda ➜ radio que obedece": [{ boss: clave, bossName, target: num, targetName, t }]
const LS_PAIRS = "mesh.pairs";
const pairsGet = () => { try { const v = JSON.parse(localStorage.getItem(LS_PAIRS)); return Array.isArray(v) ? v : []; } catch { return []; } };
// Al leer la Seguridad de un nodo remoto se apuntan sus permisos (claves admin) en «Permisos activos»,
// aunque se hubieran dado por otro camino (otra radio, otra app).
export function learnPairs(ctx, target, sec) {
  const keys = (sec?.adminKey || []).filter((k) => k?.length === 32).map((k) => b64(k));
  const n = ctx.state.nodes.get(target), tname = n?.shortName || n?.longName || ctx.hexId(target);
  const mine = lsGet(LS_MINE), nameOf = (k) => Object.values(mine).find((v) => v.key === k)?.name;
  const pairs = pairsGet().filter((p) => p.target !== target || keys.includes(p.boss));
  for (const k of keys) if (!pairs.some((p) => p.target === target && p.boss === k)) pairs.push({ boss: k, bossName: nameOf(k) || "Clave " + k.slice(0, 6) + "…", target, targetName: tname, t: Date.now() });
  pairsSet(pairs);
}
const pairsSet = (v) => { try { localStorage.setItem(LS_PAIRS, JSON.stringify(v)); } catch {} };

// Un permiso dado desde otro móvil, PC o radio no está apuntado aquí. Se le pregunta al nodo: si deja leer su Seguridad,
// esta radio manda en él y learnPairs lo apunta.
async function checkPerm(ctx, nums) {
  const s = ctx.state, idx = CFG_FIELDS.findIndex((f) => f.localName === "security"), res = [];
  const c = (s.permCheck = { num: nums.length > 1 ? 0 : nums[0], busy: true, txt: "" });
  const show = () => { if (s.tab === "remote" && ctx.state === s) renderRemoteTab(ctx); };
  for (const [i, num] of nums.entries()) {
    if (ctx.state !== s || s.status !== 7) { res.push("❌ La radio se ha desconectado"); break; }
    const name = ctx.nodeName(num);
    c.txt = [...res, `⏳ Preguntando a ${name}${nums.length > 1 ? ` (${i + 1} de ${nums.length})` : ""}… puede tardar hasta 1 minuto`].join("\n");
    show();
    try {
      await request(ctx, num, "getConfigRequest", idx, (m) => m.payloadVariant.case === "getConfigResponse" && m.payloadVariant.value.payloadVariant.case === "security");
      const k = myPubKey(ctx), has = k?.length && pairsGet().some((p) => p.target === num && p.boss === b64(k));
      res.push(has ? `✅ ${name}: obedece a esta radio, ya está en la lista` : `⚠️ ${name}: contesta, pero la clave de esta radio no está en su lista`);
    } catch (e) { res.push(`❌ ${name}: ${errText(e)}`); }
  }
  c.busy = false; c.txt = res.join("\n");
  show();
}

export function renderRemoteTab(ctx) {
  const el = ctx.q("#remoteTab");
  const s = ctx.state;
  if (!s.device || s.status !== 7) { el.innerHTML = `<p class="empty">Conecta una radio para usar el control remoto.</p>`; return; }
  rememberMyRadio(ctx);
  const mine = lsGet(LS_MINE);
  // Nombres guardados cuando la radio aún no se conocía («2b37», «!19bd2b37»…): se cambian por su nombre corto en cuanto se sabe.
  const hexy = (t) => !t || /^!?[0-9a-f]{4,8}$/i.test(t) || /^Clave /.test(t);
  let renamed = false;
  for (const [n, v] of Object.entries(mine)) {
    if (!hexy(v.name)) continue;
    const node = s.nodes.get(Number(n)) || [...s.nodes.values()].find((x) => x.pk?.length && b64(x.pk) === v.key);
    const nm = node?.shortName || node?.longName;
    if (nm && nm !== v.name) { v.name = nm; renamed = true; }
  }
  if (renamed) lsSet(LS_MINE, mine);
  const sec = s.config.security;
  const adminKeys = (sec?.adminKey || []).map((k) => b64(k));
  const mk = myPubKey(ctx), myKey = mk?.length ? b64(mk) : null;
  const myName = ctx.nodeName(s.myNum);
  const nameForKey = (k) => Object.entries(mine).find(([, v]) => v.key === k)?.[1].name;
  const others = Object.entries(mine).filter(([n, v]) => Number(n) !== s.myNum && v.key !== myKey);

  // La radio conectada manda: sus admin keys son la verdad para los permisos en los que ella obedece.
  // Solo si ya llegó su Seguridad: si no, se borraban los permisos apuntados de la radio conectada.
  let pairs = pairsGet().filter((p) => !sec || p.target !== s.myNum);
  adminKeys.forEach((k) => pairs.push({ boss: k, bossName: nameForKey(k) || "Clave " + k.slice(0, 6) + "…", target: s.myNum, targetName: myName, t: Date.now() }));
  // Migra la lista antigua ("radios activadas") a permisos.
  const legacy = lsGet(LS_REMOTES);
  for (const [n, v] of Object.entries(legacy)) if (!pairs.some((p) => p.target === Number(n))) pairs.push({ boss: null, bossName: "una de tus radios", target: Number(n), targetName: v.name, t: v.t });
  if (Object.keys(legacy).length) lsSet(LS_REMOTES, {});
  pairs.forEach((p) => { const nm = nameForKey(p.boss); if (nm) p.bossName = nm; const n = s.nodes.get(p.target); if (n?.shortName || n?.longName) p.targetName = n.shortName || n.longName; });
  pairsSet(pairs);

  // Nodos a los que esta radio quizá pueda mandar sin que la app lo sepa: primero los míos, después los favoritos.
  const known = new Set(pairs.filter((p) => !p.boss || p.boss === myKey).map((p) => p.target));
  const cand = [...new Set([...pairs.map((p) => p.target), ...Object.keys(mine).filter((n) => /^\d+$/.test(n)).map(Number), ...[...s.nodes.values()].filter((n) => n.fav).map((n) => n.num)])].filter((n) => n !== s.myNum && !known.has(n) && s.nodes.has(n));
  const pc = s.permCheck;

  const short = (n) => ctx.esc(n.replace(/^Meshtastic\s+/i, ""));
  const bossOpts = others.map(([n, v]) => `<option value="${ctx.esc(v.key)}">${ctx.esc(v.name)}${adminKeys.includes(v.key) ? " ✓" : ""}</option>`).join("");

  el.innerHTML = `
  <div class="card ra">
    <div class="ra-row">
      <div class="ra-col"><div class="ra-lbl lb">📡 Radio que manda</div>
        <label class="ra-box boss"><span class="ra-ico">📡</span><div style="flex:1;min-width:0">
          <select class="rboss">${bossOpts}<option value="__paste">✍️ Pegar una clave…</option></select>
          <div class="rl">elige una de tus radios guardadas</div></div></label>
        <div class="ra-paste" hidden><input class="mono addkey" placeholder="Clave pública (base64, 44 caracteres)"></div>
      </div>
      <div class="ra-arrow">➜</div>
      <div class="ra-col"><div class="ra-lbl lo">🎯 Radio que obedece</div>
        <div class="ra-box obey"><span class="ra-ico">🎯</span><div><div class="rn">${ctx.esc(myName)}</div><div class="rl">la que tienes conectada ahora</div></div></div>
      </div>
    </div>
    ${others.length ? "" : `<p class="note">No hay radios guardadas. Conecta la radio que va a mandar (en otro panel o antes, se guarda sola) o pega su clave.</p>`}
    <p class="ra-go"><button class="primary rgive"></button></p>
    <p class="note" style="text-align:center;margin:0">La que obedece tiene que estar conectada para darle permiso (solo una vez). Firmware 2.5 o superior.</p>
  </div>

  <div class="card">
    <div class="ra-lbl" style="color:var(--mut)">Permisos activos</div>
    ${pairs.length ? pairs.map((p, i) => {
      const iAmBoss = p.boss ? p.boss === myKey : true;
      const iAmTarget = p.target === s.myNum;
      const node = s.nodes.get(p.target);
      const seen = iAmTarget ? "conectada" : node?.lastHeard ? "vista " + ago(node.lastHeard) : "no vista en la malla";
      return `<div class="pair"><span class="pill pb">📡 ${ctx.esc(p.bossName)}</span>➜<span class="pill po">🎯 ${ctx.esc(p.targetName)}</span><small class="mut">${seen}</small><span style="flex:1"></span>
        ${iAmTarget ? `<small class="mut">conecta ${short(p.bossName)} para mandar</small>`
          : iAmBoss ? `<button class="small primary" data-admin="${p.target}">🛠️ Mandar órdenes</button>`
          : myKey && p.bossName === myName ? `<small style="color:var(--warn)">⚠️ guarda una clave antigua de ${short(myName)}: conecta ${short(p.targetName)}, quita ese permiso y dáselo otra vez</small>`
          : `<small class="mut">conecta ${short(p.bossName)} para mandar</small>`}
        ${iAmTarget ? `<button class="small danger" data-unpair="${i}">Quitar permiso</button>`
          : `<button class="small" data-forget="${i}" title="Solo lo quita de esta lista. Para quitar el permiso de verdad, conecta ${ctx.esc(p.targetName)}.">✕</button>`}</div>`;
    }).join("") : `<p class="mut">Todavía no hay permisos. Conecta la radio que debe obedecer y dale permiso arriba.</p>`}
    ${cand.length ? `<div class="btns permchk"><span>¿Falta alguna que obedece a ${short(myName)}?</span><select class="rcand">${cand.length > 1 ? `<option value="0">Todas (${cand.length})</option>` : ""}${cand.map((n) => `<option value="${n}" ${pc?.num === n ? "selected" : ""}>${ctx.esc(ctx.nodeName(n))}</option>`).join("")}</select><button class="small rcheck" ${pc?.busy ? "disabled" : ""}>🔎 Comprobar</button></div>` : ""}
    ${pc ? `<p class="note" style="white-space:pre-line">${ctx.esc(pc.txt)}</p>` : ""}
  </div>

  <details class="card ra-more">
    <summary>🗝️ Gestionar claves guardadas y otras opciones</summary>
    <div class="rk-list">${others.length ? others.map(([n, v]) => `<div class="rk"><span>🗝️ <b>${ctx.esc(v.name)}</b> ${/^\d+$/.test(n) ? `<small>${ctx.hexId(Number(n))}</small>` : ""}</span><code class="mono">${v.key.slice(0, 12)}…</code><span style="flex:1"></span>
      <button class="small" data-copysaved="${n}" title="Copiar">📋</button><button class="small" data-rensaved="${n}" title="Renombrar">✏️</button><button class="small danger" data-delsaved="${n}" title="Borrar esta clave guardada">🗑️</button></div>`).join("")
      : `<p class="mut">Aún no hay claves guardadas.</p>`}</div>
    <div class="btns"><input class="mono savekey" placeholder="Pega una clave pública para guardarla" style="flex:1;min-width:220px"><button class="small savepasted">Guardar clave</button></div>
    <p class="mut">Clave pública de <b>${ctx.esc(myName)}</b>: <code class="mono">${myKey || "—"}</code> ${myKey ? `<button class="small copykey">Copiar</button>` : ""}</p>
    <div class="btns"><input class="rother" list="rotherList" placeholder="Escribe o elige el nodo (nombre corto, largo o !id)" style="flex:1;min-width:14em"><datalist id="rotherList">${[...s.nodes.values()].filter((n) => n.num !== s.myNum).sort((a, b) => (a.shortName || a.longName || "~").localeCompare(b.shortName || b.longName || "~", "es", { sensitivity: "base" })).map((n) => `<option value="${ctx.esc(n.shortName || ctx.hexId(n.num))}">${ctx.esc((n.longName || "") + " · " + ctx.hexId(n.num))}</option>`).join("")}</datalist><button class="small radmother">🛠️ Mandar órdenes</button></div>
  </details>`;

  const sel = el.querySelector(".rboss"), give = el.querySelector(".rgive"), paste = el.querySelector(".ra-paste");
  const label = () => {
    const pasting = sel.value === "__paste";
    paste.hidden = !pasting;
    const bn = pasting ? "esa radio" : short(nameForKey(sel.value) || "?");
    const done = !pasting && adminKeys.includes(sel.value);
    give.disabled = done;
    give.textContent = done ? `✓ ${bn} ya puede mandar a ${short(myName)}` : `🔗 Dar permiso: ${bn} podrá mandar a ${short(myName)}`;
  };
  sel.onchange = label;
  label();

  const saveKeys = async (list, msg) => {
    ctx.toast("Guardando en la radio…");
    const nv = sec ? clone(P.Config.Config_SecurityConfigSchema, sec) : create(P.Config.Config_SecurityConfigSchema);
    nv.adminKey = list.map((k) => Uint8Array.from(atob(k), (c) => c.charCodeAt(0)));
    try {
      await s.device.setConfig(create(P.Config.ConfigSchema, { payloadVariant: { case: "security", value: nv } }));
      await s.device.commitEditSettings();
      s.config.security = nv;
      ctx.toast(msg);
      ctx.addLog(msg);
    } catch (e) { ctx.toast("La radio no confirmó el cambio: " + errText(e)); }
    renderRemoteTab(ctx);
  };
  const validKey = (k) => { try { return atob(k).length === 32; } catch { return false; } };

  give.onclick = () => {
    let k = sel.value;
    if (k === "__paste") {
      k = el.querySelector(".addkey").value.trim();
      if (!validKey(k)) return ctx.toast("La clave debe tener 32 bytes (44 caracteres en base64)");
      if (!nameForKey(k)) {
        const name = prompt("¿De qué radio es esta clave? (nombre para guardarla)", "Radio " + k.slice(0, 4));
        if (name === null) return;
        mine["k-" + k.slice(0, 8)] = { name: name.trim() || "Radio " + k.slice(0, 4), key: k, saved: Date.now() };
        lsSet(LS_MINE, mine);
      }
    }
    if (k === myKey) return ctx.toast("Esa es la clave de esta misma radio");
    if (adminKeys.includes(k)) return ctx.toast("Esa radio ya tiene permiso");
    if (adminKeys.length >= 3) return ctx.toast("Máximo 3 radios con permiso; quita una primero");
    const bn = Object.values(lsGet(LS_MINE)).find((v) => v.key === k)?.name || "esa radio";
    saveKeys([...adminKeys, k], `✓ ${bn} ya puede mandar a ${myName}`);
  };
  el.querySelectorAll("[data-unpair]").forEach((b) => (b.onclick = () => {
    const p = pairs[Number(b.dataset.unpair)];
    if (!confirm(`¿Quitar el permiso? ${p.bossName} ya no podrá mandar órdenes a ${myName}.`)) return;
    saveKeys(adminKeys.filter((x) => x !== p.boss), `Permiso quitado: ${p.bossName} ya no manda a ${myName}`);
  }));
  el.querySelectorAll("[data-forget]").forEach((b) => (b.onclick = () => { pairs.splice(Number(b.dataset.forget), 1); pairsSet(pairs); renderRemoteTab(ctx); }));
  el.querySelectorAll("[data-admin]").forEach((b) => (b.onclick = () => openRemote(ctx, Number(b.dataset.admin))));

  el.querySelector(".rcheck")?.addEventListener("click", () => { const v = Number(el.querySelector(".rcand").value); checkPerm(ctx, v ? [v] : cand); });

  el.querySelector(".savepasted").onclick = () => {
    const k = el.querySelector(".savekey").value.trim();
    if (!validKey(k)) return ctx.toast("La clave debe tener 32 bytes (44 caracteres en base64)");
    if (nameForKey(k)) return ctx.toast("Esa clave ya está guardada como " + nameForKey(k));
    const name = prompt("¿De qué radio es esta clave?", "Radio " + k.slice(0, 4));
    if (name === null) return;
    mine["k-" + k.slice(0, 8)] = { name: name.trim() || "Radio " + k.slice(0, 4), key: k, saved: Date.now() };
    lsSet(LS_MINE, mine);
    renderRemoteTab(ctx);
  };
  el.querySelector(".copykey")?.addEventListener("click", () => { copyAndStore(ctx, myKey, myName, s.myNum); renderRemoteTab(ctx); });
  el.querySelectorAll("[data-copysaved]").forEach((b) => (b.onclick = () => { const v = mine[b.dataset.copysaved]; navigator.clipboard?.writeText(v.key).then(() => ctx.toast("Clave de " + v.name + " copiada")); }));
  el.querySelectorAll("[data-delsaved]").forEach((b) => (b.onclick = () => { const v = mine[b.dataset.delsaved]; if (!confirm(`¿Borrar la clave guardada de ${v.name}? (No cambia los permisos ya dados en las radios.)`)) return; delete mine[b.dataset.delsaved]; lsSet(LS_MINE, mine); renderRemoteTab(ctx); }));
  el.querySelectorAll("[data-rensaved]").forEach((b) => (b.onclick = () => { const v = mine[b.dataset.rensaved]; const n = prompt("Nombre para esta clave:", v.name); if (!n) return; v.name = n.trim(); lsSet(LS_MINE, mine); renderRemoteTab(ctx); }));
  el.querySelector(".radmother").onclick = () => {
    const v = el.querySelector(".rother").value.trim().toLowerCase();
    if (!v) return ctx.toast("Escribe o elige un nodo");
    const all = [...s.nodes.values()].filter((n) => n.num !== s.myNum);
    const hit = all.find((n) => ctx.hexId(n.num).toLowerCase() === v || ctx.hexId(n.num).toLowerCase() === "!" + v)
      || all.find((n) => (n.shortName || "").toLowerCase() === v) || all.find((n) => (n.longName || "").toLowerCase() === v)
      || (() => { const m = all.filter((n) => ((n.shortName || "") + " " + (n.longName || "")).toLowerCase().includes(v)); return m.length === 1 ? m[0] : null; })();
    if (!hit) return ctx.toast("No encuentro ese nodo (o hay varios con ese nombre): escribe el nombre corto completo o su !id");
    openRemote(ctx, hit.num);
  };
}

function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "ahora";
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return `hace ${Math.floor(s / 86400)} d`;
}

// Clave pública de MI radio: de la config de Seguridad; si no llegó, de mi ficha de usuario.
// Si falta, se vuelve a pedir la config de Seguridad a la radio (a veces se pierde al cargar por Bluetooth).
export function myPubKey(ctx) {
  const s = ctx.state;
  const k = s.config?.security?.publicKey?.length ? s.config.security.publicKey : s.myUser?.publicKey?.length ? s.myUser.publicKey : s.nodes.get(s.myNum)?.pk;
  if (!k?.length && s.device && s.status === 7 && !s.secAsked) {
    s.secAsked = true;
    const before = s.config?.security;
    s.device.getConfig(7).catch(() => {});
    setTimeout(() => { if (ctx.state === s && s.config?.security !== before) { renderRemoteTab(ctx); ctx.renderAll?.(); } }, 4000);
  }
  return k?.length ? k : null;
}
