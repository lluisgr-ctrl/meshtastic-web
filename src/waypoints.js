// 📌 Puntos en el mapa (waypoints de Meshtastic, WAYPOINT_APP): compatibles con la app oficial.
// Se reciben de la malla, se guardan por radio (LS mesh.wpts.<myNum>), se dibujan en el mapa y se
// pueden crear (tocando el mapa) y borrar (se envía de nuevo con expire=1, como hace la app oficial).
import L from "leaflet";
import { create, toBinary } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";

const BROADCAST = 0xffffffff;
const ICONS = ["📌", "🏠", "⛺", "🚗", "🅿️", "🚩", "⚠️", "🆘", "💧", "🍴", "⛽", "📡", "🏁", "⭐"];
const key = (ctx) => "mesh.wpts." + ctx.state.myNum;

export function loadWpts(ctx) {
  let l = [];
  try { l = JSON.parse(localStorage.getItem(key(ctx)) || "[]"); } catch {}
  ctx.state.wpts = new Map(l.filter((w) => !expired(w)).map((w) => [w.id, w]));
}
function saveWpts(ctx) {
  if (ctx.state.myNum) try { localStorage.setItem(key(ctx), JSON.stringify([...ctx.state.wpts.values()])); } catch {}
}
const expired = (w) => w.expire && w.expire * 1000 < Date.now();
const iconOf = (w) => (w.icon ? String.fromCodePoint(w.icon) : "📌");

// Llega un punto de la malla (o el eco del nuestro).
export function onWaypoint(ctx, p) {
  const s = ctx.state, d = p.data;
  if (!s.wpts) loadWpts(ctx);
  if (!d?.id) return;
  if (d.expire && d.expire * 1000 < Date.now()) {
    const old = s.wpts.get(d.id);
    if (old) { s.wpts.delete(d.id); saveWpts(ctx); ctx.toast(`📌 ${ctx.nodeName(p.from)} quitó «${old.name || "punto"}»`); ctx.renderSoon(); }
    return;
  }
  if (d.latitudeI == null || d.longitudeI == null) return;
  const isNew = !s.wpts.has(d.id);
  const w = { id: d.id, lat: d.latitudeI / 1e7, lon: d.longitudeI / 1e7, name: d.name || "", desc: d.description || "", icon: d.icon || 0, expire: d.expire || 0, locked: d.lockedTo || 0, from: p.from, t: Date.now(), ch: p.channel || 0 };
  s.wpts.set(d.id, w);
  saveWpts(ctx);
  if (isNew && p.from !== s.myNum) {
    ctx.toast(`${iconOf(w)} ${ctx.nodeName(p.from)} marcó «${w.name || "un punto"}» en el mapa`);
    // También queda en el chat (canal o privado) para que se vea en la conversación.
    const key = p.to === BROADCAST ? "ch:" + (p.channel || 0) : "dm:" + p.from;
    (s.convs[key] ||= []).push({ id: p.id, from: p.from, to: p.to, channel: p.channel, mine: false, status: "rx", time: Date.now(), text: `${iconOf(w)} Punto en el mapa: ${w.name || "sin nombre"}${w.desc ? " · " + w.desc : ""}`, wpt: w.id });
    if (!(s.tab === "chat" && s.current === key)) s.unread[key] = (s.unread[key] || 0) + 1;
    ctx.saveMsgs?.();
  }
  ctx.renderSoon();
}

