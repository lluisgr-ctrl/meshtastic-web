// Exportar e importar los favoritos de la radio (archivo JSON con el nombre de la radio).
// Cada favorito lleva también su enlace de contacto meshtastic.org/v/#…, que entiende la app oficial.
import { create, toBinary } from "@bufbuild/protobuf";
import { Protobuf as P } from "@meshtastic/core";
import { b64, unb64 } from "./protoform.js";
import { backupName, download, channelUrl } from "./advanced.js";
import { parseMeshUrl, openQrImport } from "./qrchannels.js";

const hexId = (num) => "!" + (num >>> 0).toString(16).padStart(8, "0");
const b64url = (u8) => b64(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function contactOf(f) {
  return create(P.Admin.SharedContactSchema, {
    nodeNum: f.num >>> 0,
    user: create(P.Mesh.UserSchema, { id: f.id || hexId(f.num), longName: f.longName || "", shortName: f.shortName || "", hwModel: f.hwModel || 0, role: f.role || 0, publicKey: f.publicKey ? unb64(f.publicKey) : new Uint8Array() }),
  });
}
const contactUrl = (f) => "https://meshtastic.org/v/#" + b64url(toBinary(P.Admin.SharedContactSchema, contactOf(f)));

export function exportFavorites(ctx) {
  const s = ctx.state;
  if (!s.myNum) return ctx.toast("Conecta una radio primero");
  const favs = [...s.nodes.values()].filter((n) => n.fav && n.num !== s.myNum);
  const me = s.myUser || s.nodes.get(s.myNum) || {}, meNode = s.nodes.get(s.myNum) || {};
  // La propia radio va primero: al importar el archivo en otra radio, también queda como favorita.
  const myPk = s.config?.security?.publicKey?.length ? s.config.security.publicKey : me.publicKey?.length ? me.publicKey : meNode.pk;
  const self = { num: s.myNum >>> 0, id: me.id || meNode.userId || hexId(s.myNum), longName: me.longName || meNode.longName || "", shortName: me.shortName || meNode.shortName || "", hwModel: me.hwModel || meNode.hwModel || 0, role: me.role || meNode.role || 0, publicKey: myPk?.length ? b64(myPk) : null, propia: true };
  const list = [self, ...favs.map((n) => ({ num: n.num >>> 0, id: n.userId || hexId(n.num), longName: n.longName || "", shortName: n.shortName || "", hwModel: n.hwModel || 0, role: n.role || 0, publicKey: n.pk?.length ? b64(n.pk) : null }))];
  for (const f of list) f.enlace = contactUrl(f);
  const data = { tipo: "meshtastic-favoritos", version: 1, exportado: new Date().toISOString(), radio: { nodo: hexId(s.myNum), nombre: me.longName || "", corto: me.shortName || "" }, favoritos: list };
  const name = backupName(ctx, "favoritos.json");
  download(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), name);
  const sinClave = list.filter((f) => !f.publicKey).length;
  ctx.toast(`⭐ ${favs.length} favoritos + esta radio exportados: ${name}${sinClave ? ` (${sinClave} sin clave pública conocida)` : ""}`);
  ctx.addLog?.(`Favoritos exportados (${list.length}) a ${name}`);
}

// Favoritos de la radio conectada (sin ella misma), para meterlos en la copia de seguridad.
export function favList(ctx) {
  const s = ctx.state;
  return [...s.nodes.values()].filter((n) => n.fav && n.num !== s.myNum).map((n) => ({ num: n.num >>> 0, id: n.userId || hexId(n.num), longName: n.longName || "", shortName: n.shortName || "", hwModel: n.hwModel || 0, role: n.role || 0, publicKey: n.pk?.length ? b64(n.pk) : null }));
}

