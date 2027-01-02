import { HW_MODELS } from "./hwmodels.js";
// Funciones del modo Advanced: mapa, telemetría, configuración completa, canales, módulos,
// paquetes y mantenimiento.
import L from "leaflet";
import { isNative, nativeSave } from "./native.js";
import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import { create, clone, toBinary, fromBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";
import { renderForm, readForm, humanize, b64, unb64 } from "./protoform.js";
import { attachHelp, HELP } from "./help.js";
import { renderButtonWizard } from "./buttonwiz.js";
import { snrHtml, rssiHtml } from "./sigq.js";
import { favList, contactOf } from "./favorites.js";
import { securityHelper, rememberMyRadio } from "./remote.js";
import { parseMeshUrl } from "./qrchannels.js";
import { drawWpts } from "./waypoints.js";
import { drawCoverage } from "./coverage.js";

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
  ctx._clearing = true; ctx.layer.clearLayers(); ctx._clearing = false;
  const s = ctx.state;
  const pts = [];
  const mf = localStorage.getItem("mesh.mapFilter") || "all";
  let hidden = 0;
  for (const n of s.nodes.values()) {
    if (!n.lat) continue;
    if (!ctx.mapKeep(n)) { hidden++; continue; }
    const me = n.num === s.myNum;
    const fresh = n.lastHeard && Date.now() - n.lastHeard < 2 * 3600e3;
    const m = L.marker([n.lat, n.lon], { icon: L.divIcon({ className: "", html: `<div class="pin ${me ? "me" : fresh ? "fresh" : ""}">${ctx.esc(n.shortName || "?")}</div>`, iconSize: [40, 22], iconAnchor: [20, 11] }) });
    // Tocar el nodo abre directamente su ficha (antes: burbuja con botón, que se perdía al redibujar el mapa).
    m.on("click", () => (ctx.meas ? ctx.meas.addNode(n) : ctx.nodeSheet(n.num)));
    ctx.layer.addLayer(m);
    pts.push([n.lat, n.lon]);
    if (ctx.mapFocus === n.num) { ctx.mapFocus = null; ctx.map._fitted = true; ctx.map.setView([n.lat, n.lon], 14); }
  }
  // 〰 Rastros de los nodos que se mueven (si no están ocultos).
  const trailsOn = localStorage.getItem("mesh.trails") !== "0";
  ctx.q(".btnTrail")?.classList.toggle("on", trailsOn);
  let nTrails = 0;
  if (trailsOn) for (const n of s.nodes.values()) {
    const t = n.trail;
    if (!t || t.length < 2) continue;
    nTrails++;
    const hue = (n.num * 47) % 360, col = `hsl(${hue} 80% 55%)`;
    ctx.layer.addLayer(L.polyline(t.map((x) => [x[1], x[2]]), { color: col, weight: 3, opacity: 0.75, dashArray: "6 4" })
      .bindTooltip(`〰 ${ctx.esc(ctx.nodeName(n.num))}: ${t.length} posiciones desde las ${new Date(t[0][0]).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}`, { sticky: true }));
    ctx.layer.addLayer(L.circleMarker([t[0][1], t[0][2]], { radius: 4, color: col, fillColor: col, fillOpacity: 1, weight: 1 }).bindTooltip(`Inicio del rastro de ${ctx.esc(ctx.nodeName(n.num))}`));
  }
  // Líneas de vecinos (si los nodos envían Neighbor Info)
  for (const [from, list] of s.neighbors) {
    const a = s.nodes.get(from);
    for (const nb of list) {
      const b = s.nodes.get(nb.num);
      if (a?.lat && b?.lat) ctx.layer.addLayer(L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { color: "#38c172", weight: 2, opacity: 0.6 }).bindTooltip(`SNR ${nb.snr?.toFixed(1)} dB`));
    }
  }
  drawWpts(ctx);
  // 📍 Posición de un mensaje del chat («🗺️ Ver»): marca naranja y centrada la primera vez.
  if (ctx.mapPoint) {
    const P0 = ctx.mapPoint;
    ctx.layer.addLayer(L.marker([P0.lat, P0.lon], { icon: L.divIcon({ className: "", html: '<div class="msgPin">📍</div>', iconSize: [30, 30], iconAnchor: [15, 28] }) })
      .bindTooltip(`${ctx.esc(P0.label || "Posición del mensaje")}<br>${P0.lat.toFixed(5)}, ${P0.lon.toFixed(5)}`, { permanent: true, direction: "top", offset: [0, -26] }));
    if (P0.go) { P0.go = false; ctx.map._fitted = true; ctx.map.setView([P0.lat, P0.lon], 15); }
  }
  drawCoverage(ctx);
  // Dónde estoy (GPS del móvil/ordenador), si se ha pedido con 📍.
  if (ctx.meLoc) {
    const { lat, lon, acc } = ctx.meLoc;
    ctx.layer.addLayer(L.circle([lat, lon], { radius: acc || 30, color: "#3b82f6", weight: 1, fillOpacity: 0.12 }));
    ctx.layer.addLayer(L.marker([lat, lon], { icon: L.divIcon({ className: "", html: '<div class="meDot"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }) }).bindTooltip(`Estás aquí (±${Math.round(acc || 0)} m)`));
  }
  // Ruta del traceroute: ida (naranja, continua) y vuelta (azul, discontinua). Los nodos sin posición se saltan.
  const nw = s.wpts?.size || 0;
  const fb = ctx.q(".btnMapFilt");
  if (fb) { fb.innerHTML = { all: "👥<span class=\"lbl\"> Todos</span>", fav: "⭐<span class=\"lbl\"> Favoritos</span>", ok: "🟢<span class=\"lbl\"> Al alcance</span>" }[mf] || "👥"; fb.classList.toggle("on", mf !== "all"); }
  let info = (pts.length ? `${pts.length} nodos en el mapa` + (hidden ? ` (${hidden} ocultos por el filtro)` : "") : hidden ? `Ningún nodo con este filtro (${hidden} ocultos)` : "Ningún nodo ha enviado su posición todavía.") + (nw ? ` · 📌 ${nw}` : "") + (nTrails ? ` · 〰 ${nTrails}` : "");
  const R = ctx.mapRoute;
  ctx.q(".btnRouteOff").hidden = !R;
  if (R) {
    const where = (num) => { const n = s.nodes.get(num); return n?.lat ? [n.lat, n.lon] : num === s.myNum && ctx.meLoc ? [ctx.meLoc.lat, ctx.meLoc.lon] : null; };
    const draw = (nums, snrs, opt, off) => {
      let miss = 0, prev = null, prevI = -1;
      nums.forEach((num, i) => {
        const p = where(num);
        if (!p) { miss++; return; }
        if (prev) {
          const q = off ? [p[0] + off, p[1] + off] : p, pp = off ? [prev[0] + off, prev[1] + off] : prev;
          const skipped = i - prevI > 1;
          const line = L.polyline([pp, q], { ...opt, dashArray: skipped ? "2 8" : opt.dashArray }).addTo(ctx.layer);
          const snr = snrs?.[i - 1];
          line.bindTooltip((skipped ? "Pasa por nodos sin posición · " : "") + (snr != null ? `SNR ${snr.toFixed(1)} dB` : "SNR ?"));
        }
        prev = p; prevI = i;
        if (!fit.some((f) => f[0] === p[0] && f[1] === p[1])) fit.push(p);
      });
      return miss;
    };
    const fit = [];
    const m1 = draw(R.go, R.snrTo, { color: "#f59e0b", weight: 7, opacity: 0.8 }, 0);
    const m2 = R.back ? draw(R.back, R.snrBack, { color: "#60a5fa", weight: 3, opacity: 1, dashArray: "8 6" }, 0) : 0;
    const name = ctx.nodeName(R.to);
    info = `🧭 Ruta a ${name}: ${R.go.length - 1} tramo${R.go.length === 2 ? "" : "s"} (🟧 ida${R.back ? ", 🟦 vuelta" : ""})` + (m1 + m2 ? ` · ${m1 + m2} sin posición` : "");
    if (!ctx.map._fitted && fit.length) { fit.length > 1 ? ctx.map.fitBounds(fit, { padding: [50, 50], maxZoom: 14 }) : ctx.map.setView(fit[0], 13); ctx.map._fitted = true; }
  }
  ctx.q("#mapInfo").textContent = info;
  if (pts.length && !ctx.map._fitted) { ctx.map.fitBounds(pts, { padding: [40, 40], maxZoom: 13 }); ctx.map._fitted = true; }
}
// 📍 Yo: posición del móvil/ordenador (no la de la radio) y la sigue mientras el mapa está abierto.
export function locateMe(ctx) {
  if (!navigator.geolocation) return ctx.toast("Este navegador no da la ubicación");
  if (!ctx.map) return;
  if (ctx.meWatch != null) { // segundo toque: centrar
    if (ctx.meLoc) ctx.map.setView([ctx.meLoc.lat, ctx.meLoc.lon], Math.max(ctx.map.getZoom(), 14));
    return;
  }
  ctx.toast("Buscando tu posición…");
  let first = true;
  ctx.meWatch = navigator.geolocation.watchPosition((p) => {
    ctx.meLoc = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
    if (first) { first = false; ctx.map._fitted = true; ctx.map.setView([ctx.meLoc.lat, ctx.meLoc.lon], 14); }
    if (ctx.state.tab === "map") renderMap(ctx);
  }, (e) => {
    navigator.geolocation.clearWatch(ctx.meWatch); ctx.meWatch = null;
    ctx.toast(e.code === 1 ? "Sin permiso de ubicación: actívalo en el navegador" : "No se pudo saber tu posición");
  }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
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
    html += `<div class="card"><b>${ctx.esc(ctx.nodeName(num))}</b> <small>${x.t ? new Date(x.t).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : ""}</small><div class="kv">
      ${x.battery ? kv("Batería", x.battery > 100 ? "USB" : x.battery + "%") : ""}${x.voltage ? kv("Voltaje", x.voltage.toFixed(2) + " V") : ""}
      ${x.chUtil ? kv("Uso del canal", pct(x.chUtil)) : ""}${x.airUtil ? kv("Aire TX", pct(x.airUtil)) : ""}${x.uptime ? kv("Encendido", dur(x.uptime)) : ""}
      ${x.temp ? kv("Temperatura", x.temp.toFixed(1) + " °C") : ""}${x.hum ? kv("Humedad", x.hum.toFixed(0) + " %") : ""}${x.press ? kv("Presión", x.press.toFixed(0) + " hPa") : ""}
      ${x.lux ? kv("Luz", x.lux.toFixed(0) + " lx") : ""}${x.ch1V ? kv("Canal 1", x.ch1V.toFixed(2) + " V / " + (x.ch1I || 0).toFixed(0) + " mA") : ""}
      </div><div class="sparks">${spark(e.history, "battery", "Batería")}${spark(e.history, "voltage", "Voltaje")}${spark(e.history, "chUtil", "Uso canal")}${spark(e.history, "temp", "Temp.")}</div></div>`;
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
  ctx.q("#packets").innerHTML = `<tr><th>Hora</th><th>De</th><th>A</th><th>Tipo</th><th title="Canal">Ch</th><th>SNR</th><th>RSSI</th><th title="Saltos">🐇</th></tr>` +
    list.map((p) => `<tr><td>${new Date(p.t).toLocaleTimeString("es-ES")}</td><td>${ctx.esc(ctx.nodeName(p.from))}</td><td>${ctx.esc(ctx.nodeName(p.to))}</td><td title="${ctx.esc(String(p.port))}">${ctx.esc(String(p.port).replace(/_APP$/, ""))}${p.mqtt ? " (MQTT)" : ""}</td><td>${p.ch}</td><td>${snrHtml(p.snr, false)}</td><td>${rssiHtml(p.rssi, false)}</td><td>${p.hops ?? ""}</td></tr>`).join("");
}

// ---------------- Configuración ----------------
export function renderConfigNav(ctx) {
  const nav = ctx.q("#cfgNav");
  const groups = [["Mi nodo", { user: "Usuario", channels: "Canales", fixedpos: "Posición fija", button: "🔘 Botón de aviso" }], ["Radio", CONFIG_SECTIONS], ["Módulos", MODULE_SECTIONS]];
  nav.innerHTML = `<input class="cfgSearch" type="search" placeholder="🔎 Buscar" title="Buscar un ajuste por nombre o explicación" value="${ctx.esc(ctx.cfgQuery || "")}">` + groups.map(([g, items]) => `<div class="navg">${g}</div>` + Object.entries(items).map(([k, v]) => `<button data-sec="${k}" class="${k === ctx.cfgSection && !ctx.cfgQuery ? "on" : ""}">${v}</button>`).join("")).join("");
  nav.querySelectorAll("button").forEach((b) => (b.onclick = () => { ctx.cfgSection = b.dataset.sec; ctx.cfgQuery = ""; renderConfig(ctx); }));
  const inp = nav.querySelector(".cfgSearch");
  inp.oninput = () => { ctx.cfgQuery = inp.value; nav.querySelectorAll("button").forEach((b) => b.classList.toggle("on", !inp.value && b.dataset.sec === ctx.cfgSection)); if (inp.value.trim()) renderSearch(ctx); else renderConfig(ctx); };
}

// ---------- Buscador de ajustes: busca por nombre del campo y por su explicación en todas las secciones ----------
const norm = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
let SEARCH_INDEX = null;
function searchIndex() {
  if (SEARCH_INDEX) return SEARCH_INDEX;
  const out = [];
  const manual = { user: ["Usuario", ["longName", "shortName", "isLicensed", "id", "hwModel"].map((n) => ["user." + n, { longName: "Nombre largo", shortName: "Nombre corto", isLicensed: "Radioaficionado con licencia", id: "ID", hwModel: "Hardware" }[n]])],
    channels: ["Canales", Object.keys(HELP).filter((k) => k.startsWith("ch.")).map((k) => [k, humanize(k.slice(3))])] };
  for (const [sec, [title, rows]] of Object.entries(manual)) for (const [key, label] of rows) out.push({ sec, title, label, help: HELP[key] || "", name: key.split(".")[1] });
  out.push({ sec: "fixedpos", title: "Posición fija", label: "Posición fija", help: "Fijar latitud, longitud y altitud de la radio a mano", name: "" });
  out.push({ sec: "button", title: "Botón de aviso", label: "Botón de aviso", help: "Pulsador que envía un aviso (sensor de detección)", name: "" });
  const walk = (sec, title, schema, prefix) => {
    for (const f of schema.fields) {
      if (f.oneof) continue;
      if (f.fieldKind === "message") { walk(sec, title, f.message, prefix + humanize(f.localName) + " › "); continue; }
      out.push({ sec, title, label: prefix + humanize(f.localName), help: HELP[sec + "." + f.localName] || HELP[f.localName] || "", name: f.name });
    }
  };
  for (const [sec, title] of Object.entries(CONFIG_SECTIONS)) { const f = P.Config.ConfigSchema.oneofs[0].fields.find((x) => x.localName === sec); if (f) walk(sec, title, f.message, ""); }
  for (const [sec, title] of Object.entries(MODULE_SECTIONS)) { const f = P.ModuleConfig.ModuleConfigSchema.oneofs[0].fields.find((x) => x.localName === sec); if (f) walk(sec, title, f.message, ""); }
  for (const r of out) r.hay = norm(r.title + " " + r.label + " " + r.name + " " + r.help);
  return (SEARCH_INDEX = out);
}

function renderSearch(ctx) {
  const body = ctx.q("#cfgBody");
  const words = norm(ctx.cfgQuery).split(/\s+/).filter(Boolean);
  const hits = searchIndex().filter((r) => words.every((w) => r.hay.includes(w)));
  // Primero los que coinciden en el nombre del ajuste, luego los que solo lo mencionan en la explicación.
  const inLabel = (r) => words.every((w) => norm(r.title + " " + r.label).includes(w));
  hits.sort((a, b) => inLabel(b) - inLabel(a));
  body.innerHTML = `<h3>🔎 ${hits.length} ajuste${hits.length === 1 ? "" : "s"}</h3>` + (hits.length ? "" : `<p class="mut">Nada con «${ctx.esc(ctx.cfgQuery)}». Prueba otra palabra (p. ej. «gps», «brillo», «saltos», «wifi»).</p>`);
  const list = document.createElement("div"); list.className = "cfgHits";
  for (const r of hits.slice(0, 80)) {
    const b = document.createElement("button");
    b.innerHTML = `<b>${ctx.esc(r.title)}</b> › ${ctx.esc(r.label)}${r.help ? `<small>${ctx.esc(r.help.length > 140 ? r.help.slice(0, 140) + "…" : r.help)}</small>` : ""}`;
    b.onclick = () => {
      ctx.cfgSection = r.sec; ctx.cfgQuery = ""; renderConfig(ctx);
      if (!r.name) return;
      const row = [...ctx.q("#cfgBody").querySelectorAll(".frow")].find((x) => x.querySelector("span")?.title === r.name || x.dataset.help?.endsWith("." + r.name));
      if (row) { row.scrollIntoView({ block: "center" }); row.classList.add("flash"); setTimeout(() => row.classList.remove("flash"), 2500); row.querySelector("input,select")?.focus({ preventScroll: true }); }
    };
    list.append(b);
  }
  body.append(list);
}

export function renderConfig(ctx) {
  renderConfigNav(ctx);
  const s = ctx.state;
  const body = ctx.q("#cfgBody");
  body.innerHTML = "";
  if (ctx.cfgQuery?.trim() && s.device && s.status === 7) return renderSearch(ctx);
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
    // Quitar solo el proxy en una radio sin WiFi propia deja un MQTT que no puede funcionar: se apaga entero.
    if (ctx.cfgSection === "mqtt" && ctx.netProxyOn() && !nv.proxyToClientEnabled && !ctx.netOwn()) nv.enabled = false;
    const wrapper = create(parent, { payloadVariant: { case: ctx.cfgSection, value: nv } });
    // Apagar aquí el MQTT por el móvil también quita la subida/bajada de los canales (salvo en bases con WiFi propia).
    const off = ctx.cfgSection === "mqtt" && ctx.netProxyOn() && !(nv.enabled && nv.proxyToClientEnabled) && !ctx.netOwn() ? ctx.netMarked() : [];
    const r = await adminBatch(ctx, [() => (isModule ? s.device.setModuleConfig(wrapper) : s.device.setConfig(wrapper)), ...ctx.netOffWrites(off)], REBOOTS.has(ctx.cfgSection) || isModule);
    (isModule ? s.moduleConfig : s.config)[ctx.cfgSection] = nv;
    if (ctx.cfgSection === "lora") s.lora = nv;
    if (ctx.cfgSection === "mqtt") { ctx.netOffDone(off); ctx.syncNetProxy(); setTimeout(() => renderConfig(ctx), 0); }
    return off.length && typeof r !== "string" ? "Guardado ✓ Quitada también la subida y bajada de los canales" : r;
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

export function channelUrl(ctx) {
  const s = ctx.state;
  const settings = [...s.channelsRaw.values()].filter((c) => c.role !== 0).sort((a, b) => a.index - b.index).map((c) => c.settings || create(P.Channel.ChannelSettingsSchema));
  const set = create(P.AppOnly.ChannelSetSchema, { settings, loraConfig: s.config.lora || s.lora });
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
const isTimeout = (e) => e?.error === P.Mesh.Routing_Error.TIMEOUT;
// paced: espera la confirmación de cada escritura antes de mandar la siguiente. Algunas radios (ESP32-C6) solo guardan
// 8 respuestas para la app: con muchas escrituras seguidas se pierden confirmaciones aunque el cambio haya entrado.
export async function adminBatch(ctx, writes, mayReboot, paced) {
  const d = ctx.state.device;
  // El firmware (AdminModule::handleSetModuleConfig) corta el Bluetooth en cuanto recibe la config de MQTT, aunque
  // esté dentro de una edición: lo que venga detrás (incluido el «guardar») se pierde y la radio se queda con el
  // MQTT puesto solo en memoria, sin arrancarlo. Por eso el MQTT va el último y el «guardar» se manda al reconectar.
  let mq = null;
  const orig = d.setModuleConfig.bind(d);
  let mqP = null;
  d.setModuleConfig = (mc) => mc?.payloadVariant?.case === "mqtt" ? (mqP = new Promise((res) => { mq = { mc, res }; })) : orig(mc);
  const quiet = (p) => { Promise.resolve(p).catch(() => {}); return p; };
  // Espera la confirmación como mucho 4 s. Si no llega, se sigue: luego se comprueba leyendo la radio.
  const settle = (p) => quiet(Promise.race([Promise.resolve(p).catch((e) => { if (!isTimeout(e)) throw e; }), new Promise((r) => setTimeout(r, 4000))]));
  const ps = [quiet(d.beginEditSettings())];
  try {
    if (paced) await (ps[0] = settle(ps[0])).catch(() => {});
    for (const w of writes) {
      if (ctx.state.device !== d) throw new Error("se ha cortado la conexión con la radio");
      const p = quiet(w());
      if (!paced || p === mqP) { ps.push(p); continue; }
      const w4 = settle(p);
      ps.push(w4);
      await w4.catch(() => {});
    }
  } finally { d.setModuleConfig = orig; }
  if (!mq) {
    // Al guardar, la radio corta la conexión y se reinicia: su confirmación se pierde a menudo y no es un fallo.
    const c = d.commitEditSettings().catch((e) => { if (!isTimeout(e)) throw e; });
    ps.push(paced ? settle(c) : c);
  } else {
    await Promise.race([Promise.allSettled(ps.filter((p) => p !== mqP)), new Promise((r) => setTimeout(r, 15000))]);
    markPendingCommit(ctx);
    const sent = orig(mq.mc).catch(() => {});
    await Promise.race([sent, new Promise((r) => setTimeout(r, 4000))]);
    mq.res();
  }
  const res = await Promise.allSettled(ps);
  const bad = res.find((r) => r.status === "rejected");
  if (bad) throw bad.reason;
  return mayReboot ? "Guardado ✓ La radio puede reiniciarse y reconectarse." : "Guardado ✓";
}

const pcKey = (n) => "mesh.pendingCommit." + n;
function markPendingCommit(ctx) { const n = ctx.state.myNum; if (n) localStorage.setItem(pcKey(n), String(Date.now())); }
// Al volver a conectar tras un cambio de MQTT: se manda el «guardar» que el corte de Bluetooth impidió.
export async function finishPendingCommit(ctx) {
  const s = ctx.state, n = s.myNum; if (!n || !s.device) return false;
  const t = Number(localStorage.getItem(pcKey(n)) || 0);
  if (!t) return false;
  localStorage.removeItem(pcKey(n));
  if (Date.now() - t > 30 * 60e3) return false;
  try { await Promise.race([s.device.commitEditSettings(), new Promise((r) => setTimeout(r, 4000))]); } catch {}
  ctx.toast("💾 Guardando los cambios en la radio. Se reinicia y vuelve en unos segundos.");
  ctx.addLog("💾 Cambios de MQTT guardados en la radio (se reinicia)");
  return true;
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
}

// Abre la pantalla de restaurar a partir de un archivo (.json de esta app o .cfg de la app oficial).
export function restoreFromBuffer(ctx, buf, name) {
  let data = null;
  try { data = JSON.parse(new TextDecoder().decode(buf)); } catch {}
  if (!data) { try { data = profileToData(buf); } catch { return ctx.toast("No reconozco ese archivo (ni copia .json, ni .cfg de la app oficial, ni canales, favoritos o chats)"); } }
  if (!data || (!data.config && !data.modulos && !data.canales)) return ctx.toast("Ese archivo no parece una copia de seguridad");
  openRestore(ctx, data, name);
}

// Botón de aviso de la radio conectada, en una ventana (desde la pestaña Radio).
export function openLocalButton(ctx) {
  document.querySelector(".bwOverlay")?.remove();
  const ov = document.createElement("div");
  ov.className = "bwOverlay";
  ov.innerHTML = `<div class="bwBox"><button class="small bwClose" style="float:right">✕</button><div class="bwIn"></div></div>`;
  document.body.append(ov);
  ov.querySelector(".bwClose").onclick = () => ov.remove();
  renderButton(ctx, ov.querySelector(".bwIn"));
}

const serCfg = (v) => JSON.parse(JSON.stringify(v ?? null, (_k, x) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? { base64: b64(x) } : x)));
// ¿Tiene la radio todo lo que dice la copia? Solo se miran los campos que lleva la copia (p. ej. sin clave privada).
const has = (a, b) => (b && typeof b === "object" && a && typeof a === "object")
  ? (Array.isArray(b) ? Array.isArray(a) && a.length === b.length && b.every((x, i) => has(a[i], x)) : Object.keys(b).every((k) => has(a[k], b[k])))
  : (a ?? null) === (b ?? null);
const same = (a, b) => has(serCfg(a), b ?? null);

// Convierte lo guardado en el JSON (bigint como texto, bytes como {base64}) de vuelta a un mensaje protobuf.
function fromSer(desc, o) {
  const init = {};
  const scal = (t, x) => (t === 12 ? (x && typeof x === "object" && "base64" in x ? unb64(x.base64) : new Uint8Array()) : [3, 4, 6, 16, 18].includes(t) ? BigInt(x ?? 0) : x);
  const one = (f, x, kind) => (kind === "message" ? fromSer(f.message, x || {}) : kind === "scalar" ? scal(f.scalar, x) : x);
  for (const f of desc.fields) {
    let v;
    if (f.oneof) { const ov = o?.[f.oneof.localName]; if (!ov || ov.case !== f.localName) continue; v = ov.value; } else v = o?.[f.localName];
    if (v === undefined || v === null) continue;
    let out;
    if (f.fieldKind === "list") out = (Array.isArray(v) ? v : []).map((x) => one(f, x, f.listKind));
    else if (f.fieldKind === "map") { out = {}; for (const [k, x] of Object.entries(v)) out[k] = one(f, x, f.mapKind); }
    else out = one(f, v, f.fieldKind);
    if (f.oneof) init[f.oneof.localName] = { case: f.localName, value: out }; else init[f.localName] = out;
  }
  return create(desc, init);
}

function openRestore(ctx, data, fname) {
  const s = ctx.state, esc = ctx.esc;
  const cfgF = P.Config.ConfigSchema.oneofs[0].fields, modF = P.ModuleConfig.ModuleConfigSchema.oneofs[0].fields;
  const filePub = data.config?.security?.publicKey?.base64, curPub = s.config.security?.publicKey?.length ? b64(s.config.security.publicKey) : "";
  const other = !!((data.nodo && data.nodo !== ctx.hexId(s.myNum)) || (filePub && curPub && filePub !== curPub));
  const items = [];
  // Usuario (nombres)
  if (data.usuario?.longName || data.usuario?.shortName) {
    const cur = s.myUser || {};
    const diff = cur.longName !== data.usuario.longName || cur.shortName !== data.usuario.shortName;
    items.push({ id: "owner", label: `👤 Nombre: ${esc(data.usuario.shortName || "")} · ${esc(data.usuario.longName)}`, diff, def: diff && !other,
      note: other ? "La copia es de otra radio: si lo marcas, esta radio tendrá el mismo nombre." : "",
      write: () => { const nu = s.myUser ? clone(P.Mesh.UserSchema, s.myUser) : create(P.Mesh.UserSchema); Object.assign(nu, { longName: data.usuario.longName, shortName: data.usuario.shortName, isLicensed: data.formato === "cfg" ? !!s.myUser?.isLicensed : !!data.usuario.isLicensed }); return () => s.device.setOwner(nu); } });
  }
  for (const [k, v] of Object.entries(data.config || {})) {
    const f = cfgF.find((x) => x.localName === k);
    if (!f || k === "sessionkey" || !v) continue;
    const diff = !same(s.config[k], v), sec = k === "security";
    items.push({ id: "c." + k, kind: "c", key: k, idx: cfgF.indexOf(f), val: v, label: "⚙️ " + (CONFIG_SECTIONS[k] || humanize(k)), diff, def: diff && !(sec && other),
      note: sec ? (!v.privateKey?.base64 ? "Claves de administración. Se conserva la clave privada que ya tiene la radio." : other ? "Incluye la clave privada de OTRA radio: si la marcas, las dos radios tendrán la misma identidad (no recomendable)." : "Incluye la clave privada y las claves de administración de esta radio.") : k === "bluetooth" && diff ? "Cambia el Bluetooth (PIN/modo): puede que tengas que volver a emparejar." : k === "lora" && diff ? "Cambia la radio LoRa (región/frecuencia): si no coincide con tu grupo, dejarás de oírlos." : "",
      write: () => { const msg = fromSer(f.message, v);
        // Copia sin clave privada: se conserva la de esta radio (si no, la radio se inventa otra y cambia de identidad).
        if (sec && !msg.privateKey?.length && s.config.security?.privateKey?.length) { msg.privateKey = s.config.security.privateKey; msg.publicKey = s.config.security.publicKey; }
        return () => s.device.setConfig(create(P.Config.ConfigSchema, { payloadVariant: { case: k, value: msg } })); } });
  }
  for (const [k, v] of Object.entries(data.modulos || {})) {
    const f = modF.find((x) => x.localName === k);
    if (!f || !v) continue;
    const diff = !same(s.moduleConfig[k], v);
    items.push({ id: "m." + k, kind: "m", key: k, idx: modF.indexOf(f), val: v, label: "🧩 " + (MODULE_SECTIONS[k] || humanize(k)), diff, def: diff,
      write: () => { const msg = fromSer(f.message, v); return () => s.device.setModuleConfig(create(P.ModuleConfig.ModuleConfigSchema, { payloadVariant: { case: k, value: msg } })); } });
  }
  if (typeof data.mensajesPredefinidos === "string") items.push({ id: "canned", label: "💬 Textos de mensajes predefinidos", diff: true, def: true, note: "No se puede comparar sin preguntar a la radio: se vuelve a escribir.", write: () => adminSet(ctx, "setCannedMessageModuleMessages", data.mensajesPredefinidos) });
  if (typeof data.tono === "string" && data.tono) items.push({ id: "tono", label: "🎵 Tono de aviso", diff: true, def: true, note: "Se vuelve a escribir.", write: () => adminSet(ctx, "setRingtoneMessage", data.tono) });
  if (data.posicionFija?.lat != null) {
    const me = s.nodes.get(s.myNum) || {}, pf = data.posicionFija;
    const diff = !(s.config.position?.fixedPosition && Math.abs((me.lat ?? 0) - pf.lat) < 1e-5 && Math.abs((me.lon ?? 0) - pf.lon) < 1e-5);
    items.push({ id: "fixed", label: `📌 Posición fija ${pf.lat.toFixed(5)}, ${pf.lon.toFixed(5)}`, diff, def: diff && !other, write: () => () => s.device.setFixedPosition(pf.lat, pf.lon) });
  }
  const chs = (data.canales || []).filter((c) => c && Number.isInteger(c.index) && c.index >= 0 && c.index < 8);
  if (chs.length) {
    const key = (c) => JSON.stringify(c ? [c.role ?? 0, ...(c.role ? [c.settings?.name || "", c.settings?.psk?.base64 ?? (c.settings?.psk ? b64(c.settings.psk) : ""), !!c.settings?.uplinkEnabled, !!c.settings?.downlinkEnabled, c.settings?.moduleSettings?.positionPrecision ?? 0] : [])] : [0]);
    const changed = chs.filter((c) => key(serCfg(s.channelsRaw.get(c.index))) !== key(c));
    const names = chs.filter((c) => c.role !== 0).map((c) => esc(c.settings?.name || (c.index === 0 ? "por defecto" : "Canal " + c.index))).join(", ");
    items.push({ id: "ch", label: `📻 Canales (${chs.filter((c) => c.role !== 0).length}): ${names}`, diff: changed.length > 0, def: changed.length > 0, chs: changed,
      note: changed.length ? `${changed.length} canal(es) distintos de los que tiene ahora la radio. Los canales que la radio tenga y la copia no, se quedan como están.` : "",
      write: () => changed.map((c) => { const m = fromSer(P.Channel.ChannelSchema, c); return () => s.device.setChannel(m); }) });
  }
  if (Array.isArray(data.favoritos)) {
    const seen = new Set();
    const favs = data.favoritos.map((f) => ({ ...f, num: Number(f.num) >>> 0 })).filter((f) => f.num && f.num !== (s.myNum >>> 0) && !seen.has(f.num) && seen.add(f.num));
    const need = favs.filter((f) => { const n = s.nodes.get(f.num); return !n?.fav || (f.publicKey && (!n.pk?.length || b64(n.pk) !== f.publicKey)); });
    if (favs.length) items.push({ id: "favs", label: `⭐ Favoritos (${favs.length}): ${favs.map((f) => esc(f.shortName || f.id || "?")).join(", ")}`, diff: need.length > 0, def: need.length > 0, nums: need.map((f) => f.num),
      note: need.length ? `${need.length} nuevos o con otra clave. Los que la radio no conoce se añaden como contacto (con su clave pública).` : "",
      write: () => need.flatMap((f) => {
        const n = s.nodes.get(f.num), addC = !n || (f.publicKey && (!n.pk?.length || b64(n.pk) !== f.publicKey));
        return [...(addC ? [adminSet(ctx, "addContact", contactOf(f))] : []), adminSet(ctx, "setFavoriteNode", f.num), () => { const node = ctx.getNode?.(f.num); if (node) Object.assign(node, { fav: true, longName: node.longName || f.longName, shortName: node.shortName || f.shortName, userId: node.userId || f.id }); if (node && f.publicKey) node.pk = unb64(f.publicKey); }];
      }) });
  }
  document.querySelector(".bwOverlay")?.remove();
  const ov = document.createElement("div");
  ov.className = "bwOverlay";
  const when = data.exportado ? new Date(data.exportado).toLocaleString() : "?";
  ov.innerHTML = `<div class="bwBox"><button class="small bwClose" style="float:right">✕</button>
    <h3>♻️ Restaurar copia de seguridad</h3>
    <p class="mut">${esc(fname)} · ${data.formato === "cfg" ? "archivo de la <b>app oficial</b>" : "copia"} de <b>${esc(data.usuario?.shortName || data.usuario?.longName || data.nodo || "?")}</b>${data.nodo ? ` (${esc(data.nodo)})` : ""}${data.exportado ? " del " + esc(when) : ""}${data.firmware ? " · fw " + esc(data.firmware) : ""}</p>
    ${other ? `<p class="whyhelp">⚠️ Esta copia es de <b>otra radio</b>${data.nodo ? ` (${esc(data.nodo)})` : ""}. Se puede usar para clonar la configuración, pero no se marcan el nombre, la posición fija ni la seguridad (clave privada).</p>` : ""}
    <p>Marca lo que quieres volver a meter en <b>${esc(ctx.nodeName(s.myNum))}</b>. Lo que ya es igual no se toca.</p>
    <div class="rsList">${items.map((it, i) => (it.diff ? `<label class="frow check rsItem"><span>${it.label} <b class="q y">cambia</b>${it.note ? `<br><small class="mut">${it.note}</small>` : ""}</span><input type="checkbox" data-i="${i}" ${it.def ? "checked" : ""}></label>` : "")).join("") || '<p class="okbox">✅ La radio ya tiene exactamente lo mismo que la copia: no hay nada que restaurar.</p>'}</div>
    ${items.some((it) => !it.diff) ? `<details class="mut"><summary>${items.filter((it) => !it.diff).length} apartados ya son iguales (no se tocan)</summary>${items.filter((it) => !it.diff).map((it) => it.label).join(" · ")}</details>` : ""}
    <p class="btns"><button class="primary rsGo">♻️ Restaurar lo marcado</button> <button class="small rsAll">Marcar todo lo que cambia</button></p>
    <div class="rsOut"></div></div>`;
  document.body.append(ov);
  ov.querySelector(".bwClose").onclick = () => ov.remove();
  const boxes = () => [...ov.querySelectorAll("input[data-i]")];
  ov.querySelector(".rsAll").onclick = () => boxes().forEach((b) => { if (!b.disabled && !(other && items[b.dataset.i].id === "c.security")) b.checked = true; });
  const out = ov.querySelector(".rsOut"), go = ov.querySelector(".rsGo");
  go.onclick = async () => {
    const sel = boxes().filter((b) => b.checked).map((b) => items[b.dataset.i]);
    if (!sel.length) return ctx.toast("No has marcado nada");
    if (!confirm(`Se van a escribir ${sel.length} apartado(s) en la radio y probablemente se reiniciará. ¿Seguir?`)) return;
    go.disabled = true;
    out.innerHTML = `<p>⏳ Enviando a la radio…</p>`;
    try {
      const writes = sel.flatMap((it) => [].concat(it.write()));
      out.innerHTML = `<p>⏳ Enviando a la radio (${writes.length} partes; puede tardar medio minuto)…</p>`;
      await adminBatch(ctx, writes, true, true).catch((e) => { if (!isTimeout(e)) throw e; ctx.addLog("La radio no confirmó alguna parte: se comprueba leyendo la radio"); });
      ctx.addLog(`Copia restaurada: ${sel.map((it) => it.id).join(", ")}`);
    } catch (e) { out.innerHTML = `<p class="whyhelp">❌ No se pudo enviar: ${esc(errText(e))}</p>`; go.disabled = false; return; }
    out.innerHTML = `<p>✅ Enviado. ⏳ Esperando a que la radio vuelva y comprobando…</p>`;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(3000);
    const t0 = Date.now();
    while (!(ctx.state.device && ctx.state.status === 7) && Date.now() - t0 < 90000) await sleep(500);
    const st = ctx.state;
    if (!(st.device && st.status === 7)) { out.innerHTML = `<p class="whyhelp">✅ Enviado, pero la radio no ha vuelto a conectar para comprobarlo. Reconecta y carga otra vez el archivo: solo saldrá lo que falte.</p>`; return; }
    await sleep(1500);
    for (const it of sel) {
      if (it.kind === "c") { delete st.config[it.key]; st.device.getConfig(it.idx).catch(() => {}); }
      if (it.kind === "m") { delete st.moduleConfig[it.key]; st.device.getModuleConfig(it.idx).catch(() => {}); }
      if (it.id === "ch") for (const c of it.chs) { st.channelsRaw.delete(c.index); st.device.getChannel(c.index).catch(() => {}); }
      await sleep(150);
    }
    const okOf = (it) => it.kind === "c" ? (st.config[it.key] ? same(st.config[it.key], it.val) : null)
      : it.kind === "m" ? (st.moduleConfig[it.key] ? same(st.moduleConfig[it.key], it.val) : null)
      : it.id === "ch" ? (it.chs.every((c) => st.channelsRaw.get(c.index)) ? it.chs.every((c) => (st.channelsRaw.get(c.index)?.settings?.name || "") === (c.settings?.name || "") && st.channelsRaw.get(c.index)?.role === c.role) : null)
      : it.id === "favs" ? (it.nums.every((n) => st.nodes.get(n)?.fav) ? true : null)
      : ["canned", "tono", "fixed"].includes(it.id) ? true
      : (st.myUser ? st.myUser.longName === data.usuario.longName && st.myUser.shortName === data.usuario.shortName : null);
    let res = sel.map(okOf);
    for (let k = 0; k < 40 && res.includes(null); k++) { await sleep(300); res = sel.map(okOf); }
    const good = res.filter((r) => r === true).length;
    out.innerHTML = `<p class="${good === sel.length ? "okbox" : "whyhelp"}">${good === sel.length ? "✅ Comprobado: la radio tiene todo lo restaurado." : `⚠️ Comprobado ${good} de ${sel.length}.`}</p>
      <ul>${sel.map((it, i) => `<li>${res[i] === true ? "✅" : res[i] === null ? "❔ no contestó" : "⚠️ distinto"} ${it.label}</li>`).join("")}</ul>`;
    if (good !== sel.length) {
      const b = document.createElement("button");
      b.className = "primary"; b.textContent = "🔁 Repetir lo que falta";
      b.onclick = () => openRestore(ctx, data, fname);
      out.append(b);
    }
    ctx.addLog(`Restauración comprobada: ${good}/${sel.length}`);
    renderConfig(ctx); ctx.renderAll?.();
  };
}

// Pide algo a la propia radio por admin y espera la respuesta (core no expone getRingtone ni el texto de mensajes predefinidos).
function adminAsk(ctx, reqCase, respCase, ms = 6000) {
  const s = ctx.state, d = s.device;
  return new Promise((res) => {
    let off = null;
    const done = (v) => { clearTimeout(t); try { off?.(); } catch {} res(v); };
    const t = setTimeout(() => done(undefined), ms);
    off = d.events.onMeshPacket.subscribe((p) => {
      const dec = p.payloadVariant.case === "decoded" ? p.payloadVariant.value : null;
      if (!dec || dec.portnum !== 6 || (p.from !== s.myNum && p.from !== 0)) return;
      try { const a = fromBinary(P.Admin.AdminMessageSchema, dec.payload); if (a.payloadVariant.case === respCase) done(a.payloadVariant.value); } catch {}
    });
    const req = create(P.Admin.AdminMessageSchema, { payloadVariant: { case: reqCase, value: true } });
    d.sendPacket(toBinary(P.Admin.AdminMessageSchema, req), 6, "self").catch(() => {});
  });
}
const adminSet = (ctx, c, value) => () => ctx.state.device.sendPacket(toBinary(P.Admin.AdminMessageSchema, create(P.Admin.AdminMessageSchema, { payloadVariant: { case: c, value } })), 6, "self");

// Nombre de archivo con el nombre de la radio (largo, o corto si no hay), como hace la app oficial.
export function backupName(ctx, suffix) {
  const s = ctx.state, u = s.myUser || s.nodes.get(s.myNum) || {};
  const clean = (t) => String(t || "").normalize("NFC").replace(/[^\p{L}\p{N}_-]+/gu, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
  const name = clean(u.longName) || clean(u.shortName) || "nodo";
  const d = new Date(), date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return `Meshtastic_${name}_${date}_${suffix}`;
}
export function download(blob, name) {
  if (isNative) return nativeSave(blob, name).catch((e) => alert("No se pudo guardar el archivo: " + (e?.message || e)));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

export async function exportConfig(ctx, fmt = "json") {
  const s = ctx.state;
  ctx.toast("Preparando la copia: leyendo mensajes predefinidos y tono…");
  const [canned, tono] = [await adminAsk(ctx, "getCannedMessageModuleMessagesRequest", "getCannedMessageModuleMessagesResponse"), await adminAsk(ctx, "getRingtoneRequest", "getRingtoneResponse")];
  const me = s.nodes.get(s.myNum) || {};
  const fixed = s.config.position?.fixedPosition && me.lat != null ? { lat: me.lat, lon: me.lon, alt: me.alt ?? 0 } : null;
  const sec = s.config.security || {};
  let name;
  if (fmt === "cfg") {
    // Mismo formato que Configuración de radio › Exportar configuración de la app oficial (DeviceProfile en binario).
    const lc = create(P.LocalOnly.LocalConfigSchema), lmc = create(P.LocalOnly.LocalModuleConfigSchema);
    for (const f of P.LocalOnly.LocalConfigSchema.fields) if (f.message && s.config[f.localName]) lc[f.localName] = s.config[f.localName];
    for (const f of P.LocalOnly.LocalModuleConfigSchema.fields) if (f.message && s.moduleConfig[f.localName]) lmc[f.localName] = s.moduleConfig[f.localName];
    const init = { channelUrl: channelUrl(ctx), config: lc, moduleConfig: lmc };
    if (s.myUser?.longName) init.longName = s.myUser.longName;
    if (s.myUser?.shortName) init.shortName = s.myUser.shortName;
    if (s.myUser) { init.isLicensed = !!s.myUser.isLicensed; if (s.myUser.isUnmessagable !== undefined) init.isUnmessagable = !!s.myUser.isUnmessagable; }
    if (fixed) init.fixedPosition = create(P.Mesh.PositionSchema, { latitudeI: Math.round(fixed.lat * 1e7), longitudeI: Math.round(fixed.lon * 1e7), altitude: Math.round(fixed.alt || 0) });
    if (typeof tono === "string") init.ringtone = tono;
    if (typeof canned === "string") init.cannedMessages = canned;
    const prof = create(P.ClientOnly.DeviceProfileSchema, init);
    name = backupName(ctx, "nodeConfig.cfg");
    download(new Blob([toBinary(P.ClientOnly.DeviceProfileSchema, prof)], { type: "application/octet-stream" }), name);
  } else {
    const data = { exportado: new Date().toISOString(), nodo: ctx.hexId(s.myNum), usuario: serCfg(s.myUser), firmware: s.firmware,
      config: serCfg(s.config), modulos: serCfg(s.moduleConfig), canales: serCfg([...s.channelsRaw.values()]), enlaceCanales: channelUrl(ctx),
      mensajesPredefinidos: canned ?? null, tono: tono ?? null, posicionFija: fixed, favoritos: favList(ctx) };
    name = backupName(ctx, "copia.json");
    download(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), name);
  }
  const priv = sec.privateKey?.length === 32;
  const falta = [!priv && "clave privada", canned === undefined && "mensajes predefinidos", tono === undefined && "tono"].filter(Boolean);
  ctx.toast(falta.length ? `Copia descargada (${name}), pero la radio no dio: ${falta.join(", ")}` : `Copia COMPLETA descargada: ${name} (con claves: guárdala en un sitio seguro)`);
  ctx.addLog(`Copia de seguridad ${fmt.toUpperCase()} ${name}: config ${Object.keys(s.config).length}, módulos ${Object.keys(s.moduleConfig).length}, canales ${s.channelsRaw.size}, clave privada ${priv ? "sí" : "NO"}, predefinidos ${canned === undefined ? "?" : "sí"}, tono ${tono === undefined ? "?" : "sí"}`);
}

// Convierte un .cfg de la app oficial (DeviceProfile) al mismo formato que nuestra copia JSON.
function profileToData(bytes) {
  const pr = fromBinary(P.ClientOnly.DeviceProfileSchema, bytes);
  if (!pr.config && !pr.moduleConfig && !pr.channelUrl && !pr.longName) throw new Error("vacío");
  const config = {}, modulos = {};
  if (pr.config) for (const f of P.LocalOnly.LocalConfigSchema.fields) if (f.message && pr.config[f.localName]) config[f.localName] = serCfg(pr.config[f.localName]);
  if (pr.moduleConfig) for (const f of P.LocalOnly.LocalModuleConfigSchema.fields) if (f.message && pr.moduleConfig[f.localName]) modulos[f.localName] = serCfg(pr.moduleConfig[f.localName]);
  let canales = [];
  if (pr.channelUrl) {
    const { set } = parseMeshUrl(pr.channelUrl);
    if (!config.lora && set.loraConfig) config.lora = serCfg(set.loraConfig);
    canales = Array.from({ length: 8 }, (_, i) => serCfg(create(P.Channel.ChannelSchema, i < set.settings.length ? { index: i, role: i === 0 ? 1 : 2, settings: set.settings[i] } : { index: i, role: 0 })));
  }
  const fp = pr.fixedPosition;
  return {
    formato: "cfg", usuario: pr.longName || pr.shortName ? { longName: pr.longName || "", shortName: pr.shortName || "" } : null,
    config, modulos, canales, enlaceCanales: pr.channelUrl || null,
    mensajesPredefinidos: pr.cannedMessages ?? null, tono: pr.ringtone ?? null,
    posicionFija: fp && (fp.latitudeI || fp.longitudeI) ? { lat: fp.latitudeI / 1e7, lon: fp.longitudeI / 1e7, alt: fp.altitude || 0 } : null,
  };
}

export { humanize };
