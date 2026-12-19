// Exportar e importar los favoritos de la radio (archivo JSON con el nombre de la radio).
// Cada favorito lleva también su enlace de contacto meshtastic.org/v/#…, que entiende la app oficial.
import { create, toBinary } from "@bufbuild/protobuf";
import { Protobuf as P } from "@meshtastic/core";
import { b64, unb64 } from "./protoform.js";
import { backupName, download } from "./advanced.js";
import { parseMeshUrl } from "./qrchannels.js";

const hexId = (num) => "!" + (num >>> 0).toString(16).padStart(8, "0");
const b64url = (u8) => b64(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function contactOf(f) {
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
  if (!favs.length) return ctx.toast("Esta radio no tiene favoritos (márcalos con ☆ en Nodos/Personas)");
  const list = favs.map((n) => {
    const f = { num: n.num >>> 0, id: n.userId || hexId(n.num), longName: n.longName || "", shortName: n.shortName || "", hwModel: n.hwModel || 0, role: n.role || 0, publicKey: n.pk?.length ? b64(n.pk) : null };
    f.enlace = contactUrl(f);
    return f;
  });
  const me = s.myUser || s.nodes.get(s.myNum) || {};
  const data = { tipo: "meshtastic-favoritos", version: 1, exportado: new Date().toISOString(), radio: { nodo: hexId(s.myNum), nombre: me.longName || "", corto: me.shortName || "" }, favoritos: list };
  const name = backupName(ctx, "favoritos.json");
  download(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }), name);
  const sinClave = list.filter((f) => !f.publicKey).length;
  ctx.toast(`⭐ ${list.length} favoritos exportados: ${name}${sinClave ? ` (${sinClave} sin clave pública conocida)` : ""}`);
  ctx.addLog?.(`Favoritos exportados (${list.length}) a ${name}`);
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
    return { f, known: !!n, already: !!n?.fav };
  });
  document.querySelector(".bwOverlay")?.remove();
  const ov = document.createElement("div");
  ov.className = "bwOverlay";
  const state = (it) => (it.already ? '<span class="q g">ya es favorito</span>' : it.known ? '<b class="q y">nuevo favorito</b>' : '<b class="q y">no está en la radio: se añade como contacto</b>');
  ov.innerHTML = `<div class="bwBox"><button class="small bwClose" style="float:right">✕</button>
    <h3>⭐ Importar favoritos</h3>
    <p class="mut">${esc(fname)}${from ? ` · de <b>${esc(from.corto || from.nombre || from.nodo || "?")}</b>` : ""} · ${items.length} favoritos</p>
    <p>Marca los que quieres como favoritos en <b>${esc(ctx.nodeName(s.myNum))}</b>.</p>
    <div class="rsList">${items.map((it, i) => `<label class="frow check rsItem"><span><b>${esc(it.f.shortName || "?")}</b> ${esc(it.f.longName || "")} <small class="mut">${esc(it.f.id || hexId(it.f.num))}${it.f.publicKey ? " · 🔐" : ""}</small> ${state(it)}</span><input type="checkbox" data-i="${i}" ${it.already ? "" : "checked"}></label>`).join("") || "<p>No hay favoritos que importar.</p>"}</div>
    <p class="btns"><button class="primary fvGo">⭐ Añadir a favoritos</button> <button class="small fvAll">Marcar todos</button></p>
    <div class="rsOut"></div></div>`;
  document.body.append(ov);
  ov.querySelector(".bwClose").onclick = () => ov.remove();
  const boxes = () => [...ov.querySelectorAll("input[data-i]")];
  ov.querySelector(".fvAll").onclick = () => boxes().forEach((b) => (b.checked = true));
  const out = ov.querySelector(".rsOut"), go = ov.querySelector(".fvGo");
  go.onclick = async () => {
    if (!ctx.ready()) return ctx.toast("Conecta una radio primero (estado Lista)");
    const sel = boxes().filter((b) => b.checked).map((b) => items[b.dataset.i]);
    if (!sel.length) return ctx.toast("No has marcado ninguno");
    go.disabled = true;
    const send = (pv) => s.device.sendPacket(toBinary(P.Admin.AdminMessageSchema, create(P.Admin.AdminMessageSchema, { payloadVariant: pv })), P.Portnums.PortNum.ADMIN_APP, "self");
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const res = [];
    for (const [k, it] of sel.entries()) {
      out.innerHTML = `<p>⏳ ${k + 1} de ${sel.length}: ${esc(it.f.shortName || it.f.id)}…</p>`;
      try {
        // Si la radio no lo conoce (o le falta la clave), primero se añade como contacto, como hace el QR de contacto.
        const n = s.nodes.get(it.f.num);
        if (!n || (!n.pk?.length && it.f.publicKey)) await send({ case: "addContact", value: contactOf(it.f) });
        await send({ case: "setFavoriteNode", value: it.f.num });
        const node = ctx.getNode(it.f.num);
        Object.assign(node, { fav: true, longName: node.longName || it.f.longName, shortName: node.shortName || it.f.shortName, userId: node.userId || it.f.id, hwModel: node.hwModel || it.f.hwModel });
        if (!node.pk?.length && it.f.publicKey) node.pk = unb64(it.f.publicKey);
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
