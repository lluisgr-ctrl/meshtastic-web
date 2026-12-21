// Asistente "Botón de aviso": configura el módulo Detection Sensor para que un pulsador
// conectado a un pin envíe un mensaje al canal principal. Sirve para la radio conectada y en remoto.
import { create, clone } from "@bufbuild/protobuf";
import { Protobuf } from "@meshtastic/core";

const P = Protobuf;
const TRIG = P.ModuleConfig.ModuleConfig_DetectionSensorConfig_TriggerType;

// Pines por placa. pin = número que usa el firmware. wire = color del cable Grove.
export const BOARDS = [
  { id: "tdeck44", hw: [50], name: "T-Deck · puerto Grove de GPS, cable amarillo (GPIO 44)", pin: 44, wire: "amarillo", gpsOff: true, plusRisk: true,
    port: "el conector Grove del lateral marcado para GPS (el de 4 pines)",
    note: "⚠️ Solo T-Deck normal, SIN GPS. En la T-Deck Plus ese puerto va al GPS interno, que manda datos sin parar aunque lo apagues en ajustes: el botón se dispara solo cada pocos segundos. En la Plus no hay pin libre para el botón." },
  { id: "tdeck43", hw: [50], name: "T-Deck · puerto Grove de GPS, cable blanco (GPIO 43)", pin: 43, wire: "blanco", gpsOff: true, plusRisk: true,
    port: "el conector Grove del lateral marcado para GPS (el de 4 pines)",
    note: "⚠️ Solo T-Deck normal, SIN GPS (en la Plus va al GPS interno y se dispara solo). Alternativa al amarillo." },
  { id: "wio17", hw: [99, 100], name: "Wio Tracker L1 · puerto Grove, cable blanco (pin 17)", pin: 17, wire: "blanco",
    port: "el conector Grove de la placa (4 pines, el que no es la antena ni el USB)",
    note: "⚠️ El puerto Grove de la Wio L1 es un bus I2C que la radio también usa: puede dar avisos falsos que se repiten solos. Si pasa, desactiva el botón. Si tienes un sensor enchufado ahí, no lo uses para el botón." },
  { id: "wio18", hw: [99, 100], name: "Wio Tracker L1 · puerto Grove, cable amarillo (pin 18)", pin: 18, wire: "amarillo",
    port: "el conector Grove de la placa (4 pines)",
    note: "⚠️ También es del bus I2C: puede dar avisos falsos. Alternativa por si con el blanco no funciona (la documentación de Seeed no deja claro cuál es cuál)." },
  { id: "other", hw: [], name: "Otra placa: escribir el número de pin", pin: null, wire: "", port: "el pin que elijas", note: "Busca en el esquema de tu placa un pin libre. Nunca uses pines de la radio LoRa, la pantalla o el GPS." },
];

