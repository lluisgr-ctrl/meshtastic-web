// Empaqueta la app en un único HTML autocontenido: dist/meshtastic-web.html
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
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
const html = readFileSync("src/index.html", "utf8").replace("/*__LEAFLET_CSS__*/", () => css + "\n" + mlcss).replace("/*__APP__*/", () => js).replace("__VERSION__", () => { const d = new Date(Date.now() + 3600e3); return d.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-"); });
mkdirSync("dist", { recursive: true });
writeFileSync("dist/meshtastic-web.html", html);
console.log("dist/meshtastic-web.html", (html.length / 1024).toFixed(0), "KB");
