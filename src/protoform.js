// Formulario genérico a partir del descriptor de un mensaje protobuf.
// Así el modo Advanced muestra TODAS las opciones que trae el firmware sin escribirlas a mano.
import { create, clone } from "@bufbuild/protobuf";
import { helpButton } from "./help.js";

const INT64 = new Set([3, 4, 6, 16, 18]);
const FLOAT = new Set([1, 2]);
const BOOL = 8, STRING = 9, BYTES = 12;

// Textos de ayuda en español para los campos más usados. El resto muestra su nombre técnico.
const LABELS = {
  role: "Rol del nodo", rebroadcastMode: "Modo de retransmisión", nodeInfoBroadcastSecs: "Anunciar nodo cada (s)",
  region: "Región", modemPreset: "Preset de módem", usePreset: "Usar preset", hopLimit: "Límite de saltos",
  txEnabled: "Transmisión activada", txPower: "Potencia TX (dBm, 0 = máx.)", channelNum: "Slot de frecuencia",
  bandwidth: "Ancho de banda (kHz)", spreadFactor: "Spreading factor", codingRate: "Coding rate",
  positionBroadcastSecs: "Enviar posición cada (s)", positionBroadcastSmartEnabled: "Posición inteligente",
  fixedPosition: "Posición fija", gpsMode: "Modo GPS", gpsUpdateInterval: "Actualizar GPS cada (s)",
  enabled: "Activado", mode: "Modo", fixedPin: "PIN fijo", screenOnSecs: "Pantalla encendida (s)",
  isPowerSaving: "Ahorro de energía", lsSecs: "Light sleep (s)", wifiEnabled: "WiFi", wifiSsid: "Red WiFi",
  wifiPsk: "Contraseña WiFi", ethEnabled: "Ethernet", ntpServer: "Servidor NTP", address: "Servidor",
  username: "Usuario", password: "Contraseña", encryptionEnabled: "Cifrado", jsonEnabled: "JSON",
  root: "Tema raíz", deviceUpdateInterval: "Telemetría dispositivo cada (s)",
  environmentUpdateInterval: "Telemetría ambiental cada (s)", environmentMeasurementEnabled: "Sensores ambientales",
  uplinkEnabled: "Subida a MQTT (uplink)", downlinkEnabled: "Bajada de MQTT (downlink)", name: "Nombre", psk: "Clave (PSK)",
  proxyToClientEnabled: "MQTT por el móvil (proxy)", tlsEnabled: "TLS", mapReportingEnabled: "Informar al mapa",
  serialEnabled: "Consola serie", tzdef: "Zona horaria (POSIX)", ledHeartbeatDisabled: "Desactivar LED de latido",
};

export function humanize(name) {
  return LABELS[name] || name.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());
}

const b64 = (u8) => btoa(String.fromCharCode(...(u8 || [])));
const unb64 = (s) => Uint8Array.from(atob(s.trim()), (c) => c.charCodeAt(0));

// Pinta los campos de `value` (instancia de `schema`) dentro de `root`.
export function renderForm(root, schema, value, opts = {}) {
  const readOnly = new Set(opts.readOnly || []);
  for (const f of schema.fields) {
    if (f.oneof) continue; // los oneof internos casi no se usan en la config
    const cur = value[f.localName];
    const row = document.createElement("label");
    row.className = "frow";
    const lab = document.createElement("span");
    lab.textContent = humanize(f.localName);
    lab.title = f.name;
    let input;

    if (f.fieldKind === "message") {
      const fs = document.createElement("fieldset");
      fs.className = "sub";
      fs.innerHTML = `<legend>${humanize(f.localName)}</legend>`;
      fs.dataset.field = f.localName;
      renderForm(fs, f.message, cur || create(f.message), { readOnly: opts.readOnly, path: f.localName });
      const hb = helpButton((opts.path ? opts.path + "." : "") + f.localName);
      if (hb) { fs.querySelector("legend").append(" ", hb[0]); fs.querySelector("legend").after(hb[1]); }
      root.append(fs);
      continue;
    } else if (f.fieldKind === "enum") {
      input = document.createElement("select");
      const vals = enumValues(f.enum);
      for (const v of vals) input.add(new Option(v.name, v.number, false, v.number === cur));
      if (cur != null && !vals.some((v) => v.number === cur)) input.add(new Option("Valor " + cur, cur, false, true));
      input.dataset.kind = "enum";
    } else if (f.fieldKind === "list" && f.listKind === "scalar") {
      input = document.createElement("input");
      input.value = (cur || []).map((x) => (f.scalar === BYTES ? b64(x) : String(x))).join(", ");
      input.placeholder = "valores separados por comas";
      input.dataset.kind = "list";
      input.dataset.scalar = f.scalar;
    } else if (f.fieldKind === "scalar") {
      input = document.createElement("input");
      if (f.scalar === BOOL) { input.type = "checkbox"; input.checked = !!cur; row.classList.add("check"); }
      else if (f.scalar === STRING) input.value = cur ?? "";
      else if (f.scalar === BYTES) { input.value = b64(cur); input.className = "mono"; }
      else { input.type = "number"; input.step = FLOAT.has(f.scalar) ? "any" : "1"; input.value = String(cur ?? 0); }
      input.dataset.kind = "scalar";
      input.dataset.scalar = f.scalar;
      if (/password|psk|privateKey/i.test(f.localName)) input.type = "password";
    } else continue; // listas de mensajes y mapas: no editables aquí

    input.dataset.field = f.localName;
    if (readOnly.has(f.localName)) input.disabled = true;
    row.append(lab, input);
    root.append(row);
    const hb = helpButton((opts.path ? opts.path + "." : "") + f.localName, f.fieldKind === "enum" ? f.enum : null);
    if (hb) { lab.append(" ", hb[0]); root.append(hb[1]); }
  }
}

// Lee el formulario y devuelve una copia de `value` con los cambios.
export function readForm(root, schema, value) {
  const out = value ? clone(schema, value) : create(schema);
  for (const el of root.children) {
    const input = el.matches("fieldset.sub") ? el : el.querySelector("[data-field]");
    if (!input) continue;
    const name = input.dataset.field;
    const f = schema.fields.find((x) => x.localName === name);
    if (!f || input.disabled) continue;
    if (el.matches("fieldset.sub")) { out[name] = readForm(el, f.message, out[name]); continue; }
    if (input.dataset.kind === "enum") out[name] = Number(input.value);
    else if (input.dataset.kind === "list") {
      const parts = input.value.split(",").map((s) => s.trim()).filter(Boolean);
      out[name] = parts.map((p) => parseScalar(Number(input.dataset.scalar), p));
    } else if (f.scalar === BOOL) out[name] = input.checked;
    else out[name] = parseScalar(f.scalar, input.value);
  }
  return out;
}

function parseScalar(t, s) {
  if (t === STRING) return s;
  if (t === BYTES) return s.trim() ? unb64(s) : new Uint8Array();
  if (INT64.has(t)) return BigInt(Math.trunc(Number(s) || 0));
  if (FLOAT.has(t)) return Number(s) || 0;
  return Math.trunc(Number(s) || 0);
}

export { b64, unb64 };

// Valores que el firmware ya tiene y la librería @meshtastic/core 2.6.7 todavía no (p. ej. rol CLIENT_BASE = 12, firmware 2.7).
export const EXTRA_ENUM = { "meshtastic.Config.DeviceConfig.Role": [{ name: "CLIENT_BASE", number: 12 }] };
export const enumValues = (e) => [...e.values, ...(EXTRA_ENUM[e.typeName] || []).filter((x) => !e.values.some((v) => v.number === x.number))];