// Lee un archivo de favoritos de esta app, o cualquier texto con enlaces de contacto meshtastic.org/v/#…
function parseFavFile(text) {
  let data = null;
  try { data = JSON.parse(text); } catch {}
  if (data && Array.isArray(data.favoritos)) {
    return { from: data.radio, list: data.favoritos.filter((f) => Number.isFinite(Number(f.num))).map((f) => ({ ...f, num: Number(f.num) >>> 0 })) };
  }
  const links = String(text).match(/https?:\/\/meshtastic\.org\/v\/?#[A-Za-z0-9_\-+/=]+/g) || [];
  const list = [];
  for (const l of links) {
    try {
      const r = parseMeshUrl(l);
      if (r.kind !== "contact") continue;
      const u = r.contact.user || {};
      list.push({ num: r.contact.nodeNum >>> 0, id: u.id || hexId(r.contact.nodeNum), longName: u.longName || "", shortName: u.shortName || "", hwModel: u.hwModel || 0, role: u.role || 0, publicKey: u.publicKey?.length ? b64(u.publicKey) : null });
    } catch {}
  }
  if (!list.length) throw new Error("no hay favoritos");
  return { from: null, list };
}

export async function importFavoritesFile(ctx, file) {
  let parsed;
  try { parsed = parseFavFile(await file.text()); } catch { return ctx.toast("Ese archivo no tiene favoritos (se espera un …_favoritos.json o enlaces meshtastic.org/v/#…)"); }
  openFavImport(ctx, parsed, file.name);
}

function openFavImport(ctx, { from, list }, fname) {
  const s = ctx.state, esc = ctx.esc;
  const seen = new Set();
  const items = list.filter((f) => f.num !== s.myNum && !seen.has(f.num) && seen.add(f.num)).map((f) => {
    const n = s.nodes.get(f.num);
    // Clave distinta de la que guarda la radio: se importa para corregirla (clave vieja = privados con «fallo de cifrado»).
    const keyDiff = !!(n && f.publicKey && n.pk?.length && b64(n.pk) !== f.publicKey);
    return { f, known: !!n, already: !!n?.fav && !keyDiff, keyDiff };
  });
  document.querySelector(".bwOverlay")?.remove();
  const ov = document.createElement("div");
  ov.className = "bwOverlay";
  const state = (it) => (it.keyDiff ? '<b class="q y">🔑 clave distinta: se corrige</b>' : it.already ? '<span class="q g">ya es favorito</span>' : it.known ? '<b class="q y">nuevo favorito</b>' : '<b class="q y">no está en la radio: se añade como contacto</b>');
  ov.innerHTML = `<div class="bwBox"><button class="small bwClose" style="float:right">✕</button>
    <h3>⭐ Importar favoritos</h3>
    <p class="mut">${esc(fname)}${from ? ` · de <b>${esc(from.corto || from.nombre || from.nodo || "?")}</b>` : ""} · ${items.length} favoritos</p>
    <p>Marca los que quieres como favoritos en <b>${esc(ctx.nodeName(s.myNum))}</b>.</p>
    <div class="rsList">${items.map((it, i) => `<label class="frow check rsItem"><span><b>${esc(it.f.shortName || "?")}</b> ${esc(it.f.longName || "")} <small class="mut">${esc(it.f.id || hexId(it.f.num))}${it.f.publicKey ? " · 🔐" : ""}${it.f.propia ? " · 📡 radio que exportó" : ""}</small> ${state(it)}</span><input type="checkbox" data-i="${i}" ${it.already ? "" : "checked"}></label>`).join("") || "<p>No hay favoritos que importar.</p>"}</div>
    <p class="btns"><button class="primary fvGo">⭐ Añadir a favoritos</button> <button class="small fvAll">Marcar todos</button></p>
    <div class="rsOut"></div></div>`;
  document.body.append(ov);
  ov.querySelector(".bwClose").onclick = () => ov.remove();
  const boxes = () => [...ov.querySelectorAll("input[data-i]")];
  ov.querySelector(".fvAll").onclick = () => boxes().forEach((b) => (b.checked = true));
  const out = ov.querySelector(".rsOut"), go = ov.querySelector(".fvGo");
  go.onclick = async () => {
    // Basta con estar enlazada y saber su número: una radio nueva (pocos nodos) o por WiFi puede tardar en llegar a «Lista».
    if (!s.device || !s.myNum || s.status < 5) return ctx.toast("Conecta una radio primero");
    const sel = boxes().filter((b) => b.checked).map((b) => items[b.dataset.i]);
    if (!sel.length) return ctx.toast("No has marcado ninguno");
    go.disabled = true;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // Por WiFi la radio a veces no contesta (o un envío se pierde si tarda): cada orden espera como mucho 10 s y se repite una vez,
    // en vez de quedarse 1 minuto por favorito esperando una confirmación que no llega.
    const once = (pv) => Promise.race([
      s.device.sendPacket(toBinary(P.Admin.AdminMessageSchema, create(P.Admin.AdminMessageSchema, { payloadVariant: pv })), P.Portnums.PortNum.ADMIN_APP, "self"),
      sleep(10e3).then(() => { throw new Error("sin respuesta"); }),
    ]);
    const send = async (pv) => { try { await once(pv); } catch (e) { await sleep(500); await once(pv); } };
    const res = [];
    for (const [k, it] of sel.entries()) {
      out.innerHTML = `<p>⏳ ${k + 1} de ${sel.length}: ${esc(it.f.shortName || it.f.id)}…</p>`;
      try {
        // Si la radio no lo conoce (o le falta la clave), primero se añade como contacto, como hace el QR de contacto.
        const n = s.nodes.get(it.f.num);
        if (!n || it.keyDiff || (!n.pk?.length && it.f.publicKey)) await send({ case: "addContact", value: contactOf(it.f) });
        await send({ case: "setFavoriteNode", value: it.f.num });
        const node = ctx.getNode(it.f.num);
        Object.assign(node, { fav: true, longName: node.longName || it.f.longName, shortName: node.shortName || it.f.shortName, userId: node.userId || it.f.id, hwModel: node.hwModel || it.f.hwModel });
        if (it.f.publicKey && (it.keyDiff || !node.pk?.length)) node.pk = unb64(it.f.publicKey);
        res.push(true);
      } catch (e) { res.push(false); }
      await sleep(200);
    }
    const ok = res.filter(Boolean).length;
    out.innerHTML = `<p class="${ok === sel.length ? "okbox" : "whyhelp"}">${ok === sel.length ? `✅ ${ok} favoritos añadidos.` : `⚠️ La radio confirmó ${ok} de ${sel.length}.`}</p>
      <ul>${sel.map((it, i) => `<li>${res[i] ? "✅" : "⚠️ sin confirmar"} ${esc(it.f.shortName || "")} ${esc(it.f.longName || "")}</li>`).join("")}</ul>`;
    ctx.addLog?.(`Favoritos importados: ${ok}/${sel.length} desde ${fname}`);
    go.disabled = false;
    ctx.renderAll();
  };
}

// ---------- Canales a archivo ----------
export function exportChannels(ctx) {
  const s = ctx.state;
  const chs = [...s.channelsRaw.values()].filter((c) => c.role !== 0).sort((a, b) => a.index - b.index);
  if (!s.myNum || !chs.length) return ctx.toast("Conecta una radio primero (y espera a que lleguen sus canales)");
  const lora = s.config?.lora || s.lora;
  const me = s.myUser || s.nodes.get(s.myNum) || {};
  const data = {
    tipo: "meshtastic-canales", version: 1, exportado: new Date().toISOString(), radio: { nodo: hexId(s.myNum), nombre: me.longName || "", corto: me.shortName || "" },
    canales: chs.map((c) => ({ indice: c.index, rol: c.role === 1 ? "principal" : "secundario", nombre: c.settings?.name || "", clave: c.settings?.psk?.length ? b64(c.settings.psk) : "",
      subidaMqtt: !!c.settings?.uplinkEnabled, bajadaMqtt: !!c.settings?.downlinkEnabled, precisionPosicion: c.settings?.moduleSettings?.positionPrecision ?? 0 })),
    radioLora: lora ? { region: P.Config.Config_LoRaConfig_RegionCode[lora.region] || lora.region, preset: lora.usePreset ? P.Config.Config_LoRaConfig_ModemPreset[lora.modemPreset] : "personalizado" } : null,
    enlace: channelUrl(ctx),
  };
  const name = backupName(ctx, "canales.json");
  download(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), name);
  ctx.toast(`📻 ${chs.length} canales exportados con sus claves: ${name} (guárdalo en un sitio seguro)`);
  ctx.addLog?.(`Canales exportados (${chs.length}) a ${name}`);
}

// Lee un …_canales.json (o cualquier texto con un enlace meshtastic.org/e/#…) y abre la pantalla de elegir canales.
export async function importChannelsFile(ctx, file) {
  const text = await file.text();
  let url = null, from = null;
  try { const d = JSON.parse(text); url = d.enlace || null; from = d.radio?.corto || d.radio?.nombre || null; } catch {}
  if (!url) url = (text.match(/https?:\/\/meshtastic\.org\/e\/?[^\s"']*#[A-Za-z0-9_\-+/=]+/) || [])[0];
  if (!url) return ctx.toast("Ese archivo no tiene canales (se espera un …_canales.json o un enlace meshtastic.org/e/#…)");
  try { if (parseMeshUrl(url).kind !== "channels") throw 0; } catch { return ctx.toast("El enlace de canales del archivo no es válido"); }
  openQrImport(ctx, { url, title: from ? "de " + from : file.name });
}
