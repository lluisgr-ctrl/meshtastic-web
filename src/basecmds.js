// ⚡ Órdenes rápidas para un nodo base con firmware MeshTerminal (BASE_CLIENT, Wio/Heltec):
// se mandan como mensaje directo y el nodo contesta por el mismo chat.
// /test lo acepta de cualquiera; el resto solo si tu radio es favorita en el nodo base.
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const CMDS = [
  ["Estado", [
    ["/test", "🧪", "Prueba", "Contesta si te oye (funciona aunque no seas favorito)"],
    ["/estado", "📋", "Estado", "Resumen: batería, tiempo encendido, nodos…"],
    ["/bat", "🔋", "Batería", "Nivel y voltaje de la batería"],
    ["/sol", "☀️", "Solar", "Carga del panel solar"],
    ["/senal", "📶", "Señal", "Cómo te oye (SNR/RSSI)"],
    ["/activo", "⏱️", "Activo", "Cuánto lleva encendido / despierto"],
  ]],
  ["Red", [
    ["/nodos", "👥", "Nodos", "Cuántos nodos oye y cuáles"],
    ["/directos", "📡", "Directos", "Nodos que oye sin repetidor"],
    ["/red", "🕸️", "Red", "Resumen de la red que ve"],
    ["/visto", "👁️", "Visto…", "Cuándo oyó por última vez a un nodo", "nodo"],
    ["/traza", "🧭", "Traza…", "Hace un traceroute desde el nodo base hasta otro nodo", "nodo"],
  ]],
  ["Ajustes", [
    ["/bt", "🔵", "Bluetooth", "Ver si está encendido, encenderlo o apagarlo (al cambiarlo se reinicia)", "sino"],
    ["/wifi", "🛜", "WiFi", "Ver si está encendida, encenderla o apagarla (al cambiarla se reinicia)", "sino"],
    ["/ahorro", "🌙", "Ahorro", "Ver si está puesto, encender o apagar el ahorro de energía", "sino"],
    ["/lna", "🎚️", "Amplificador", "Amplificador de recepción: verlo, ponerlo, quitarlo o automático. Solo Heltec V4 con BASE 1.6 o posterior",
      [["", "👁️ Ver cómo va"], [" auto", "Automático"], [" si", "Siempre puesto"], [" no", "Quitado"]]],
    ["/actualiza", "⬆️", "Actualizar", "Cambiar el firmware por WiFi: contesta con una dirección, válida 10 minutos. Solo Heltec V4 con BASE 1.6 o posterior",
      [["", "👁️ Ver versión"], [" si", "⬆️ Pedir la dirección"]]],
    ["/reinicia si", "🔄", "Reiniciar", "Reinicia el nodo base", "confirm"],
    ["/ayuda", "❓", "Ayuda", "Lista de órdenes que entiende"],
  ]],
];

