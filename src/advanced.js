import { HW_MODELS } from "./hwmodels.js";
// Funciones del modo Advanced: mapa, telemetría, configuración completa, canales, módulos,
// paquetes y mantenimiento.
import L from "leaflet";
import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import { create, clone, toBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { renderForm, readForm, humanize, b64, unb64 } from "./protoform.js";
import { attachHelp } from "./help.js";
import { renderButtonWizard } from "./buttonwiz.js";
import { snrHtml, rssiHtml } from "./sigq.js";
import { securityHelper, rememberMyRadio } from "./remote.js";

const P = Protobuf;
const CONFIG_SECTIONS = { device: "Dispositivo", position: "Posición", power: "Energía", network: "Red (WiFi/Ethernet)", display: "Pantalla", lora: "LoRa", bluetooth: "Bluetooth", security: "Seguridad" };
const MODULE_SECTIONS = { mqtt: "MQTT", serial: "Serie", externalNotification: "Notificación externa", storeForward: "Store & Forward", rangeTest: "Prueba de alcance", telemetry: "Telemetría", cannedMessage: "Mensajes predefinidos", audio: "Audio", remoteHardware: "Hardware remoto", neighborInfo: "Info de vecinos", ambientLighting: "Iluminación", detectionSensor: "Sensor de detección", paxcounter: "Paxcounter" };
const REBOOTS = new Set(["device", "position", "power", "network", "display", "lora", "bluetooth"]);

// `ctx` es el panel de una radio: { state, q, toast, addLog, nodeName, hexId, esc, map, layer, cfgSection }

// ---------------- Eventos extra que guarda el modo Advanced ----------------
export function subscribeAdvanced(ctx, d) {
  const s = ctx.state;
  d.events.onConfigPacket.subscribe((c) => {
    if (s.suppressAdmin || !c.payloadVariant.case) return;
    s.config[c.payloadVariant.case] = c.payloadVariant.value;
    if (c.payloadVariant.case === "security") rememberMyRadio(ctx);
  });
  d.events.onModuleConfigPacket.subscribe((c) => { if (!s.suppressAdmin && c.payloadVariant.case) { s.moduleConfig[c.payloadVariant.case] = c.payloadVariant.value; s.modT = (s.modT || 0) + 1; } });
  d.events.onChannelPacket.subscribe((c) => { if (!s.suppressAdmin) s.channelsRaw.set(c.index, c); });
  d.events.onNodeInfoPacket.subscribe((n) => {
    if (n.num === s.myNum && n.user) s.myUser = n.user;
    if (n.deviceMetrics) pushTelemetry(ctx, n.num, { battery: n.deviceMetrics.batteryLevel, voltage: n.deviceMetrics.voltage, chUtil: n.deviceMetrics.channelUtilization, airUtil: n.deviceMetrics.airUtilTx, uptime: n.deviceMetrics.uptimeSeconds }, n.lastHeard ? n.lastHeard * 1000 : Date.now());
  });
  d.events.onUserPacket.subscribe((p) => { if (p.from === s.myNum) s.myUser = p.data; });
  d.events.onTelemetryPacket.subscribe((p) => {
    const v = p.data.variant;
    const t = p.data.time ? p.data.time * 1000 : Date.now();
    if (v.case === "deviceMetrics") pushTelemetry(ctx, p.from, { battery: v.value.batteryLevel, voltage: v.value.voltage, chUtil: v.value.channelUtilization, airUtil: v.value.airUtilTx, uptime: v.value.uptimeSeconds }, t);
    else if (v.case === "environmentMetrics") pushTelemetry(ctx, p.from, { temp: v.value.temperature, hum: v.value.relativeHumidity, press: v.value.barometricPressure, gas: v.value.gasResistance, lux: v.value.lux }, t);
    else if (v.case === "powerMetrics") pushTelemetry(ctx, p.from, { ch1V: v.value.ch1Voltage, ch1I: v.value.ch1Current }, t);
    else if (v.case === "localStats") s.localStats = v.value;
  });
  d.events.onMeshPacket.subscribe((p) => {
    const dec = p.payloadVariant.case === "decoded" ? p.payloadVariant.value : null;
    s.packets.push({
      t: Date.now(), from: p.from, to: p.to, ch: p.channel, id: p.id,
      port: dec ? P.Portnums.PortNum[dec.portnum] || dec.portnum : "CIFRADO",
      snr: p.rxSnr, rssi: p.rxRssi, hops: p.hopStart ? p.hopStart - p.hopLimit : undefined, mqtt: p.viaMqtt,
    });
    if (s.packets.length > 500) s.packets.splice(0, s.packets.length - 500);
  });
  d.events.onNeighborInfoPacket.subscribe((p) => {
    s.neighbors.set(p.from, (p.data.neighbors || []).map((n) => ({ num: n.nodeId, snr: n.snr })));
  });
}

function pushTelemetry(ctx, num, vals, t) {
  const tel = ctx.state.telemetry;
  if (!tel.has(num)) tel.set(num, { latest: {}, history: [] });
  const e = tel.get(num);
  const clean = Object.fromEntries(Object.entries(vals).filter(([, v]) => v !== undefined && v !== 0 && !Number.isNaN(v)));
  if (!Object.keys(clean).length) return;
  Object.assign(e.latest, clean, { t });
  e.history.push({ t, ...clean });
  if (e.history.length > 300) e.history.shift();
}

// ---------------- Mapa ----------------
export function renderMap(ctx) {
  const el = ctx.q("#map");
  if (!ctx.map) {
    ctx.map = L.map(el, { zoomControl: true }).setView([40.4, -3.7], 6);
    // Fondos de OpenFreeMap (gratis, sin clave ni registro; se dibujan con MapLibre).
    // Las teselas de openstreetmap.org bloquean (403) las peticiones desde un archivo local, por eso son solo una opción.
    const ofmAttr = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> © <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Datos de <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';
    const ofm = (style) => { const l = maplibreGL({ style: "https://tiles.openfreemap.org/styles/" + style, attribution: ofmAttr }); l.getAttribution = () => ofmAttr; return l; };
    const layers = {
      "Oscuro": ofm("dark"),
      "Claro": ofm("liberty"),
      "Gris": ofm("positron"),
      "OpenStreetMap (solo si la app está en una web)": L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }),
    };
    const saved = localStorage.getItem("mesh.mapLayer");
    (layers[saved] || layers["Oscuro"]).addTo(ctx.map);
    L.control.layers(layers, null, { position: "topright" }).addTo(ctx.map);
    ctx.map.on("baselayerchange", (e) => localStorage.setItem("mesh.mapLayer", e.name));
    ctx.layer = L.layerGroup().addTo(ctx.map);
    ctx.map._fitted = false;
  }
  setTimeout(() => ctx.map.invalidateSize(), 50);
  ctx.layer.clearLayers();
  const s = ctx.state;
  const pts = [];
  for (const n of s.nodes.values()) {
    if (!n.lat) continue;
    const me = n.num === s.myNum;
    const fresh = n.lastHeard && Date.now() - n.lastHeard < 2 * 3600e3;
    const m = L.marker([n.lat, n.lon], { icon: L.divIcon({ className: "", html: `<div class="pin ${me ? "me" : fresh ? "fresh" : ""}">${ctx.esc(n.shortName || "?")}</div>`, iconSize: [40, 22], iconAnchor: [20, 11] }) });
    m.bindPopup(`<b>${ctx.esc(n.longName || ctx.hexId(n.num))}</b><br>${ctx.hexId(n.num)}<br>${n.snr ? "SNR " + n.snr.toFixed(1) + " dB<br>" : ""}${n.alt ? n.alt + " m<br>" : ""}${n.lastHeard ? new Date(n.lastHeard).toLocaleString() : ""}`);
    ctx.layer.addLayer(m);
    pts.push([n.lat, n.lon]);
    if (ctx.mapFocus === n.num) { ctx.mapFocus = null; ctx.map._fitted = true; ctx.map.setView([n.lat, n.lon], 14); setTimeout(() => m.openPopup(), 100); }
  }
  // Líneas de vecinos (si los nodos envían Neighbor Info)
  for (const [from, list] of s.neighbors) {
    const a = s.nodes.get(from);
    for (const nb of list) {
      const b = s.nodes.get(nb.num);
      if (a?.lat && b?.lat) ctx.layer.addLayer(L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { color: "#38c172", weight: 2, opacity: 0.6 }).bindTooltip(`SNR ${nb.snr?.toFixed(1)} dB`));
    }
  }
  ctx.q("#mapInfo").textContent = pts.length ? `${pts.length} nodos con posición` : "Ningún nodo ha enviado su posición todavía.";
  if (pts.length && !ctx.map._fitted) { ctx.map.fitBounds(pts, { padding: [40, 40], maxZoom: 13 }); ctx.map._fitted = true; }
}
export function fitMap(ctx) { if (ctx.map) ctx.map._fitted = false; renderMap(ctx); }

