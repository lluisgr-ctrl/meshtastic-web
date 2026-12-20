// 💾 Mapas sin cobertura: descarga las teselas de OpenFreeMap de la zona que se ve (varios niveles de zoom)
// para que el service worker (sw.js, caché «mesh-maps-v1») las sirva luego sin datos.
const MAPS = "mesh-maps-v1";
const STYLES = { Oscuro: "dark", Claro: "liberty", Gris: "positron" };
const MAX_TILES = 4000, AVG_KB = 28;

const lon2x = (lon, z) => Math.floor(((lon + 180) / 360) * 2 ** z);
const lat2y = (lat, z) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z); };
function tilesIn(b, z) {
  const n = 2 ** z, x0 = Math.max(0, lon2x(b.getWest(), z)), x1 = Math.min(n - 1, lon2x(b.getEast(), z));
  const y0 = Math.max(0, lat2y(b.getNorth(), z)), y1 = Math.min(n - 1, lat2y(b.getSouth(), z));
  return { x0, x1, y0, y1, count: (x1 - x0 + 1) * (y1 - y0 + 1) };
}
const areas = () => { try { return JSON.parse(localStorage.getItem("mesh.offAreas") || "[]"); } catch { return []; } };

export function offlineMenu(ctx) {
  document.querySelector(".offOv")?.remove();
  const ok = !!navigator.serviceWorker?.controller && "caches" in window;
  const list = areas();
  const ov = document.createElement("div");
  ov.className = "bwOverlay offOv";
  ov.innerHTML = `<div class="bwBox"><h3>💾 Mapas sin cobertura</h3>
    ${ok ? `<p>Guarda en el móvil el mapa de la zona que ves ahora (y más detalle al acercarte), para verlo después sin datos.</p>
      <p class="mut offInfo">Calculando…</p>
      <p class="btns"><button class="small primary offSave">💾 Guardar esta zona</button> <button class="small offClose">Cerrar</button></p>
      ${list.length ? `<h4>Zonas guardadas</h4><ul class="offList">${list.map((a) => `<li>${new Date(a.t).toLocaleDateString("es-ES")} · zoom ${a.z0}–${a.z1} · ${a.n} teselas</li>`).join("")}</ul><p><button class="small danger offClear">🗑️ Borrar todos los mapas guardados</button> <span class="mut offSize"></span></p>` : ""}`
    : `<p>Solo funciona con la app abierta desde su web (lluisgr-ctrl.github.io/meshtastic-web) o instalada desde ella, no desde un archivo suelto.</p><p class="btns"><button class="small offClose">Cerrar</button></p>`}</div>`;
  document.body.append(ov);
  const close = () => ov.remove();
  ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
  ov.querySelector(".offClose").onclick = close;
  if (!ok) return;
  const plan = makePlan(ctx);
  ov.querySelector(".offInfo").textContent = plan.n ? `Zoom ${plan.z0} a ${plan.z1}: ${plan.n} teselas (unos ${Math.max(1, Math.round((plan.n * AVG_KB) / 1024))} MB).` : "Zona demasiado grande: acércate más en el mapa.";
  ov.querySelector(".offSave").disabled = !plan.n;
  ov.querySelector(".offSave").onclick = () => { close(); download(ctx, plan); };
  ov.querySelector(".offClear")?.addEventListener("click", async () => {
    if (!confirm("¿Borrar todos los mapas guardados del móvil?")) return;
    await caches.delete(MAPS); localStorage.removeItem("mesh.offAreas"); close(); ctx.toast("Mapas guardados borrados");
  });
  navigator.storage?.estimate?.().then((e) => { const el = ov.querySelector(".offSize"); if (el && e.usage) el.textContent = `(la app ocupa ${Math.round(e.usage / 1048576)} MB)`; });
}

