// 📏 Medir en el mapa: tocas puntos y sale la distancia de cada tramo, el total y el rumbo del último tramo.
// Va en su propia capa (no se borra al redibujar el mapa). Tocar 📏 otra vez lo quita.
import L from "leaflet";

export function toggleMeasure(ctx) {
  const btn = ctx.q(".btnMeasure");
  const view = ctx.q('.view[data-view="map"]');
  if (ctx.meas) {
    ctx.map.off("click", ctx.meas.onClick);
    ctx.meas.layer.remove();
    view.querySelector(".measBar")?.remove();
    ctx.map.getContainer().style.cursor = "";
    ctx.meas = null;
    btn?.classList.remove("on");
    return;
  }
  if (!ctx.map) return;
  const m = (ctx.meas = { pts: [], layer: L.layerGroup().addTo(ctx.map) });
  btn?.classList.add("on");
  ctx.map.getContainer().style.cursor = "crosshair";
  let bar = view.querySelector(".measBar");
  if (!bar) { bar = document.createElement("div"); bar.className = "measBar"; view.querySelector(".mapbar").after(bar); }
  const draw = () => {
    m.layer.clearLayers();
    let tot = 0;
    m.pts.forEach((p, i) => {
      m.layer.addLayer(L.circleMarker(p, { radius: 5, color: "#f59e0b", fillColor: "#f59e0b", fillOpacity: 1, weight: 2 }));
      if (i) {
        const d = ctx.distKm(m.pts[i - 1][0], m.pts[i - 1][1], p[0], p[1]); tot += d;
        m.layer.addLayer(L.polyline([m.pts[i - 1], p], { color: "#f59e0b", weight: 3, dashArray: "8 6" })
          .bindTooltip(ctx.fmtKm(d), { permanent: true, direction: "center", className: "measTip" }));
      }
    });
    const n = m.pts.length;
    const last = n > 1 ? ctx.bearingTxt(m.pts[n - 2][0], m.pts[n - 2][1], m.pts[n - 1][0], m.pts[n - 1][1]) : "";
    bar.innerHTML = n < 2
      ? `📏 Toca en el mapa ${n ? "el siguiente punto" : "el punto de inicio"} (o un nodo).`
      : `📏 <b>${ctx.fmtKm(tot)}</b>${n > 2 ? ` en ${n - 1} tramos` : ""} · rumbo ${last}`;
    bar.insertAdjacentHTML("beforeend", ` <button class="small mUndo" ${n ? "" : "disabled"}>↶ Deshacer</button> <button class="small mEnd">✕ Terminar</button>`);
    bar.querySelector(".mUndo").onclick = () => { m.pts.pop(); draw(); };
    bar.querySelector(".mEnd").onclick = () => toggleMeasure(ctx);
  };
  m.onClick = (e) => { m.pts.push([e.latlng.lat, e.latlng.lng]); draw(); };
  m.addNode = (n) => { m.pts.push([n.lat, n.lon]); draw(); };
  ctx.map.on("click", m.onClick);
  draw();
}
