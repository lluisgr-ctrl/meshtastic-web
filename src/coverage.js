// 📶 Prueba de cobertura: mientras caminas, ping cada N segundos a un nodo y se apunta en el mapa
// dónde estabas y si respondió (verde) o no (rojo). Posición = GPS del móvil/ordenador.
// Se guarda por radio en LS mesh.cov.<myNum> para verla después; se puede exportar a CSV.
import L from "leaflet";

const EVERY = [15, 30, 60];

export function loadCov(ctx) {
  try { const d = JSON.parse(localStorage.getItem("mesh.cov." + ctx.state.myNum) || "null"); if (d?.pts?.length) ctx.cov = { ...d, running: false }; } catch {}
}
function save(ctx) {
  const c = ctx.cov;
  try { localStorage.setItem("mesh.cov." + ctx.state.myNum, JSON.stringify({ num: c.num, every: c.every, pts: c.pts.slice(-2000) })); } catch {}
}

export function startCoverage(ctx, n) {
  if (!navigator.geolocation) return ctx.toast("Este navegador no da la ubicación: no se puede hacer la prueba");
  if (!ctx.ready()) return ctx.toast("Conecta una radio primero");
  stopCoverage(ctx, true);
  const keep = ctx.cov?.num === n.num ? ctx.cov.pts : [];
  ctx.cov = { num: n.num, every: ctx.cov?.every || 30, pts: keep, running: true, last: 0, sent: null };
  ctx.cov.watch = navigator.geolocation.watchPosition((p) => {
    ctx.meLoc = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() };
  }, (e) => { ctx.toast(e.code === 1 ? "Sin permiso de ubicación: actívalo para la prueba" : "No se pudo saber tu posición"); }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  ctx.cov.timer = setInterval(() => tick(ctx), 2000);
  ctx.toast(`📶 Prueba de cobertura con ${ctx.nodeName(n.num)}: camina y mira el mapa`);
  if (ctx.map) ctx.map._fitted = true;
  ctx.openMap ? ctx.openMap() : ctx.setTab("map");
  tick(ctx);
}

function tick(ctx) {
  const c = ctx.cov, s = ctx.state;
  if (!c?.running) return;
  const n = s.nodes.get(c.num);
  if (!n || !ctx.ready() || !ctx.meLoc) return drawBar(ctx);
  if (n.ping?.pending || Date.now() - c.last < c.every * 1000) return drawBar(ctx);
  c.last = Date.now();
  c.sent = { lat: ctx.meLoc.lat, lon: ctx.meLoc.lon, acc: ctx.meLoc.acc, t: Date.now() };
  ctx.probe(n, "ping", { cov: true });
  drawBar(ctx);
}

// Lo llama probeDone cuando acaba un ping de la prueba.
export function covResult(ctx, pr, r, ms) {
  const c = ctx.cov;
  if (!c || pr.to !== c.num || !c.sent) return;
  const n = ctx.state.nodes.get(c.num) || {};
  c.pts.push({ ...c.sent, ok: !!r.ok, ms: Math.round(ms), snr: r.ok ? n.snr : undefined, hops: r.ok ? n.hops : undefined, relay: !!pr.relay });
  c.sent = null;
  save(ctx);
  ctx.renderSoon();
}

export function stopCoverage(ctx, quiet) {
  const c = ctx.cov;
  if (!c) return;
  if (c.watch != null) navigator.geolocation.clearWatch(c.watch);
  clearInterval(c.timer);
  c.running = false; c.watch = null; c.timer = null;
  if (!quiet) { ctx.toast("Prueba de cobertura parada"); drawBar(ctx); ctx.renderSoon(); }
}

// Puntos de la prueba en el mapa (lo llama renderMap).
export function drawCoverage(ctx) {
  const c = ctx.cov;
  drawBar(ctx);
  if (!c?.pts?.length) return;
  for (const p of c.pts) {
    const col = p.ok ? (p.hops ? "#eab308" : "#22c55e") : "#ef4444";
    ctx.layer.addLayer(L.circleMarker([p.lat, p.lon], { radius: 7, color: "#000", weight: 1, fillColor: col, fillOpacity: 0.9 })
      .bindTooltip(`${new Date(p.t).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} · ${p.ok ? `✅ responde en ${(p.ms / 1000).toFixed(1)} s${p.hops !== undefined ? " · 🐇" + p.hops : ""}${p.snr ? " · SNR " + p.snr.toFixed(1) : ""}` : "❌ sin respuesta"}`));
  }
}

function drawBar(ctx) {
  const view = ctx.q('.view[data-view="map"]');
  let bar = view?.querySelector(".covBar");
  const c = ctx.cov;
  if (!c || (!c.running && !c.pts.length)) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement("div"); bar.className = "covBar"; view.querySelector(".mapbar").after(bar); }
  const ok = c.pts.filter((p) => p.ok).length, bad = c.pts.length - ok;
  const n = ctx.state.nodes.get(c.num);
  const wait = c.running ? (!ctx.meLoc ? "⏳ esperando GPS…" : n?.ping?.pending ? "📡 haciendo ping…" : `próximo en ${Math.max(0, Math.ceil((c.last + c.every * 1000 - Date.now()) / 1000))} s`) : "parada";
  const html = `<b>📶 Cobertura con ${ctx.esc(ctx.nodeName(c.num))}</b> <span class="covOk">✅ ${ok}</span> <span class="covBad">❌ ${bad}</span> <span class="mut">${wait}</span><span style="flex:1"></span>
    ${c.running ? `<select class="covEvery" title="Cada cuánto hace ping">${EVERY.map((x) => `<option value="${x}" ${x === c.every ? "selected" : ""}>cada ${x} s</option>`).join("")}</select><button class="small covStop">⏹ Parar</button>`
      : `<button class="small covAgain">▶ Seguir</button><button class="small covCsv" title="Descargar los puntos en una hoja (CSV)">⬇ CSV</button><button class="small covClear">🗑️</button>`}`;
  if (bar._html === html) return;
  bar._html = html; bar.innerHTML = html;
  bar.querySelector(".covStop")?.addEventListener("click", () => stopCoverage(ctx));
  bar.querySelector(".covEvery")?.addEventListener("change", (e) => { c.every = Number(e.target.value); save(ctx); });
  bar.querySelector(".covAgain")?.addEventListener("click", () => { const nn = ctx.state.nodes.get(c.num); if (nn) startCoverage(ctx, nn); });
  bar.querySelector(".covClear")?.addEventListener("click", () => { if (!confirm("¿Borrar los puntos de la prueba de cobertura?")) return; ctx.cov = null; localStorage.removeItem("mesh.cov." + ctx.state.myNum); drawBar(ctx); ctx.renderSoon(); });
  bar.querySelector(".covCsv")?.addEventListener("click", () => exportCsv(ctx));
}

function exportCsv(ctx) {
  const c = ctx.cov, name = ctx.nodeName(c.num).replace(/[^\w-]+/g, "_");
  const rows = [["hora", "lat", "lon", "precision_m", "responde", "ms", "saltos", "snr"], ...c.pts.map((p) => [new Date(p.t).toISOString(), p.lat.toFixed(6), p.lon.toFixed(6), Math.round(p.acc || 0), p.ok ? "si" : "no", p.ms, p.hops ?? "", p.snr ?? ""])];
  const blob = new Blob([rows.map((r) => r.join(";")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  const me = ctx.nodeName(ctx.state.myNum).replace(/[^\w-]+/g, "_");
  a.download = `Meshtastic_${me}_cobertura_${name}_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