// Esquema de cableado (SVG). wire = "amarillo" | "blanco".
export function wiringSvg(board) {
  const sig = board.wire === "blanco" ? "#f5f5f5" : "#facc15";
  const pinTxt = board.pin != null ? `pin ${board.pin}` : "pin elegido";
  return `<svg viewBox="0 0 520 230" xmlns="http://www.w3.org/2000/svg" font-family="system-ui,sans-serif" font-size="13" role="img" aria-label="Esquema de cableado del pulsador">
  <rect x="0" y="0" width="520" height="230" rx="12" fill="#17212c"/>
  <rect x="18" y="40" width="120" height="150" rx="10" fill="#203041" stroke="#3b4a5c"/>
  <text x="78" y="30" fill="#e6edf3" text-anchor="middle" font-weight="700">Radio</text>
  <text x="78" y="205" fill="#8b9bb0" text-anchor="middle" font-size="11">conector Grove</text>
  <rect x="120" y="60" width="30" height="112" rx="4" fill="#e5e7eb"/>
  ${[["#111", "GND (negro)"], ["#ef4444", "3V3 (rojo)"], ["#f5f5f5", "blanco"], ["#facc15", "amarillo"]].map(([c, t], i) => `
  <circle cx="135" cy="${74 + i * 28}" r="6" fill="${c}" stroke="#555"/>
  <text x="24" y="${78 + i * 28}" fill="#cbd5e1" font-size="11">${t}</text>`).join("")}
  <path d="M141 74 H300 V150" stroke="#9ca3af" stroke-width="7" fill="none"/>
  <path d="M141 74 H300 V150" stroke="#111" stroke-width="4" fill="none"/>
  <text x="200" y="68" fill="#cbd5e1" font-size="11">negro (GND)</text>
  <path d="M141 102 H190" stroke="#ef4444" stroke-width="5"/><text x="196" y="106" fill="#fca5a5" font-size="11">rojo: aislar</text>
  <path d="M141 ${board.wire === "blanco" ? 130 : 158} H230 V190 H420 V150" stroke="${sig}" stroke-width="5" fill="none"/>
  <path d="M141 ${board.wire === "blanco" ? 158 : 130} H170" stroke="${board.wire === "blanco" ? "#facc15" : "#f5f5f5"}" stroke-width="5"/>
  <text x="176" y="${board.wire === "blanco" ? 162 : 134}" fill="#8b9bb0" font-size="11">no se usa</text>
  <rect x="290" y="120" width="140" height="34" rx="6" fill="#0f1720" stroke="#38c172"/>
  <circle cx="300" cy="150" r="5" fill="#e6edf3"/><circle cx="420" cy="150" r="5" fill="#e6edf3"/>
  <path d="M310 136 L410 122" stroke="#e6edf3" stroke-width="3"/>
  <rect x="345" y="104" width="22" height="18" rx="3" fill="#ef4444"/>
  <text x="360" y="98" fill="#e6edf3" text-anchor="middle" font-weight="700">Pulsador</text>
  <text x="360" y="176" fill="#8b9bb0" text-anchor="middle" font-size="11">normalmente abierto</text>
  <text x="300" y="215" fill="${sig}" font-size="12">${board.wire || "señal"} → ${pinTxt}</text>
  <text x="505" y="215" fill="#cbd5e1" font-size="12" text-anchor="end">negro → GND</text>
</svg>`;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// Pinta el asistente dentro de `root`.
// opts: { cur: DetectionSensorConfig|null, hw: número de modelo, primary: nombre del canal 0,
//         primaryDefault: bool, save: async (cfg, gpsOff) => void, reread: async () => DetectionSensorConfig|null, who: texto }
export function renderButtonWizard(root, opts) {
  const cur = opts.cur;
  // Ya no se propone la T-Deck sola: con la misma placa (hw 50) la Plus lleva el GPS en ese puerto y el GPS
  // mueve el pin sin parar, lo que manda el aviso una y otra vez. Hay que elegirla y confirmarlo a mano.
  const guess = BOARDS.find((b) => cur?.monitorPin && b.pin === cur.monitorPin && (!b.hw.length || b.hw.includes(opts.hw)))
    || BOARDS.find((b) => b.hw.includes(opts.hw) && !b.plusRisk) || BOARDS[BOARDS.length - 1];
  root.innerHTML = `
  <h3>🔘 Botón de aviso ${opts.who ? `<small class="mut">en ${esc(opts.who)}</small>` : ""}</h3>
  <p class="mut">Conecta un pulsador a la radio y, al apretarlo, enviará un mensaje al canal principal${opts.primary ? ` <b>#${esc(opts.primary)}</b>` : ""}. Usa el módulo <i>Detection Sensor</i> del firmware.</p>
  ${cur?.enabled ? `<p class="okbox">✅ Ahora mismo está activado: pin ${cur.monitorPin}, mensaje «${esc(cur.name || "")} detected».</p>
  <p class="btns"><button type="button" class="danger bwOff">⛔ Desactivar el botón ya</button> <span class="mut">Si manda el aviso una y otra vez sin que nadie apriete.</span></p>` : ""}
  ${opts.primaryDefault ? `<p class="warn">⚠️ Tu canal principal es el público por defecto: el firmware NO envía avisos por él. Usa un canal principal propio (con su clave).</p>` : ""}
  ${opts.channels?.length ? `<p class="btns"><span class="mut">¿Quieres que vaya a otro canal?</span> <select class="bwCh">${opts.channels.map(([i, n]) => `<option value="${i}">${esc(n)}</option>`).join("")}</select> <button type="button" class="small bwMk">⭐ Hacer principal</button></p>` : ""}
  <form class="pform bwiz">
    <label class="frow"><span>Placa y pin</span><select class="bwBoard">${BOARDS.map((b) => `<option value="${b.id}" ${b === guess ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label>
    <label class="frow bwPinRow"><span>Número de pin</span><input class="bwPin" type="number" min="0" max="48" value="${cur?.monitorPin || ""}"></label>
    <p class="bwNote mut"></p>
    <label class="frow"><span>Tipo de pulsador</span><select class="bwKind"><option value="gnd" ${cur?.usePullup === false && cur?.detectionTriggerType === TRIG.RISING_EDGE ? "" : "selected"}>Pulsador suelto entre señal y GND</option><option value="grove" ${cur?.usePullup === false && cur?.detectionTriggerType === TRIG.RISING_EDGE ? "selected" : ""}>Módulo Grove Button (Seeed, enchufar y listo)</option></select></label>
    <label class="frow"><span>Texto (máx. 20)</span><input class="bwName" maxlength="20" value="${esc(cur?.name || "SOS")}"></label>
    <p class="mut">Se envía así: <b class="bwPrev"></b> <small>(el firmware añade «detected» en inglés)</small></p>
    <label class="frow"><span>No repetir antes de (s)</span><input class="bwMin" type="number" min="0" value="${cur?.minimumBroadcastSecs || 30}"></label>
    <label class="frow check"><span>Hacer sonar las radios que lo reciban (🔔 timbre)</span><input class="bwBell" type="checkbox" ${cur ? (cur.sendBell ? "checked" : "") : "checked"}></label>
    <label class="frow check bwPlusRow"><span>Confirmo que mi T-Deck <b>no es Plus</b> (no tiene GPS dentro)</span><input class="bwNoPlus" type="checkbox"></label>
    <label class="frow check"><span>Activado</span><input class="bwOn" type="checkbox" ${!cur || cur.enabled || !cur.monitorPin ? "checked" : ""}></label>
  </form>
  <details class="bwGuide" open><summary><b>🛒 Qué comprar y cómo conectarlo</b></summary><div class="bwGuideBody"></div></details>
  <p class="btns"><button class="primary bwSave">Guardar en la radio</button> <button class="small bwTest" type="button">🔄 Leer lo que tiene guardado</button></p>
  <p class="bwResult"></p>`;
  const $ = (c) => root.querySelector(c);
  const board = () => BOARDS.find((b) => b.id === $(".bwBoard").value);
  const upd = () => {
    const b = board();
    $(".bwPinRow").style.display = b.pin != null ? "none" : "";
    $(".bwPlusRow").style.display = b.plusRisk ? "" : "none";
    if (b.pin != null) $(".bwPin").value = b.pin;
    $(".bwNote").textContent = b.note;
    $(".bwPrev").textContent = `${$(".bwName").value.trim() || "SOS"} detected${$(".bwBell").checked ? " 🔔" : ""}`;
    $(".bwGuideBody").innerHTML = `
      <p><b>Necesitas:</b></p>
      <ul>
        <li>Un <b>cable Grove de 4 pines con un extremo suelto</b> (se vende como «Grove to female jumper», «Grove pigtail» o «cable HY2.0 4P 20 cm con terminales»). El conector es el Grove estándar de 2,0 mm.</li>
        <li>Un <b>pulsador normalmente abierto</b> (por ejemplo un pulsador de panel de 12–16 mm o una seta de emergencia «NO»). <i>O bien</i> el módulo <b>Grove Button</b> de Seeed: con él no hay que soldar, se enchufa con un cable Grove normal (elige «Módulo Grove Button» arriba).</li>
        <li>Opcional: funda termorretráctil o cinta para aislar.</li>
      </ul>
      ${$(".bwKind").value === "grove" ? `<p><b>Conexión con el módulo Grove Button:</b> une ${esc(b.port)} con el módulo usando un <b>cable Grove normal (4 pines en los dos extremos)</b>. El módulo se alimenta por el cable rojo y al pulsar pone 3,3 V en el cable amarillo, así que elige en «Placa y pin» la opción del <b>cable amarillo</b>.</p>` : ""}
      <div ${$(".bwKind").value === "grove" ? 'style="display:none"' : ""}>
      <p><b>Conexión:</b> enchufa el cable en ${esc(b.port)}. Une el cable <b>${esc(b.wire || "de señal")}</b> a una pata del pulsador y el <b>negro (GND)</b> a la otra. El <b>rojo</b> y el otro color no se usan: aíslalos para que no toquen nada.</p>
      <div class="bwSvg">${wiringSvg(b)}</div>
      <p class="mut">No hace falta resistencia: la radio activa la suya interna (pull-up). Al apretar, el pin pasa a 0 V y la radio envía el aviso.</p></div>`;
  };
  const mkb = root.querySelector(".bwMk");
  if (mkb) mkb.onclick = async () => { mkb.disabled = true; try { await opts.makePrimary(Number(root.querySelector(".bwCh").value)); } catch (e) { alert("No se pudo: " + (e?.message || e)); } finally { mkb.disabled = false; } };
  ["change", "input"].forEach((ev) => root.addEventListener(ev, upd));
  upd();
  const show = (c) => {
    $(".bwResult").innerHTML = !c ? "⚠️ No se pudo leer la configuración." : c.enabled
      ? `✅ La radio tiene guardado: pin <b>${c.monitorPin}</b>, mensaje «${esc(c.name)} detected»${c.sendBell ? " con 🔔" : ""}, mínimo ${c.minimumBroadcastSecs || 0} s entre avisos.`
      : "⚪ El botón de aviso está desactivado en la radio.";
  };
  const off = $(".bwOff");
  if (off) off.onclick = async () => {
    if (!confirm("¿Desactivar el botón de aviso en esta radio?\n\nDejará de enviar avisos. La radio se reiniciará.")) return;
    off.disabled = true; off.textContent = "Desactivando…";
    try {
      const cfg = clone(P.ModuleConfig.ModuleConfig_DetectionSensorConfigSchema, cur);
      Object.assign(cfg, { enabled: false, stateBroadcastSecs: 0 });
      await opts.save(cfg, false);
      $(".bwResult").textContent = "Desactivado. Comprobando…";
      let got = null;
      for (let i = 0; i < 4 && !got; i++) { await new Promise((r) => setTimeout(r, i ? 6000 : 2000)); try { got = await opts.reread(); } catch {} }
      show(got); off.textContent = got && !got.enabled ? "✅ Desactivado" : "⛔ Desactivar el botón ya";
    } catch (e) { $(".bwResult").textContent = "⚠️ No se pudo desactivar: " + (e?.message || e); off.textContent = "⛔ Desactivar el botón ya"; }
    finally { off.disabled = false; }
  };
  $(".bwTest").onclick = async () => { $(".bwResult").textContent = "Leyendo…"; try { show(await opts.reread()); } catch (e) { $(".bwResult").textContent = "⚠️ " + (e?.message || e); } };
  $(".bwSave").onclick = async () => {
    const b = board(), pin = Number($(".bwPin").value);
    if (!pin && pin !== 0) return alert("Falta el número de pin");
    if (b.plusRisk && $(".bwOn").checked && !$(".bwNoPlus").checked) return alert("En la T-Deck Plus no se puede: ese puerto va al GPS interno y el aviso se enviaría solo una y otra vez.\n\nSi tu T-Deck es la normal (sin GPS), marca la casilla de confirmación.");
    const cfg = clone(P.ModuleConfig.ModuleConfig_DetectionSensorConfigSchema, cur || create(P.ModuleConfig.ModuleConfig_DetectionSensorConfigSchema));
    Object.assign(cfg, {
      enabled: $(".bwOn").checked, monitorPin: pin, name: ($(".bwName").value.trim() || "SOS").slice(0, 20),
      minimumBroadcastSecs: Math.max(0, Number($(".bwMin").value) || 0), stateBroadcastSecs: 0,
      sendBell: $(".bwBell").checked, ...($(".bwKind").value === "grove" ? { usePullup: false, detectionTriggerType: TRIG.RISING_EDGE } : { usePullup: true, detectionTriggerType: TRIG.FALLING_EDGE }),
    });
    const gpsOff = !!b.gpsOff && cfg.enabled;
    if (!confirm(`¿Guardar el botón de aviso?\n\nPin ${pin} · mensaje «${cfg.name} detected»${cfg.sendBell ? " 🔔" : ""}${gpsOff ? "\nSe desactivará el GPS (ese puerto queda para el botón)." : ""}\n\nLa radio se reiniciará.`)) return;
    const btn = $(".bwSave");
    btn.disabled = true; btn.textContent = "Guardando…";
    try {
      await opts.save(cfg, gpsOff);
      $(".bwResult").textContent = "Guardado. Comprobando lo que quedó en la radio…";
      let got = null;
      for (let i = 0; i < 4 && !got; i++) { await new Promise((r) => setTimeout(r, i ? 6000 : 2000)); try { got = await opts.reread(); } catch {} }
      show(got);
      if (got && (got.monitorPin !== cfg.monitorPin || got.enabled !== cfg.enabled || got.name !== cfg.name)) $(".bwResult").innerHTML += "<br>⚠️ No coincide con lo enviado: vuelve a guardar.";
    } catch (e) { $(".bwResult").textContent = "⚠️ No se guardó: " + (e?.message || e); }
    finally { btn.disabled = false; btn.textContent = "Guardar en la radio"; }
  };
}