// Dibuja los puntos en el mapa (lo llama renderMap).
export function drawWpts(ctx) {
  const s = ctx.state;
  if (!s.wpts) loadWpts(ctx);
  for (const w of s.wpts.values()) {
    if (expired(w)) continue;
    const m = L.marker([w.lat, w.lon], { icon: L.divIcon({ className: "", html: `<div class="wptPin" title="${ctx.esc(w.name)}">${iconOf(w)}<span>${ctx.esc((w.name || "").slice(0, 14))}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 28] }) });
    const who = w.from === s.myNum ? "ti" : ctx.nodeName(w.from);
    const exp = w.expire ? "Caduca " + new Date(w.expire * 1000).toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "No caduca";
    const canDel = !w.locked || w.locked === s.myNum;
    m.bindPopup(`<b>${iconOf(w)} ${ctx.esc(w.name || "Punto")}</b>${w.desc ? `<br>${ctx.esc(w.desc)}` : ""}<br><small>Marcado por ${ctx.esc(who)} · ${exp}</small><br><small>${w.lat.toFixed(5)}, ${w.lon.toFixed(5)}</small>
      <div style="margin-top:6px;display:flex;gap:4px;flex-wrap:wrap"><a class="small" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${w.lat},${w.lon}">🧭 Cómo llegar</a>${canDel ? `<button class="small wptDel">🗑️ Quitar</button>` : ""}</div>`);
    // Los repintados del mapa quitan las capas: el punto abierto se vuelve a abrir.
    m.on("popupclose", () => { if (!ctx._clearing && ctx.openWpt === w.id) ctx.openWpt = null; });
    m.on("popupopen", (e) => { ctx.openWpt = w.id; const b = e.popup.getElement()?.querySelector(".wptDel"); if (b) b.onclick = () => { ctx.map.closePopup(); deleteWpt(ctx, w); }; });
    ctx.layer.addLayer(m);
    if (ctx.wptFocus === w.id) { ctx.wptFocus = null; ctx.openWpt = w.id; ctx.map._fitted = true; ctx.map.setView([w.lat, w.lon], 15); }
    if (ctx.openWpt === w.id) setTimeout(() => m.isPopupOpen() || !ctx.layer.hasLayer(m) || m.openPopup(), 60);
  }
}

// Botón «📌 Punto»: el siguiente toque en el mapa abre el formulario.
export function startAddWpt(ctx) {
  if (!ctx.ready()) return ctx.toast("Conecta una radio primero");
  const btn = ctx.q(".btnWpt");
  if (ctx._wptMode) { stop(); return; }
  ctx._wptMode = true; btn.classList.add("on"); ctx.q("#map").classList.add("picking");
  ctx.toast("Toca el mapa donde quieras el punto");
  const onClick = (e) => { stop(); wptForm(ctx, e.latlng.lat, e.latlng.lng); };
  ctx.map.once("click", onClick);
  function stop() { ctx._wptMode = false; btn.classList.remove("on"); ctx.q("#map").classList.remove("picking"); ctx.map.off("click", onClick); }
}

function wptForm(ctx, lat, lon) {
  const s = ctx.state;
  document.querySelector(".wptOv")?.remove();
  const chans = [...(s.channels?.values() || [])].filter((c) => c.role).sort((a, b) => a.index - b.index);
  const cur = s.current?.startsWith("ch:") ? Number(s.current.slice(3)) : 0;
  const ov = document.createElement("div");
  ov.className = "bwOverlay wptOv";
  ov.innerHTML = `<div class="bwBox"><h3>📌 Nuevo punto en el mapa</h3>
    <div class="wptIcons">${ICONS.map((i, k) => `<button type="button" class="${k ? "" : "on"}">${i}</button>`).join("")}</div>
    <label>Nombre<input class="wName" maxlength="30" placeholder="Ej.: Punto de encuentro"></label>
    <label>Descripción (opcional)<input class="wDesc" maxlength="100"></label>
    <label>Enviar al canal<select class="wCh">${chans.map((c) => `<option value="${c.index}" ${c.index === cur ? "selected" : ""}>${c.index} · ${ctx.esc(c.settings?.name || (c.index === 0 ? "General" : "Canal " + c.index))}</option>`).join("") || '<option value="0">0 · General</option>'}</select></label>
    <label>Caduca<select class="wExp"><option value="3600">en 1 hora</option><option value="86400" selected>en 24 horas</option><option value="604800">en 7 días</option><option value="0">nunca</option></select></label>
    <p class="mut" style="font-size:12px">${lat.toFixed(5)}, ${lon.toFixed(5)} · Lo verán en el mapa todos los del canal (también en la app oficial).</p>
    <p class="btns"><button class="small primary wSend">📤 Enviar</button> <button class="small wCancel">Cancelar</button></p></div>`;
  document.body.append(ov);
  let icon = ICONS[0];
  ov.querySelectorAll(".wptIcons button").forEach((b) => b.onclick = () => { ov.querySelectorAll(".wptIcons button").forEach((x) => x.classList.remove("on")); b.classList.add("on"); icon = b.textContent; });
  const close = () => ov.remove();
  ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
  ov.querySelector(".wCancel").onclick = close;
  ov.querySelector(".wName").focus();
  ov.querySelector(".wSend").onclick = async () => {
    const name = ov.querySelector(".wName").value.trim() || "Punto";
    const desc = ov.querySelector(".wDesc").value.trim();
    const ch = Number(ov.querySelector(".wCh").value) || 0, secs = Number(ov.querySelector(".wExp").value);
    const expire = secs ? Math.floor(Date.now() / 1000) + secs : 0;
    const wp = create(Protobuf.Mesh.WaypointSchema, { latitudeI: Math.round(lat * 1e7), longitudeI: Math.round(lon * 1e7), name, description: desc, icon: icon.codePointAt(0), expire });
    close();
    try {
      const pr = s.device.sendWaypoint(wp, "broadcast", ch);
      // sendWaypoint pone el id al enviar: se apunta en local con ese id.
      s.wpts.set(wp.id, { id: wp.id, lat, lon, name, desc, icon: wp.icon, expire, locked: 0, from: s.myNum, t: Date.now(), ch });
      saveWpts(ctx); ctx.renderSoon();
      ctx.toast(`${icon} Punto «${name}» enviado`);
      await pr;
    } catch (e) { ctx.toast("No se confirmó el envío del punto"); }
  };
}

// Quitar: se vuelve a enviar el mismo punto con expire=1 (así lo borran también los demás).
async function deleteWpt(ctx, w) {
  const s = ctx.state;
  if (!confirm(`¿Quitar «${w.name || "el punto"}» del mapa? Se quita también a los demás del canal.`)) return;
  s.wpts.delete(w.id); saveWpts(ctx); ctx.renderSoon();
  if (!ctx.ready()) return ctx.toast("Quitado solo aquí (radio sin conectar)");
  try {
    const wp = create(Protobuf.Mesh.WaypointSchema, { id: w.id, latitudeI: Math.round(w.lat * 1e7), longitudeI: Math.round(w.lon * 1e7), name: w.name, description: w.desc, icon: w.icon, expire: 1 });
    // sendWaypoint pisa el id: se manda con sendPacket para conservarlo.
    await s.device.sendPacket(toBinary(Protobuf.Mesh.WaypointSchema, wp), Protobuf.Portnums.PortNum.WAYPOINT_APP, "broadcast", w.ch || 0, true, false);
    ctx.toast("Punto quitado");
  } catch { ctx.toast("Quitado aquí; no se confirmó el aviso a los demás"); }
}