// ---------------- Telemetría ----------------
export function renderTelemetry(ctx) {
  const s = ctx.state;
  const el = ctx.q("#telemetry");
  const rows = [...s.telemetry.entries()].sort((a, b) => (b[1].latest.t || 0) - (a[1].latest.t || 0));
  let html = "";
  if (s.localStats) {
    const l = s.localStats;
    html += `<div class="card"><b>Estadísticas de mi radio</b><div class="kv">
      ${kv("Uso del canal", pct(l.channelUtilization))}${kv("Aire TX", pct(l.airUtilTx))}${kv("Paquetes TX", l.numPacketsTx)}${kv("Paquetes RX", l.numPacketsRx)}
      ${kv("RX erróneos", l.numPacketsRxBad)}${kv("Nodos en línea", l.numOnlineNodes + " / " + l.numTotalNodes)}${kv("Duplicados RX", l.numRxDupe)}${kv("Encendida", dur(l.uptimeSeconds))}</div></div>`;
  }
  if (!rows.length && !s.localStats) html = `<p class="empty">${s.device ? "Esperando telemetría de los nodos…" : "Sin conexión."}</p>`;
  for (const [num, e] of rows) {
    const x = e.latest;
    html += `<div class="card"><b>${ctx.esc(ctx.nodeName(num))}</b> <small>${x.t ? new Date(x.t).toLocaleTimeString() : ""}</small><div class="kv">
      ${x.battery ? kv("Batería", x.battery > 100 ? "USB" : x.battery + "%") : ""}${x.voltage ? kv("Voltaje", x.voltage.toFixed(2) + " V") : ""}
      ${x.chUtil ? kv("Uso del canal", pct(x.chUtil)) : ""}${x.airUtil ? kv("Aire TX", pct(x.airUtil)) : ""}${x.uptime ? kv("Encendido", dur(x.uptime)) : ""}
      ${x.temp ? kv("Temperatura", x.temp.toFixed(1) + " °C") : ""}${x.hum ? kv("Humedad", x.hum.toFixed(0) + " %") : ""}${x.press ? kv("Presión", x.press.toFixed(0) + " hPa") : ""}
      ${x.lux ? kv("Luz", x.lux.toFixed(0) + " lx") : ""}${x.ch1V ? kv("Canal 1", x.ch1V.toFixed(2) + " V / " + (x.ch1I || 0).toFixed(0) + " mA") : ""}
      </div>${spark(e.history, "battery", "Batería")}${spark(e.history, "voltage", "Voltaje")}${spark(e.history, "chUtil", "Uso canal")}${spark(e.history, "temp", "Temp.")}</div>`;
  }
  el.innerHTML = html;
}
const kv = (k, v) => `<span><small>${k}</small>${v ?? "—"}</span>`;
const pct = (v) => (v || 0).toFixed(1) + " %";
function dur(sec) { if (!sec) return "—"; const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60); return (d ? d + "d " : "") + h + "h " + m + "m"; }
function spark(hist, key, label) {
  const pts = hist.filter((h) => h[key] !== undefined);
  if (pts.length < 2) return "";
  const vs = pts.map((p) => p[key]), min = Math.min(...vs), max = Math.max(...vs), w = 260, h = 36;
  const d = pts.map((p, i) => `${i ? "L" : "M"}${((i / (pts.length - 1)) * w).toFixed(1)},${(h - ((p[key] - min) / (max - min || 1)) * (h - 4) - 2).toFixed(1)}`).join("");
  return `<div class="spark"><small>${label} ${min.toFixed(1)}–${max.toFixed(1)}</small><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="#38c172" stroke-width="1.5"/></svg></div>`;
}

