// Empaqueta la app en un único HTML autocontenido: dist/meshtastic-web.html
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
const shim = new URL("../src/shims.js", import.meta.url).pathname;
const res = await build({
  entryPoints: ["src/main.js"], bundle: true, format: "esm", platform: "browser",
  target: ["chrome105", "edge105"], minify: true, write: false, legalComments: "none",
  alias: { os: shim, path: shim, util: shim },
  banner: { js: "globalThis.process??={cwd:()=>'',env:{}};globalThis.Buffer??={isBuffer:()=>false};" },
});
const js = res.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const css = readFileSync("node_modules/leaflet/dist/leaflet.css", "utf8").replace(/url\((images\/[\w-]+\.png)\)/g, (_m, f) =>
  `url(data:image/png;base64,${readFileSync("node_modules/leaflet/dist/" + f).toString("base64")})`);
const mlcss = readFileSync("node_modules/maplibre-gl/dist/maplibre-gl.css", "utf8");
const VERSION = new Date(Date.now() + 3600e3).toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-"); // hora de España
const html = readFileSync("src/index.html", "utf8").replace("/*__LEAFLET_CSS__*/", () => css + "\n" + mlcss).replace("/*__APP__*/", () => js).replace("__VERSION__", () => VERSION);
mkdirSync("dist", { recursive: true });
writeFileSync("dist/meshtastic-web.html", html);
console.log("dist/meshtastic-web.html", (html.length / 1024).toFixed(0), "KB");

// Carpeta lista para publicar (GitHub Pages / PWA): index.html + manifest + iconos + service worker.
mkdirSync("dist/site", { recursive: true });
writeFileSync("dist/site/index.html", html);
for (const f of readdirSync("pwa")) {
  const src = readFileSync("pwa/" + f);
  writeFileSync("dist/site/" + f, f === "sw.js" ? src.toString().replace("__VERSION__", VERSION) : src);
}
console.log("dist/site/ v" + VERSION);