// `cmd` abre ya elegida esa orden; `onSend` avisa al mandarla (Remoto se cierra para ver la respuesta en el chat).
export function openBaseCmds(ctx, num, { cmd, onSend } = {}) {
  document.querySelector(".baseCmdOv")?.remove();
  const name = ctx.nodeName(num), s = ctx.state;
  const ov = document.createElement("div");
  ov.className = "bwOverlay baseCmdOv";
  const btn = ([c, ico, lbl, tip, kind], i, j) => `<button class="small bc" data-g="${i}" data-i="${j}" title="${esc(tip)} (${esc(c.split(" ")[0])})">${ico} ${esc(lbl)}</button>`;
  ov.innerHTML = `<div class="bwBox bcBox"><h3>⚡ Órdenes para ${esc(name)}</h3>
    <p class="mut bcNote">Para nodos base con firmware MeshTerminal. Se mandan como mensaje privado y la respuesta llega a este chat. Salvo <b>Prueba</b>, solo obedece si tu radio es <b>favorita</b> en ${esc(name)}.</p>
    ${CMDS.map(([g, l], i) => `<div class="eh">${esc(g)}</div><div class="bcRow">${l.map((x, j) => btn(x, i, j)).join("")}</div>`).join("")}
    <div class="bcExtra"></div>
    <p class="btns"><button class="small bcClose">Cerrar</button></p></div>`;
  document.body.append(ov);
  const close = () => ov.remove();
  ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
  ov.querySelector(".bcClose").onclick = close;
  const extra = ov.querySelector(".bcExtra");
  const send = (text) => {
    if (!ctx.ready()) return ctx.toast("Conecta una radio primero");
    close(); onSend?.();
    if (s.current !== "dm:" + num) ctx.openConv("dm:" + num);
    ctx.sendTextTo("dm:" + num, text);
    ctx.toast(`⚡ ${text} → ${name}`);
  };
  ov.querySelectorAll(".bc").forEach((b) => b.onclick = () => {
    const [c, ico, lbl, tip, kind] = CMDS[b.dataset.g][1][b.dataset.i];
    ov.querySelectorAll(".bc").forEach((x) => x.classList.toggle("on", x === b));
    if (!kind) return send(c);
    if (Array.isArray(kind)) { // varias opciones: [lo que se añade a la orden, texto del botón]
      extra.innerHTML = `<p>${ico} ${esc(lbl)} de ${esc(name)}: ${kind.map(([, t], k) => `<button class="small${k ? "" : " primary"}" data-k="${k}">${esc(t)}</button>`).join(" ")}</p><p class="mut">${esc(tip)}.</p>`;
      extra.querySelectorAll("[data-k]").forEach((x) => (x.onclick = () => send(c + kind[x.dataset.k][0])));
    } else if (kind === "sino") {
      extra.innerHTML = `<p>${ico} ${esc(lbl)} de ${esc(name)}: <button class="small primary bVer">👁️ Ver cómo está</button> <button class="small bSi">Encender (si)</button> <button class="small bNo">Apagar (no)</button></p><p class="mut"><b>Ver cómo está</b> solo pregunta con ${esc(c)}: no cambia nada.</p>`;
      extra.querySelector(".bVer").onclick = () => send(c);
      extra.querySelector(".bSi").onclick = () => send(c + " si");
      extra.querySelector(".bNo").onclick = () => send(c + " no");
    } else if (kind === "confirm") {
      extra.innerHTML = `<p>¿Seguro que quieres reiniciar <b>${esc(name)}</b>? Estará unos segundos sin funcionar. <button class="small danger bOk">🔄 Sí, reiniciar</button></p>`;
      extra.querySelector(".bOk").onclick = () => send(c);
    } else {
      const opts = [...s.nodes.values()].filter((n) => n.num !== s.myNum && n.num !== num)
        .sort((a, b) => (a.shortName || a.longName || "~").localeCompare(b.shortName || b.longName || "~", "es", { sensitivity: "base" }))
        .map((n) => `<option value="${esc(n.shortName || n.longName || "")}">${esc(ctx.nodeName(n.num))}${n.longName && n.longName !== n.shortName ? " · " + esc(n.longName) : ""}</option>`).join("");
      extra.innerHTML = `<p>${ico} ${esc(lbl.replace("…", ""))}: <input class="bcName" list="bcNodes" placeholder="nombre del nodo" style="width:11em"><datalist id="bcNodes">${opts}</datalist> <button class="small primary bGo">Enviar</button></p>`;
      const inp = extra.querySelector(".bcName");
      const go = () => { const v = inp.value.trim(); if (!v) return ctx.toast("Escribe o elige el nombre del nodo"); send(c + " " + v); };
      extra.querySelector(".bGo").onclick = go;
      inp.onkeydown = (e) => e.key === "Enter" && go();
      inp.focus();
    }
  });
  if (cmd) [...ov.querySelectorAll(".bc")].find((b) => CMDS[b.dataset.g][1][b.dataset.i][0] === cmd)?.click();
}