// ---------------- Paquetes ----------------
export function renderPackets(ctx) {
  const s = ctx.state;
  const filter = ctx.q("#pktFilter").value.toUpperCase();
  const list = s.packets.filter((p) => !filter || String(p.port).includes(filter)).slice(-200).reverse();
  ctx.q("#packets").innerHTML = `<tr><th>Hora</th><th>De</th><th>A</th><th>Tipo</th><th>Canal</th><th>SNR</th><th>RSSI</th><th>Saltos</th></tr>` +
    list.map((p) => `<tr><td>${new Date(p.t).toLocaleTimeString()}</td><td>${ctx.esc(ctx.nodeName(p.from))}</td><td>${ctx.esc(ctx.nodeName(p.to))}</td><td>${ctx.esc(String(p.port))}${p.mqtt ? " (MQTT)" : ""}</td><td>${p.ch}</td><td>${snrHtml(p.snr, false)}</td><td>${rssiHtml(p.rssi, false)}</td><td>${p.hops ?? ""}</td></tr>`).join("");
}

// ---------------- Configuración ----------------
export function renderConfigNav(ctx) {
  const nav = ctx.q("#cfgNav");
  const groups = [["Mi nodo", { user: "Usuario", channels: "Canales", fixedpos: "Posición fija", button: "🔘 Botón de aviso" }], ["Radio", CONFIG_SECTIONS], ["Módulos", MODULE_SECTIONS]];
  nav.innerHTML = groups.map(([g, items]) => `<div class="navg">${g}</div>` + Object.entries(items).map(([k, v]) => `<button data-sec="${k}" class="${k === ctx.cfgSection ? "on" : ""}">${v}</button>`).join("")).join("");
  nav.querySelectorAll("button").forEach((b) => (b.onclick = () => { ctx.cfgSection = b.dataset.sec; renderConfig(ctx); }));
}

