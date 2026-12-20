// Service worker de Mesh LoRa: guarda la app para abrirla sin conexión.
// Estrategia: red primero (para recibir versiones nuevas) y, si no hay red, la copia guardada.
const CACHE = "mesh-lora-20261221-0046";
const MAPS = "mesh-maps-v1"; // no lleva versión: los mapas guardados se conservan al actualizar la app
const FILES = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png", "./apple-touch-icon.png"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("mesh-lora-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  // Mapas de OpenFreeMap: se guardan para verlos sin cobertura. Las teselas (.pbf, con fecha en la URL) no
  // cambian: primero la copia. Estilo, letras y símbolos: primero la red y, si no hay, la copia.
  if (e.request.method === "GET" && u.hostname === "tiles.openfreemap.org") {
    const tile = /\.pbf$/.test(u.pathname);
    e.respondWith(caches.open(MAPS).then(async (c) => {
      if (tile) { const hit = await c.match(e.request); if (hit) return hit; }
      try { const r = await fetch(e.request); if (r.ok) c.put(e.request, r.clone()); return r; }
      catch (err) { const hit = await c.match(e.request); if (hit) return hit; throw err; }
    }));
    return;
  }
  if (e.request.method !== "GET" || u.origin !== location.origin) return; // lo demás de fuera: directo a la red
  e.respondWith(fetch(e.request).then((r) => { if (r.ok) { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("./index.html"))));
});