function makePlan(ctx) {
  const b = ctx.map.getBounds(), zc = Math.round(ctx.map.getZoom());
  const z0 = Math.max(3, zc - 2);
  let z1 = Math.min(14, zc + 3), n = 0;
  for (; z1 >= z0; z1--) { n = 0; for (let z = z0; z <= z1; z++) n += tilesIn(b, z).count; if (n <= MAX_TILES) break; }
  if (z1 < z0) return { n: 0 };
  return { b, z0, z1, n };
}

async function download(ctx, plan) {
  const layer = localStorage.getItem("mesh.mapLayer");
  const style = STYLES[layer] || "dark";
  const bar = progressBar(ctx);
  try {
    const st = await (await fetch("https://tiles.openfreemap.org/styles/" + style)).json();
    const src = Object.values(st.sources || {}).find((x) => x.type === "vector" && x.url);
    const tj = await (await fetch(src.url)).json();
    const tmpl = tj.tiles[0], maxz = tj.maxzoom || 14;
    const urls = [];
    // Símbolos (sprite) y letras (glyphs) que usa el estilo.
    for (const sp of [].concat(st.sprite || []).map((x) => (typeof x === "string" ? x : x.url))) for (const sfx of [".json", ".png", "@2x.json", "@2x.png"]) urls.push(sp + sfx);
    const stacks = new Set();
    for (const l of st.layers || []) { const f = l.layout?.["text-font"]; if (Array.isArray(f) && f.every((x) => typeof x === "string")) stacks.add(f.join(",")); }
    if (st.glyphs) for (const fs of stacks) for (const r of ["0-255", "256-511", "8192-8447"]) urls.push(st.glyphs.replace("{fontstack}", encodeURIComponent(fs)).replace("{range}", r));
    for (let z = plan.z0; z <= Math.min(plan.z1, maxz); z++) {
      const t = tilesIn(plan.b, z);
      for (let x = t.x0; x <= t.x1; x++) for (let y = t.y0; y <= t.y1; y++) urls.push(tmpl.replace("{z}", z).replace("{x}", x).replace("{y}", y));
    }
    let done = 0, fail = 0, i = 0;
    const worker = async () => {
      while (i < urls.length && !bar.cancelled) {
        const u = urls[i++];
        try { const r = await fetch(u); if (!r.ok) fail++; } catch { fail++; }
        done++; if (done % 10 === 0 || done === urls.length) bar.set(done, urls.length, fail);
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    bar.remove();
    if (bar.cancelled) return ctx.toast(`Descarga cancelada (${done} de ${urls.length})`);
    const a = areas(); a.push({ t: Date.now(), z0: plan.z0, z1: plan.z1, n: plan.n, s: plan.b.getSouth(), w: plan.b.getWest(), nn: plan.b.getNorth(), e: plan.b.getEast() });
    localStorage.setItem("mesh.offAreas", JSON.stringify(a.slice(-20)));
    ctx.toast(fail ? `💾 Zona guardada con ${fail} fallos (repite para completarla)` : `💾 Zona guardada: ${urls.length} archivos`);
  } catch (e) {
    bar.remove();
    ctx.toast("No se pudo descargar el mapa: " + (e?.message || e));
  }
}

function progressBar(ctx) {
  const view = ctx.q('.view[data-view="map"]');
  const el = document.createElement("div");
  el.className = "covBar offBar";
  el.innerHTML = `<b>💾 Guardando mapa…</b> <span class="offPct">0 %</span><progress max="100" value="0"></progress><button class="small">Cancelar</button>`;
  view.querySelector(".mapbar").after(el);
  const bar = { cancelled: false, remove: () => el.remove(), set: (d, t, f) => { el.querySelector("progress").value = (100 * d) / t; el.querySelector(".offPct").textContent = `${Math.round((100 * d) / t)} % (${d}/${t}${f ? `, ${f} fallos` : ""})`; } };
  el.querySelector("button").onclick = () => { bar.cancelled = true; };
  return bar;
}