export function renderConfig(ctx) {
  renderConfigNav(ctx);
  const s = ctx.state;
  const body = ctx.q("#cfgBody");
  body.innerHTML = "";
  if (!s.device || s.status !== 7) { body.innerHTML = `<p class="empty">Conecta una radio para ver y cambiar su configuración.</p>`; return; }

  if (ctx.cfgSection === "user") return renderUser(ctx, body);
  if (ctx.cfgSection === "channels") return renderChannels(ctx, body);
  if (ctx.cfgSection === "fixedpos") return renderFixedPos(ctx, body);
  if (ctx.cfgSection === "button") return renderButton(ctx, body);

  const isModule = ctx.cfgSection in MODULE_SECTIONS;
  const parent = isModule ? P.ModuleConfig.ModuleConfigSchema : P.Config.ConfigSchema;
  const field = parent.oneofs[0].fields.find((f) => f.localName === ctx.cfgSection);
  const value = (isModule ? s.moduleConfig : s.config)[ctx.cfgSection];
  const title = isModule ? MODULE_SECTIONS[ctx.cfgSection] : CONFIG_SECTIONS[ctx.cfgSection];
  body.innerHTML = `<h3>${title}</h3>${value ? "" : `<p class="warn">La radio no ha enviado esta sección (puede que su firmware no la tenga). Se muestran valores por defecto.</p>`}`;
  const form = document.createElement("form");
  form.className = "pform";
  renderForm(form, field.message, value || create(field.message), { path: ctx.cfgSection, readOnly: ctx.cfgSection === "security" ? ["publicKey"] : [] });
  body.append(form);
  if (ctx.cfgSection === "security") body.append(securityHelper(ctx, form));
  body.append(saveBar(ctx, async () => {
    const nv = readForm(form, field.message, value);
    const wrapper = create(parent, { payloadVariant: { case: ctx.cfgSection, value: nv } });
    const r = await adminBatch(ctx, [() => (isModule ? s.device.setModuleConfig(wrapper) : s.device.setConfig(wrapper))], REBOOTS.has(ctx.cfgSection) || isModule);
    (isModule ? s.moduleConfig : s.config)[ctx.cfgSection] = nv;
    if (ctx.cfgSection === "lora") s.lora = nv;
    return r;
  }));
}

function renderUser(ctx, body) {
  const s = ctx.state;
  const u = s.myUser || create(P.Mesh.UserSchema);
  body.innerHTML = `<h3>Usuario</h3><form class="pform">
    <label class="frow" data-help="user.longName"><span>Nombre largo</span><input id="uLong" maxlength="39" value="${ctx.esc(u.longName || "")}"></label>
    <label class="frow" data-help="user.shortName"><span>Nombre corto (máx. 4)</span><input id="uShort" maxlength="4" value="${ctx.esc(u.shortName || "")}"></label>
    <label class="frow check" data-help="user.isLicensed"><span>Radioaficionado con licencia (desactiva cifrado)</span><input id="uLic" type="checkbox" ${u.isLicensed ? "checked" : ""}></label>
    <label class="frow" data-help="user.id"><span>ID</span><input disabled value="${ctx.esc(u.id || "")}"></label>
    <label class="frow" data-help="user.hwModel"><span>Hardware</span><input disabled value="${HW_MODELS[u.hwModel] || P.Mesh.HardwareModel[u.hwModel] || ""}"></label></form>`;
  attachHelp(body);
  body.append(saveBar(ctx, async () => {
    const nu = clone(P.Mesh.UserSchema, u);
    Object.assign(nu, { longName: body.querySelector("#uLong").value.trim(), shortName: body.querySelector("#uShort").value.trim(), isLicensed: body.querySelector("#uLic").checked });
    if (!nu.longName || !nu.shortName) throw new Error("Los dos nombres son obligatorios");
    await adminBatch(ctx, [() => s.device.setOwner(nu)], false);
    s.myUser = nu;
    Object.assign(s.nodes.get(s.myNum) || {}, { longName: nu.longName, shortName: nu.shortName });
  }));
}

