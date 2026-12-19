// Leer un código QR de Meshtastic (cámara, imagen o enlace pegado) y añadir a la radio:
//  - canales:  https://meshtastic.org/e/#<ChannelSet en base64url>   (se eligen cuáles añadir)
//  - contacto: https://meshtastic.org/v/#<SharedContact en base64url> (se añade como favorito)
import jsQR from "jsqr";
import { create, fromBinary, toBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";

const P = Protobuf;
const PresetE = P.Config.Config_LoRaConfig_ModemPreset;
const RegionE = P.Config.Config_LoRaConfig_RegionCode;
const PRESET_ES = { LONG_FAST: "Long Fast", LONG_SLOW: "Long Slow", LONG_MODERATE: "Long Moderate", VERY_LONG_SLOW: "Very Long Slow", MEDIUM_FAST: "Medium Fast", MEDIUM_SLOW: "Medium Slow", SHORT_FAST: "Short Fast", SHORT_SLOW: "Short Slow", SHORT_TURBO: "Short Turbo", LONG_TURBO: "Long Turbo" };

const b64 = (u8) => btoa(String.fromCharCode(...(u8 || [])));
function unb64url(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
  while (s.length % 4) s += "=";
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

// Interpreta el texto de un QR o un enlace. Devuelve { kind: "channels", set, add } o { kind: "contact", contact }.
export function parseMeshUrl(text) {
  const t = String(text || "").trim();
  const m = t.match(/meshtastic\.org\/([ev])\/?(\?[^#]*)?#(.+)$/i);
  if (!m) throw new Error("No es un código de Meshtastic (se espera un enlace meshtastic.org/e/#… o /v/#…)");
  const bytes = unb64url(m[3]);
  if (m[1].toLowerCase() === "e") {
    const set = fromBinary(P.AppOnly.ChannelSetSchema, bytes);
    if (!set.settings.length) throw new Error("El código no trae canales");
    return { kind: "channels", set, add: /add=true/i.test(m[2] || "") };
  }
  const contact = fromBinary(P.Admin.SharedContactSchema, bytes);
  if (!contact.nodeNum) throw new Error("El código de contacto no trae nodo");
  return { kind: "contact", contact };
}

const presetName = (l) => (l ? (l.usePreset === false ? "personalizado" : PRESET_ES[PresetE[l.modemPreset]] || PresetE[l.modemPreset] || "?") : "?");
const regionName = (l) => (l ? RegionE[l.region] || "?" : "?");
function keyText(psk) {
  const n = psk?.length || 0;
  if (!n) return "🔓 sin cifrar";
  if (n === 1) return psk[0] === 1 ? "🔑 clave pública por defecto" : "🔑 clave simple " + psk[0];
  return `🔐 clave propia ${n * 8} bits`;
}
const sameKey = (a, b) => b64(a) === b64(b);
// Nombre real de un canal sin nombre: el del preset (p. ej. "LongFast"), como hace el firmware.
const presetId = (l) => (PresetE[l?.modemPreset ?? 0] || "LONG_FAST").toLowerCase().replace(/(^|_)(\w)/g, (_m, _u, c) => c.toUpperCase());
const effName = (st, l) => st?.name || presetId(l);
const chName = (st, i, lora) => st.name || (i === 0 ? presetName(lora) + " (por defecto)" : "Canal " + i);

// ---------- Lectura del QR ----------
let detector;
async function decodeFrame(src, w, h, canvas) {
  if ("BarcodeDetector" in window) {
    try {
      detector ||= new window.BarcodeDetector({ formats: ["qr_code"] });
      const r = await detector.detect(src);
      if (r[0]?.rawValue) return r[0].rawValue;
      return null;
    } catch { detector = null; }
  }
  if (!w || !h) return null;
  const sc = Math.min(1, 1000 / Math.max(w, h));
  canvas.width = Math.round(w * sc); canvas.height = Math.round(h * sc);
  const c2 = canvas.getContext("2d", { willReadFrequently: true });
  c2.drawImage(src, 0, 0, canvas.width, canvas.height);
  const img = c2.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" })?.data || null;
}

export function openQrImport(ctx, opts = {}) {
  ctx.q(".qrmodal")?.remove();
  const el = document.createElement("div");
  el.className = "rmodal qrmodal";
  el.innerHTML = `<div class="rbox">
    <div class="rhead"><b>📷 Añadir canales desde un QR</b><span style="flex:1"></span><button class="small qclose">✕</button></div>
    <div class="rbody">
      <div class="qscan">
        <p class="mut">Apunta la cámara al QR de canales de Meshtastic (el de <i>Compartir canales</i> de la app oficial), o a un QR de contacto para añadirlo a favoritos.</p>
        <div class="qcam"><video playsinline muted></video><div class="qframe"></div></div>
        <p class="btns"><button class="small qcamBtn">📷 Usar cámara</button> <button class="small qimgBtn">🖼️ Elegir imagen del QR</button>
          <input type="file" class="qimg" accept="image/*" hidden></p>
        <p class="qpaste"><input class="mono qurl" placeholder="…o pega aquí el enlace https://meshtastic.org/e/#…"> <button class="small qgo">Leer</button></p>
        <p class="qmsg mut"></p>
      </div>
      <div class="qres"></div>
    </div></div>`;
  ctx.root.append(el);
  const video = el.querySelector("video"), canvas = document.createElement("canvas"), msg = el.querySelector(".qmsg");
  let stream = null, stop = false;
  const stopCam = () => { stop = true; stream?.getTracks().forEach((t) => t.stop()); stream = null; el.querySelector(".qcam").classList.remove("on"); };
  const close = () => { stopCam(); el.remove(); };
  el.querySelector(".qclose").onclick = close;
  el.addEventListener("click", (e) => { if (e.target === el) close(); });

  const got = (text) => {
    let r;
    try { r = parseMeshUrl(text); } catch (e) { msg.textContent = "⚠️ " + e.message; return false; }
    stopCam();
    el.querySelector(".qscan").hidden = true;
    if (r.kind === "channels") showChannels(ctx, el, r, close); else showContact(ctx, el, r.contact, close);
    return true;
  };

  async function startCam() {
    if (!navigator.mediaDevices?.getUserMedia) { msg.textContent = "Este navegador no deja usar la cámara aquí. Elige una imagen del QR o pega el enlace."; return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    } catch (e) { msg.textContent = "No se pudo abrir la cámara (" + (e.name === "NotAllowedError" ? "permiso denegado" : e.message) + "). Elige una imagen o pega el enlace."; return; }
    stop = false;
    video.srcObject = stream;
    await video.play().catch(() => {});
    el.querySelector(".qcam").classList.add("on");
    msg.textContent = "Buscando un QR…";
    const tick = async () => {
      if (stop || !el.isConnected) return stopCam();
      if (video.readyState >= 2) {
        const t = await decodeFrame(video, video.videoWidth, video.videoHeight, canvas).catch(() => null);
        if (t && got(t)) return;
      }
      setTimeout(tick, 250);
    };
    tick();
  }
  el.querySelector(".qcamBtn").onclick = () => (stream ? stopCam() : startCam());
  el.querySelector(".qimgBtn").onclick = () => el.querySelector(".qimg").click();
  el.querySelector(".qimg").onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = "";
    if (!f) return;
    try {
      const bmp = await createImageBitmap(f);
      const t = await decodeFrame(bmp, bmp.width, bmp.height, canvas);
      if (!t) msg.textContent = "⚠️ No se encontró ningún QR en la imagen.";
      else got(t);
    } catch (err) { msg.textContent = "⚠️ No se pudo leer la imagen: " + err.message; }
  };
  const go = () => got(el.querySelector(".qurl").value);
  el.querySelector(".qgo").onclick = go;
  el.querySelector(".qurl").addEventListener("keydown", (e) => e.key === "Enter" && go());
  // Desde un archivo de canales: se salta la cámara y se va directo a elegir canales.
  if (opts.url) { el.querySelector(".rhead b").textContent = "📻 Importar canales" + (opts.title ? " · " + opts.title : ""); if (got(opts.url)) return; }
  // En el móvil se abre la cámara directamente.
  else if (matchMedia("(pointer: coarse)").matches) startCam();
}

// ---------- Canales ----------
function showChannels(ctx, el, r, close) {
  const s = ctx.state, lora = r.set.loraConfig, myLora = s.config?.lora;
  const mine = [...(s.channelsRaw?.values() || [])].filter((c) => c.role !== 0);
  const has = (st) => mine.some((c) => effName(c.settings, myLora) === effName(st, lora) && sameKey(c.settings?.psk, st.psk));
  const loraDiff = lora && myLora && (lora.region !== myLora.region || presetName(lora) !== presetName(myLora));
  const box = el.querySelector(".qres");
  box.innerHTML = `<h4>Canales del QR (${r.set.settings.length})</h4>
    <p class="mut">Radio del QR: ${regionName(lora)} · ${presetName(lora)}${myLora ? ` — tu radio: ${regionName(myLora)} · ${presetName(myLora)}` : ""}</p>
    ${loraDiff ? `<p class="qwarn">⚠️ Tu radio usa otra región o preset. Si solo añades canales, no oirás a ese grupo hasta que coincidan (elige «Reemplazar todo» para copiarlo también).</p>` : ""}
    <div class="qlist">${r.set.settings.map((st, i) => {
      const dup = has(st);
      return `<label class="rk"><input type="checkbox" data-i="${i}" ${dup ? "" : "checked"}> <b>${ctx.esc(chName(st, i, lora))}</b> <small class="mut">${keyText(st.psk)}${st.uplinkEnabled || st.downlinkEnabled ? " · MQTT" : ""}${dup ? " · ya está en tu radio" : ""}</small></label>`;
    }).join("")}</div>
    <p><label class="check"><input type="radio" name="qmode" value="add" checked> Añadir los elegidos a los huecos libres (tus canales se quedan)</label>
       <label class="check"><input type="radio" name="qmode" value="replace"> Reemplazar todos mis canales y la región/preset por los del QR</label></p>
    <p class="btns"><button class="small primary qapply">➕ Añadir a la radio</button> <button class="small qagain">Leer otro QR</button></p>
    <p class="qmsg2 mut"></p>`;
  const msg2 = box.querySelector(".qmsg2");
  box.querySelector(".qagain").onclick = () => { close(); openQrImport(ctx); };
  box.querySelectorAll('[name="qmode"]').forEach((x) => (x.onchange = () => {
    const rep = box.querySelector('[name="qmode"]:checked').value === "replace";
    box.querySelectorAll(".qlist input").forEach((c) => { c.disabled = rep; if (rep) c.checked = true; });
    box.querySelector(".qapply").textContent = rep ? "♻️ Reemplazar en la radio" : "➕ Añadir a la radio";
  }));
  box.querySelector(".qapply").onclick = async () => {
    if (!ctx.ready()) return (msg2.textContent = "⚠️ Conecta una radio primero (estado Lista).");
    const replace = box.querySelector('[name="qmode"]:checked').value === "replace";
    const picked = [...box.querySelectorAll(".qlist input:checked")].map((c) => r.set.settings[Number(c.dataset.i)]);
    if (!picked.length) return (msg2.textContent = "Elige al menos un canal.");
    let plan;
    if (replace) {
      if (!confirm("Se borrarán tus canales actuales y se pondrán los del QR (y su región/preset). ¿Seguir?")) return;
      plan = [];
      for (let i = 0; i < 8; i++) plan.push(create(P.Channel.ChannelSchema, { index: i, role: i < picked.length ? (i === 0 ? 1 : 2) : 0, settings: picked[i] || create(P.Channel.ChannelSettingsSchema) }));
    } else {
      const free = [];
      for (let i = 1; i < 8; i++) if (!s.channelsRaw?.get(i) || s.channelsRaw.get(i).role === 0) free.push(i);
      if (picked.length > free.length) return (msg2.textContent = `⚠️ Solo hay ${free.length} hueco(s) libre(s) en tu radio (máximo 8 canales). Desmarca alguno o usa «Reemplazar».`);
      // Un canal sin nombre como secundario se queda con el nombre del preset, para que siga siendo el mismo canal.
      plan = picked.map((st, k) => create(P.Channel.ChannelSchema, { index: free[k], role: 2, settings: st.name ? st : { ...st, name: effName(st, lora) } }));
    }
    const btn = box.querySelector(".qapply");
    btn.disabled = true; msg2.textContent = "Guardando en la radio…";
    try {
      const d = s.device, ps = [d.beginEditSettings()];
      for (const nc of plan) ps.push(d.setChannel(nc));
      if (replace && lora) ps.push(d.setConfig(create(P.Config.ConfigSchema, { payloadVariant: { case: "lora", value: lora } })));
      ps.push(d.commitEditSettings());
      const res = await Promise.allSettled(ps);
      const bad = res.find((x) => x.status === "rejected");
      if (bad) throw bad.reason;
      for (const nc of plan) {
        s.channelsRaw?.set(nc.index, nc);
        if (nc.role === 0) s.channels.delete(nc.index);
        else s.channels.set(nc.index, { index: nc.index, role: nc.role, name: nc.settings?.name || (nc.index === 0 ? "General" : "Canal " + nc.index) });
      }
      if (replace && lora) s.config.lora = lora;
      const names = plan.filter((c) => c.role).map((c) => `${c.index}: ${c.settings?.name || "(por defecto)"}`).join(", ");
      ctx.toast(replace ? "Canales reemplazados ✓" : `Añadido ✓ ${names}`);
      ctx.addLog?.((replace ? "Canales reemplazados desde QR: " : "Canales añadidos desde QR: ") + names);
      close();
      ctx.renderAll();
    } catch (e) {
      btn.disabled = false;
      msg2.textContent = "⚠️ La radio no confirmó: " + (e?.message || (e?.error !== undefined ? P.Mesh.Routing_Error[e.error] : String(e)));
    }
  };
}

// ---------- Contacto ----------
function showContact(ctx, el, c, close) {
  const s = ctx.state, u = c.user || {};
  const id = "!" + (c.nodeNum >>> 0).toString(16).padStart(8, "0");
  const box = el.querySelector(".qres");
  box.innerHTML = `<h4>Contacto del QR</h4>
    <p><b>${ctx.esc(u.longName || id)}</b> ${u.shortName ? `(${ctx.esc(u.shortName)})` : ""} <small class="mut">${id}${u.publicKey?.length ? " · 🔐 con clave pública (privados cifrados)" : ""}</small></p>
    <p class="btns"><button class="small primary qapply">★ Añadir a favoritos de la radio</button> <button class="small qagain">Leer otro QR</button></p>
    <p class="qmsg2 mut"></p>`;
  const msg2 = box.querySelector(".qmsg2");
  box.querySelector(".qagain").onclick = () => { close(); openQrImport(ctx); };
  box.querySelector(".qapply").onclick = async () => {
    if (!ctx.ready()) return (msg2.textContent = "⚠️ Conecta una radio primero (estado Lista).");
    const send = (pv) => s.device.sendPacket(toBinary(P.Admin.AdminMessageSchema, create(P.Admin.AdminMessageSchema, { payloadVariant: pv })), P.Portnums.PortNum.ADMIN_APP, "self");
    try {
      await send({ case: "addContact", value: c });
      await send({ case: "setFavoriteNode", value: c.nodeNum });
      const n = ctx.getNode ? ctx.getNode(c.nodeNum >>> 0) : null;
      if (n) Object.assign(n, { fav: true, longName: n.longName || u.longName, shortName: n.shortName || u.shortName });
      ctx.toast(`★ ${u.longName || id} añadido a favoritos`);
      close();
      ctx.renderAll();
    } catch (e) {
      msg2.textContent = "⚠️ La radio no confirmó: " + (e?.message || String(e));
    }
  };
}