function renderChannels(ctx, body) {
  const s = ctx.state;
  body.innerHTML = `<h3>Canales</h3><p class="mut">El canal 0 es el primario. Clave: vacía = sin cifrar, AQ== = clave pública por defecto de Meshtastic, o una clave propia de 16/32 bytes en base64.</p>`;
  const forms = [];
  for (let i = 0; i < 8; i++) {
    const ch = s.channelsRaw.get(i) || create(P.Channel.ChannelSchema, { index: i, role: 0 });
    const st = ch.settings || create(P.Channel.ChannelSettingsSchema);
    const f = document.createElement("form");
    f.className = "pform chan";
    f.innerHTML = `<div class="chhead">Canal ${i}${i > 0 && ch.role !== 0 ? ` <button type="button" class="small mkprim" title="Intercambia este canal con el principal (canal 0)">⭐ Hacer principal</button> <button type="button" class="small delch" title="Quitar este canal de la radio">🗑️ Borrar canal</button>` : ""}</div>
      <label class="frow" data-help="ch.role"><span>Rol</span><select data-k="role">${[[0, "Desactivado"], [1, "Primario"], [2, "Secundario"]].filter(([v]) => (i === 0 ? v === 1 : v !== 1)).map(([v, t]) => `<option value="${v}" ${ch.role === v ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label class="frow" data-help="ch.name"><span>Nombre</span><input data-k="name" maxlength="11" value="${ctx.esc(st.name || "")}" placeholder="${i === 0 ? "(por defecto según preset)" : ""}"></label>
      <label class="frow" data-help="ch.psk"><span>Clave (base64)</span><input data-k="psk" class="mono" value="${b64(st.psk)}"></label>
      <div class="frow"><span></span><span class="btns"><button type="button" data-psk="rand">Clave aleatoria</button><button type="button" data-psk="def">Por defecto</button><button type="button" data-psk="none">Sin cifrar</button><button type="button" data-psk="pass" title="Convierte una contraseña en una clave AES-256 (SHA-256). Ojo: la app oficial NO hace esto; si tu grupo escribió la contraseña directamente en el campo de clave, escríbela tú igual, sin este botón.">🔑 Contraseña → clave</button></span></div>
      <label class="frow check" data-help="ch.up"><span>Subir a MQTT (uplink)</span><input data-k="up" type="checkbox" ${st.uplinkEnabled ? "checked" : ""}></label>
      <label class="frow check" data-help="ch.down"><span>Bajar de MQTT (downlink)</span><input data-k="down" type="checkbox" ${st.downlinkEnabled ? "checked" : ""}></label>
      <label class="frow" data-help="ch.prec"><span>Precisión de posición (bits, 0 = no compartir, 32 = exacta)</span><input data-k="prec" type="number" min="0" max="32" value="${st.moduleSettings?.positionPrecision ?? 0}"></label>`;
    f.querySelectorAll("[data-psk]").forEach((b) => (b.onclick = async () => {
      const inp = f.querySelector('[data-k="psk"]');
      if (b.dataset.psk === "pass") {
        const pw = prompt("Contraseña del canal (se convierte en clave; todos deben usar la misma):", /^[A-Za-z0-9+/=]{0,4}$|==?$/.test(inp.value) ? "" : inp.value);
        if (pw) inp.value = b64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pw))));
        return;
      }
      inp.value = b.dataset.psk === "rand" ? b64(crypto.getRandomValues(new Uint8Array(32))) : b.dataset.psk === "def" ? "AQ==" : "";
    }));
    const mk = f.querySelector(".mkprim");
    if (mk) mk.onclick = () => makePrimaryLocal(ctx, i);
    const del = f.querySelector(".delch");
    if (del) del.onclick = async () => {
      if (!confirm(`¿Borrar el canal ${i} "${st.name || "Canal " + i}" de la radio? Dejarás de recibir sus mensajes.`)) return;
      const nc = create(P.Channel.ChannelSchema, { index: i, role: 0, settings: create(P.Channel.ChannelSettingsSchema) });
      del.disabled = true; del.textContent = "Borrando…";
      try {
        await adminBatch(ctx, [() => s.device.setChannel(nc)], false);
        s.channelsRaw.set(i, nc); s.channels.delete(i);
        ctx.toast(`Canal ${i} borrado`);
      } catch (e) { ctx.toast("No se pudo borrar: " + (e?.message || e)); }
      setTimeout(() => { renderConfig(ctx); ctx.renderAll?.(); }, 0);
    };
    attachHelp(f);
    body.append(f);
    forms.push([i, ch, f]);
  }
  const share = document.createElement("div");
  share.className = "card";
  share.innerHTML = `<b>Compartir canales</b><p class="mut">Enlace estándar de Meshtastic con los canales activos y la configuración LoRa; se puede abrir con la app oficial.</p><input class="mono" id="shareUrl" readonly style="width:100%"> <button id="copyUrl" class="small">Copiar</button>`;
  body.append(saveBar(ctx, async () => {
    const writes = [];
    for (const [i, ch, f] of forms) {
      const g = (k) => f.querySelector(`[data-k="${k}"]`);
      let psk;
      try { psk = g("psk").value.trim() ? unb64(g("psk").value) : new Uint8Array(); } catch { throw new Error(`Clave del canal ${i} no es base64 válido`); }
      // Igual que el firmware: una clave corta se completa con ceros hasta 16 (o 32) bytes. Así, escribir
      // "Clanguerrero2026" aquí da la misma clave que escribirlo en la app oficial.
      if (psk.length > 1 && psk.length < 16) psk = Uint8Array.from([...psk, ...new Uint8Array(16 - psk.length)]);
      else if (psk.length > 16 && psk.length < 32) psk = Uint8Array.from([...psk, ...new Uint8Array(32 - psk.length)]);
      if (![0, 1, 16, 32].includes(psk.length)) throw new Error(`La clave del canal ${i} no es válida (debe ser base64 de 16 o 32 bytes). Si has escrito una contraseña, pulsa "🔑 Contraseña → clave".`);
      const st = ch.settings ? clone(P.Channel.ChannelSettingsSchema, ch.settings) : create(P.Channel.ChannelSettingsSchema);
      Object.assign(st, { name: g("name").value.trim(), psk, uplinkEnabled: g("up").checked, downlinkEnabled: g("down").checked });
      st.moduleSettings ||= create(P.Channel.ModuleSettingsSchema);
      st.moduleSettings.positionPrecision = Number(g("prec").value) || 0;
      const nc = create(P.Channel.ChannelSchema, { index: i, role: Number(g("role").value) });
      nc.settings = st;
      if (isChanged(ch, nc)) writes.push([nc, () => s.device.setChannel(nc)]);
    }
    if (!writes.length) throw new Error("No hay cambios");
    await adminBatch(ctx, writes.map((w) => w[1]), false);
    for (const [nc] of writes) { s.channelsRaw.set(nc.index, nc); if (nc.role === 0) s.channels.delete(nc.index); else s.channels.set(nc.index, { index: nc.index, role: nc.role, name: nc.settings.name || (nc.index === 0 ? "General" : "Canal " + nc.index) }); }
    setTimeout(() => renderConfig(ctx), 0);
  }));
  body.append(share);
  share.querySelector("#shareUrl").value = channelUrl(ctx);
  share.querySelector("#copyUrl").onclick = () => navigator.clipboard.writeText(channelUrl(ctx)).then(() => ctx.toast("Enlace copiado"));
}

function isChanged(a, b) {
  return a.role !== b.role || toBinary(P.Channel.ChannelSchema, create(P.Channel.ChannelSchema, a)).join() !== toBinary(P.Channel.ChannelSchema, b).join();
}

function channelUrl(ctx) {
  const s = ctx.state;
  const settings = [...s.channelsRaw.values()].filter((c) => c.role !== 0).sort((a, b) => a.index - b.index).map((c) => c.settings || create(P.Channel.ChannelSettingsSchema));
  const set = create(P.AppOnly.ChannelSetSchema, { settings, loraConfig: s.config.lora });
  const bytes = toBinary(P.AppOnly.ChannelSetSchema, set);
  return "https://meshtastic.org/e/#" + b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Intercambia el canal i con el 0 (principal), conservando nombre, clave y ajustes de los dos.
export function primaryWarning(lora, name0, nameI) {
  const freqWarn = lora && !lora.overrideFrequency && !lora.channelNum
    ? "\n\n⚠️ Tu radio calcula la frecuencia a partir del nombre del canal principal: al cambiarlo CAMBIARÁ LA FRECUENCIA y dejarás de oír a quien no haga lo mismo. (Para evitarlo, fija la frecuencia o el slot en LoRa.)" : "";
  return `¿Hacer principal «${nameI}»?\n\n«${nameI}» pasará a ser el canal 0 y «${name0}» pasará a su hueco; no se borra ninguno.\n\nOjo: tu radio anuncia su nombre, posición y telemetría solo por el canal principal, así que quien solo tenga «${name0}» dejará de ver esos datos tuyos (los mensajes en «${name0}» siguen funcionando).${freqWarn}\n\nLa radio puede reiniciarse.`;
}
export function swapToPrimary(ch0, chI, i) {
  const n0 = clone(P.Channel.ChannelSchema, chI); n0.index = 0; n0.role = 1;
  const nI = clone(P.Channel.ChannelSchema, ch0); nI.index = i; nI.role = 2;
  return [n0, nI];
}
async function makePrimaryLocal(ctx, i) {
  const s = ctx.state, ch0 = s.channelsRaw.get(0), chI = s.channelsRaw.get(i);
  if (!ch0 || !chI) return ctx.toast("Faltan datos de los canales; vuelve a conectar la radio");
  const nm = (c, k) => c.settings?.name || (k === 0 ? "por defecto" : "Canal " + k);
  if (!confirm(primaryWarning(s.lora || s.config.lora, nm(ch0, 0), nm(chI, i)))) return;
  const [n0, nI] = swapToPrimary(ch0, chI, i);
  try {
    await adminBatch(ctx, [() => s.device.setChannel(n0), () => s.device.setChannel(nI)], true);
    s.channelsRaw.set(0, n0); s.channelsRaw.set(i, nI);
    ctx.toast("Guardado. Comprobando…");
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(2500);
    const t0 = Date.now();
    while (!(ctx.state.device && ctx.state.status === 7) && Date.now() - t0 < 60000) await sleep(500);
    const st = ctx.state;
    st.channelsRaw.delete(0); st.channelsRaw.delete(i);
    st.device.getChannel(0).catch(() => {}); st.device.getChannel(i).catch(() => {});
    for (let k = 0; k < 40 && !(st.channelsRaw.get(0) && st.channelsRaw.get(i)); k++) await sleep(250);
    const g0 = st.channelsRaw.get(0)?.settings?.name, gI = st.channelsRaw.get(i)?.settings?.name;
    const ok = g0 === n0.settings?.name && gI === nI.settings?.name;
    ctx.toast(ok ? `✅ Ahora el principal es «${g0 || "por defecto"}»` : "⚠️ La radio no confirmó el cambio; revisa los canales");
    ctx.addLog(`Canal principal cambiado: 0=${g0 ?? "?"} · ${i}=${gI ?? "?"}${ok ? "" : " (no coincide)"}`);
  } catch (e) { ctx.toast("No se pudo: " + errText(e)); }
  renderConfig(ctx); ctx.renderAll?.();
}
export { makePrimaryLocal };

// Asistente del botón de aviso en la radio conectada.
export function primaryInfo(raw) {
  const st = raw?.settings, psk = st?.psk;
  return { name: st?.name || "", isDefault: !!psk && psk.length === 1 && psk[0] === 1 && !st?.name };
}
function renderButton(ctx, body) {
  const s = ctx.state, me = s.nodes.get(s.myNum) || {};
  const pi = primaryInfo(s.channelsRaw.get(0));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  renderButtonWizard(body, {
    cur: s.moduleConfig.detectionSensor || null, hw: me.hwModel, primary: pi.name || s.channels.get(0)?.name, primaryDefault: pi.isDefault,
    channels: [...s.channelsRaw.values()].filter((c) => c.index > 0 && c.role !== 0).map((c) => [c.index, c.settings?.name || "Canal " + c.index]),
    makePrimary: async (i) => { await makePrimaryLocal(ctx, i); ctx.cfgSection = "button"; renderConfig(ctx); },
    save: async (cfg, gpsOff) => {
      const st = ctx.state, writes = [() => st.device.setModuleConfig(create(P.ModuleConfig.ModuleConfigSchema, { payloadVariant: { case: "detectionSensor", value: cfg } }))];
      if (gpsOff && st.config.position && st.config.position.gpsMode !== P.Config.Config_PositionConfig_GpsMode.NOT_PRESENT) {
        const pos = clone(P.Config.Config_PositionConfigSchema, st.config.position);
        pos.gpsMode = P.Config.Config_PositionConfig_GpsMode.NOT_PRESENT;
        writes.push(() => st.device.setConfig(create(P.Config.ConfigSchema, { payloadVariant: { case: "position", value: pos } })));
      }
      await adminBatch(ctx, writes, true);
      st.moduleConfig.detectionSensor = cfg;
    },
    reread: async () => {
      const t0 = Date.now();
      while (!(ctx.state.device && ctx.state.status === 7) && Date.now() - t0 < 60000) await sleep(500);
      const st = ctx.state;
      if (!st.device) throw new Error("La radio no se ha vuelto a conectar todavía");
      const before = st.modT || 0;
      st.device.getModuleConfig(P.Admin.AdminMessage_ModuleConfigType.DETECTIONSENSOR_CONFIG).catch(() => {});
      for (let i = 0; i < 40 && (st.modT || 0) === before; i++) await sleep(250);
      if ((st.modT || 0) === before) throw new Error("La radio no contestó");
      return st.moduleConfig.detectionSensor || null;
    },
  });
}

function renderFixedPos(ctx, body) {
  const s = ctx.state;
  const me = s.nodes.get(s.myNum) || {};
  body.innerHTML = `<h3>Posición fija</h3><p class="mut">Para radios sin GPS: la radio anunciará siempre esta posición.</p><form class="pform">
    <label class="frow"><span>Latitud</span><input id="fpLat" type="number" step="any" value="${me.lat ?? ""}"></label>
    <label class="frow"><span>Longitud</span><input id="fpLon" type="number" step="any" value="${me.lon ?? ""}"></label></form>
    <p class="btns"><button type="button" id="fpGeo" class="small">Usar la ubicación de este móvil/PC</button> <button type="button" id="fpDel" class="small">Quitar posición fija</button></p>`;
  body.querySelector("#fpGeo").onclick = () => navigator.geolocation.getCurrentPosition(
    (p) => { body.querySelector("#fpLat").value = p.coords.latitude.toFixed(6); body.querySelector("#fpLon").value = p.coords.longitude.toFixed(6); },
    (e) => ctx.toast("No se pudo obtener la ubicación: " + e.message), { enableHighAccuracy: true });
  body.querySelector("#fpDel").onclick = () => run(ctx, () => s.device.removeFixedPosition(), "Posición fija eliminada");
  body.append(saveBar(ctx, async () => {
    const lat = Number(body.querySelector("#fpLat").value), lon = Number(body.querySelector("#fpLon").value);
    if (!lat || !lon || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error("Coordenadas no válidas");
    await s.device.setFixedPosition(lat, lon);
    Object.assign(s.nodes.get(s.myNum) || {}, { lat, lon });
  }, "Guardar posición fija"));
}

function saveBar(ctx, fn, label = "Guardar en la radio") {
  const bar = document.createElement("div");
  bar.className = "savebar";
  const b = document.createElement("button");
  b.className = "primary";
  b.textContent = label;
  b.onclick = async () => {
    b.disabled = true; b.textContent = "Guardando…";
    try { const r = await fn(); ctx.toast(typeof r === "string" ? r : "Guardado ✓"); ctx.addLog("Configuración guardada: " + ctx.cfgSection); }
    catch (e) { ctx.toast("No se guardó: " + errText(e)); ctx.addLog("Error al guardar " + ctx.cfgSection + ": " + errText(e)); }
    finally { b.disabled = false; b.textContent = label; }
  };
  bar.append(b);
  return bar;
}

// Envía cambios de administración en una transacción (begin → cambios → commit).
async function adminBatch(ctx, writes, mayReboot) {
  const d = ctx.state.device;
  const ps = [d.beginEditSettings()];
  for (const w of writes) ps.push(w());
  ps.push(d.commitEditSettings());
  const res = await Promise.allSettled(ps);
  const bad = res.find((r) => r.status === "rejected");
  if (bad) throw bad.reason;
  return mayReboot ? "Guardado ✓ La radio puede reiniciarse y reconectarse." : "Guardado ✓";
}

function errText(e) {
  if (e?.error !== undefined) return P.Mesh.Routing_Error[e.error] || "error " + e.error;
  return e?.message || String(e);
}

async function run(ctx, fn, ok) {
  try { await fn(); ctx.toast(ok); ctx.addLog(ok); } catch (e) { ctx.toast("Falló: " + errText(e)); ctx.addLog("Falló: " + errText(e)); }
}

// ---------------- Mantenimiento ----------------
export function bindMaintenance(ctx) {
  const s = () => ctx.state;
  const need = (fn) => () => (s().status === 7 ? fn() : ctx.toast("Conecta una radio primero"));
  ctx.q("#mReboot").onclick = need(() => confirm("¿Reiniciar la radio?") && run(ctx, () => s().device.reboot(2), "Reinicio enviado"));
  ctx.q("#mShutdown").onclick = need(() => confirm("¿Apagar la radio? Tendrás que encenderla a mano.") && run(ctx, () => s().device.shutdown(2), "Apagado enviado"));
  ctx.q("#mResetNodes").onclick = need(() => confirm("¿Borrar la lista de nodos guardada en la radio?") && run(ctx, () => s().device.resetNodes(), "Lista de nodos borrada"));
  ctx.q("#mFactory").onclick = need(() => confirm("¿Restablecer TODA la configuración de fábrica? Se perderán canales y claves.") && confirm("¿Seguro? No se puede deshacer.") && run(ctx, () => s().device.factoryResetConfig(), "Restablecimiento enviado"));
  ctx.q("#mExport").onclick = need(() => exportConfig(ctx));
}

function exportConfig(ctx) {
  const s = ctx.state;
  const ser = (v) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? { base64: b64(x) } : x)));
  const data = { exportado: new Date().toISOString(), nodo: ctx.hexId(s.myNum), usuario: ser(s.myUser), firmware: s.firmware, config: ser(s.config), modulos: ser(s.moduleConfig), canales: ser([...s.channelsRaw.values()]), enlaceCanales: channelUrl(ctx) };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  a.download = `meshtastic-${ctx.hexId(s.myNum).slice(1)}-config.json`;
  a.click();
  ctx.toast("Copia de seguridad descargada (incluye claves: guárdala en un sitio seguro)");
}

export { humanize };
