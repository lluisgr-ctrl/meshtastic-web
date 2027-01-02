import { isNative, keepAlive, nativePick, carNotify, carClear, onCar, carSetConvs, carDiag, carTest, nativeAsk } from "./native.js"; // primero: en la app Android pone el Bluetooth nativo
import { HW_MODELS } from "./hwmodels.js";
import { MeshDevice, Protobuf } from "@meshtastic/core";
import { TransportWebBluetooth } from "@meshtastic/transport-web-bluetooth";
import { TransportWebSerial } from "@meshtastic/transport-web-serial";
import { TransportHTTP } from "@meshtastic/transport-http";
import { speedUpHttp } from "./httpfast.js";
speedUpHttp(TransportHTTP);

// WiFi: la librería da la radio por perdida en cuanto UNA escritura o lectura tarda más de 4-7 s (y @meshtastic/core
// vacía la cola de envíos). Solo se avisa si la radio lleva 45 s sin contestar. Si fallaron LECTURAS (la radio se
// ha reiniciado, p. ej. al grabarla o cambiar Ajustes › Conexion) al volver se llama a t.onBack: la radio reiniciada
// acepta lo que se le manda pero no devuelve nada hasta que se le vuelve a pedir la configuración («enviando…» eterno).
function tameHttp(t) {
  const emit = t.emitStatus.bind(t);
  let since = 0, readFail = false;
  t.emitStatus = (next, reason) => {
    if (next === 2 && !t.closingByUser) {
      if (!since) since = Date.now();
      if (String(reason || "").startsWith("read")) readFail = true;
      if (Date.now() - since < 45e3) return;
    } else {
      if (since && next === 5 && readFail) t.onBack?.();
      since = 0; readFail = false;
    }
    emit(next, reason);
  };
  return t;
}
import { DemoTransport } from "./demo-transport.js";
import { create, clone, toBinary, fromBinary } from "@bufbuild/protobuf";
import * as Adv from "./advanced.js";
import * as Rem from "./remote.js";
import * as Wp from "./waypoints.js";
import * as Cov from "./coverage.js";
import * as Off from "./offlinemap.js";
import { toggleMeasure } from "./measure.js";
import { openBaseCmds, CMDS as BASE_CMDS } from "./basecmds.js";
import { parseOfficialBackup, mergeConvs } from "./importer.js";
import { exportFavorites, importFavoritesFile, exportChannels, importChannelsFile } from "./favorites.js";
import { openQrImport } from "./qrchannels.js";
import { snrHtml, rssiHtml } from "./sigq.js";
import { MqttBridge, proxyAvailable } from "./mqttproxy.js";

const BROADCAST = 0xffffffff;
// En un traceroute, el firmware pone 0xffffffff donde un repetidor pasó el mensaje sin apuntarse (no puede leerlo o es antiguo).
const UNK_HOP = "repetidor desconocido";
// Números especiales de want_config del firmware (PhoneAPI.h): solo ajustes / solo nodos.
const CFG_ONLY = 69420, NODES_ONLY = 69421;
const STATUS = { 1: "Reiniciando", 2: "Desconectado", 3: "Conectando…", 4: "Reconectando…", 5: "Enlazando… (aún no lista)", 6: "Cargando datos de la radio…", 7: "Listo" };
const KINDS = { ble: "Bluetooth", usb: "USB", demo: "Demo" };
const COLORS = ["#22c55e", "#f97316", "#a855f7", "#06b6d4"];
const MAX_PANELS = 4;
const ADV_TABS = new Set(["telemetry", "config", "packets", "remote"]);
// Por defecto, modo Basic. Simple/Advanced solo aparecen si se marca "Más opciones" (se recuerda).
// Dos modos: Básico (interno "easy") y Avanzado. El antiguo modo Simple pasa a Básico.
const app = { mode: localStorage.getItem("mesh.mode") === "advanced" ? "advanced" : "easy", panels: [] };
const $ = (s) => document.querySelector(s);

// =====================================================================
// Un Panel = una radio conectada, con su propia pantalla.
// Se pueden tener varios a la vez (pantalla partida).
// =====================================================================
class Panel {
  constructor() {
    this.root = $("#panelTpl").content.firstElementChild.cloneNode(true);
    this.color = COLORS.find((c) => !app.panels.some((p) => p.color === c)) || COLORS[0];
    this.root.addEventListener("pointerdown", () => { if (app.active !== this) { app.active = this; renderRadioTabs(); this.markSeen(); } }, true);
    this.root.style.setProperty("--pc", this.color);
    { // Raíl (PC) / barra abajo (móvil): pestañas y vistas en un mismo contenedor.
      const body = document.createElement("div"); body.className = "pbody";
      const tabs = this.root.querySelector(".tabs"), views = this.root.querySelector(".views");
      tabs.before(body); body.append(tabs, views);
    }
    this.chatList = true; // móvil: Mensajes empieza en la lista de conversaciones
    this.state = this.freshState();
    this.cfgSection = "user";
    this.renderPending = false;
    $("#panels").append(this.root);
    this.bind();
    loadMessages(this);
    this.setTab("chat");
  }

  freshState() {
    return {
      device: null, transport: null, kind: null, status: 2,
      myNum: null, myUser: null, firmware: null, lora: null,
      nodes: new Map(), channels: new Map(), channelsRaw: new Map(),
      config: {}, moduleConfig: {}, telemetry: new Map(), neighbors: new Map(), packets: [], localStats: null,
      convs: {}, unread: {}, current: "ch:0", tab: "chat", log: [],
    };
  }

  q(sel) { return this.root.querySelector(sel); }
  qa(sel) { return this.root.querySelectorAll(sel); }

  bind() {
    const hasBle = !!navigator.bluetooth, hasSerial = !!navigator.serial;
    this.q(".btnBle").disabled = !hasBle;
    this.q(".btnUsb").disabled = !hasSerial;
    // En la APK, sin elegir baudios (la zona de conectar ocupaba media pantalla): siempre 115200, lo que usa Meshtastic.
    if (isNative) this.q(".baud").closest("label").classList.add("noBaud");
    const warn = [];
    if (!hasBle) warn.push("Bluetooth");
    if (!hasSerial) warn.push("USB");
    let msg = warn.length ? `Este navegador no permite ${warn.join(" ni ")}. Usa Chrome o Edge (en Android, Chrome sirve para Bluetooth). En iPhone no funciona.` : "";
    if (!window.isSecureContext) msg += " Abre la app desde https:// o localhost para que funcione la conexión.";
    this.q(".support").textContent = msg;

    this.q(".btnBle").onclick = () => this.connect("ble");
    this.q(".btnUsb").onclick = () => this.connect("usb");
    { const ip = this.q(".wifiIp"); ip.value = localStorage.getItem("mesh.wifiIp") || "";
      this.q(".btnWifi").onclick = () => this.connect("wifi"); }
    this.q(".btnDemo").onclick = () => this.connect("demo");
    this.q(".btnDisc").onclick = () => { this.disconnect(); this.manualOff = true; rememberBle(); setTimeout(updateKeepAlive, 500); };
    this.q(".btnReconn").onclick = () => this.reconnectNow();
    // Basic y Simple: botón de mapa en la cabecera (abre/cierra el mapa con los nodos).
    this.q(".nodeRefresh").onclick = async () => {
      const s = this.state;
      if (!this.ready()) return this.toast("Espera a que la radio esté Lista");
      this.toast("Pidiendo la lista de nodos a la radio…");
      this.addLog("Actualizando nodos");
      try { await s.device.configure(); this.toast(`Lista actualizada: ${s.nodes.size - 1} nodos`); }
      catch (e) { this.toast("No se pudo actualizar: " + (e?.message || e)); }
    };
    this.q(".btnClose").onclick = () => closePanel(this);
    this.qa(".tabs button[data-tab]").forEach((b) => (b.onclick = () => {
      this.state.focusNum = null;
      // En el móvil, tocar «Mensajes» estando ya en un chat vuelve a la lista de conversaciones.
      if (b.dataset.tab === "chat" && this.state.tab === "chat" && isNarrow() && !this.chatList) return this.backToList();
      this.setTab(b.dataset.tab);
    }));
    { // «⋯ Más» (móvil, Avanzado): Telemetría, Configuración, Paquetes y Remoto.
      const more = this.q(".tabMore"), menu = this.q(".moreMenu");
      more.onclick = (e) => {
        e.stopPropagation();
        if (!menu.hidden) { menu.hidden = true; return; }
        menu.innerHTML = "";
        for (const t of this.qa(".tabs button.adv[data-tab]")) {
          const b = document.createElement("button");
          b.textContent = t.querySelector("i").textContent + "  " + ({ config: "Configuración" }[t.dataset.tab] || t.querySelector(".tl").textContent);
          b.classList.toggle("on", t.dataset.tab === this.state.tab);
          b.onclick = () => { menu.hidden = true; this.setTab(t.dataset.tab); };
          menu.append(b);
        }
        menu.hidden = false;
      };
      document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target)) menu.hidden = true; });
    }
    this.q(".nfBtn").onclick = () => this.q(".nodebar").classList.toggle("nfOpen");
    window.addEventListener("popstate", () => { if (document.querySelector(".nodeSheet") || this._sheetPop) return; if (!this.chatList) { this.chatList = true; this.applyChatMode(); } });
    this.q(".messages").addEventListener("click", (e) => { const r = e.target.closest(".relay[data-from]"); if (r) { nodePreview(null); return this.routePop(r); } const t = e.target.closest(".nlink"); if (t) { nodePreview(null); this.showNode(Number(t.dataset.num)); } });
    if (matchMedia("(hover: hover)").matches) {
      const box = this.q(".messages");
      box.addEventListener("mouseover", (e) => { const t = e.target.closest(".nlink"); if (t) nodePreview(this, t); });
      box.addEventListener("mouseout", (e) => { if (e.target.closest(".nlink") && !e.relatedTarget?.closest?.(".nlink")) nodePreview(null); });
      box.addEventListener("scroll", () => nodePreview(null), { passive: true });
    }
    this.q(".sendBtn").onclick = () => this.send();
    this.q(".statsAll").onclick = () => this.sendStats(null);
    this.setupEmoji();
    // Android: al abrir el teclado la ventana se encoge; se baja al último mensaje.
    this.q(".msgInput").addEventListener("focus", () => this.toBottom(1500));
    { // Botón «⬇» para volver al final cuando se ha subido en el chat (y «⬇ N nuevos» si llegan mensajes).
      const box = this.q(".messages"), jb = this.q(".jumpBtn");
      const far = () => box.scrollHeight - box.scrollTop - box.clientHeight > 200;
      this.updJump = () => { const f = far(); if (!f) this.jumpNew = 0; jb.hidden = !f; jb.classList.toggle("new", !!this.jumpNew); jb.textContent = this.jumpNew ? `⬇ ${this.jumpNew} nuevo${this.jumpNew === 1 ? "" : "s"}` : "⬇"; };
      box.addEventListener("scroll", () => this.updJump(), { passive: true });
      jb.onclick = () => { this.jumpNew = 0; box.scrollTo({ top: box.scrollHeight, behavior: "smooth" }); };
    }
    window.visualViewport?.addEventListener("resize", () => { if (document.activeElement === this.q(".msgInput")) this.toBottom(800); });
    // En Android no se toca el cuadro mientras el teclado está componiendo una palabra: cambiarle el alto o
    // lo de alrededor a cada letra hacía que el texto no se viera y saliera al revés.
    { const mi = this.q(".msgInput"); let comp = false, t = 0;
      const later = () => { cancelAnimationFrame(t); t = requestAnimationFrame(() => { if (!comp) { this.updateCount(); this.updateMentions(); } }); };
      // Mientras escribes no se repinta nada (con muchos nodos los refrescos ocupaban el móvil y el teclado
      // perdía la pista del cursor: el texto no se veía y salía al revés). Se repinta al parar 1,5 s.
      const typing = () => { this._typingUntil = Date.now() + 1500; };
      mi.addEventListener("compositionstart", () => { comp = true; typing(); });
      mi.addEventListener("compositionupdate", typing);
      mi.addEventListener("keydown", typing);
      mi.addEventListener("compositionend", () => { comp = false; typing(); later(); });
      mi.addEventListener("input", (e) => { typing(); if (e.isComposing || comp) return; later(); });
      mi.addEventListener("blur", () => { this._typingUntil = 0; }); }
    this.q(".msgInput").addEventListener("blur", () => setTimeout(() => { const mp = this.q(".mentPop"); if (mp) mp.hidden = true; }, 150));
    this.q(".msgInput").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); this.send(); } });
    this.q(".btnTx").onclick = () => this.toggleTx();
    this.q(".btnPhoneGps").onclick = () => this.togglePhoneGps();
    { const sel = this.q(".nearKm"); if (sel) { sel.value = nearKm() + ""; sel.onchange = () => { localStorage.setItem("mesh.nearKm", sel.value); for (const n of this.state.nodes.values()) n.nearIn = undefined; this.toast(+sel.value ? `📍 Te avisaré si un favorito está a menos de ${fmtKm(+sel.value)}` : "📍 Aviso de cercanía desactivado"); this.checkNear(); }; } }
    // APK: estado de Android Auto y aviso de prueba (Radio › Guardar/Cargar).
    if (isNative && this.q(".carRow")) {
      const row = this.q(".carRow"), st = this.q(".carSt");
      row.hidden = false; this.q(".carGrp").hidden = false;
      const upd = () => carDiag().then((d) => { if (!d) return; st.textContent = (d.car === 2 ? "🟢 conectado al coche." : d.car === 1 ? "🟢 coche con Android." : "⚪ sin coche ahora.") + (d.notif ? "" : " ⚠️ Los avisos de la app están desactivados.")
        + (d.screen ? " Pantalla propia abierta en el coche hace " + ago(d.screen) + " (nivel " + d.api + ")." : d.bind ? " Android Auto contactó con la app hace " + ago(d.bind) + " pero no abrió la pantalla." : " Android Auto nunca ha abierto la pantalla propia."); });
      upd(); setInterval(upd, 10000);
      this.q(".carTestBtn").onclick = () => { carTest(); this.toast("🚗 Aviso de prueba enviado"); setTimeout(upd, 500); };
    }
    // 🏠 Filtro de casa (Radio): se guarda en la radio, que lo aplica sola (firmware propio).
    { const g = this.q(".homeGrp"); if (g) {
      const cut = this.q(".hfCut"); for (let v = -3; v >= -12; v--) cut.add(new Option(v + " dB", v)); cut.value = "-7";
      g.addEventListener("toggle", () => { if (g.open) { this.fillHomeSel(); if (this.state.status === 7) this.homeAsk("HOMEF?"); } });
      this.q(".hfRead").onclick = () => this.homeAsk("HOMEF?");
      this.q(".hfSave").onclick = () => {
        const on = this.q(".hfOn").checked, h = this.q(".hfHome").value;
        if (on && !h) return this.toast("Elige el nodo de casa");
        this.homeAsk(`HOMEF=${on ? 1 : 0},${h || "0"},${this.q(".hfCut").value}`);
      };
    } }
    { const g = this.q(".netGrp"); if (g) {
      g.addEventListener("toggle", () => g.open && this.renderNetProxy());
      this.q(".mpOn").onchange = (e) => this.setNetProxy(e.target.checked);
      this.q(".mpAll").onclick = () => this.netFixChans();
      this.q(".mpClr").onclick = () => this.netClear();
      this.q(".mpSave").onclick = async () => {
        const s = this.state; if (s.status !== 7) return this.toast("Conecta la radio primero");
        if (!confirm("Se guardan en la radio los cambios pendientes y se reinicia. ¿Seguir?")) return;
        try { await Promise.race([s.device.commitEditSettings(), new Promise((r) => setTimeout(r, 4000))]); } catch {}
        this.toast("💾 Guardado. La radio se reinicia y vuelve en unos segundos.");
        this.addLog("💾 Guardar y reiniciar (Internet por el móvil)");
      };
    } }
    this.q(".btnNotif").onclick = () => window.Notification?.requestPermission().then((p) => this.toast(p === "granted" ? "Notificaciones activadas" : "Notificaciones bloqueadas"));
    this.q(".composer .cmdConv").onclick = (e) => { e.stopPropagation(); if (this.state.current?.startsWith("dm:")) openBaseCmds(this, Number(this.state.current.split(":")[1])); };
    this.q(".chatTitle").onclick = (e) => {
      if (e.target.closest(".backConv")) return this.backToList();
      if (e.target.closest(".muteConv")) return this.toggleMute(this.state.current);
      if (e.target.closest(".toNode")) return this.nodeSheet(Number(this.state.current.slice(3)));
      if (e.target.closest(".delConv")) {
        // Borrar un privado: desaparece de la lista con sus mensajes (vuelve si esa persona escribe).
        const s = this.state, k = s.current;
        if (!k.startsWith("dm:")) return;
        if (!confirm(`¿Borrar el chat con ${this.shortName(Number(k.slice(3)))}? Se quitan la pestaña y sus mensajes (solo en esta app).`)) return;
        delete s.convs[k]; delete s.unread[k];
        s.current = "ch:0";
        saveMessages(this); this.renderAll(); this.toast("Chat borrado");
        return;
      }
      if (!e.target.closest(".clearConv")) return;
      const s = this.state, label = this.convList().find((c) => c.key === s.current)?.label || "esta conversación";
      if (!s.convs[s.current]?.length) return this.toast("No hay mensajes que borrar");
      if (!confirm(`¿Borrar los mensajes de ${label}? Solo se borran en esta app, no en la radio ni en los demás.`)) return;
      s.convs[s.current] = []; delete s.unread[s.current]; // la conversación se queda en la lista, vacía
      saveMessages(this); this.renderAll(); this.toast("Conversación vaciada");
    };
    this.q(".btnClear").onclick = () => { if (confirm("¿Borrar todos los mensajes guardados de esta radio?")) { for (const k of Object.keys(this.state.convs)) this.state.convs[k] = []; saveMessages(this); this.renderAll(); } };
    this.q(".btnQr").onclick = () => openQrImport(this);
    // Guardar en un archivo (cada botón un tipo) y Cargar desde un archivo (detecta qué es).
    this.qa("[data-exp]").forEach((b) => (b.onclick = () => {
      const k = b.dataset.exp;
      if (k === "app") return exportAppData(this);
      if (!this.ready()) return this.toast("Conecta una radio primero");
      if (k === "json" || k === "cfg") Adv.exportConfig(this, k);
      else if (k === "canales") exportChannels(this);
      else exportFavorites(this);
    }));
    // En la APK, selector nativo (el del WebView da «could not be read» con muchos archivos).
    const pickFile = (chats) => {
      this.chatsOnly = chats;
      if (!isNative) { this.q(".anyFile").value = ""; return this.q(".anyFile").click(); }
      nativePick().then((f) => f && onFile(f), (err) => { if (!/cancel/i.test(err?.message || "")) alert("No se pudo abrir el archivo: " + (err?.message || err)); });
    };
    this.q(".btnImpChats").onclick = () => pickFile(true);
    this.q(".btnImpAny").onclick = () => pickFile(false);
    this.q(".anyFile").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; onFile(f); };
    const onFile = (f) => {
      if (!f) return this.toast("No se ha elegido ningún archivo");
      this.toast(`📂 Leyendo «${f.name}» (${Math.max(1, Math.round(f.size / 1024))} KB)…`);
      if (this.chatsOnly) { this.chatsOnly = false; return this.importOfficial(f); }
      this.importAny(f).catch((err) => alert("No se pudo leer el archivo: " + (err?.message || err)));
    };
    this.q(".btnAviso").onclick = () => (this.ready() ? Adv.openLocalButton(this) : this.toast("Conecta una radio primero"));
    this.q("#pktFilter").oninput = () => this.renderSoon();
    const nf = this.q(".nodeFilter"), ns = this.q(".nodeSort");
    nf.value = localStorage.getItem("mesh.nodeFilter") || "2";
    ns.value = localStorage.getItem("mesh.nodeSort") || "recent";
    nf.onchange = () => { localStorage.setItem("mesh.nodeFilter", nf.value); this.renderAll(); };
    ns.onchange = () => { localStorage.setItem("mesh.nodeSort", ns.value); this.renderAll(); };
    this.q(".nodeSearch").oninput = () => this.renderAll();
    this.q(".btnFit").onclick = () => Adv.fitMap(this);
    this.q(".btnMe").onclick = () => Adv.locateMe(this);
    this.q(".btnWpt").onclick = () => Wp.startAddWpt(this);
    this.q(".btnOff").onclick = () => { if (!this.map) return this.toast("Abre primero el mapa"); Off.offlineMenu(this); };
    this.q(".btnTrail").onclick = () => { const off = localStorage.getItem("mesh.trails") === "0"; localStorage.setItem("mesh.trails", off ? "1" : "0"); this.toast(off ? "〰 Rastros visibles" : "Rastros ocultos"); Adv.renderMap(this); };
    this.q(".btnMapClose").onclick = () => this.closeMap();
    this.q(".btnMapFilt").onclick = () => this.cycleMapFilter();
    this.q(".btnMeasure").onclick = () => toggleMeasure(this);
    this.q(".btnRouteOff").onclick = () => { this.mapRoute = null; Adv.renderMap(this); };
    Adv.bindMaintenance(this);
  }

  // Solo se puede enviar cuando la radio ha terminado de cargar ("Listo"): antes, la conexión
  // puede no ser real todavía.
  ready() {
    const s = this.state;
    if (!s.device) return false;
    if (s.status === 7) return true;
    // Mientras sigue cargando nodos ya se puede usar: la radio manda antes sus canales y ajustes,
    // así que con su número, los canales y al menos 5 nodos se deja enviar, hacer ping, etc.
    return (s.status === 5 || s.status === 6) && !!s.myNum && s.channels?.size > 0 && s.nodes.size >= 6;
  }

  // ¿Es la radio que estás usando? Con varias, solo la última que has tocado (o la visible en el móvil).
  inFocus() {
    if (document.hidden || this.root.classList.contains("mhide")) return false;
    return app.panels.length < 2 || app.active === this;
  }

  // 🆕 Nodos nuevos: cuándo se oyó cada nodo por primera vez con esta radio (LS mesh.firstSeen.<myNum>).
  // La primera vez se apuntan todos los conocidos como antiguos, para que no salga todo como nuevo.
  loadFirstSeen() {
    const s = this.state, k = "mesh.firstSeen." + s.myNum;
    let m = null; try { m = JSON.parse(localStorage.getItem(k) || "null"); } catch {}
    if (!m) { m = {}; for (const num of s.nodes.keys()) m[num] = 0; }
    for (const num of s.nodes.keys()) if (!(num in m)) m[num] = Date.now();
    s.firstSeen = m; this.saveFirstSeen();
  }
  saveFirstSeen() { const s = this.state; if (s.firstSeen && s.myNum) try { localStorage.setItem("mesh.firstSeen." + s.myNum, JSON.stringify(s.firstSeen)); } catch {} }
  // 🪫 Aviso de batería baja: solo de mi radio y de los favoritos. Una vez por bajada (se rearma al pasar del 30 %)
  // y como mucho cada 6 h por nodo, también entre sesiones (LS mesh.batWarn.<myNum>).
  checkBattery(num) {
    const s = this.state, n = s.nodes.get(num), lvl = n?.battery;
    if (!lvl || !s.myNum || lvl > 100) return;
    const mine = num === s.myNum;
    if (!mine && !n.fav) return;
    const key = "mesh.batWarn." + s.myNum;
    let w = {}; try { w = JSON.parse(localStorage.getItem(key) || "{}"); } catch {}
    if (lvl > 30) { if (w[num]) { delete w[num]; localStorage.setItem(key, JSON.stringify(w)); } return; }
    if (lvl > 20 || Date.now() - (w[num] || 0) < 6 * 3600e3) return;
    w[num] = Date.now(); localStorage.setItem(key, JSON.stringify(w));
    const txt = mine ? `🪫 Tu radio ${this.nodeName(num)} tiene poca batería: ${lvl} %` : `🪫 ${this.nodeName(num)} (favorito) tiene poca batería: ${lvl} %`;
    this.toast(txt); this.addLog(txt);
    if (mine) navigator.vibrate?.([150, 80, 150]);
    if (document.hidden) notify("Batería baja", txt.slice(3));
  }

  // 💤 Un favorito que se oía en esta conexión lleva más de 2 h callado: un aviso (una vez por silencio).
  checkQuiet() {
    const s = this.state;
    if (s.status !== 7) { s.connT = 0; return; }
    s.connT ||= Date.now();
    for (const n of s.nodes.values()) {
      if (!n.fav || n.num === s.myNum || !n.lastHeard || n.lastHeard < s.connT - 60e3 || Date.now() - n.lastHeard < 2 * 3600e3 || n.quietT === n.lastHeard) continue;
      n.quietT = n.lastHeard;
      const where = n.lat && s.nodes.get(s.myNum)?.lat ? ` · última vez a ${fmtKm(distKm(s.nodes.get(s.myNum).lat, s.nodes.get(s.myNum).lon, n.lat, n.lon))}` : "";
      const txt = `💤 ${this.nodeName(n.num)} (favorito) no se oye desde ${new Date(n.lastHeard).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}${where}`;
      this.toast(txt); this.addLog(txt);
      if (document.hidden) notify("Favorito callado", txt.slice(3));
    }
  }

  // 📍 Un favorito entra en el radio elegido (LS mesh.nearKm, por defecto 1 km) alrededor de mi radio o de mí.
  // Avisa al entrar; para volver a avisar tiene que alejarse 1,5 veces esa distancia. Solo posiciones de la última hora.
  checkNear(num) {
    const s = this.state, lim = nearKm();
    if (!lim || !s.myNum) return;
    for (const n of num != null ? [s.nodes.get(num)].filter(Boolean) : s.nodes.values()) {
      if (!n.fav || n.num === s.myNum || !n.lat) continue;
      const fresh = Math.max(n.posT || 0, n.lastHeard || 0) > Date.now() - 3600e3;
      const d = this.distOf(n);
      if (d == null || !fresh) continue;
      if (d <= lim && !n.nearIn) {
        n.nearIn = true;
        const me = s.nodes.get(s.myNum), o = me?.lat ? me : this.meLoc;
        const txt = `📍 ${this.nodeName(n.num)} (favorito) está cerca: ${fmtKm(d)} · ${bearingTxt(o.lat, o.lon, n.lat, n.lon).replace(/<[^>]+>/g, "")}`;
        this.toast(txt); this.addLog(txt);
        try { navigator.vibrate?.([120, 60, 120]); } catch {}
        if (document.hidden) notify("Favorito cerca", txt.slice(3));
      } else if (d > lim * 1.5) n.nearIn = false;
    }
  }

  // 📈 Historial de la red (24 h): cada 5 min se apunta uso del canal, mi TX y nodos oídos en los últimos 15 min.
  sampleNet() {
    const s = this.state;
    if (s.status !== 7 || !s.myNum) return;
    if (s.netKey !== s.myNum) { s.netKey = s.myNum; try { s.netH = JSON.parse(localStorage.getItem("mesh.net." + s.myNum) || "[]"); } catch { s.netH = []; } }
    const now = Date.now();
    if (s.netH.length && now - s.netH.at(-1)[0] < 5 * 60e3) return;
    const m = s.selfMetrics || {}, st = s.localStats || {};
    const ch = st.channelUtilization ?? m.channelUtilization, tx = st.airUtilTx ?? m.airUtilTx;
    const act = [...s.nodes.values()].filter((n) => n.num !== s.myNum && n.lastHeard && now - n.lastHeard < 15 * 60e3).length;
    s.netH.push([now, ch != null ? Math.round(ch * 10) / 10 : null, tx != null ? Math.round(tx * 10) / 10 : null, act]);
    s.netH = s.netH.filter((x) => now - x[0] < 864e5);
    try { localStorage.setItem("mesh.net." + s.myNum, JSON.stringify(s.netH)); } catch {}
  }

  netChart() {
    const h = this.state.netH || [];
    if (h.length < 3) return `<p class="mut">Se va llenando sola: un dato cada 5 minutos mientras la app está conectada (${h.length} de momento).</p>`;
    const W = 340, H = 96, now = Date.now(), t0 = now - 864e5;
    const chV = h.filter((x) => x[1] != null), maxCh = Math.max(30, ...chV.map((x) => x[1])), maxN = Math.max(4, ...h.map((x) => x[3]));
    const X = (t) => 2 + ((t - t0) / 864e5) * (W - 4), Yc = (v) => H - 14 - (v / maxCh) * (H - 22), Yn = (v) => H - 14 - (v / maxN) * (H - 22);
    const seg = (pts, y) => pts.map((x, i) => `${i && x[0] - pts[i - 1][0] < 20 * 60e3 ? "L" : "M"}${X(x[0]).toFixed(1)},${y(x).toFixed(1)}`).join("");
    const area = chV.length ? `<path d="${seg(chV, (x) => Yc(x[1]))}" class="nc"/>` : "";
    const nodes = `<path d="${seg(h, (x) => Yn(x[3]))}" class="nn"/>`;
    let ticks = "";
    for (let d = new Date(t0); d.getTime() <= now; d = new Date(d.getTime() + 3600e3)) {
      if (d.getHours() % 6 || d.getMinutes() > 59) continue;
      const hh = new Date(d); hh.setMinutes(0, 0, 0); if (hh.getTime() < t0) continue;
      ticks += `<line x1="${X(hh.getTime()).toFixed(1)}" x2="${X(hh.getTime()).toFixed(1)}" y1="4" y2="${H - 14}" class="tk"/><text x="${Math.min(W - 10, Math.max(10, X(hh.getTime()))).toFixed(1)}" y="${H - 3}" class="tl">${String(hh.getHours()).padStart(2, "0")}h</text>`;
    }
    const lim = 25 <= maxCh ? `<line x1="0" x2="${W}" y1="${Yc(25).toFixed(1)}" y2="${Yc(25).toFixed(1)}" class="lim"/>` : "";
    const hm = (t) => new Date(t).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
    const pk = chV.reduce((a, b) => (b[1] > a[1] ? b : a), chV[0] || [0, 0]), pn = h.reduce((a, b) => (b[3] > a[3] ? b : a), h[0]);
    const avg = chV.length ? chV.reduce((a, b) => a + b[1], 0) / chV.length : null;
    return `<svg class="netChart" viewBox="0 0 ${W} ${H}">${ticks}${lim}${area}${nodes}</svg>
      <small class="mut"><span class="lgC">━</span> Uso del canal${avg != null ? `: media ${avg.toFixed(1)} %, pico ${pk[1]} % a las ${hm(pk[0])}` : ""} · <span class="lgN">━</span> Nodos activos: máx ${pn[3]} a las ${hm(pn[0])}${lim ? " · <span style=\"color:#e0a030\">╌</span> 25 % = saturado" : ""}</small>`;
  }

  noteFirstSeen(num) {
    const s = this.state;
    if (!s.firstSeen || num === s.myNum || num in s.firstSeen) return;
    s.firstSeen[num] = Date.now(); this.saveFirstSeen();
  }
  isNewNode(n) { const t = this.state.firstSeen?.[n.num]; return !!t && Date.now() - t < 24 * 3600e3; }

  // Marca una conversación como leída y recuerda cuántos había sin leer, para la línea «N nuevos».
  readConv(key) {
    const n = this.state.unread[key];
    if (n) this.newMark = { key, n, scroll: true };
    else if (this.newMark?.key !== key) this.newMark = null;
    delete this.state.unread[key];
    if (isNative && this.state.myNum) carClear(this.state.myNum + "|" + key);
  }

  // Aviso de mensaje para la APK (y Android Auto): formato de mensajería con Responder y Marcar como leído.
  carMsg(key, from, text) {
    const s = this.state, [t, v] = key.split(":");
    const ch = t === "ch" ? s.channels.get(Number(v)) : null;
    carNotify({ key: s.myNum + "|" + key, conv: t === "ch" ? "#" + (ch?.name || (Number(v) === 0 ? "General" : "Canal " + v)) : this.nodeName(from),
      sender: this.nodeName(from), text: String(text).replace(/\u0007/g, "").trim(), group: t === "ch", me: this.nodeName(s.myNum) });
  }
  // Respuesta dictada en el coche (o escrita en el aviso): se manda como un mensaje normal, o queda en cola sin conexión.
  async sendFromCar(key, text) {
    const s = this.state, parts = splitMsg(text);
    if (!this.ready()) {
      parts.forEach((t, i) => (s.convs[key] ||= []).push({ id: "q" + Date.now() + "_" + i, from: s.myNum, mine: true, text: t, time: Date.now(), status: "queued" }));
      saveMessages(this); this.renderAll(); return;
    }
    for (let i = 0; i < parts.length; i++) { this.sendTextTo(key, parts[i]); if (i < parts.length - 1) await new Promise((r) => setTimeout(r, 2500)); }
    this.readConv(key); updateAppBadge(); this.renderSoon();
  }

  // Conversaciones silenciadas (sin aviso del sistema ni número en el icono). Por radio.
  mutedKey() { return "mesh.muted." + (this.state.myNum || 0); }
  isMuted(key) { try { return JSON.parse(localStorage.getItem(this.mutedKey()) || "[]").includes(key); } catch { return false; } }
  toggleMute(key) {
    let l = []; try { l = JSON.parse(localStorage.getItem(this.mutedKey()) || "[]"); } catch {}
    const on = !l.includes(key);
    l = on ? [...l, key] : l.filter((k) => k !== key);
    localStorage.setItem(this.mutedKey(), JSON.stringify(l));
    this.toast(on ? "🔕 Silenciado" : "🔔 Avisos activados");
    this.renderAll();
  }
  unreadTotal() { return Object.entries(this.state.unread).reduce((a, [k, n]) => a + (this.isMuted(k) ? 0 : n), 0); }

  // Al volver a ver la conversación abierta, se marca como leída.
  markSeen() {
    const s = this.state;
    if (s.tab === "chat" && this.inFocus() && s.unread[s.current]) { this.readConv(s.current); updateAppBadge(); this.renderSoon(); }
  }

  setTab(t) {
    nodePreview(null);
    if (t === "map" && !this._openingMap && this.state.tab !== "map") this.mapBack = this.state.tab;
    if (app.mode !== "advanced" && ADV_TABS.has(t)) t = "chat";
    this.state.tab = t;
    this.saveUi();
    if (t === "chat") this.readConv(this.state.current);
    this.qa(".tabs button[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
    this.q(".tabMore").classList.toggle("on", ADV_TABS.has(t));
    this.q(".moreMenu").hidden = true;
    this.qa(".view").forEach((v) => (v.hidden = v.dataset.view !== t));
    this.applyChatMode();
    if (t === "config") Adv.renderConfig(this);
    if (t === "remote") Rem.renderRemoteTab(this);
    if (t === "map") setTimeout(() => this.map?.invalidateSize(), 50);
    this.renderAll();
  }

  // ---------- Conexión ----------
  async connect(kind) {
    if (this.state.device) await this.disconnect();
    // Si estaba reintentando reconectar sola (radio apagada o lejos), se corta: el usuario elige ahora.
    clearTimeout(this.reconnTimer);
    if (this.bleDev && !this.state.device) { try { this.bleDev.gatt?.disconnect(); } catch {} this.bleDev = null; }
    this.usbPort = null; // deja de esperar a la radio USB anterior
    try {
      let transport;
      if (kind === "ble") {
        const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: [TransportWebBluetooth.ServiceUuid] }] });
        const other = app.panels.find((p) => p !== this && p.bleDev?.id === dev.id && p.state.device);
        if (other) return this.toast(`Esa radio ya está conectada en el otro panel (${other.shortName(other.state.myNum)}). Elige la otra.`);
        this.bleDev = dev;
        // En Windows/PC el primer intento de conexión Bluetooth falla a menudo ("Connection attempt failed"):
        // se reintenta hasta 3 veces antes de rendirse.
        for (let i = 1; ; i++) {
          try { transport = await TransportWebBluetooth.createFromDevice(dev); break; }
          catch (e) {
            this.addLog(`Bluetooth: intento ${i} fallido (${e?.name || ""} ${e?.message || e})`);
            if (i >= 3) throw e;
            try { dev.gatt?.disconnect(); } catch {}
            await new Promise((r) => setTimeout(r, 1500 * i));
          }
        }
        fixBle(transport, (m) => this.addLog(m));
        this.retries = 0;
        this.last = { kind, dev: this.bleDev };
        this.manualOff = false;
        rememberBle();
      }
      else if (kind === "usb") {
        const port = await navigator.serial.requestPort();
        transport = await TransportWebSerial.createFromPort(port, Number(this.q(".baud").value) || 115200);
        this.last = { kind, port };
        this.retries = 0;
        if (isNative) this.usbPort = port; // en la APK se reconecta sola si la radio se reinicia
      }
      else if (kind === "wifi") {
        const addr = (this.q(".wifiIp").value || "").trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
        if (!addr) return this.toast("Escribe la IP de la radio (sale en su pantalla o en tu router)");
        // En la web publicada (https) el navegador no deja hablar con http://IP: solo la APK o la app abierta desde http.
        // PC: Chrome/Edge 142+ dejan llamar a una IP de casa (192.168.x.x) desde una web https si el usuario
        // acepta el permiso «acceder a dispositivos de tu red local». Con un nombre (no IP) lo bloquearían.
        if (!isNative && location.protocol === "https:" && !/^(\d+\.){3}\d+(:\d+)?$/.test(addr)) return this.toast("Desde el navegador escribe la IP en números (192.168.1.50), no un nombre.");
        localStorage.setItem("mesh.wifiIp", addr);
        this.toast("Conectando por WiFi con " + addr + "…");
        transport = await openWifi(addr, (m) => { this.toast(m); this.addLog(m); });
        this.last = { kind, addr };
      }
      else { transport = new DemoTransport(); this.last = { kind, n: transport.n }; }
      this.attach(transport, kind);
    } catch (e) {
      if (e?.name === "NotFoundError") return; // el usuario cerró el selector
      const hint = kind !== "wifi" && /GATT|connect|Connection|NetworkError/i.test(`${e?.name} ${e?.message}`) ? " · ¿Está conectada al móvil u otro equipo? Solo admite uno a la vez." : "";
      this.toast("No se pudo conectar: " + (e?.message || e) + hint);
      this.addLog("Error de conexión: " + (e?.message || e));
    }
  }

  attach(transport, kind) {
    const d = new MeshDevice(transport);
    d.log.settings.minLevel = 7; // silencia el logger interno (versión Node)
    d.log.settings.type = "hidden";
    this.state.mqttBridge?.stop();
    const keep = { convs: this.state.convs, current: this.state.current, log: this.state.log, tab: this.state.tab };
    this.state = Object.assign(this.freshState(), keep, { device: d, transport, kind });
    const s = this.state, ev = d.events;
    if (kind === "wifi" && this.last?.addr) this.watchWifi(s, this.last.addr);
    ev.onFromRadio.subscribe((fr) => {
      if (fr.payloadVariant?.case === "mqttClientProxyMessage") s.mqttBridge?.fromRadio(fr.payloadVariant.value);
      if (fr.payloadVariant?.case === "configCompleteId") this.onConfigDone(s, d, kind, fr.payloadVariant.value);
    });
    if (kind === "wifi") {
      // Por WiFi cada dato es una petición HTTP: con cientos de nodos la carga completa tarda minutos.
      // Primero se piden solo los ajustes (la app queda lista enseguida) y luego los nodos aparte.
      d.configId = CFG_ONLY;
      transport.onBack = () => {
        if (this.state !== s) return;
        // Corte a mitad de la lista de nodos: la radio sigue por donde iba. Empezar de cero en cada corte no acababa nunca
        // con WiFi floja; si de verdad se reinició, se queda callada y askNodes() lo vuelve a pedir.
        if (s.nodesLoading) { this.addLog("WiFi: corte mientras llegaban los nodos; se sigue"); return; }
        this.addLog("WiFi: la radio vuelve a contestar; le pido otra vez su configuración (por si se ha reiniciado)");
        d.configId = CFG_ONLY;
        d.configure().catch(() => {});
      };
    }

    ev.onDeviceStatus.subscribe((st) => {
      if (this.state !== s) return;
      // WiFi: un PUT o GET que tarda más de la cuenta hace que la librería avise de «desconectada», pero sigue
      // preguntando a la radio y vuelve sola. Si no lo ha pedido el usuario, se ignora (antes se perdía la radio).
      if (st === 2 && kind === "wifi" && !this._wifiClosing) { this.addLog("WiFi: respuesta lenta de la radio, se sigue intentando"); return; }
      if (st === 5 && kind === "wifi" && s.status >= 5) return;
      // La librería a veces vuelve a "enlazando" (5) estando ya lista: si la conexión sigue viva, se ignora.
      if (st === 5 && s.status === 7 && s.transport) { this.addLog("Aviso de reconexión del enlace ignorado (la radio sigue lista)"); setTimeout(() => this.state === s && s.status === 7 && d.updateDeviceStatus(7), 0); return; }
      s.status = st;
      setTimeout(updateKeepAlive, 0);
      this.addLog("Estado: " + (STATUS[st] || st));
      if (st === 2) { s.device = null; s.transport = null; if (kind === "ble" && this.bleDev) this.scheduleReconnect(); if (kind === "usb" && this.usbPort) this.scheduleUsb(); }
      if (st === 7 && kind === "usb") { d.setHeartbeatInterval(5 * 60 * 1000); this.retries = 0; }
      if (st === 7 && kind === "ble") { d.setHeartbeatInterval(60 * 1000); this.retries = 0; }
      if ((st === 5 || st === 6) && !s.loadWatch) {
        // Vigilante de carga. Por Bluetooth se sigue leyendo aunque la radio deje de avisar.
        // Si la radio no manda el "fin de carga" (se pierde a veces con muchos nodos), se vuelve a pedir
        // cada 30 s, y si ya hay datos y lleva 10 s sin mandar configuración, se da por lista.
        const t0 = Date.now(); let asks = 0;
        s.loadWatch = setInterval(() => {
          if (this.state !== s || s.status === 7 || s.status === 2) { clearInterval(s.loadWatch); s.loadWatch = null; return; }
          if (kind === "ble") s.transport?.readFromRadio?.();
          // Silencio = la radio lleva un rato sin mandar datos de configuración (canales, nodos, ajustes).
          const quiet = Date.now() - Math.max(s.cfgT || 0, s.askT || t0);
          // WiFi: si se cortó la carga de ajustes, se pide otra vez antes de darla por buena a medias.
          if (kind === "wifi" && s.myNum && quiet > 8000 && asks < 3) { asks++; s.askT = Date.now(); this.addLog(`WiFi: la carga de ajustes se ha cortado; se vuelve a pedir (${asks}/3)`); d.configure().catch(() => {}); return; }
          if (s.myNum && quiet > 8000 && (s.nodes.size > 0 || s.meshT > t0)) {
            this.addLog("La radio no confirmó el fin de carga, pero ya ha mandado sus datos: se da por lista");
            d.updateDeviceStatus(7);
            if (kind === "wifi" && d.configId === CFG_ONLY) this.askNodes(s, d);
            return;
          }
          // Solo se vuelve a pedir si la radio está callada (si sigue mandando, se espera: con muchos nodos tarda).
          if (!s.myNum && quiet > 20000 && asks < 3) { asks++; s.askT = Date.now(); this.addLog(`La radio no responde a la carga; se vuelve a pedir (${asks}/3)`); d.configure().catch(() => {}); }
        }, 1500);
      }
      updateWakeLock();
      if ((st === 7 || st === 2) && s.tab === "config") Adv.renderConfig(this);
      if ((st === 7 || st === 2) && s.tab === "remote") Rem.renderRemoteTab(this);
      if (st === 7 && localStorage.getItem("mesh.phoneGps." + s.myNum) && !this.pgps) this.startPhoneGps();
      if (st === 7) { this.loadFirstSeen(); this.loadSig(); this.loadTrail(); Rem.rememberMyRadio(this); this.syncTime(); setTimeout(() => this.flushQueue(), 2500); setTimeout(() => this.fetchMissingChannels(), 2000); }
      if (st === 2) this.q(".rmodal")?.remove();
      if (st === 7 || st === 2) this.syncNetProxy();
      if (st === 7) Adv.finishPendingCommit(this);
      this.renderAll();
    });
    const touch = () => { s.cfgT = Date.now(); };
    ev.onConfigPacket.subscribe(touch); ev.onModuleConfigPacket.subscribe(touch); ev.onChannelPacket.subscribe(touch); ev.onNodeInfoPacket.subscribe(touch);
    ev.onMeshPacket.subscribe(() => { s.meshT = Date.now(); });
    ev.onMyNodeInfo.subscribe((m) => {
      s.myNum = m.myNodeNum; loadMessages(this); Wp.loadWpts(this); Cov.loadCov(this); this.restoreUi();
      // Última señal recibida de la sesión anterior: se muestra (atenuada) hasta que llegue un paquete nuevo.
      try { const lr = JSON.parse(localStorage.getItem("mesh.lastRx." + s.myNum)); if (lr && !s.lastRx) s.lastRx = { ...lr, old: true }; } catch {}
      try {
        for (const [num, r] of Object.entries(JSON.parse(localStorage.getItem("mesh.pings." + s.myNum)) || {})) {
          const node = this.getNode(Number(num));
          if (r && "t" in r) node.ping = r; // formato antiguo: solo ping
          else if (r) { if (r.ping) node.ping = r.ping; if (r.trace) node.trace = r.trace; if (r.pos) node.posq = r.pos; if (r.bat) { node.batq = r.bat; if (!node.battery && r.bat.level) node.battery = r.bat.level; } }
        }
      } catch {}
      this.renderSoon();
    });
    ev.onNodeInfoPacket.subscribe((n) => {
      this.noteFirstSeen(n.num);
      const node = this.getNode(n.num);
      if (n.user) { Object.assign(node, userFields(n.user)); rememberName(n.num, n.user); }
      if (n.position) Object.assign(node, posFields(n.position));
      if (n.deviceMetrics?.batteryLevel) node.battery = n.deviceMetrics.batteryLevel;
      if (n.num === s.myNum && n.deviceMetrics) s.selfMetrics = n.deviceMetrics;
      // La radio puede tener una hora mala (sin GPS ni hora del móvil): solo se aceptan fechas creíbles,
      // y nunca se pisa un dato más reciente que ya teníamos.
      const lh = n.lastHeard * 1000;
      const plausible = lh > Date.UTC(2023, 0, 1) && lh < Date.now() + 3600e3;
      if (n.lastHeard && !plausible) { node.rawLH = n.lastHeard; s.badClock = true; }
      if (n.lastHeard && plausible && lh >= (node.lastHeard || 0)) {
        node.lastHeard = lh;
        if (n.snr) node.snr = n.snr;
        if (n.hopsAway !== undefined) node.hops = n.hopsAway;
      } else if (!node.lastHeard) {
        if (n.snr) node.snr = n.snr;
        if (n.hopsAway !== undefined) node.hops = n.hopsAway;
      }
      node.viaMqtt = n.viaMqtt;
      node.fav = !!n.isFavorite;
      if (n.deviceMetrics?.batteryLevel) this.checkBattery(n.num);
      this.renderSoon();
    });
    ev.onUserPacket.subscribe((p) => { Object.assign(this.getNode(p.from), userFields(p.data)); rememberName(p.from, p.data); this.renderSoon(); });
    ev.onWaypointPacket.subscribe((p) => Wp.onWaypoint(this, p));
    ev.onPositionPacket.subscribe((p) => { const f = posFields(p.data); Object.assign(this.getNode(p.from), f); if (f.lat) { this.addTrail(p.from, f.lat, f.lon); this.checkNear(p.from); } this.renderSoon(); });
    ev.onTelemetryPacket.subscribe((p) => {
      if (p.data.variant?.case === "deviceMetrics" && p.data.variant.value.batteryLevel) { const nn = this.getNode(p.from); nn.battery = p.data.variant.value.batteryLevel; if (p.data.variant.value.voltage) nn.voltage = p.data.variant.value.voltage; this.checkBattery(p.from); }
      if (p.from === s.myNum && p.data.variant?.case === "deviceMetrics") s.selfMetrics = p.data.variant.value;
      this.renderSoon();
    });
    ev.onMeshPacket.subscribe((p) => {
      // Respuestas y reacciones: replyId/emoji van en Data y @meshtastic/core no los pasa al mensaje.
      const dv = p.payloadVariant?.case === "decoded" ? p.payloadVariant.value : null;
      if (dv?.portnum === 1 && (dv.replyId || dv.emoji)) {
        s.pktMeta ||= new Map();
        s.pktMeta.set(p.id, { replyId: dv.replyId || 0, emoji: dv.emoji || 0 });
        if (s.pktMeta.size > 200) s.pktMeta.delete(s.pktMeta.keys().next().value);
      }
      if (dv?.portnum === Protobuf.Portnums.PortNum.PRIVATE_APP && p.from === s.myNum && p.to === s.myNum) {
        const txt = new TextDecoder().decode(dv.payload); if (txt.startsWith("HOMEF:")) return this.onHomeReply(txt);
      }
      if (!p.from || p.from === s.myNum) return this.renderSoon();
      s.rxInfo ||= new Map();
      s.rxInfo.set(p.id, { snr: p.rxSnr, rssi: p.rxRssi, hops: p.hopStart ? p.hopStart - p.hopLimit : undefined, mqtt: p.viaMqtt, relay: p.relayNode || undefined });
      if (s.rxInfo.size > 300) s.rxInfo.delete(s.rxInfo.keys().next().value);
      if (p.rxSnr || p.rxRssi) {
        s.lastRx = { snr: p.rxSnr, rssi: p.rxRssi, from: p.from, t: Date.now(), mqtt: p.viaMqtt };
        if (s.myNum && Date.now() - (s.lastRxSaved || 0) > 5000) { s.lastRxSaved = Date.now(); try { localStorage.setItem("mesh.lastRx." + s.myNum, JSON.stringify(s.lastRx)); } catch {} }
      }
      const node = this.getNode(p.from);
      // ⭐ Un favorito que no se oía desde hacía más de 2 horas vuelve a aparecer: aviso.
      if (node.fav && s.status === 7 && (!node.lastHeard || Date.now() - node.lastHeard > 2 * 3600e3) && Date.now() - (node.backT || 0) > 3600e3) {
        node.backT = Date.now();
        const txt = `⭐ ${this.nodeName(p.from)} vuelve a oírse` + (node.lastHeard ? ` (no se oía desde hace ${ago(node.lastHeard).replace(/^hace /, "")})` : "");
        this.toast(txt); this.addLog(txt);
        if (document.hidden) notify("Favorito al alcance", txt.slice(2));
      }
      this.noteFirstSeen(p.from);
      node.lastHeard = Date.now(); node.live = true;
      if (s.badClock && p.rxTime > 1e5 && p.rxTime * 1000 < Date.UTC(2023, 0, 1)) s.clockOffset = Date.now() - p.rxTime * 1000;
      if (p.rxSnr) node.snr = p.rxSnr;
      // Historial de señal: solo paquetes que llegan directos (con saltos, el SNR es del último repetidor).
      if ((p.rxSnr || p.rxRssi) && !p.viaMqtt && (!p.hopStart || p.hopStart === p.hopLimit)) {
        const h = (node.sigH ||= []);
        h.push([Date.now(), p.rxSnr || 0, p.rxRssi || 0]);
        if (h.length > 150) h.splice(0, h.length - 150);
        this.saveSigSoon();
      }
      if (p.rxRssi) node.rssi = p.rxRssi;
      if (p.hopStart) node.hops = p.hopStart - p.hopLimit;
      this.renderSoon();
    });
    ev.onChannelPacket.subscribe((c) => {
      if (s.suppressAdmin) return;
      if (c.role === 0) s.channels.delete(c.index);
      else {
        s.channels.set(c.index, { index: c.index, role: c.role, name: c.settings?.name || (c.index === 0 ? "General" : "Canal " + c.index) });
        if (s.myNum && c.settings?.name) try { const k = "mesh.chnames." + s.myNum, o = JSON.parse(localStorage.getItem(k)) || {}; if (o[c.index] !== c.settings.name) { o[c.index] = c.settings.name; localStorage.setItem(k, JSON.stringify(o)); } } catch {}
      }
      this.renderSoon();
    });
    ev.onDeviceMetadataPacket.subscribe((m) => { if (m.from === s.myNum) s.firmware = m.data.firmwareVersion; if (m.from && m.from !== s.myNum) this.addLog(`Metadatos de ${this.nodeName(m.from)}: firmware ${m.data.firmwareVersion}`); this.renderSoon(); });
    ev.onFromRadio.subscribe((f) => { if (f.payloadVariant.case === "metadata") { s.firmware = f.payloadVariant.value.firmwareVersion; this.renderSoon(); } });
    ev.onConfigPacket.subscribe((c) => { if (s.suppressAdmin) return; if (c.payloadVariant.case === "lora") { s.lora = c.payloadVariant.value; this.renderSoon(); } });
    ev.onMessagePacket.subscribe((p) => this.onMessage(p));
    ev.onTraceRoutePacket.subscribe((p) => {
      const hops = [...(p.data.route || [])].map((n) => this.nodeName(n));
      this.addLog(`Traceroute a ${this.nodeName(p.from)}: yo → ${[...hops, this.nodeName(p.from)].join(" → ")}`);
      if (!document.querySelector(".trSplash")) this.toast("Traceroute recibido (ver pestaña Radio)");
    });
    // Respuestas a ping / traceroute / posición: se buscan por el id del paquete enviado (requestId),
    // y para el ping vale también cualquier paquete que llegue del destino después de enviarlo.
    s.probes = new Map();
    ev.onMeshPacket.subscribe((p) => {
      const dec = p.payloadVariant.case === "decoded" ? p.payloadVariant.value : null;
      // 🔘 Botón de aviso (módulo Detection Sensor): llega por su propio puerto, no como texto, y las radios
      // solo pitan. Aquí se guarda en el chat del canal como un mensaje más (los «… state: N» periódicos no).
      if (dec?.portnum === Protobuf.Portnums.PortNum.DETECTION_SENSOR_APP && p.from !== s.myNum) {
        const txt = new TextDecoder().decode(dec.payload);
        if (/detected/i.test(txt)) {
          // Si la misma radio repite el aviso una y otra vez (pin mal elegido, cable suelto), solo se
          // guarda el primero; los demás se cuentan y se avisa una vez de que puede ser un falso aviso.
          const rep = (s.detRep ||= new Map()), k = p.from + "|" + txt, now = Date.now(), r = rep.get(k);
          if (r && now - r.t < 10 * 60e3) {
            r.t = now; r.n++;
            if (r.n === 3) this.toast(`🔘 ${this.nodeName(p.from)} repite su aviso sin parar: puede ser un falso aviso. Hay que desactivar el botón en esa radio.`);
            this.addLog(`Aviso repetido de ${this.nodeName(p.from)} (${r.n} veces), no se añade al chat`);
          } else {
            rep.set(k, { t: now, n: 1 });
            this.onMessage({ id: p.id, from: p.from, to: p.to, channel: p.channel, data: "🔘 Aviso: " + txt, rxTime: p.rxTime ? new Date(p.rxTime * 1000) : undefined });
          }
        }
      }
      if (dec?.portnum === 5 && dec.requestId) {
        try { const r = fromBinary(Protobuf.Mesh.RoutingSchema, dec.payload); const e = r.variant?.case === "errorReason" ? Protobuf.Mesh.Routing_Error[r.variant.value] : r.variant?.case; this.addLog(`Confirmación de ${p.from === s.myNum ? "mi radio" : this.nodeName(p.from)} para el paquete ${dec.requestId}: ${e === "NONE" ? "OK" : e}`); } catch {}
        this.onMsgRouting(p, dec);
      }
      const pr = dec?.requestId && s.probes.get(dec.requestId);
      if (pr) return this.probeAnswer(pr, p, dec);
      for (const q of s.probes.values()) if (q.kind === "ping" && q.to === p.from && p.from !== s.myNum) { this.probeAnswer(q, p, dec, true); break; }
    });
    ev.onRoutingPacket.subscribe((p) => {
      const v = p.data.variant;
      if (v?.case === "errorReason" && v.value !== 0) this.addLog(`Error de ruta ${Protobuf.Mesh.Routing_Error[v.value] || v.value}`);
    });
    Adv.subscribeAdvanced(this, d);
    Rem.subscribeRemote(this, d);

    this.renderAll();
    d.configure().catch((e) => this.addLog("Error al configurar: " + (e?.message || e)));
  }

  // WiFi: pide la lista de nodos y vigila que llegue entera. Si la petición o el final de la lista se pierden (WiFi
  // floja, radio ocupada con el MQTT), antes se quedaba en «cargando N nodos» para siempre: se vuelve a pedir.
  askNodes(s, d) {
    const ask = () => {
      s.askT = Date.now();
      const tr = create(Protobuf.Mesh.ToRadioSchema, { payloadVariant: { case: "wantConfigId", value: NODES_ONLY } });
      d.sendRaw(toBinary(Protobuf.Mesh.ToRadioSchema, tr)).catch(() => {});
    };
    d.configId = NODES_ONLY;
    s.nodesLoading = true;
    let tries = 1;
    ask();
    clearInterval(s.nodesWatch);
    s.nodesWatch = setInterval(() => {
      if (this.state !== s || !s.nodesLoading || d.configId !== NODES_ONLY) { clearInterval(s.nodesWatch); return; }
      if (Date.now() - Math.max(s.cfgT || 0, s.askT) < 10000) return;
      if (tries < 5) { tries++; this.addLog(`WiFi: la lista de nodos se ha cortado en ${s.nodes.size}; se vuelve a pedir (${tries}/5)`); ask(); return; }
      clearInterval(s.nodesWatch);
      s.nodesLoading = false;
      this.addLog(`WiFi: la radio no termina de mandar la lista de nodos (${s.nodes.size}); el resto saldrá según se oigan`);
      this.renderAll();
    }, 1500);
  }

  // Fin de una carga de la radio. Un número que no es nuestro = otro programa conectado a la misma radio
  // (por WiFi todos comparten la misma cola: se roban las respuestas y salen TIMEOUT o «sin confirmar»).
  onConfigDone(s, d, kind, id) {
    if (this.state !== s) return;
    if (id === CFG_ONLY && d.configId === CFG_ONLY) {
      d.configId = NODES_ONLY;
      this.addLog("WiFi: ajustes cargados; ahora se cargan los nodos");
      this.askNodes(s, d);
      return;
    }
    if (id === NODES_ONLY && d.configId === NODES_ONLY) {
      s.nodesLoading = false;
      this.addLog(`WiFi: nodos cargados (${s.nodes.size})`);
      Rem.rememberMyRadio(this);
      this.renderAll();
      return;
    }
    if (id !== d.configId && Date.now() - (this._otherWarn || 0) > 60e3) {
      this._otherWarn = Date.now();
      this.addLog("Otro programa se ha conectado a esta radio a la vez");
      this.toast(kind === "wifi" ? "⚠️ Hay otro programa conectado a esta radio por WiFi (el móvil, otra pestaña o la web de la radio). Se roban las respuestas: deja solo uno conectado." : "⚠️ Otro programa está conectado a esta radio a la vez: pueden perderse respuestas.");
    }
  }

  async disconnect() {
    this.bleDev = this.usbPort = null; // desconexión pedida por el usuario: no reconectar
    clearTimeout(this.reconnTimer);
    const s = this.state;
    if (!s.device) return;
    this._wifiClosing = true; setTimeout(() => (this._wifiClosing = false), 3000);
    try { await s.device.disconnect(); } catch { try { await s.transport?.disconnect(); } catch {} }
    s.device = null; s.transport = null; s.status = 2;
    this.renderAll();
  }

  // Pasa la hora del móvil a la radio (como hace la app oficial). Sin esto, una radio sin GPS
  // no sabe la hora y marca mal cuándo se oyó cada nodo.
  async syncTime() {
    const s = this.state;
    if (s.kind === "demo" || !s.device) return;
    try {
      const admin = create(Protobuf.Admin.AdminMessageSchema, { payloadVariant: { case: "setTimeOnly", value: Math.floor(Date.now() / 1000) } });
      await s.device.sendPacket(toBinary(Protobuf.Admin.AdminMessageSchema, admin), Protobuf.Portnums.PortNum.ADMIN_APP, "self");
      this.addLog("Hora del móvil enviada a la radio");
    } catch (e) { this.addLog("No se pudo poner la hora en la radio"); }
  }

  // Botón Reconectar: vuelve a conectar la misma radio (sin elegirla otra vez).
  async reconnectNow() {
    const L = this.last;
    if (!L) return this.toast("Primero conecta una radio");
    this.addLog("Reconectando…");
    if (this.state.device) { await this.disconnect(); await new Promise((r) => setTimeout(r, 1200)); }
    try {
      let t;
      if (L.kind === "ble") { this.bleDev = L.dev; this.retries = 0; t = await TransportWebBluetooth.createFromDevice(L.dev); fixBle(t, (m) => this.addLog(m)); }
      else if (L.kind === "usb") { try { await L.port.close(); } catch {} t = await TransportWebSerial.createFromPort(L.port, Number(this.q(".baud").value) || 115200); if (isNative) this.usbPort = L.port; }
      else if (L.kind === "wifi") t = await openWifi(L.addr, (m) => { this.toast(m); this.addLog(m); });
      else t = new DemoTransport(L.n);
      this.attach(t, L.kind);
      this.toast("Reconectando con la misma radio…");
    } catch (e) {
      this.toast("No se pudo reconectar: " + (e?.message || e));
      this.addLog("Error al reconectar: " + (e?.message || e));
    }
  }

  // Bluetooth: si se corta solo (pantalla apagada, app en segundo plano, distancia…), reintenta
  // con la misma radio, sin volver a pedirla en el selector.
  scheduleReconnect() {
    clearTimeout(this.reconnTimer);
    if (!this.bleDev) return;
    if (document.hidden && !isNative) { this.addLog("Bluetooth cortado; se reconectará al volver a la app"); return; }
    const n = (this.retries = (this.retries || 0) + 1);
    if (n > 6) { this.addLog("Bluetooth: no se pudo reconectar. Pulsa Bluetooth para conectar de nuevo."); this.toast("No se pudo reconectar por Bluetooth"); return; }
    const wait = Math.min(2000 * n, 10000);
    this.addLog(`Bluetooth cortado. Reintento ${n} en ${wait / 1000} s…`);
    this.reconnTimer = setTimeout(() => this.reconnect(), wait);
  }

  async reconnect() {
    if (!this.bleDev || this.state.device) return;
    const dev = this.bleDev;
    try {
      const t = await TransportWebBluetooth.createFromDevice(dev);
      if (this.bleDev !== dev || this.state.device) { try { dev.gatt?.disconnect(); } catch {} return; } // el usuario eligió otra radio mientras tanto
      fixBle(t, (m) => this.addLog(m));
      this.attach(t, "ble");
      this.toast("Bluetooth reconectado");
    } catch (e) { if (this.bleDev !== dev) return; this.addLog("Reintento fallido: " + (e?.message || e)); this.scheduleReconnect(); }
  }

  // USB en la APK: al reiniciarse la radio (p. ej. al guardar ajustes) el cable se "desenchufa" un momento.
  // Se mira cada 2 s, durante 1 minuto, si ha vuelto. Android puede pedir otra vez el permiso.
  scheduleUsb() {
    clearTimeout(this.reconnTimer);
    const port = this.usbPort;
    if (!port) return;
    if ((this.retries = (this.retries || 0) + 1) > 30) { this.usbPort = null; updateKeepAlive(); this.addLog("USB: la radio no ha vuelto. Pulsa USB para conectar de nuevo."); return; }
    this.reconnTimer = setTimeout(async () => {
      if (this.usbPort !== port || this.state.device) return;
      if (!(await port.present())) return this.scheduleUsb();
      if (this.usbPort !== port || this.state.device) return;
      try {
        const t = await TransportWebSerial.createFromPort(port, 115200);
        if (this.usbPort !== port) return void port.close();
        this.attach(t, "usb");
        this.toast("USB reconectado");
      } catch (e) { this.usbPort = null; updateKeepAlive(); this.addLog("USB: " + (e?.message || e)); this.toast("USB: " + (e?.message || e)); }
    }, 2000);
  }

  // ---------- Nodos ----------
  getNode(num) {
    const n = this.state.nodes;
    if (!n.has(num)) n.set(num, { num });
    return n.get(num);
  }
  // En toda la app se usa el nombre corto (en el móvil no cabe el largo). Sin nombre: "!" + 4 últimas cifras del ID,
  // como hace Meshtastic. El largo queda para la tarjeta del nodo y para las ayudas al pasar el dedo.
  shortName(num) {
    if (num === BROADCAST) return "Todos";
    const n = this.state.nodes.get(num), c = NAMES[num];
    return n?.shortName || c?.[1] || n?.longName || c?.[0] || "!" + hexId(num).slice(-4);
  }
  nodeName(num) { return this.shortName(num); }
  longName(num) {
    if (num === BROADCAST) return "Todos";
    const n = this.state.nodes.get(num), c = NAMES[num];
    return n?.longName || n?.shortName || c?.[0] || c?.[1] || hexId(num);
  }
  hexId(num) { return hexId(num); }
  distKm(a, b, c, d) { return distKm(a, b, c, d); }
  fmtKm(k) { return fmtKm(k); }
  bearingTxt(a, b, c, d) { return bearingTxt(a, b, c, d); }
  esc(s) { return esc(s); }
  saveMsgs() { saveMessages(this); }

  // ---------- Mensajes ----------
  convKey(m) {
    if (m.to === BROADCAST) return "ch:" + (m.channel || 0);
    return "dm:" + (m.from === this.state.myNum ? m.to : m.from);
  }

  onMessage(p) {
    const s = this.state;
    const mine = p.from === s.myNum;
    const msg = { id: p.id, from: p.from, to: p.to, channel: p.channel, text: p.data, time: p.rxTime ? +p.rxTime : Date.now(), mine, status: mine ? "sending" : "rx" };
    if (!mine && p.to === this.state.myNum) this.cardMark(p.from, { ok: Date.now() }); // nos escribe: nos conoce
    const rx = !mine && s.rxInfo?.get(p.id);
    if (rx) Object.assign(msg, { snr: rx.snr, rssi: rx.rssi, hops: rx.hops, mqtt: rx.mqtt, relay: rx.relay });
    if (!mine && msg.hops === undefined && s.nodes.get(p.from)?.hops !== undefined) { msg.hops = s.nodes.get(p.from).hops; msg.hopsApprox = true; }
    const key = this.convKey(msg);
    const meta = s.pktMeta?.get(p.id);
    if (meta?.replyId) {
      const target = (s.convs[key] || []).find((x) => x.id === meta.replyId);
      // Reacción (emoji=1): se pega al mensaje original en vez de ser un mensaje nuevo.
      if (meta.emoji && target) {
        const r = ((target.reacts ||= {})[msg.text] ||= []);
        if (!r.includes(p.from)) r.push(p.from);
        if (!mine && p.from !== s.myNum && document.hidden) notify(this.nodeName(p.from), msg.text + " a «" + (target.text || "").slice(0, 40) + "»");
        saveMessages(this);
        return this.renderSoon();
      }
      msg.replyTo = meta.replyId;
    }
    const list = (s.convs[key] ||= []);
    if (list.some((x) => x.id === msg.id || x.ids?.includes(msg.id))) return;
    // Mensaje partido «2/3 …»: se une a la burbuja del trozo anterior del mismo remitente (≤ 10 min).
    const pm = !mine && /^(\d)\/(\d) ([\s\S]*)$/.exec(msg.text || "");
    if (pm && +pm[1] > 1 && +pm[1] <= +pm[2]) {
      const prev = [...list].reverse().find((x) => x.from === msg.from && !x.mine && x.parts && x.parts.n === +pm[2] && x.parts.got === +pm[1] - 1 && msg.time - x.time < 600e3);
      if (prev) {
        prev.text += " " + pm[3]; prev.parts.got++; prev.ids = [...(prev.ids || []), msg.id];
        saveMessages(this); this.renderSoon();
        return;
      }
    }
    if (pm && pm[1] === "1" && +pm[2] > 1) { msg.text = pm[3]; msg.parts = { n: +pm[2], got: 1 }; }
    list.push(msg);
    if (list.length > MAX_MSGS) list.splice(0, list.length - MAX_MSGS);
    // Cuenta como no leído si no lo estás viendo: otra conversación, otra pestaña, otra radio
    // (en el móvil solo se ve una) o la app en segundo plano / pantalla apagada.
    const seeing = s.tab === "chat" && s.current === key && this.inFocus();
    if (!mine && !seeing) { s.unread[key] = (s.unread[key] || 0) + 1; updateAppBadge(); }
    const sos = isSos(msg.text);
    if (sos && !mine) {
      // Un SOS avisa siempre (aunque el chat esté silenciado) y hace vibrar.
      this.toast(`🆘 SOS de ${this.nodeName(p.from)}`); try { navigator.vibrate?.([400, 200, 400, 200, 800]); } catch {}
      if (isNative && !seeing) this.carMsg(key, p.from, msg.text);
      else if (document.hidden) notify("🆘 SOS de " + this.nodeName(p.from), msg.text.replace(/\u0007/g, ""));
    } else if (!mine && this.mentionsMe(msg.text)) {
      // Te mencionan con @: avisa aunque el chat esté silenciado.
      this.toast(`📣 ${this.nodeName(p.from)} te menciona`); try { navigator.vibrate?.([200, 100, 200]); } catch {}
      if (isNative && !seeing) this.carMsg(key, p.from, msg.text);
      else if (document.hidden) notify("📣 " + this.nodeName(p.from) + " te menciona", msg.text);
    } else if (!mine && isNative && !seeing && !this.isMuted(key)) this.carMsg(key, p.from, msg.text);
    else if (!mine && document.hidden && !this.isMuted(key)) notify(this.nodeName(p.from), msg.text);
    saveMessages(this);
    this.renderSoon();
  }

  // Importa los chats de una copia de la base de datos de la app oficial Meshtastic (Android).
  // Un solo «Importar archivo…»: mira qué es el archivo y abre la pantalla que toca.
  async importAny(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const head = new TextDecoder().decode(buf.slice(0, 16));
    if (head.startsWith("SQLite format 3") || /\.(db|sqlite)$/i.test(file.name)) return this.importOfficial(file);
    let text = null, data = null;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); } catch {}
    if (text) try { data = JSON.parse(text); } catch {}
    const asFile = () => new File([buf], file.name);
    if (data?.tipo === "meshlora-app") return importAppData(this, data);
    if (!this.ready()) return this.toast("Conecta una radio primero (estado Lista)");
    if (data?.tipo === "meshtastic-favoritos") return importFavoritesFile(this, asFile());
    if (data?.tipo === "meshtastic-canales") return importChannelsFile(this, asFile());
    if (data && (data.config || data.modulos || data.canales)) return Adv.restoreFromBuffer(this, buf, file.name);
    if (text && /meshtastic\.org\/e\//.test(text)) return importChannelsFile(this, asFile());
    if (text && /meshtastic\.org\/v\//.test(text)) return importFavoritesFile(this, asFile());
    return Adv.restoreFromBuffer(this, buf, file.name); // .cfg de la app oficial (binario)
  }

  async importOfficial(file) {
    let res;
    try { res = parseOfficialBackup(await file.arrayBuffer()); } catch (e) { return alert("No se pudo leer el archivo: " + e.message); }
    const ids = Object.keys(res.radios);
    if (!res.total) return alert("El archivo no tiene mensajes de texto que importar.");
    for (const [num, n] of Object.entries(res.names)) rememberName(Number(num), { longName: n[0], shortName: n[1] });
    const lines = [];
    let added = 0;
    for (const id of ids) {
      const r = res.radios[id];
      // Mensajes sin radio conocida (copias antiguas): a la radio conectada en este panel.
      const target = Number(id) || this.state.myNum;
      if (!target) { lines.push(`${r.count} mensajes sin radio identificada: conecta una radio y vuelve a importar.`); continue; }
      const key = "mesh.msgs." + target;
      const p = app.panels.find((x) => x.state.myNum === target);
      let convs;
      if (p) convs = p.state.convs; else { try { convs = JSON.parse(localStorage.getItem(key)) || {}; } catch { convs = {}; } }
      const n = mergeConvs(convs, r.convs, MAX_MSGS);
      added += n;
      try { localStorage.setItem(key, JSON.stringify(convs)); } catch { lines.push("⚠️ No cabe todo en el almacenamiento del navegador."); }
      if (p) p.renderAll();
      lines.push(`${NAMES[target]?.[0] || hexId(target)}: ${n} mensajes en ${Object.keys(r.convs).length} conversaciones` + (r.count > n ? ` (${r.count - n} no se añaden: ya estaban o pasan del límite de ${MAX_MSGS} por conversación).` : "."));
    }
    alert(`Importación terminada: ${added} mensajes.\n\n` + lines.join("\n"));
  }

  setMsgStatus(id, status, why, onlyIfSending) {
    for (const list of Object.values(this.state.convs)) {
      const m = list.find((x) => x.id === id && x.mine);
      if (m) {
        if (onlyIfSending && m.status && m.status !== "sending") return;
        m.status = status; m.why = why; saveMessages(this); this.renderSoon(); return;
      }
    }
  }
  // Confirmaciones de mis mensajes, leídas directamente de los paquetes de ruta (no de la promesa de la librería).
  // Privado: ✓ entregado si confirma el destino. Canal: ✓ si algún nodo lo repitió; si nadie lo repite
  // (p. ej. solo hay nodos "cliente mudo") la radio da MAX_RETRANSMIT, pero el mensaje sí salió.
  onMsgRouting(p, dec) {
    const s = this.state;
    let m, key;
    for (const [k, list] of Object.entries(s.convs)) { m = list.find((x) => x.id === dec.requestId && x.mine); if (m) { key = k; break; } }
    if (!m) return;
    const r = fromBinary(Protobuf.Mesh.RoutingSchema, dec.payload);
    const err = r.variant?.case === "errorReason" ? r.variant.value : 0, name = Protobuf.Mesh.Routing_Error[err];
    const dm = key.startsWith("dm:"), dest = dm ? Number(key.slice(3)) : null;
    if (!err) {
      if (!dm) this.setMsgStatus(m.id, "ack");
      else if (p.from === dest) this.setMsgStatus(m.id, "ack");
      else if (m.status !== "ack") this.setMsgStatus(m.id, "relay");
      return;
    }
    if (!dm && name === "MAX_RETRANSMIT") return this.setMsgStatus(m.id, "sent", "nadie lo repitió", true);
    if (m.status === "ack") return;
    const why = errWhy(name);
    this.setMsgStatus(m.id, "error", why);
    this.addLog(`Mensaje sin confirmar (${why})`);
  }

  // Abre la ficha de un nodo en la pestaña Nodos/Personas (desde un nombre en el chat).
  showNode(num) {
    nodePreview(null);
    if (!this.state.nodes.has(num)) return this.toast("No tengo ese nodo en la lista");
    this.nodeSheet(num);
  }

  // Ficha única de un nodo (Básico y Avanzado): datos, resultados de pruebas y todas las acciones.
  nodeSheet(num) {
    document.querySelector(".nodeSheet")?.remove();
    const ov = document.createElement("div");
    ov.className = "bwOverlay nodeSheet";
    ov.innerHTML = `<div class="bwBox nsBox"></div>`;
    document.body.append(ov);
    this.sheetNum = num;
    // Sin dato de batería: se pide sola al abrir la ficha (como mucho una vez cada 10 min por nodo).
    const n = this.state.nodes.get(num);
    if (n && !n.battery && !n.batq?.pending && !(n.batq?.t && Date.now() - n.batq.t < 600e3) && this.ready()) this.probe(n, "bat");
    // Atrás de Android / del navegador cierra la ficha (se mete un paso en el historial al abrirla).
    const onPop = () => { if (ov.isConnected) { this._sheetPop = true; setTimeout(() => (this._sheetPop = false), 0); close(true); } };
    const close = (fromPop) => {
      if (!ov.isConnected) return;
      ov.remove(); this.sheetNum = null; document.removeEventListener("keydown", onKey); window.removeEventListener("popstate", onPop);
      if (!fromPop && history.state?.sheet) { this._sheetPop = true; history.back(); setTimeout(() => (this._sheetPop = false), 400); }
    };
    const onKey = (e) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    if (!history.state?.sheet) history.pushState({ ...(history.state || {}), sheet: 1 }, "");
    window.addEventListener("popstate", onPop);
    ov.addEventListener("click", (e) => { if (e.target === ov || e.target.closest(".nsClose")) close(); });
    ov.close = () => close();
    this.drawSheet();
    // Si ya hay permiso de ubicación, se pide la posición del móvil para dar distancia y rumbo desde ti (sin preguntar).
    navigator.permissions?.query({ name: "geolocation" }).then((st) => {
      if (st.state !== "granted" || (this.meLoc && Date.now() - (this.meLoc.t || 0) < 60e3)) return;
      navigator.geolocation.getCurrentPosition((p) => { this.meLoc = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() }; this.drawSheet(); }, () => {}, { maximumAge: 60000, timeout: 15000 });
    }).catch(() => {});
  }

  drawSheet() {
    const ov = document.querySelector(".nodeSheet");
    if (!ov || this.sheetNum == null) return;
    const s = this.state, n = s.nodes.get(this.sheetNum);
    if (!n) return ov.close();
    const box = ov.querySelector(".nsBox"), rc = reach(n);
    const hw = HW_MODELS[n.hwModel] || Protobuf.Mesh.HardwareModel[n.hwModel] || "";
    const me = s.nodes.get(s.myNum);
    const km = n.lat && me?.lat ? distKm(me.lat, me.lon, n.lat, n.lon) : null;
    const hops = n.viaMqtt ? "🌐 por internet (MQTT)" : n.hops === undefined ? "saltos desconocidos" : n.hops === 0 ? "🐇 0 · te oye directo" : `🐇 ${n.hops} · pasa por ${n.hops} radio${n.hops === 1 ? "" : "s"}`;
    const row = (k, v) => (v ? `<tr><th>${k}</th><td>${v}</td></tr>` : "");
    box.innerHTML = `<div class="nsHead"><span class="avatar">${esc(n.shortName || "?")}</span><div class="nsName"><b>${esc(n.shortName || hexId(n.num))}</b><span>${esc(n.longName || "")}</span></div>
      <button class="nsFav ${n.fav ? "on" : ""}" title="${n.fav ? "Quitar de favoritos" : "Marcar como favorito"}">${n.fav ? "★" : "☆"}</button><button class="small nsMapTop${n.lat ? "" : " nopos"}" title="${n.lat ? "Ver en el mapa" : "Sin posición: toca para pedírsela"}">🗺️</button><button class="small nsClose" title="Cerrar">✕</button></div>
      <div class="nsState"><span class="reach ${rc.cls}" title="${esc(rc.title || "")}">${rc.label}</span>${n.lastHeard ? " · oído " + ago(n.lastHeard) : ""}</div>
      <table class="nsTable">
        ${row("Camino", hops)}
        ${row("Señal", n.snr !== undefined ? snrHtml(n.snr) + " " + rssiHtml(n.rssi) : "")}
        ${row("Historial", this.sigChart(n))}
        ${row("Batería", (n.battery ? (n.battery > 100 ? "🔌 con cable" : "🔋 " + n.battery + " %") + (n.voltage ? " · " + n.voltage.toFixed(2) + " V" : "") : n.batq?.pending ? "⏳ pidiendo…" : '<span class="mut">sin dato</span>') + ` <button class="tiny nsBat" title="Pedirle ahora su batería">${n.battery ? "🔄" : "🔋 Pedir"}</button>`)}
        ${row("Distancia", km != null ? fmtKm(km) + " · " + bearingTxt(me.lat, me.lon, n.lat, n.lon) + (this.meLoc ? ' <small class="mut">de tu radio</small>' : "") : "")}
        ${row("", n.lat && this.meLoc ? `${fmtKm(distKm(this.meLoc.lat, this.meLoc.lon, n.lat, n.lon))} · ${bearingTxt(this.meLoc.lat, this.meLoc.lon, n.lat, n.lon)} <small class="mut" title="Calculado con la ubicación del móvil u ordenador">de ti</small>` : "")}
        ${row("Posición", n.lat ? `<a href="#" class="nsMapLink" title="Ver en el mapa de la app">${n.lat.toFixed(4)}, ${n.lon.toFixed(4)}</a>${n.alt ? " · " + n.alt + " m" : ""} <a class="mut" target="_blank" rel="noopener" title="Abrir en OpenStreetMap (web)" href="https://www.openstreetmap.org/?mlat=${n.lat}&mlon=${n.lon}#map=14/${n.lat}/${n.lon}">↗</a>` : "")}
        ${row("Aparato", (hw ? esc(prettyHw(hw)) : "") + (roleHtml(n.role) ? " " + roleHtml(n.role) : ""))}
        ${row("ID", `<span class="mut">${hexId(n.num)}</span>`)}
        ${row("Clave", n.pk?.length ? `<code title="Clave pública que guarda tu radio de este nodo (primeros caracteres). Compárala con la que guarda otra radio tuya.">${esc(b64s(n.pk).slice(0, 8))}…</code>` : '<span class="mut">sin clave guardada</span>')}
      </table>
      <div class="nsBtns"></div><div class="nsRes">${resHtml(n)}</div>`;
    const bt = box.querySelector(".nsBtns");
    const add = (label, title, fn, cls) => {
      const b = document.createElement("button"); b.className = "small" + (cls ? " " + cls : "");
      const [ic, ...rest] = label.split(" ");
      b.innerHTML = `<span class="bi">${ic}</span><span class="bl">${esc(rest.join(" "))}</span>`; b.title = title; b.onclick = fn; bt.append(b);
    };
    add("💬 Mensaje", "Enviarle un mensaje privado", () => { ov.close(); this.openConv("dm:" + n.num); }, "msgbtn");
    add("🗺️ Mapa", n.lat ? "Ver este nodo en el mapa" : "Aún no sé dónde está: le pido la posición", () => {
      if (!n.lat) { this.toast("Aún no tiene posición: se la pido"); return this.probe(n, "pos"); }
      ov.close(); this.mapFocus = n.num; this.openMap();
    }, "mapbtn" + (n.lat ? "" : " nopos"));
    add("📶 Probar", "Comprobar si responde y cuánto tarda", () => this.probe(n, "ping"));
    add("🧭 Traceroute", "Ver por qué radios pasa la señal", () => this.probe(n, "trace"));
    add("📍 Posición", "Pedirle su posición", () => this.probe(n, "pos"));
    add("⚡ Órdenes", "Órdenes rápidas para un nodo base con MeshTerminal (/estado, /bat, /nodos…)", () => { ov.close(); openBaseCmds(this, n.num); });
    add("🚶 Cobertura", "Caminar con el móvil: ping cada pocos segundos y en el mapa sale dónde responde", () => { ov.close(); Cov.startCoverage(this, n); });
    add("🔑 Renovar clave", "Si responde al Probar pero no a los privados: tu radio olvida la clave guardada de este nodo y la vuelve a pedir (sigue en favoritos)", () => { ov.close(); this.renewKey(n); });
    if (n.trace?.ok && n.trace.goN) add("🗺️ Ruta", "Dibujar en el mapa el último traceroute", () => { ov.close(); this.routeOnMap(n); });
    if (app.mode === "advanced") {
      add("ℹ️ Info", "Pedir info (firmware, hardware)", () => this.devCall(() => s.device.getMetadata(n.num), "Petición de metadatos enviada"));
      add("🗑️ Olvidar", "Quitar este nodo de la lista de la radio", () => confirm(`¿Quitar ${this.nodeName(n.num)} de la lista de la radio?`) && this.devCall(async () => { await s.device.removeNodeByNum(n.num); s.nodes.delete(n.num); ov.close(); this.renderSoon(); }, "Nodo eliminado"), "danger");
    }
    box.querySelector(".nsBat").onclick = () => this.probe(n, "bat");
    box.querySelector(".nsMapTop").onclick = () => bt.querySelector(".mapbtn").click();
    box.querySelector(".nsMapLink")?.addEventListener("click", (e) => { e.preventDefault(); ov.close(); this.mapFocus = n.num; this.openMap(); });
    box.querySelector(".nsFav").onclick = () => { this.toggleFav(n); setTimeout(() => this.drawSheet(), 50); };
    box.querySelector(".nsRes").addEventListener("click", (e) => { const t = e.target.closest(".nlink"); if (t) this.nodeSheet(Number(t.dataset.num)); });
  }

  // Último repetidor de un paquete: el firmware 2.6+ solo da el último byte de su ID.
  // Se busca entre los nodos conocidos (mejor los que oigo directos); si hay duda, "?xx".
  // El firmware solo da el último byte del ID del repetidor. Se descartan los que no repiten
  // (cliente mudo) y se prefiere el que oigo directo y reciente; si hay duda, "?xx".
  relayPick(b) {
    if (!b) return null;
    const MUTE = Protobuf.Config.Config_DeviceConfig_Role.CLIENT_MUTE;
    const cand = [...this.state.nodes.values()].filter((n) => n.num !== this.state.myNum && (n.num & 0xff) === b && n.role !== MUTE);
    if (cand.length === 1) return cand[0];
    const near = cand.filter((n) => n.hops === 0 && n.lastHeard && Date.now() - n.lastHeard < 2 * 3600e3);
    return near.length === 1 ? near[0] : null;
  }
  relayHtml(m) {
    if (!m.hops || m.mqtt || m.hopsApprox) return "";
    const d = `data-from="${m.from}" data-hops="${m.hops}"`;
    if (!m.relay) return `<span class="relay" ${d} title="La radio no dijo quién lo repitió (repetidor con firmware anterior a 2.6). Pulsa para ver la ruta completa">vía ?</span>`;
    const pick = this.relayPick(m.relay), hx = m.relay.toString(16).padStart(2, "0");
    if (!pick) return `<span class="relay" ${d} data-relay="${hx}" title="Última radio que lo repitió: su ID termina en ${hx}, pero no sé cuál es. Pulsa para ver la ruta completa">vía ?${hx}</span>`;
    return `<span class="relay nlink" ${d} data-num="${pick.num}" data-relay="${hx}">vía ${esc(pick.shortName || hexId(pick.num))}</span>`;
  }

  // 🧭 Al tocar «vía»: el mensaje solo dice el último repetidor; la ruta completa se pide con un traceroute
  // al remitente y se enseña aquí mismo (ida y vuelta) en cuanto llega.
  routePop(el) {
    document.querySelector(".routepop")?.remove();
    const s = this.state, from = Number(el.dataset.from), hops = Number(el.dataset.hops);
    const n = this.getNode(from), relayNum = el.dataset.num ? Number(el.dataset.num) : null;
    const pop = document.createElement("div");
    pop.className = "routepop";
    document.body.append(pop);
    const opened = Date.now();
    const draw = () => {
      if (!pop.isConnected) return clearInterval(timer);
      const tr = n.trace, nm = (x) => esc(this.nodeName(x));
      let res;
      if (tr?.pending) res = `<div class="rp-st">⏳ Buscando la ruta… (puede tardar hasta 2 minutos)</div>`;
      else if (tr?.ok) res = `<div class="rp-st">${tr.t < opened ? `Última ruta conocida (${ago(tr.t)}):` : "✅ Ruta de ahora:"}</div><div class="rp-route"><b>Ida:</b> ${esc(tr.route)}</div>${tr.back ? `<div class="rp-route"><b>Vuelta:</b> ${esc(tr.back)}</div>` : ""}`;
      else if (tr) res = `<div class="rp-st">❌ Sin respuesta${tr.why ? " (" + esc(tr.why) + ")" : ""}${tr.t ? " · " + ago(tr.t) : ""}</div>`;
      else res = "";
      pop.innerHTML = `<div class="rp-head"><b>🧭 Ruta del mensaje</b><button class="tiny rp-x" title="Cerrar">✕</button></div>
        <div>De <b>${nm(from)}</b> a ti en <b>${hopsTxt(hops)}</b>.</div>
        <div class="mut">Último repetidor: ${relayNum != null ? `<b>${nm(relayNum)}</b>${el.dataset.relay ? " (probable, su ID termina en " + esc(el.dataset.relay) + ")" : ""}` : el.dataset.relay ? "ID terminado en " + esc(el.dataset.relay) + " (no sé cuál es)" : "desconocido"}. El mensaje no guarda los repetidores anteriores.</div>
        ${res}
        <div class="btns"><button class="small primary rp-go" ${tr?.pending ? "disabled" : ""}>🧭 ${tr && !tr.pending ? "Volver a buscar" : "Ver ruta completa"}</button>${relayNum != null ? ` <button class="small rp-relay">Ficha del repetidor</button>` : ""} <button class="small rp-node">Ficha de ${nm(from)}</button></div>
        <div class="mut rp-note">Es un traceroute de ahora: puede no ser el camino exacto que siguió este mensaje.</div>`;
      pop.querySelector(".rp-x").onclick = () => pop.remove();
      pop.querySelector(".rp-go").onclick = () => { if (!this.ready()) return this.toast("Conecta una radio primero"); this.probe(n, "trace"); draw(); };
      pop.querySelector(".rp-node").onclick = () => { pop.remove(); this.showNode(from); };
      pop.querySelector(".rp-relay")?.addEventListener("click", () => { pop.remove(); this.showNode(relayNum); });
      const r = el.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
      pop.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left)) + "px";
      pop.style.top = Math.max(6, r.bottom + h + 8 > innerHeight ? r.top - h - 6 : r.bottom + 6) + "px";
    };
    let last = "";
    const timer = setInterval(() => { const k = JSON.stringify(n.trace || null); if (k !== last) { last = k; draw(); } }, 500);
    draw();
    setTimeout(() => document.addEventListener("pointerdown", function off(e) { if (!pop.isConnected) return document.removeEventListener("pointerdown", off, true); if (!pop.contains(e.target)) { pop.remove(); document.removeEventListener("pointerdown", off, true); } }, true), 0);
  }

  // Lleva el chat al último mensaje y lo mantiene ahí unos segundos (el mensaje propio llega un poco después).
  toBottom(ms = 4000) {
    this.stickBottom = Date.now() + ms;
    const box = this.q(".messages");
    if (box) requestAnimationFrame(() => (box.scrollTop = box.scrollHeight));
  }

  // Selector de emojis: inserta en el cursor. Recientes en localStorage mesh.emojiRecent.
  setupEmoji() {
    const pop = this.q(".emojiPop"), btn = this.q(".emojiBtn"), input = this.q(".msgInput");
    const SETS = [
      ["Caras", "😀 😂 🤣 😊 😍 😘 😉 😎 🤔 😅 😇 🙂 🙃 😴 😢 😭 😡 🤯 😱 🥶 🥵 🤢 🤗 🤫 🙄 😬 🥳 😷"],
      ["Gestos", "👍 👎 👌 ✌️ 🤞 👏 🙏 💪 👋 🤝 ☝️ 👀 ❤️ 💔 🔥 ⭐ ✨ 💯 ✅ ❌ ⚠️ ❓ ❗ 🆗 🆘"],
      ["Radio y campo", "📡 📻 🔋 🪫 ⚡ 📶 🛰️ 📍 🗺️ 🧭 ⛰️ 🏕️ 🌲 🚶 🥾 🚗 🏍️ 🚲 🏠 ⛺ 🔦 🧯 🩹 🚑"],
      ["Tiempo", "☀️ 🌤️ ☁️ 🌧️ ⛈️ ❄️ 🌫️ 💨 🌙 🌡️ 🌊"],
      ["Otros", "🍺 🍻 ☕ 🍕 🍔 🎉 🎂 🐕 🐈 🐇 ⏰ 📞 📷 🔑 🛠️ 💡 🆒"],
    ];
    const recent = () => { try { return JSON.parse(localStorage.getItem("mesh.emojiRecent") || "[]"); } catch { return []; } };
    const draw = () => {
      const r = recent();
      const sec = (t, list) => `<div class="eh">${t}</div>` + list.map((e) => `<button type="button">${e}</button>`).join("");
      const qp = quickPhrases();
      pop.innerHTML = `<div class="eh">Frases rápidas <button type="button" class="qpEdit" title="Cambiar las frases">✏️ Editar</button><button type="button" class="sosBtn" title="Pedir ayuda: manda tu posición con alarma a esta conversación">🆘 SOS</button></div><div class="qpList">${qp.map((t) => `<button type="button" class="qp">${esc(t)}</button>`).join("")}</div>`
        + (r.length ? sec("Recientes", r) : "") + SETS.map(([t, l]) => sec(t, l.split(" "))).join("");
    };
    btn.onclick = (e) => { e.stopPropagation(); if (pop.hidden) draw(); pop.hidden = !pop.hidden; };
    pop.onclick = (e) => {
      const b = e.target.closest("button"); if (!b) return;
      e.stopPropagation();
      if (b.classList.contains("qpEdit")) { pop.hidden = true; return this.editQuick(); }
      if (b.classList.contains("sosBtn")) { pop.hidden = true; return this.sendSos(); }
      if (b.classList.contains("qp")) {
        // Frase rápida: sustituye lo escrito (o se añade si ya hay texto) y queda lista para Enviar.
        input.value = input.value.trim() ? input.value.trimEnd() + " " + b.textContent : b.textContent;
        pop.hidden = true; input.focus(); return;
      }
      const em = b.textContent, a = input.selectionStart ?? input.value.length, z = input.selectionEnd ?? a;
      input.value = input.value.slice(0, a) + em + input.value.slice(z);
      input.selectionStart = input.selectionEnd = a + em.length;
      localStorage.setItem("mesh.emojiRecent", JSON.stringify([em, ...recent().filter((x) => x !== em)].slice(0, 16)));
      if (!matchMedia("(pointer:coarse)").matches) input.focus();
    };
    document.addEventListener("click", (e) => { if (!pop.hidden && !e.target.closest(".emojiPop")) pop.hidden = true; });
  }

  // 🆘 SOS: texto con la posición (GPS del móvil o de la radio) y el carácter de alarma (\u0007), que en las
  // radios con aviso externo / zumbador hace sonar la alarma, como el «alert bell» de la app oficial.
  async sendSos() {
    const s = this.state;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    const [type, val] = s.current.split(":");
    const where = type === "dm" ? this.nodeName(Number(val)) : "#" + (s.channels.get(Number(val))?.name || (Number(val) === 0 ? "General" : "canal " + val));
    if (!confirm(`¿Enviar un SOS a ${where}?\n\nSe manda «necesito ayuda» con tu posición y la alarma. Solo para emergencias.`)) return;
    this.toast("🆘 Buscando tu posición…");
    let loc = null;
    if (navigator.geolocation) loc = await new Promise((ok) => navigator.geolocation.getCurrentPosition((p) => ok({ lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }), () => ok(null), { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }));
    const me = s.nodes.get(s.myNum) || {};
    if (!loc && me.lat) loc = { lat: me.lat, lon: me.lon };
    const pos = loc ? ` Posición ${loc.lat.toFixed(5)}, ${loc.lon.toFixed(5)}${loc.acc ? ` (±${Math.round(loc.acc)} m)` : ""} https://maps.google.com/?q=${loc.lat.toFixed(5)},${loc.lon.toFixed(5)}` : " (sin posición)";
    const text = `🆘 SOS: ${this.shortName(s.myNum)} necesita ayuda.${pos}\u0007`;
    this.toBottom();
    this.sendTextTo(s.current, text);
    this.addLog("SOS enviado a " + where);
  }

  // Editar las frases rápidas: una por línea.
  editQuick() {
    document.querySelector(".qpOv")?.remove();
    const ov = document.createElement("div");
    ov.className = "bwOverlay qpOv";
    ov.innerHTML = `<div class="bwBox"><h3>⚡ Frases rápidas</h3><p class="mut">Una por línea (máx. 20). Salen arriba del todo al tocar 😀.</p>
      <textarea class="qpText" rows="10" style="width:100%">${esc(quickPhrases().join("\n"))}</textarea>
      <p class="btns"><button class="small primary qpSave">Guardar</button> <button class="small qpReset">Por defecto</button> <button class="small qpClose">Cancelar</button></p></div>`;
    document.body.append(ov);
    const close = () => ov.remove();
    ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
    ov.querySelector(".qpClose").onclick = close;
    ov.querySelector(".qpReset").onclick = () => { ov.querySelector(".qpText").value = QUICK_DEFAULT.join("\n"); };
    ov.querySelector(".qpSave").onclick = () => {
      const l = ov.querySelector(".qpText").value.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 20);
      localStorage.setItem("mesh.quick", JSON.stringify(l)); close(); this.toast("Frases guardadas");
    };
  }

  async send() {
    this.toBottom();
    const s = this.state;
    const input = this.q(".msgInput");
    const text = input.value.trim();
    if (!text) return;
    if (!this.ready() && !s.myNum) return this.toast("Conecta una radio primero");
    const parts = splitMsg(text);
    if (parts.length > 9) return this.toast("Mensaje demasiado largo (máx. 9 trozos)");
    input.value = ""; this.updateCount(); this._typingUntil = 0;
    const rep = this.replyTo?.key === s.current ? this.replyTo.id : undefined;
    this.setReply(null);
    if (!this.ready()) {
      // Sin conexión: queda en cola (guardado) y sale solo cuando la radio vuelva a estar lista.
      parts.forEach((t, i) => (s.convs[s.current] ||= []).push({ id: "q" + Date.now() + "_" + i, from: s.myNum, mine: true, text: t, time: Date.now(), status: "queued", replyTo: i ? undefined : rep }));
      saveMessages(this); this.renderAll();
      return this.toast("🕓 En cola: saldrá al reconectar");
    }
    if (parts.length === 1) return this.sendTextTo(s.current, text, rep);
    // Mensaje largo: se parte en trozos «1/3 …», enviados uno tras otro con una pausa para no saturar el canal.
    const key = s.current;
    this.toast(`✂️ Mensaje largo: se envía en ${parts.length} partes`);
    for (let i = 0; i < parts.length; i++) {
      if (!this.ready() || this.state !== s) return;
      this.sendTextTo(key, parts[i], i ? undefined : rep);
      if (i < parts.length - 1) await new Promise((r) => setTimeout(r, 2500));
    }
  }

  // ¿El texto me menciona? (@nombre corto o @nombre largo sin espacios, sin distinguir mayúsculas)
  mentionsMe(text) {
    const s = this.state;
    if (!text || !text.includes("@") || !s.myNum) return false;
    const me = s.nodes.get(s.myNum) || {};
    const mine = [me.shortName, me.longName?.replace(/\s+/g, "")].filter(Boolean).map((x) => x.toLowerCase());
    return [...text.matchAll(/@([^\s@]+)/g)].some((x) => mine.includes(x[1].replace(/[.,:;!?)]+$/, "").toLowerCase()));
  }

  // Al escribir «@…» sugiere nodos (los oídos más recientemente primero); tocar uno lo inserta.
  updateMentions() {
    const input = this.q(".msgInput"), pop = this.q(".mentPop");
    if (!input || !pop) return;
    const before = input.value.slice(0, input.selectionStart ?? input.value.length);
    const mt = before.match(/(^|\s)@([^\s@]*)$/);
    if (!mt) { if (!pop.hidden) pop.hidden = true; return; }
    const q = mt[2].toLowerCase(), s = this.state;
    const list = [...s.nodes.values()].filter((n) => n.num !== s.myNum && n.shortName)
      .filter((n) => !q || n.shortName.toLowerCase().startsWith(q) || (n.longName || "").toLowerCase().includes(q))
      .sort((a, b) => (b.lastHeard || 0) - (a.lastHeard || 0)).slice(0, 6);
    if (!list.length) { pop.hidden = true; return; }
    pop.innerHTML = "";
    for (const n of list) {
      const b = document.createElement("button");
      b.innerHTML = `<b>@${esc(n.shortName)}</b> <span class="mut">${esc(n.longName || "")}</span>`;
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => {
        const start = before.length - mt[2].length - 1;
        input.value = input.value.slice(0, start) + "@" + n.shortName + " " + input.value.slice(before.length);
        const c = start + n.shortName.length + 2; input.setSelectionRange(c, c);
        pop.hidden = true; input.focus(); this.updateCount();
      };
      pop.append(b);
    }
    pop.hidden = false;
  }

  // Contador de bytes bajo el cuadro de texto: aparece al acercarse al límite y avisa si se partirá.
  updateCount() {
    const input = this.q(".msgInput"), el = this.q(".msgCount");
    if (!input || !el) return;
    // Alto automático solo si hace falta crecer o encoger (sin reiniciarlo a cada letra).
    const multi = input.value.includes("\n") || input.scrollHeight > input.clientHeight + 4;
    if (multi) { const h = Math.min(input.scrollHeight + 2, 120) + "px"; if (input.style.height !== h) input.style.height = h; }
    else if (input.style.height) { input.style.height = ""; }
    const n = new TextEncoder().encode(input.value.trim()).length;
    if (n < 140) { if (!el.hidden) el.hidden = true; return; }
    if (el.hidden) el.hidden = false;
    const k = n > MSG_MAX ? splitMsg(input.value.trim()).length : 1;
    el.textContent = k > 1 ? `${n} · ${k} partes` : `${n}/${MSG_MAX}`;
    el.classList.toggle("over", k > 1);
    el.title = k > 1 ? `Pasa de ${MSG_MAX} bytes: se enviará en ${k} mensajes («1/${k} …»)` : `Bytes usados de ${MSG_MAX} (los acentos y emojis cuentan más)`;
  }

  // Envía los mensajes que quedaron en cola mientras no había conexión.
  async flushQueue() {
    const s = this.state;
    if (this._flushing) return;
    this._flushing = true;
    try {
      let n = 0;
      for (const [key, list] of Object.entries(s.convs)) {
        for (const m of list.filter((x) => x.status === "queued")) {
          if (!this.ready() || this.state !== s) return;
          list.splice(list.indexOf(m), 1);
          saveMessages(this); this.renderSoon();
          this.sendTextTo(key, m.text, typeof m.replyTo === "number" ? m.replyTo : undefined);
          n++;
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      if (n) this.toast(`📤 Enviados ${n} mensaje${n === 1 ? "" : "s"} en cola`);
    } finally { this._flushing = false; }
  }

  // Barra «Respondiendo a …» encima del cuadro de texto.
  setReply(m) {
    const s = this.state;
    this.replyTo = m ? { key: s.current, id: m.id } : null;
    let bar = this.q(".replyBar");
    if (!m) { if (bar) bar.hidden = true; return; }
    if (!bar) {
      bar = document.createElement("div"); bar.className = "replyBar";
      this.q(".composer").before(bar);
    }
    bar.hidden = false;
    bar.innerHTML = `<span>↩ Respondiendo a <b>${esc(m.mine ? "ti" : this.nodeName(m.from))}</b>: ${esc((m.text || "").slice(0, 80))}</span><button class="small" title="Cancelar la respuesta">✕</button>`;
    bar.querySelector("button").onclick = () => this.setReply(null);
    this.q(".msgInput").focus();
  }

  // Menú de un mensaje: reaccionar, responder, copiar.
  msgMenu(m, div) {
    document.querySelector(".msgMenu")?.remove();
    const menu = document.createElement("div");
    menu.className = "msgMenu";
    const ok = this.ready() && typeof m.id === "number";
    menu.innerHTML = `<div class="mmReacts">${["👍", "❤️", "😂", "😮", "😢", "🙏", "✅"].map((e) => `<button data-e="${e}" ${ok ? "" : "disabled"}>${e}</button>`).join("")}</div>
      <button class="mmReply" ${ok ? "" : "disabled"}>↩ Responder</button><button class="mmCopy">📋 Copiar texto</button>${m.mine ? "" : `<button class="mmNode">👤 Ficha de ${esc(this.nodeName(m.from))}</button>`}${m.status === "queued" ? `<button class="mmCancel">✕ No enviar (quitar de la cola)</button>` : ""}`;
    // Va en <body> (fijo), no dentro del mensaje: así no desaparece cuando el chat se repinta.
    document.body.append(menu);
    const dr = div.getBoundingClientRect(), mw = menu.offsetWidth, mh = menu.offsetHeight;
    let top = dr.bottom + 2;
    if (top + mh > innerHeight - 8 && dr.top - mh - 2 > 8) top = dr.top - mh - 2;
    const left = m.mine ? Math.max(8, dr.right - mw) : Math.min(dr.left, innerWidth - mw - 8);
    Object.assign(menu.style, { position: "fixed", top: Math.max(8, top) + "px", left: Math.max(8, left) + "px" });
    const close = (e) => { if (!e || !menu.contains(e.target)) { menu.remove(); document.removeEventListener("pointerdown", close, true); } };
    setTimeout(() => document.addEventListener("pointerdown", close, true), 0);
    menu.querySelectorAll(".mmReacts button").forEach((b) => b.onclick = () => { close(); this.react(m, b.dataset.e); });
    const mn = menu.querySelector(".mmNode");
    if (mn) mn.onclick = () => { close(); this.nodeSheet(m.from); };
    menu.querySelector(".mmReply").onclick = () => { close(); this.setReply(m); };
    const cancel = menu.querySelector(".mmCancel");
    if (cancel) cancel.onclick = () => {
      close();
      const l = this.state.convs[this.state.current] || [], i = l.indexOf(m);
      if (i >= 0) l.splice(i, 1);
      saveMessages(this); this.renderAll(); this.toast("Quitado de la cola");
    };
    menu.querySelector(".mmCopy").onclick = async () => {
      close();
      try { await navigator.clipboard.writeText(m.text || ""); this.toast("Texto copiado"); } catch { this.toast("No se pudo copiar"); }
    };
  }

  // Reacción con emoji al estilo de la app oficial (Data.emoji=1 + replyId).
  react(m, em) {
    const s = this.state;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    const r = ((m.reacts ||= {})[em] ||= []);
    if (r.includes(s.myNum)) return this.toast("Ya reaccionaste con " + em);
    this.sendTextTo(s.current, em, m.id, 1);
  }

  // Envía un texto a una conversación (canal "ch:N" o privado "dm:NUM"). Lo usan Enviar y Reenviar.
  async sendTextTo(key, text, replyId, emoji) {
    const s = this.state;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    const [type, val] = key.split(":");
    const dest = type === "dm" ? Number(val) : "broadcast";
    const channel = type === "ch" ? Number(val) : 0;
    // Órdenes a bases (/test, /bat…): la base solo contesta si guarda nuestra clave pública. Si no consta que nos
    // conoce, antes de la orden le mandamos nuestra ficha (y eso tarda unos segundos); si nos conoce, la orden sale ya.
    const order = type === "dm" && !emoji && text.startsWith("/");
    if (order && !this.knowsMe(dest)) await this.sendMyInfo(dest);
    if (order) this.watchOrder(dest);
    try {
      const pid = s.device.sendText(text, dest, true, channel, replyId, emoji);
      const last = (s.convs[key] || []).filter((x) => x.mine).pop();
      if (last?.id) this.addLog(`Mensaje enviado (paquete ${last.id})${type === "dm" ? " a " + this.nodeName(dest) : ""}`);
      const id = await pid;
      this.setMsgStatus(id, "ack", undefined, true);
    } catch (e) {
      if (e?.id) this.setMsgStatus(e.id, "error", errWhy(Protobuf.Mesh.Routing_Error[e?.error]), true);
      this.addLog("Fallo al enviar: " + (Protobuf.Mesh.Routing_Error[e?.error] || e?.message || "sin confirmación"));
    }
  }

  // 📍 Envía la posición de MI radio solo a la conversación abierta (canal o privado).
  // Respeta la precisión del canal; si el canal la tiene a 0 (no compartir) pregunta antes.
  async sendMyPos() {
    this.toBottom();
    const s = this.state;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    const me = s.nodes.get(s.myNum) || {};
    if (!me.lat && !me.lon) return this.toast("Tu radio no tiene posición todavía (sin señal GPS o sin posición fija). Sal al exterior o pon una posición fija.");
    const [type, val] = s.current.split(":");
    const dm = type === "dm";
    const dest = dm ? Number(val) : "broadcast";
    const channel = type === "ch" ? Number(val) : 0;
    const where = dm ? this.nodeName(dest) : "#" + (s.channels.get(channel)?.name || "canal " + channel);
    let prec = 32;
    if (!dm) {
      const cs = s.channelsRaw.get(channel)?.settings;
      const cp = cs?.moduleSettings?.positionPrecision;
      if (cs && !cp) {
        if (!confirm(`El canal ${where} tiene la posición desactivada (precisión 0).\n¿Enviar tu posición exacta a ${where} igualmente?`)) return;
      } else if (cp) prec = cp;
    }
    let latI = me.latI ?? Math.round(me.lat * 1e7), lonI = me.lonI ?? Math.round(me.lon * 1e7);
    if (prec > 0 && prec < 32) { // mismo redondeo que el firmware
      const cut = (v) => ((v & (0xffffffff << (32 - prec))) + (1 << (31 - prec))) | 0;
      latI = cut(latI); lonI = cut(lonI);
    }
    const pos = create(Protobuf.Mesh.PositionSchema, { latitudeI: latI, longitudeI: lonI, altitude: me.alt || 0, time: Math.floor(Date.now() / 1000), precisionBits: prec });
    const d = s.device, gen = d.generateRandId;
    let id;
    d.generateRandId = () => (id = gen.call(d));
    let p;
    try { p = d.sendPacket(toBinary(Protobuf.Mesh.PositionSchema, pos), Protobuf.Portnums.PortNum.POSITION_APP, dest, channel, true, false); }
    finally { d.generateRandId = gen; }
    const err = prec < 32 ? ` (±${fmtPrec(prec)})` : "";
    const age = me.posT && Date.now() - me.posT > 30 * 60000 ? ` · tomada hace ${Math.round((Date.now() - me.posT) / 60000)} min` : "";
    const msg = { id, from: s.myNum, to: dm ? dest : 0xffffffff, channel, text: `📍 Mi posición: ${(latI / 1e7).toFixed(5)}, ${(lonI / 1e7).toFixed(5)}${err}${age}`, time: Date.now(), mine: true, status: "sending", pos: true };
    (s.convs[s.current] ||= []).push(msg);
    this.addLog(`Posición enviada a ${where}${err}`);
    this.renderSoon();
    try { await p; this.setMsgStatus(id, "ack", undefined, true); }
    catch (e) { this.setMsgStatus(id, "error", errWhy(Protobuf.Mesh.Routing_Error[e?.error]), true); }
  }

  // Texto con mis estadísticas (y cómo recibí su mensaje, si se responde a uno).
  // Respuesta tipo bot de ping: "🏓 pong @XXXX · 2 saltos · SNR -8.3 · RSSI -105 · 3.2 km".
  pongText(m) {
    const s = this.state, o = s.nodes.get(m.from) || {}, a = s.nodes.get(s.myNum) || {};
    const hops = m.hops ?? o.hops, snr = m.snr || o.snr, rssi = m.rssi || o.rssi;
    const km = a.lat && o.lat ? distKm(a.lat, a.lon, o.lat, o.lon) : null;
    const parts = ["🏓 pong @" + (o.shortName || this.hexId(m.from))];
    parts.push(m.mqtt ? "vía MQTT" : hops === undefined ? "saltos ?" : hops === 0 ? "directo" : hops + (hops === 1 ? " salto" : " saltos"));
    if (snr) parts.push("SNR " + snr.toFixed(1) + "dB");
    if (rssi) parts.push("RSSI " + rssi + "dBm");
    if (km !== null) parts.push(km < 1 ? Math.round(km * 1000) + " m" : km.toFixed(km < 10 ? 1 : 0) + " km");
    const place = localStorage.getItem("mesh.pongPlace") ?? "BCN"; // lugar que se añade al pong
    parts.push("de " + (a.shortName || this.hexId(s.myNum)) + (place ? " desde " + place : ""));
    let txt = parts.join(" · ");
    while (new TextEncoder().encode(txt).length > 200) txt = txt.slice(0, -1);
    return txt;
  }

  statsText(m) {
    const s = this.state, me = s.nodes.get(s.myNum) || {}, met = s.selfMetrics || {}, l = s.localStats || {};
    const parts = [];
    // A quién se refieren saltos/señal/distancia: el mensaje respondido; si no, el contacto del privado;
    // si no, el último que habló en este canal.
    const [ctype, cval] = (s.current || "").split(":");
    const last = [...(s.convs[s.current] || [])].reverse().find((x) => !x.mine);
    const ref = m || last;
    // Canal sin mensajes recibidos: usa el último nodo que oyó la radio (cualquier paquete).
    const heard = !m && ctype !== "dm" && !last ? s.lastRx?.from : undefined;
    const otherNum = m ? m.from : ctype === "dm" ? Number(cval) : last?.from ?? heard;
    if (!otherNum || otherNum === s.myNum) parts.push("saltos ? (aún no he oído a nadie)");
    else {
      const o = s.nodes.get(otherNum) || {}, a = s.nodes.get(s.myNum) || {};
      const useRef = ref && ref.from === otherNum;
      const hops = (useRef ? ref.hops : undefined) ?? o.hops;
      const snr = useRef && ref.snr ? ref.snr : o.snr, rssi = useRef && ref.rssi ? ref.rssi : o.rssi;
      const km = a.lat && o.lat ? distKm(a.lat, a.lon, o.lat, o.lon) : null;
      const dist = km !== null ? (km < 1 ? Math.round(km * 1000) + "m" : km.toFixed(km < 10 ? 1 : 0) + "km") : !a.lat ? "dist ? (sin mi posición)" : "dist ? (sin su posición)";
      const rx = [(useRef && ref.mqtt) ? "vía MQTT" : hops !== undefined ? hopsTxt(hops) : "saltos ?", snr ? "SNR " + snr.toFixed(1) + "dB" : "", rssi ? "RSSI " + rssi + "dBm" : "", dist].filter(Boolean).join(" ");
      parts.push((m || ctype === "dm" ? "Te recibo @" + (o.shortName || this.hexId(otherNum)) + ": " : (heard ? "Último oído " : "A ") + (o.shortName || this.hexId(otherNum)) + ": ") + rx);
    }
    const bat = met.batteryLevel || me.battery;
    if (bat) parts.push(bat > 100 ? "USB" : "Bat " + bat + "%" + (met.voltage ? " " + met.voltage.toFixed(2) + "V" : ""));
    const ch = met.channelUtilization ?? l.channelUtilization;
    if (ch !== undefined) parts.push("Canal " + ch.toFixed(1) + "%");
    const air = met.airUtilTx ?? l.airUtilTx;
    if (air !== undefined) parts.push("TX " + air.toFixed(1) + "%");
    const active = [...s.nodes.values()].filter((n) => n.num !== s.myNum && n.lastHeard && Date.now() - n.lastHeard < 2 * 3600e3).length;
    parts.push("Nodos " + active + "/" + Math.max(0, s.nodes.size - (s.nodes.has(s.myNum) ? 1 : 0)));
    let txt = "📊 " + parts.join(" | ");
    while (new TextEncoder().encode(txt).length > 200) txt = txt.slice(0, -1);
    return txt;
  }

  async sendStats(m, pong) {
    this.toBottom();
    const s = this.state;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    const [type, val] = s.current.split(":");
    const dest = type === "dm" ? Number(val) : "broadcast";
    const channel = type === "ch" ? Number(val) : 0;
    try {
      const id = await s.device.sendText(pong ? this.pongText(m) : this.statsText(m), dest, true, channel, m?.id);
      this.setMsgStatus(id, "ack", undefined, true);
    } catch (e) {
      if (e?.id) this.setMsgStatus(e.id, "error", errWhy(Protobuf.Mesh.Routing_Error[e?.error]), true);
      this.addLog("Fallo al enviar stats: " + (Protobuf.Mesh.Routing_Error[e?.error] || e?.message || "sin confirmación"));
    }
  }

  // Pestaña y conversación abiertas: si Android cierra la app en segundo plano, al volver se abre donde estabas.
  saveUi() {
    const s = this.state;
    if (s.myNum) try { localStorage.setItem("mesh.ui." + s.myNum, JSON.stringify({ tab: s.tab, current: s.current })); } catch {}
  }
  restoreUi() {
    const s = this.state;
    if (this.uiRestored || !s.myNum) return;
    this.uiRestored = true;
    try {
      const u = JSON.parse(localStorage.getItem("mesh.ui." + s.myNum));
      if (u?.current) s.current = u.current;
      if (u?.tab && u.tab !== s.tab) this.setTab(u.tab);
    } catch {}
  }
  openConv(key) {
    this.state.current = key;
    this.readConv(key);
    if (this.chatList && isNarrow()) { try { history.pushState({ meshChat: 1 }, ""); this._pushed = true; } catch {} }
    this.chatList = false;
    this.setTab("chat");
  }

  // Móvil: Mensajes muestra la lista de conversaciones o un chat a pantalla completa (con ← para volver).
  applyChatMode() {
    this.q('.view[data-view="chat"]').classList.toggle("listing", this.chatList);
  }

  backToList() {
    if (this._pushed && history.state?.meshChat) { this._pushed = false; history.back(); return; }
    this.chatList = true; this.applyChatMode();
  }

  // ---------- Render ----------
  renderSoon() {
    if (isNative) carSync(); // también con la pantalla apagada (requestAnimationFrame no corre en segundo plano)
    if (this.renderPending) return;
    this.renderPending = true;
    requestAnimationFrame(() => { this.renderPending = false; this.renderAll(); });
  }

  // Radio con la hora mal (p. ej. T-Deck sin GPS): sus "visto por última vez" van contados desde que
  // se encendió. Se traducen a hora real con el desfase estimado; sin esto casi todos los nodos
  // parecían antiguos y el filtro "activos" los escondía.
  applyClock() {
    const s = this.state;
    if (!s.badClock) return;
    let base = s.clockOffset;
    if (base === undefined) { let max = 0; for (const n of s.nodes.values()) if (n.rawLH > max) max = n.rawLH; base = Date.now() - max * 1000; }
    for (const n of s.nodes.values()) if (n.rawLH && !n.live) n.lastHeard = Math.min(Date.now(), n.rawLH * 1000 + base);
  }

  renderAll(force) {
    if (isNative) carSync();
    const wait = (this._typingUntil || 0) - Date.now();
    if (!force && wait > 0) {
      if (!this._typingT) this._typingT = setTimeout(() => { this._typingT = 0; this.renderAll(); }, wait + 50);
      return;
    }
    const s = this.state;
    this.applyClock();
    const st = this.q(".status");
    const early = (s.status !== 7 && this.ready()) || (s.status === 7 && s.nodesLoading);
    st.textContent = early ? `✅ Lista · cargando ${s.nodes.size} nodos…`
      : app.mode === "easy" ? ({ 7: "✅ Conectada", 2: "Sin conectar" }[s.status] || (s.status ? "⏳ Conectando…" : "Sin conectar"))
      : (s.status === 5 || s.status === 6) && s.nodes.size ? `Cargando… ${s.nodes.size} nodos` : STATUS[s.status] || "—";
    st.title = early ? "Ya puedes enviar mensajes, hacer ping, etc. La lista de nodos se sigue completando." : "";
    st.className = "status " + (s.status === 7 || early ? "ok" : s.status === 2 ? "off" : "busy");
    if (s.status === 7 && !document.body.classList.contains("welcomed")) { document.body.classList.add("welcomed"); try { localStorage.setItem("mesh.welcomed", "1"); } catch {} }
    this.q(".bar").hidden = !!s.device;
    this.q(".btnDisc").hidden = !s.device;
    this.q(".btnReconn").hidden = !this.last;
    this.q(".pname").textContent = s.myNum ? this.shortName(s.myNum) : "Radio sin conectar";
    this.q(".pname").title = s.myNum ? this.longName(s.myNum) + " · " + hexId(s.myNum) : "";
    this.q(".pkind").textContent = s.device ? (KINDS[s.kind] || "") + (s.mqttBridge ? (s.mqttBridge.state === "on" ? " · 🌐" : " · 🌐…") : "") : "";
    this.q(".pkind").title = s.mqttBridge ? "🌐 Internet por el móvil: " + ({ on: "funcionando", connecting: "conectando…", retry: "sin conexión, reintentando", error: "error: " + s.mqttBridge.why }[s.mqttBridge.state] || s.mqttBridge.state) : "";
    if (this.q(".netGrp")?.open) this.renderNetProxy();
    this.q(".btnClose").hidden = app.panels.length < 2;
    this.renderSelfStats();
    // Activos (oídos en las últimas 2 h) / totales, igual que en la barra de estado; en los tres modos.
    const others = [...s.nodes.values()].filter((x) => x.num !== s.myNum);
    const act = others.filter((x) => x.lastHeard && Date.now() - x.lastHeard < 2 * 3600e3).length;
    this.q(".nodeCount").textContent = others.length ? String(act) : "";
    this.q('.tabs [data-tab="nodes"]').title = others.length ? `${act} activos (oídos en las últimas 2 horas) de ${others.length} en total` : "";
    this.renderConvs(); this.renderChat();
    if (s.tab === "nodes") this.renderNodes();
    if (this.sheetNum != null) this.drawSheet();
    if (s.tab === "radio") this.renderRadio();
    if (s.tab === "map") Adv.renderMap(this);
    if (app.mode === "advanced") {
      if (s.tab === "telemetry") Adv.renderTelemetry(this);
      if (s.tab === "packets") Adv.renderPackets(this);
    }
  }

  // Cabecera: estado de mi radio (batería, última señal recibida, uso del canal, aire TX, nodos activos).
  renderSelfStats() {
    const s = this.state, el = this.q(".selfstats");
    if (!s.device || s.status !== 7) { el.innerHTML = ""; return; }
    const m = s.selfMetrics || {}, l = s.localStats || {};
    const me = s.nodes.get(s.myNum) || {};
    const parts = [];
    const bat = m.batteryLevel || me.battery;
    if (bat) parts.push(`<span title="${bat > 100 ? "Mi radio está enchufada (por USB o cargador), así que no gasta batería." : `Batería de mi radio: ${bat}%.`}${m.voltage ? `\nVoltaje: ${m.voltage.toFixed(2)} V (una batería de litio llena da unos 4,2 V; por debajo de 3,4 V está casi vacía).` : ""}">${bat > 100 ? "🔌 USB" : "🔋 " + bat + "%"}${m.voltage ? ` <small>${m.voltage.toFixed(2)} V</small>` : ""}</span>`);
    if (s.lastRx) {
      const sig = signal(s.lastRx.snr);
      parts.push(`<span class="sig ${sig?.cls || ""}" title="Señal del último mensaje que oyó mi radio (de ${esc(this.nodeName(s.lastRx.from))}, ${ago(s.lastRx.t)}).\nLas rayitas resumen la calidad: 4 = muy buena, 1 = muy débil.\nAl lado: SNR y RSSI (pasa el cursor por cada uno).">${sig ? `<span class="bars">${[1, 2, 3, 4].map((i) => `<i class="${i <= sig.bars ? "on" : ""}"></i>`).join("")}</span>` : "📶"}</span>`, snrHtml(s.lastRx.snr), rssiHtml(s.lastRx.rssi));
      if (s.lastRx.old) { const tip = `Dato de antes de reconectar (${ago(s.lastRx.t)}). Se actualizará en cuanto mi radio oiga un mensaje.`; parts.push(`<span class="oldsig" title="${esc(tip)}">${parts.splice(-3).join("")}</span>`); }
    } else parts.push(`<span class="q" title="Aún no se ha oído ningún mensaje desde que se conectó la radio. SNR y RSSI salen en cuanto llegue uno.">SNR — RSSI —</span>`);
    const ch = m.channelUtilization ?? l.channelUtilization, air = m.airUtilTx ?? l.airUtilTx;
    if (ch !== undefined) parts.push(`<span title="Uso del canal: ${ch.toFixed(1)}% del tiempo el aire está ocupado por alguna radio (la mía o las demás).\nPor debajo de 25% va bien; por encima de 40-50% hay atasco y los mensajes se pierden o tardan.">📡<span class="lbl"> Canal</span> ${ch.toFixed(1)}%</span>`);
    if (air !== undefined) parts.push(`<span title="TX: ${air.toFixed(1)}% del tiempo que mi radio ha estado transmitiendo en la última hora.\nEn Europa (868 MHz) el límite legal es 10%; si se acerca, la radio deja de enviar un rato.">⬆️<span class="lbl"> TX</span> ${air.toFixed(1)}%</span>`);
    const active = [...s.nodes.values()].filter((n) => n.num !== s.myNum && n.lastHeard && Date.now() - n.lastHeard < 2 * 3600e3).length;
    if (s.kind === "ble" && s.transport?.bleQ) { parts.unshift(`<span class="bleq"></span>`); }
    if (s.kind === "wifi") parts.unshift(this.wifiQHtml());
    if ((s.lora || s.config?.lora)?.txEnabled === false) parts.unshift(`<span class="q r" title="La emisión (TX) de esta radio está APAGADA: recibe pero no envía nada (ni mensajes ni respuestas).\nVuelve a activarla en la pestaña Radio › 📡 Activar emisión.">📴 TX OFF</span>`);
    parts.push(`<span title="Nodos: ${active} se han oído en las últimas 2 horas, de ${Math.max(0, s.nodes.size - (s.nodes.has(s.myNum) ? 1 : 0))} que conoce mi radio en total.\nEl primer número son los que probablemente están activos ahora.">👥 ${active}/${Math.max(0, s.nodes.size - (s.nodes.has(s.myNum) ? 1 : 0))}</span>`);
    el.innerHTML = parts.join("");
    if (s.kind === "ble" && s.transport?.bleQ) { s.transport.onQ = () => this.renderBleQ(); this.renderBleQ(); }
  }

  // WiFi: la radio dice su señal WiFi (RSSI) en http://IP/json/report. Se pregunta cada 60 s (a la radio le cuesta prepararlo).
  watchWifi(s, addr) {
    const tick = async () => {
      if (this.state !== s || !s.device) return;
      try {
        const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 6000);
        const r = await fetch(`http://${addr}/json/report`, { signal: ctl.signal, cache: "no-store" });
        clearTimeout(to);
        const j = await r.json(), rssi = Number(j?.data?.wifi?.rssi);
        s.wifiQ = { rssi: Number.isFinite(rssi) && rssi < 0 ? rssi : null, t: Date.now() };
      } catch { s.wifiQ = { ...(s.wifiQ || {}), err: true }; }
      if (this.state === s) { const el = this.q(".selfstats .wifiq"); if (el) el.outerHTML = this.wifiQHtml(); setTimeout(tick, 60000); }
    };
    setTimeout(tick, 6000);
  }
  wifiQHtml() {
    const q = this.state.wifiQ, r = q?.rssi;
    if (r == null) return `<span class="wifiq bleq q" title="${q?.err ? "La radio no ha dicho su señal WiFi (puede que su firmware no tenga la página /json/report)." : "Preguntando a la radio su señal WiFi…"}">WiFi</span>`;
    const [cls, bars, txt] = r >= -60 ? ["good", 4, "muy buena"] : r >= -67 ? ["good", 3, "buena"] : r >= -75 ? ["mid", 2, "justa"] : ["bad", 1, "débil"];
    return `<span class="wifiq bleq ${cls}" title="Señal WiFi de la radio con tu router: ${r} dBm (${txt}).\nMejor cuanto más cerca de 0: por encima de -60 muy buena, -67 buena, -75 justa, por debajo débil (se corta).\nSe actualiza cada minuto.">WiFi <span class="bars">${[1, 2, 3, 4].map((i) => `<i class="${i <= bars ? "on" : ""}"></i>`).join("")}</span> ${r}</span>`;
  }

  // Punto de calidad del Bluetooth: verde < 300 ms, amarillo < 1 s, rojo si va muy lenta o no responde.
  renderBleQ() {
    const s = this.state, el = this.q(".selfstats .bleq"), q = s.transport?.bleQ;
    if (!el || !q) return;
    const silent = Date.now() - q.ok;
    const [cls, txt] = q.err || silent > 10000 ? ["bad", silent > 10000 ? `sin respuesta desde hace ${Math.round(silent / 1000)} s` : "error al leer"]
      : q.ms < 300 ? ["good", "buena"] : q.ms < 1000 ? ["mid", "lenta"] : ["bad", "muy lenta"];
    el.className = "bleq " + cls;
    const mb = s.mqttBridge;
    el.textContent = "BT" + (mb ? (mb.state === "on" ? " 🌐" : " 🌐…") : "");
    el.title = `Conexión Bluetooth con la radio: ${txt}${q.ms && !q.err ? ` (la radio responde en ~${q.ms} ms)` : ""}.\nVerde < 300 ms · amarillo < 1 s · rojo = muy lenta o sin respuesta.\nSi está roja, acerca el móvil/PC a la radio.` + (mb ? `\n🌐 Internet por el móvil: ${mb.state === "on" ? "funcionando" : "conectando…"}` : "");
  }

  // Si la lista inicial de canales llegó incompleta, se pide cada canal que falte (0-7) a la radio.
  async fetchMissingChannels(only) {
    const s = this.state;
    if (s.status !== 7 || s.fetchingCh) return;
    if (!s.lora && !s.loraAsked) { s.loraAsked = true; s.device.getConfig(Protobuf.Admin.AdminMessage_ConfigType.LORA_CONFIG).catch(() => {}); }
    const want = (only ?? [0, 1, 2, 3, 4, 5, 6, 7]).filter((i) => !s.channels.has(i) && !s.chAsked?.has(i));
    if (!want.length) return;
    s.fetchingCh = true; s.chAsked ??= new Set();
    for (const i of want) {
      s.chAsked.add(i);
      s.device.getChannel(i).catch(() => {});
      await new Promise((r) => setTimeout(r, 700));
      if (this.state !== s || s.status !== 7) break;
    }
    s.fetchingCh = false;
    this.renderSoon();
  }

  convList() {
    const s = this.state;
    const items = [];
    const chans = [...s.channels.values()].sort((a, b) => a.index - b.index);
    if (!chans.length) chans.push({ index: 0, name: "General" });
    for (const c of chans) items.push({ key: "ch:" + c.index, label: "# " + c.name });
    // Canal con mensajes (o sin leer) que la radio no ha listado (carga incompleta, canal cambiado…):
    // se muestra igualmente, con el último nombre conocido, para poder leerlo.
    let known = {}; try { known = JSON.parse(localStorage.getItem("mesh.chnames." + s.myNum)) || {}; } catch {}
    const extra = new Set([...Object.keys(s.convs), ...Object.keys(s.unread), s.current].filter((k) => k?.startsWith("ch:") && (s.convs[k]?.length || s.unread[k] || k === s.current)));
    const missing = [...extra].filter((k) => !items.some((it) => it.key === k)).map((k) => Number(k.slice(3)));
    if (missing.length && s.status === 7) setTimeout(() => this.fetchMissingChannels(missing), 0);
    for (const k of extra) if (!items.some((it) => it.key === k)) { const i = k.slice(3); items.push({ key: k, label: "# " + (known[i] || "Canal " + i), title: "Canal " + i + " (la radio no lo ha listado)" }); }
    const dmKeys = Object.keys(s.convs).filter((k) => k.startsWith("dm:"));
    if (s.current.startsWith("dm:") && !dmKeys.includes(s.current)) dmKeys.push(s.current);
    for (const k of dmKeys) { const num = Number(k.slice(3)); items.push({ key: k, label: "@ " + this.shortName(num), title: "Privado con " + this.longName(num) }); }
    // La conversación con el mensaje más reciente, primero (a la izquierda / arriba).
    const lastT = (k) => { const l = s.convs[k]; return l?.length ? l[l.length - 1].time || 0 : 0; };
    items.forEach((it, i) => (it.i = i));
    items.sort((a, b) => lastT(b.key) - lastT(a.key) || a.i - b.i);
    return items;
  }

  renderChatBadge() {
    const total = this.unreadTotal();
    const b = this.q('.tabs [data-tab="chat"]');
    if (b) b.innerHTML = '<i>💬</i><span class="tl">Mensajes</span>' + (total ? ` <span class="badge tabbadge">${total > 99 ? "99+" : total}</span>` : "");
    updateAppBadge();
    if (app.panels.length > 1 && this._lastTabKey !== total + ":" + this.state.myNum) { this._lastTabKey = total + ":" + this.state.myNum; renderRadioTabs(); }
  }

  renderConvs() {
    this.renderChatBadge();
    const el = this.q(".convs");
    // Buscador de mensajes arriba de la lista (se conserva entre repintados para no perder el foco).
    let inp = el.querySelector(".msgSearch");
    if (!inp) {
      inp = document.createElement("input");
      inp.className = "msgSearch"; inp.type = "search"; inp.placeholder = "🔎 Buscar en los mensajes";
      inp.oninput = () => { this.msgQuery = inp.value.trim(); this.renderConvs(); };
    }
    [...el.children].forEach((c) => c !== inp && c.remove());
    if (!inp.isConnected) el.prepend(inp);
    if (this.msgQuery && this.msgQuery.length >= 2) return this.renderMsgHits(el);
    // 🚨 Avisos: SOS, botones de aviso y menciones de todas las conversaciones, en una sola lista.
    const alerts = this.alertList();
    if (alerts.length) {
      const seen = +localStorage.getItem("mesh.alertsSeen." + this.state.myNum) || 0;
      const nNew = alerts.filter((x) => (x.m.time || 0) > seen).length;
      const ab = document.createElement("button");
      ab.className = "alertsBtn" + (this.showAlerts ? " on" : "") + (nNew ? " new" : "");
      ab.innerHTML = this.showAlerts ? "✕ Cerrar la lista de avisos" : `🚨 Avisos <b>${alerts.length}</b>${nNew ? ` <span class="anew">${nNew} nuevo${nNew === 1 ? "" : "s"}</span>` : ""}`;
      ab.title = "SOS, avisos del botón y mensajes que te mencionan";
      ab.onclick = () => {
        this.showAlerts = !this.showAlerts;
        if (this.showAlerts) localStorage.setItem("mesh.alertsSeen." + this.state.myNum, Date.now());
        this.renderConvs();
      };
      el.append(ab);
      if (this.showAlerts) return this.renderAlerts(el, alerts);
    } else this.showAlerts = false;
    // Canales arriba y contactos (privados) debajo, cada grupo con su título; dentro, el más reciente primero.
    const all = this.convList(), groups = [["Canales", all.filter((c) => c.key.startsWith("ch:"))], ["Contactos", all.filter((c) => c.key.startsWith("dm:"))]];
    for (const [title, list] of groups) {
      if (!list.length && title !== "Contactos") continue;
      const h = document.createElement("div"); h.className = "convHead"; h.textContent = title; el.append(h);
      if (title === "Contactos") {
        const nb = document.createElement("button"); nb.className = "newChat"; nb.textContent = "＋ Nuevo"; nb.title = "Empezar un chat privado con un nodo";
        nb.onclick = (e) => { e.stopPropagation(); this.pickContact(); };
        h.append(nb);
        if (!list.length) { const em = document.createElement("div"); em.className = "convEmpty"; em.textContent = "Sin chats privados todavía"; el.append(em); }
      }
    for (const c of list) {
      const b = document.createElement("button");
      b.className = "conv" + (c.key === this.state.current ? " on" : "");
      const last = (this.state.convs[c.key] || []).at(-1);
      const prev = last ? (last.mine ? "Tú: " : c.key.startsWith("ch:") ? this.shortName(last.from) + ": " : "") + (last.text || (last.pos ? "📍 posición" : "")) : "Sin mensajes";
      const u = this.state.unread[c.key];
      const isCh = c.key.startsWith("ch:"), name = c.label.replace(/^[#@] /, "");
      const ico = isCh ? `<span class="cico ch" title="Canal (grupo)">#</span>` : `<span class="cico dm" title="Contacto (privado)">${esc(name.slice(0, 4))}</span>`;
      b.classList.add(isCh ? "isch" : "isdm");
      const mu = this.isMuted(c.key);
      if (mu) b.classList.add("muted");
      b.innerHTML = `${ico}<span class="cmain"><span class="clabel">${esc(name)}${mu ? ` <span class="mutedIco" title="Silenciado">🔕</span>` : ""}</span><span class="cprev">${esc(prev)}</span></span><span class="cside">${last ? `<span class="ctime">${esc(fmtTime(last.time))}</span>` : ""}${u ? `<span class="badge">${u}</span>` : ""}</span>`;
      if (c.title) b.title = c.title;
      b.onclick = () => this.openConv(c.key);
      el.append(b);
    }
    }
  }

  alertList() {
    const s = this.state, out = [];
    for (const [key, list] of Object.entries(s.convs)) for (const m of list) {
      if (m.mine || !m.text) continue;
      const kind = m.text.startsWith("🔘 Aviso") ? "btn" : isSos(m.text) ? "sos" : this.mentionsMe(m.text) ? "ment" : null;
      if (kind) out.push({ key, m, kind });
    }
    return out.sort((a, b) => (b.m.time || 0) - (a.m.time || 0));
  }
  renderAlerts(el, alerts) {
    const labels = Object.fromEntries(this.convList().map((c) => [c.key, c.label.replace(/^[#@] /, "")]));
    const ico = { sos: "🆘", btn: "🔘", ment: "📣" };
    for (const { key, m, kind } of alerts.slice(0, 100)) {
      const b = document.createElement("button");
      b.className = "conv hit alert-" + kind;
      b.innerHTML = `<span class="cmain"><span class="clabel">${ico[kind]} <b>${esc(this.shortName(m.from))}</b> <small class="mut">· ${key.startsWith("ch:") ? "# " : "🔒 "}${esc(labels[key] || key)}</small></span><span class="cprev">${esc((m.text || "").replace(/\u0007/g, "").replace(/^🔘 /, "").slice(0, 120))}</span></span><span class="cside"><span class="ctime">${esc(fmtTime(m.time))}</span></span>`;
      b.onclick = () => {
        this.showAlerts = false;
        this.flashMsg = { id: m.id, scroll: true };
        clearTimeout(this._flashT); this._flashT = setTimeout(() => { this.flashMsg = null; this.renderSoon(); }, 2500);
        this.openConv(key);
      };
      el.append(b);
    }
  }

  // Resultados de buscar texto en todas las conversaciones de esta radio (los más recientes primero).
  renderMsgHits(el) {
    const s = this.state, q = this.msgQuery.toLowerCase();
    const norm = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const nq = norm(q), hits = [];
    const labels = Object.fromEntries(this.convList().map((c) => [c.key, c.label.replace(/^[#@] /, "")]));
    for (const [key, list] of Object.entries(s.convs)) for (const m of list) if (m.text && norm(m.text).includes(nq)) hits.push({ key, m });
    hits.sort((a, b) => (b.m.time || 0) - (a.m.time || 0));
    const h = document.createElement("div"); h.className = "convHead";
    h.textContent = hits.length ? `${hits.length > 100 ? "100+" : hits.length} resultado${hits.length === 1 ? "" : "s"}` : "Sin resultados";
    el.append(h);
    for (const { key, m } of hits.slice(0, 100)) {
      const b = document.createElement("button");
      b.className = "conv hit";
      const who = m.mine ? "Tú" : this.shortName(m.from);
      const i = norm(m.text).indexOf(nq), st = Math.max(0, i - 25);
      const txt = (st ? "…" : "") + m.text.slice(st, i) + "\u0000" + m.text.slice(i, i + q.length) + "\u0001" + m.text.slice(i + q.length, i + q.length + 60);
      b.innerHTML = `<span class="cmain"><span class="clabel">${key.startsWith("ch:") ? "# " : "🔒 "}${esc(labels[key] || key)} <small class="mut">· ${esc(who)}</small></span><span class="cprev">${esc(txt).replace("\u0000", "<mark>").replace("\u0001", "</mark>")}</span></span><span class="cside"><span class="ctime">${esc(fmtTime(m.time))}</span></span>`;
      b.onclick = () => {
        this.flashMsg = { id: m.id, scroll: true };
        clearTimeout(this._flashT); this._flashT = setTimeout(() => { this.flashMsg = null; this.renderSoon(); }, 2500);
        this.openConv(key);
      };
      el.append(b);
    }
  }

  // Elegir un nodo para empezar un chat privado (con buscador; favoritos y los que se oyen, primero).
  pickContact() {
    document.querySelector(".pickOv")?.remove();
    const s = this.state;
    const ov = document.createElement("div");
    ov.className = "bwOverlay nodeSheet pickOv";
    ov.innerHTML = `<div class="bwBox nsBox"><div class="nsHead"><b style="flex:1;font-size:17px">💬 Nuevo chat privado</b><button class="small nsClose">✕</button></div>
      <input class="pickQ" type="search" placeholder="🔎 Buscar por nombre o ID" style="width:100%;margin:8px 0"><div class="pickList"></div></div>`;
    document.body.append(ov);
    const close = () => ov.remove();
    ov.addEventListener("click", (e) => { if (e.target === ov || e.target.closest(".nsClose")) close(); });
    const q = ov.querySelector(".pickQ"), box = ov.querySelector(".pickList");
    const rk = (n) => ({ ok: 0, maybe: 1, no: 2 })[reach(n).cls];
    const draw = () => {
      const t = q.value.trim().toLowerCase();
      const all = [...s.nodes.values()].filter((n) => n.num !== s.myNum && (!t || `${n.longName || ""} ${n.shortName || ""} ${hexId(n.num)}`.toLowerCase().includes(t)))
        .sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || rk(a) - rk(b) || (b.lastHeard || 0) - (a.lastHeard || 0)).slice(0, 60);
      box.innerHTML = all.length ? "" : `<p class="mut">Ningún nodo coincide.</p>`;
      for (const n of all) {
        const rc = reach(n), b = document.createElement("button");
        b.className = "conv isdm pickItem";
        b.innerHTML = `<span class="cico dm">${esc((n.shortName || "?").slice(0, 4))}</span><span class="cmain"><span class="clabel">${n.fav ? "★ " : ""}${esc(n.shortName || hexId(n.num))}</span><span class="cprev">${esc(n.longName || "")}</span></span><span class="cside"><span class="reach ${rc.cls}">${rc.label}</span></span>`;
        b.onclick = () => { close(); this.openConv("dm:" + n.num); };
        box.append(b);
      }
    };
    q.oninput = draw; draw();
    if (!matchMedia("(pointer:coarse)").matches) q.focus();
  }

  renderChat() {
    const s = this.state;
    const box = this.q(".messages");
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60;
    const list = s.convs[s.current] || [];
    box.innerHTML = "";
    if (!list.length) box.innerHTML = `<p class="empty">${s.device ? "Aún no hay mensajes aquí." : "Conecta tu radio para empezar a chatear."}</p>`;
    let lastDay = "";
    // Línea «N nuevos» antes del primer mensaje que no habías leído.
    let newAt = -1, newSep = null;
    if (this.newMark?.key === s.current) {
      let c = 0;
      for (let i = list.length - 1; i >= 0; i--) if (!list[i].mine && ++c === this.newMark.n) { newAt = i; break; }
    }
    for (const [mi, m] of list.entries()) {
      if (mi === newAt) {
        newSep = document.createElement("div"); newSep.className = "newsep";
        newSep.textContent = this.newMark.n === 1 ? "1 mensaje nuevo" : this.newMark.n + " mensajes nuevos";
        box.append(newSep);
      }
      // Separador de día («Hoy», «Ayer», «lun 18 dic») cuando cambia la fecha.
      const day = m.time ? new Date(m.time).toDateString() : "";
      if (day && day !== lastDay) {
        lastDay = day;
        const sep = document.createElement("div"); sep.className = "daysep"; sep.textContent = dayLabel(m.time); box.append(sep);
      }
      const div = document.createElement("div");
      div.className = "msg " + (m.mine ? "mine" : "theirs");
      if (m.status === "queued") div.classList.add("queued");
      const head = document.createElement("div");
      head.className = "meta";
      const mark = m.mine ? ({ queued: " · 🕓 en cola (sale al reconectar)", sending: " · enviando…", ack: (this.state.current || "").startsWith("dm:") ? " · ✓✓ entregado" : " · ✓ enviado", relay: " · ✓ salió a la malla", sent: " · ✓ enviado (nadie lo repitió)", error: " · ✗ sin confirmar" + (m.why ? " (" + m.why + ")" : "") }[m.status] || "") : "";
      const rxTxt = !m.mine && (m.snr || m.rssi || m.hops !== undefined || m.mqtt)
        ? " · " + [m.mqtt ? "MQTT" : m.hops !== undefined ? `<span title="${esc(hopsTxt(m.hops))}">🐇${m.hopsApprox ? "~" : ""}${m.hops}</span>` : "", this.relayHtml(m), snrHtml(m.snr), rssiHtml(m.rssi)].filter(Boolean).join(" · ") : "";
      if (!m.mine) head.title = this.longName(m.from) + " · " + hexId(m.from);
      if (m.imp) head.title = (head.title ? head.title + " · " : "") + "importado de la app oficial Meshtastic";
      // Básico también distingue «entregado» (✓✓: el otro lo confirmó) de «enviado» (✓: salió de tu radio).
      const easyMark = m.mine ? ({ queued: " · 🕓 en cola", sending: " · enviando…", ack: (this.state.current || "").startsWith("dm:") ? " · ✓✓ entregado" : " · ✓ enviado", error: " · ✗ no ha llegado" + (m.why ? " (" + m.why + ")" : "") }[m.status] || (m.status ? " · ✓ enviado" : "")) : "";
      if (app.mode === "easy" && !m.mine) {
        const ln = this.longName(m.from), sn = this.shortName(m.from);
        const hp = m.mqtt ? ` · <span title="Llegó por internet (MQTT)">🌐</span>` : m.hops !== undefined ? ` · <span title="${m.hops === 0 ? "Directo: te llegó sin pasar por otras radios" : `Pasó por ${m.hops} radio${m.hops === 1 ? "" : "s"} antes de llegarte`}${m.hopsApprox ? " (aprox.)" : ""}">🐇${m.hopsApprox ? "~" : ""}${m.hops}</span>` : "";
        const sq = m.hops === 0 && m.snr ? " · " + snrHtml(m.snr) : this.relayHtml(m) ? " " + this.relayHtml(m) : "";
        head.innerHTML = `<b class="nlink" data-num="${m.from}">${esc(sn)}</b>${ln !== sn ? ` <span class="lname">${esc(ln)}</span>` : ""} · ${hhmm(m.time)}${hp}${sq}`;
      } else head.innerHTML = app.mode === "easy" ? esc("Yo · " + hhmm(m.time) + easyMark)
        : esc(m.imp ? "📥 " : "") + (m.mine ? "Yo" : `<b class="nlink" data-num="${m.from}">${esc(this.nodeName(m.from))}</b>`) + esc(" · " + hhmm(m.time) + mark) + rxTxt;
      if (m.parts) head.insertAdjacentHTML("beforeend", m.parts.got < m.parts.n
        ? ` · <span class="partsTag wait" title="Mensaje largo en trozos: faltan ${m.parts.n - m.parts.got}">✂️ ${m.parts.got}/${m.parts.n}…</span>`
        : ` · <span class="partsTag" title="Mensaje largo que llegó en ${m.parts.n} trozos, unidos aquí">✂️ ${m.parts.n}</span>`);
      div.dataset.id = m.id || "";
      let qd = null;
      if (m.replyTo) {
        const t = list.find((x) => x.id === m.replyTo);
        qd = document.createElement("div");
        qd.className = "quote";
        qd.innerHTML = t ? `↩ <b>${esc(t.mine ? "Yo" : this.nodeName(t.from))}</b> ${esc((t.text || "").slice(0, 90))}` : "↩ <i>respuesta a un mensaje que no está aquí</i>";
        if (t) qd.onclick = () => { const el = box.querySelector(`.msg[data-id="${t.id}"]`); if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1200); } };
      }
      const body = document.createElement("div");
      body.className = "mtext";
      body.innerHTML = linkify(esc((m.text || "").replace(/\u0007/g, ""))).replace(/(^|\s)(@[^\s<@]+)/g, '$1<span class="ment">$2</span>');
      if (isSos(m.text)) div.classList.add("sos");
      else if (!m.mine && this.mentionsMe(m.text)) div.classList.add("mentionMe");
      div.append(head, body);
      if (qd) head.after(qd);
      if (m.reacts && Object.keys(m.reacts).length) {
        const rd = document.createElement("div");
        rd.className = "reacts";
        for (const [em, who] of Object.entries(m.reacts)) {
          const c = document.createElement("span");
          c.className = "react" + (who.includes(s.myNum) ? " me" : "");
          c.textContent = em + (who.length > 1 ? " " + who.length : "");
          c.title = who.map((n) => n === s.myNum ? "Tú" : this.nodeName(n)).join(", ");
          rd.append(c);
        }
        div.append(rd);
      }
      if (m.wpt) {
        const wb = document.createElement("button");
        wb.className = "statsbtn ping"; wb.textContent = "🗺️ Ver";
        wb.title = "Ver este punto en el mapa";
        wb.onclick = () => { this.wptFocus = m.wpt; this.map && (this.map._fitted = true); this.openMap(); };
        body.prepend(wb);
      } else {
        // Mensaje con coordenadas (📍 Mi posición, SOS, enlaces de Google Maps/OSM o «41.45, 2.24» a mano): botón para verlas en el mapa.
        const ll = coordsIn(m.text);
        if (ll) {
          const wb = document.createElement("button");
          wb.className = "statsbtn ping"; wb.textContent = "🗺️ Ver";
          wb.title = "Ver esta posición en el mapa de la app";
          wb.onclick = (e) => { e.stopPropagation(); this.mapPoint = { ...ll, label: (m.mine ? "Yo" : this.nodeName(m.from)) + " · " + hhmm(m.time), go: true }; this.openMap(); };
          body.prepend(wb);
        }
      }
      if (m.text && !m.pos) {
        body.title = "Toca para reaccionar, responder o copiar";
        body.onclick = (e) => { if (e.target.closest("button,.nlink,a") || getSelection().toString()) return; this.msgMenu(m, div); };
      }
      if (m.mine && m.status === "error") { const h = document.createElement("div"); h.className = "whyhelp"; h.textContent = whyHelp(m.why, this.state.current); div.append(h); }
      if (!m.mine) {
        const rb = document.createElement("button");
        rb.className = "statsbtn";
        // Si el mensaje parece un ping/prueba, el botón se destaca como respuesta al ping.
        const isPing = /\b(ping|test|prueba|probando|me (recib|copi|oy)|copia|radio check|qsl)/i.test(m.text || "");
        if (isPing) rb.classList.add("ping");
        rb.textContent = isPing ? "🏓 Pong" : "📊";
        rb.title = isPing ? "Responde «🏓 pong @su nombre» con saltos, SNR, RSSI y distancia" : "Responde a este mensaje con cómo lo recibo (saltos, SNR, distancia) y el estado de mi radio";
        rb.onclick = () => this.sendStats(m, isPing);
        body.prepend(rb); // botón pequeño a la derecha del texto (no ocupa una línea propia)
      } else if (!m.pos && m.text && (m.status === "error" || m.status === "sent" || (m.status === "sending" && Date.now() - m.time > 60000))) {
        const rs = document.createElement("button");
        rs.className = "statsbtn resend ping";
        rs.textContent = "🔁 Reenviar";
        rs.title = "No se confirmó: vuelve a enviarlo a la misma conversación";
        const key = s.current;
        rs.onclick = () => { this.toBottom(); this.sendTextTo(key, m.text); };
        div.append(rs);
      }
      box.append(div);
    }
    const stick = atBottom || list.length < 3 || Date.now() < (this.stickBottom || 0);
    const fl = this.flashMsg && box.querySelector(`.msg[data-id="${this.flashMsg.id}"]`);
    if (fl) fl.classList.add("flash");
    if (fl && this.flashMsg.scroll && box.clientHeight) {
      this.flashMsg.scroll = false;
      box.scrollTop += fl.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2 + fl.offsetHeight / 2;
    } else if (fl) {
      // ya colocado: no bajar al final mientras se resalta
    } else if (newSep && this.newMark.scroll && box.clientHeight) {
      // Al abrir: si los nuevos no caben, se muestra desde la línea «nuevos» en vez de abajo del todo.
      this.newMark.scroll = false;
      box.scrollTop = box.scrollHeight;
      const dy = newSep.getBoundingClientRect().top - box.getBoundingClientRect().top;
      if (dy < 0) box.scrollTop += dy - 8;
    } else if (stick) box.scrollTop = box.scrollHeight;
    else if (this._jumpKey === s.current && list.length > (this._jumpLen || 0)) this.jumpNew = (this.jumpNew || 0) + list.slice(this._jumpLen).filter((x) => !x.mine).length;
    if (this._jumpKey !== s.current) this.jumpNew = 0;
    this._jumpKey = s.current; this._jumpLen = list.length;
    this.updJump?.();
    {
      const [t, v] = s.current.split(":");
      const me = s.myNum ? this.nodeName(s.myNum) : "mi radio";
      const ch = t === "ch" ? s.channels.get(Number(v)) : null;
      const toName = t === "dm" ? this.nodeName(Number(v)) : (ch?.name || (Number(v) === 0 ? "General" : "Canal " + v));
      const to = t === "dm" ? "🔒 " + toName : "# " + toName;
      const longN = t === "dm" ? this.longName(Number(v)) : "";
      const ico = t === "dm" ? `<span class="cico dm big">${esc(toName.slice(0, 4))}</span>` : `<span class="cico ch big">#</span>`;
      const sub = t === "dm" ? `🔒 Privado: solo ${esc(toName)}` : `👥 Grupo: lo leen todos`;
      const who = t === "dm"
        ? `<button class="toWho toNode" title="Abrir la ficha de ${esc(toName)}"><span class="toLine"><span class="toPre">Para</span> <b>${esc(toName)}</b>${longN && longN !== toName ? ` <span class="toLong">${esc(longN)}</span>` : ""} <span class="toInfo">ⓘ</span></span><span class="toSub">${sub}</span></button>`
        : `<div class="toWho"><span class="toLine"><span class="toPre">Canal</span> <b>${esc(toName)}</b></span><span class="toSub">${sub}</span></div>`;
      this.q(".chatTitle").className = "chatTitle " + (t === "dm" ? "isDm" : "isCh");
      this.q(".chatTitle").innerHTML = `<button class="backConv" title="Volver a la lista de conversaciones">←</button>${ico}${who}<span class="me" title="Envías desde ${esc(s.myNum ? this.longName(s.myNum) : "")}">desde 📡 ${esc(me)}</span><button class="small muteConv" title="${this.isMuted(s.current) ? "Silenciado: toca para volver a recibir avisos" : "Silenciar: no avisar de mensajes nuevos aquí"}">${this.isMuted(s.current) ? "🔕" : "🔔"}</button><button class="small clearConv" title="Borrar los mensajes pero dejar la conversación (solo en esta app)">🧹<span class="lbl"> Vaciar</span></button>${t === "dm" ? `<button class="small delConv" title="Quitar este chat de la lista (solo en esta app)">🗑️<span class="lbl"> Borrar</span></button>` : ""}`;
      { const c = this.q(".composer") || this.q(".msgInput")?.parentElement; if (c && c.classList.contains("toDm") !== (t === "dm")) c.classList.toggle("toDm", t === "dm"); }
      { const cb = this.q(".composer .cmdConv"); if (cb && cb.hidden !== (t !== "dm")) cb.hidden = t !== "dm"; }
      // Solo si cambia: reescribir el placeholder mientras escribes en Android mueve el cursor al principio (texto al revés).
      { const mi = this.q(".msgInput"), ph = t === "dm" ? `Mensaje privado para ${toName}…` : `Mensaje para el canal ${toName} (lo leen todos)…`; if (mi.placeholder !== ph) mi.placeholder = ph; }
    }
    this.q(".sendBtn").disabled = !this.ready() && !s.myNum;
    this.q(".statsAll").disabled = !this.ready();
  }

  // Nodos visibles según el filtro de actividad, la búsqueda y el orden elegidos.
  visibleNodes() {
    const s = this.state;
    const easy = app.mode === "easy";
    const term = this.q(".nodeSearch").value.trim().toLowerCase();
    const hours = easy ? (term ? 0 : 24) : Number(this.q(".nodeFilter").value) || 0; // al buscar, en Básico se busca entre todos
    const all = [...s.nodes.values()].filter((n) => n.num !== s.myNum);
    if (s.focusNum && s.nodes.has(s.focusNum)) return { list: [s.nodes.get(s.focusNum)], total: all.length, focus: true };
    const favOnly = !easy && this.q(".nodeFilter").value === "fav";
    const newOnly = !easy && this.q(".nodeFilter").value === "new";
    let list = newOnly ? all.filter((n) => this.isNewNode(n)) : favOnly ? all.filter((n) => n.fav) : all.filter((n) => n.fav || !hours || (n.lastHeard && Date.now() - n.lastHeard < hours * 3600e3));
    const chip = this.chip && NODE_CHIPS[this.chip];
    if (chip) list = all.filter((n) => chip.f(n, this)); // un chip busca entre todos (sin filtro de horas)
    if (this.chip === "quiet") return { list: list.sort((a, b) => (b.lastHeard || 0) - (a.lastHeard || 0)), total: all.length };
    if (term) list = list.filter((n) => `${n.longName || ""} ${n.shortName || ""} ${hexId(n.num)}`.toLowerCase().includes(term));
    const sort = easy ? "name" : this.q(".nodeSort").value;
    const by = {
      recent: (a, b) => (b.lastHeard || 0) - (a.lastHeard || 0),
      signal: (a, b) => (b.snr ?? -99) - (a.snr ?? -99),
      hops: (a, b) => (a.hops ?? 99) - (b.hops ?? 99),
      name: (a, b) => (a.longName || "~").localeCompare(b.longName || "~"),
      dist: (a, b) => (this.distOf(a) ?? 1e9) - (this.distOf(b) ?? 1e9),
    }[sort];
    // Primero accesibles, luego dudosos, luego no accesibles; dentro de cada grupo, favoritos arriba.
    const rk = (n) => ({ ok: 0, maybe: 1, no: 2 })[reach(n).cls];
    // Basic: solo 🟢 accesibles y 🟡 dudosos (y los favoritos, aunque estén 🔴).
    if (easy && !term && !chip) list = list.filter((n) => n.fav || reach(n).cls !== "no");
    if (easy) return { list: list.sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || rk(a) - rk(b) || by(a, b)), total: all.length };
    return { list: list.sort((a, b) => rk(a) - rk(b) || (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || by(a, b)), total: all.length };
  }

  // Personas en modo Basic: nombre corto grande, nombre largo debajo, estado claro, ★, Probar y Mensaje.
  // Avanzado: señal, batería, aparato y rol en una línea pequeña.
  // 〰 Rastro: posiciones recibidas de cada nodo (si se ha movido más de 15 m), 48 h, por radio (LS mesh.trail.<myNum>).
  addTrail(num, lat, lon) {
    const n = this.getNode(num), t = (n.trail ||= []), last = t.at(-1);
    if (last && distKm(last[1], last[2], lat, lon) < 0.015) { last[0] = Date.now(); return; }
    t.push([Date.now(), lat, lon]);
    const cut = Date.now() - 48 * 3600e3;
    while (t.length > 300 || (t.length && t[0][0] < cut)) t.shift();
    if (this._trailT) return;
    this._trailT = setTimeout(() => {
      this._trailT = null;
      const out = {};
      for (const x of this.state.nodes.values()) if (x.trail?.length > 1) out[x.num] = x.trail;
      try { localStorage.setItem("mesh.trail." + this.state.myNum, JSON.stringify(out)); } catch {}
    }, 20000);
  }
  loadTrail() {
    const s = this.state;
    if (this._trailLoaded === s.myNum) return;
    this._trailLoaded = s.myNum;
    let d = {}; try { d = JSON.parse(localStorage.getItem("mesh.trail." + s.myNum) || "{}"); } catch {}
    const cut = Date.now() - 48 * 3600e3;
    for (const [num, t] of Object.entries(d)) { const n = this.getNode(Number(num)); n.trail = [...t.filter((x) => x[0] > cut), ...(n.trail || [])].slice(-300); }
  }

  // El historial de señal se guarda por radio (LS mesh.sig.<myNum>), como mucho cada 30 s.
  saveSigSoon() {
    if (this._sigT) return;
    this._sigT = setTimeout(() => {
      this._sigT = null;
      const s = this.state, out = {};
      for (const n of s.nodes.values()) if (n.sigH?.length) out[n.num] = n.sigH.filter((x) => Date.now() - x[0] < 7 * 864e5);
      try { localStorage.setItem("mesh.sig." + s.myNum, JSON.stringify(out)); } catch {}
    }, 30000);
  }
  loadSig() {
    const s = this.state;
    if (this._sigLoaded === s.myNum) return;
    this._sigLoaded = s.myNum;
    let d = {}; try { d = JSON.parse(localStorage.getItem("mesh.sig." + s.myNum) || "{}"); } catch {}
    for (const [num, h] of Object.entries(d)) { const n = this.getNode(Number(num)); n.sigH = [...h, ...(n.sigH || [])].slice(-150); }
  }

  // Gráfica de SNR de un nodo (paquetes directos): puntos de color por calidad y línea de 0 dB.
  sigChart(n) {
    const h = (n.sigH || []).filter((x) => x[1]);
    if (h.length < 2) return h.length ? '<span class="mut">1 lectura; hacen falta más</span>' : "";
    const W = 300, H = 60, t0 = h[0][0], t1 = h.at(-1)[0] || t0 + 1;
    const vals = h.map((x) => x[1]), lo = Math.min(-15, ...vals), hi = Math.max(10, ...vals);
    const X = (t) => 4 + ((t - t0) / Math.max(1, t1 - t0)) * (W - 8), Y = (v) => 4 + (1 - (v - lo) / (hi - lo)) * (H - 8);
    const col = (v) => (v >= 0 ? "#22c55e" : v >= -7 ? "#eab308" : "#ef4444");
    const line = h.map((x, i) => `${i ? "L" : "M"}${X(x[0]).toFixed(1)},${Y(x[1]).toFixed(1)}`).join("");
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const span = t1 - t0, spanTxt = span < 3600e3 ? Math.max(1, Math.round(span / 60e3)) + " min" : span < 864e5 ? Math.round(span / 3600e3) + " h" : Math.round(span / 864e5) + " d";
    return `<svg class="sigChart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" x2="${W}" y1="${Y(0)}" y2="${Y(0)}" class="zero"/><path d="${line}" class="ln"/>${h.map((x) => `<circle cx="${X(x[0]).toFixed(1)}" cy="${Y(x[1]).toFixed(1)}" r="2.2" fill="${col(x[1])}"/>`).join("")}</svg>
      <small class="mut">${h.length} lecturas directas en ${spanTxt} · media ${avg.toFixed(1)} dB (mín ${Math.min(...vals).toFixed(1)}, máx ${Math.max(...vals).toFixed(1)})</small>`;
  }

  // Distancia (km) de mi radio al nodo; si mi radio no tiene posición, desde el GPS del móvil.
  distOf(n) {
    if (!n.lat) return null;
    const me = this.state.nodes.get(this.state.myNum), o = me?.lat ? me : this.meLoc;
    return o?.lat ? distKm(o.lat, o.lon, n.lat, n.lon) : null;
  }

  techLine(n) {
    const sig = signal(n.snr);
    const hw = HW_MODELS[n.hwModel] || Protobuf.Mesh.HardwareModel[n.hwModel] || "";
    const parts = [];
    if (sig) parts.push(`<span class="sig ${sig.cls}"><span class="bars">${[1, 2, 3, 4].map((i) => `<i class="${i <= sig.bars ? "on" : ""}"></i>`).join("")}</span></span>${snrHtml(n.snr)} ${rssiHtml(n.rssi)}`);
    const d = this.distOf(n);
    if (d != null) parts.push(`📏 ${fmtKm(d)}`);
    if (hw) parts.push(`📟 ${esc(prettyHw(hw))}`);
    const role = roleHtml(n.role);
    return `<div class="etech">${parts.join(" · ")}${role ? " " + role : ""}</div>`;
  }

  renderNodesEasy(nodes) {
    const el = this.q(".nodes");
    for (const n of nodes) {
      const rc = reach(n), card = document.createElement("div");
      card.className = "node easyn r-" + rc.cls + (n.fav ? " fav" : "");
      const p = n.ping;
      const test = !p ? "" : p.pending ? `<div class="etest wait">⏳ Probando…</div>`
        : p.ok ? `<div class="etest ok">✅ Responde · ${ago(p.t)}</div>`
        : `<div class="etest bad">❌ No responde · ${ago(p.t)}</div>`;
      card.innerHTML = `<div class="emain"><div class="etitle"><button class="estar ${n.fav ? "on" : ""}" title="${n.fav ? "Quitar de favoritos" : "Marcar como favorito"}">${n.fav ? "★" : "☆"}</button>${esc(n.shortName || "!" + hexId(n.num).slice(-4))}${this.isNewNode(n) ? ` <span class="newNode" title="Nodo nuevo: oído por primera vez ${esc(ago(this.state.firstSeen[n.num]))}">nuevo</span>` : ""}${n.lat ? `<button class="emap" title="Ver dónde está en el mapa">🗺️</button>` : `<span class="enopos" title="Sin posición: no se puede ver en el mapa (en su ficha puedes pedírsela)">📍?</span>`}<span class="esub esubIn">${esc(n.longName || "")}</span></div>
        <div class="esub esubOut">${esc(n.longName || "")}</div>
        <div class="estate"><span class="reach ${rc.cls}" title="${esc(rc.title || "")}">${rc.label.slice(0, 2)}<span class="rl">${rc.label.slice(2)}</span></span>${n.viaMqtt ? ` · <span title="Llega por internet">🌐 MQTT</span>` : n.hops !== undefined ? ` · <span class="ehops" title="${n.hops === 0 ? "Directo (0 saltos)" : n.hops + (n.hops === 1 ? " salto" : " saltos")}">${n.hops} 🐇</span>` : ""}${n.lastHeard ? " · " + ago(n.lastHeard) : ""}${batHtml(n)}</div>${app.mode === "advanced" ? this.techLine(n) : ""}${test}</div>
        <div class="ebtns"><button class="msgbtn" title="Enviar mensaje privado">💬<span class="bl"> Mensaje</span></button><button class="etestbtn" title="Comprobar si responde">📶<span class="bl"> Probar</span></button><button class="emorebtn" title="Ficha completa: señal, aparato, traceroute, posición…">⋯<span class="bl"> Más</span></button></div>`;
      card.querySelector(".estar").onclick = () => this.toggleFav(n);
      card.querySelector(".msgbtn").onclick = () => this.openConv("dm:" + n.num);
      card.querySelector(".etestbtn").onclick = () => this.probe(n, "ping");
      card.querySelector(".emorebtn").onclick = () => this.nodeSheet(n.num);
      const ab = card.querySelector(".askbat");
      if (ab) ab.onclick = (e) => { e.stopPropagation(); this.probe(n, "bat"); };
      card.querySelector(".emain").addEventListener("click", (e) => { if (!e.target.closest("button")) this.nodeSheet(n.num); });
      const mb = card.querySelector(".emap");
      if (mb) mb.onclick = () => { this.mapFocus = n.num; this.openMap(); };
      el.append(card);
    }
  }

  renderNodes() {
    const s = this.state;
    const el = this.q(".nodes");
    const { list: nodes, total, focus } = this.visibleNodes();
    this.q(".nodeShown").textContent = total ? `${nodes.length}/${total}` : "";
    el.innerHTML = focus ? "" : nodes.length ? "" : `<p class="empty">${!s.device ? "Sin conexión." : total ? (app.mode === "easy" ? "Ahora mismo no hay nadie al alcance." : "Ningún nodo coincide con el filtro.") : "Esperando nodos…"}</p>`;
    if (focus) {
      const bar = document.createElement("div");
      bar.className = "focusbar";
      bar.innerHTML = `<button class="small">← Ver todos</button>`;
      bar.querySelector("button").onclick = () => { s.focusNum = null; this.renderAll(); };
      el.append(bar);
    }
    this.renderChips();
    this.renderNodesEasy(nodes); // misma ficha compacta en Básico y Avanzado (Avanzado añade una línea técnica)
  }

  // Chips de resumen/filtro encima de la lista de nodos (cuentan entre todos los nodos conocidos).
  renderChips() {
    const s = this.state, all = [...s.nodes.values()].filter((n) => n.num !== s.myNum);
    let bar = this.q(".nchips");
    if (!bar) { bar = document.createElement("div"); bar.className = "nchips"; this.q(".nodes").before(bar); }
    const html = Object.entries(NODE_CHIPS).map(([k, c]) => {
      const cnt = all.filter((n) => c.f(n, this)).length;
      if (!cnt && this.chip !== k) return "";
      return `<button class="nchip ${this.chip === k ? "on" : ""} ${c.warn ? "warn" : ""}" data-k="${k}" title="${c.title}">${c.label} <b>${cnt}</b></button>`;
    }).join("");
    if (bar._h === html) return;
    bar._h = html; bar.innerHTML = html;
    bar.querySelectorAll(".nchip").forEach((b) => b.onclick = () => { this.chip = this.chip === b.dataset.k ? null : b.dataset.k; this.renderNodes(); });
  }

  // 📱 GPS del móvil para la radio (como «dar la ubicación del teléfono» de la app oficial): se manda la
  // posición a la propia radio (POSITION_APP a «self»), que la usa y la reparte si no tiene GPS propio.
  // Cada 60 s, o antes si te mueves más de 30 m. Recordado por radio (LS mesh.phoneGps.<myNum>).
  togglePhoneGps() {
    const k = "mesh.phoneGps." + this.state.myNum;
    if (this.pgps) { this.stopPhoneGps(); localStorage.removeItem(k); this.toast("📱 Ya no se da el GPS del móvil a la radio"); }
    else { localStorage.setItem(k, "1"); this.startPhoneGps(); this.toast("📱 Dando el GPS del móvil a la radio…"); }
    this.renderAll();
  }
  startPhoneGps() {
    if (!navigator.geolocation) return;
    const g = (this.pgps = { last: null, sent: 0 });
    g.watch = navigator.geolocation.watchPosition((p) => {
      const c = p.coords;
      this.meLoc = { lat: c.latitude, lon: c.longitude, acc: c.accuracy, t: Date.now() };
      const moved = !g.last || distKm(g.last.lat, g.last.lon, c.latitude, c.longitude) > 0.03;
      if (!this.ready() || (!moved && Date.now() - g.sent < 60e3)) return;
      const pos = create(Protobuf.Mesh.PositionSchema, { latitudeI: Math.round(c.latitude * 1e7), longitudeI: Math.round(c.longitude * 1e7), altitude: c.altitude ? Math.round(c.altitude) : undefined, time: Math.floor(Date.now() / 1000), locationSource: 3, gpsAccuracy: Math.round(c.accuracy * 1000) });
      g.last = { lat: c.latitude, lon: c.longitude }; g.sent = Date.now(); g.acc = c.accuracy;
      this.state.device.setPosition(pos).catch(() => {});
      Object.assign(this.getNode(this.state.myNum), { lat: c.latitude, lon: c.longitude, latI: pos.latitudeI, lonI: pos.longitudeI, posT: Date.now(), ...(c.altitude ? { alt: Math.round(c.altitude) } : {}) });
      this.addLog(`GPS del móvil dado a la radio: ${c.latitude.toFixed(5)}, ${c.longitude.toFixed(5)} (±${Math.round(c.accuracy)} m)`);
      this.renderSoon();
    }, (e) => {
      this.toast(e.code === 1 ? "Sin permiso de ubicación: no se puede dar el GPS a la radio" : "No se pudo saber la posición del móvil");
      if (e.code === 1) { this.stopPhoneGps(); localStorage.removeItem("mesh.phoneGps." + this.state.myNum); this.renderAll(); }
    }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 60000 });
  }
  stopPhoneGps() { if (this.pgps?.watch != null) navigator.geolocation.clearWatch(this.pgps.watch); this.pgps = null; }

  // Apagar / encender la emisión LoRa (txEnabled). Útil para cambiar la antena sin riesgo.
  async toggleTx() {
    const s = this.state;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    let l = s.lora || s.config?.lora;
    if (!l) { // la radio no la mandó al conectar: se pide ahora
      this.toast("Leyendo la configuración LoRa de la radio…");
      try { await s.device.getConfig(Protobuf.Admin.AdminMessage_ConfigType.LORA_CONFIG); } catch {}
      for (let i = 0; i < 40 && !(s.lora || s.config?.lora); i++) await new Promise((r) => setTimeout(r, 200));
      l = s.lora || s.config?.lora;
      if (!l) return this.toast("La radio no ha contestado. Prueba otra vez en unos segundos.");
    }
    const turnOff = l.txEnabled !== false;
    const msg = turnOff
      ? "¿Apagar la emisión (TX) de esta radio?\n\nSeguirá recibiendo, pero NO enviará nada: ni mensajes, ni respuestas, ni repeticiones. Así puedes cambiar la antena sin riesgo de dañarla.\nLa radio se reiniciará.\n\n⚠️ Acuérdate de volver a activarla cuando termines."
      : "¿Volver a activar la emisión (TX)?\nLa radio se reiniciará.\n\nAsegúrate de que la antena está bien puesta antes.";
    if (!confirm(msg)) return;
    const nv = clone(Protobuf.Config.Config_LoRaConfigSchema, l);
    nv.txEnabled = !turnOff;
    const d = s.device;
    const res = await Promise.allSettled([d.beginEditSettings(), d.setConfig(create(Protobuf.Config.ConfigSchema, { payloadVariant: { case: "lora", value: nv } })), d.commitEditSettings()]);
    const bad = res.find((r) => r.status === "rejected");
    if (bad) return this.toast("No se pudo cambiar: " + (bad.reason?.message || bad.reason));
    s.lora = nv; if (s.config) s.config.lora = nv;
    this.addLog(turnOff ? "Emisión (TX) APAGADA" : "Emisión (TX) activada");
    this.toast(turnOff ? "📴 Emisión apagada. La radio se reinicia." : "📡 Emisión activada. La radio se reinicia.");
    this.renderAll();
  }

  renderRadio() {
    const s = this.state;
    const me = s.myNum ? s.nodes.get(s.myNum) : null;
    const C = Protobuf.Config, cf = s.config || {}, mc = s.moduleConfig || {};
    const dev = cf.device, pos = cf.position, pw = cf.power, bt = cf.bluetooth, net = cf.network, dsp = cf.display, l = s.lora || cf.lora;
    const m = s.selfMetrics || {}, st = s.localStats || {};
    const yn = (v) => (v ? "Sí" : "No");
    const num = (v) => (v == null ? undefined : Number(v).toLocaleString("es-ES"));
    const pct = (v) => (v == null ? undefined : v.toFixed(1) + " %");
    const every = (v) => (!v ? "intervalo por defecto" : "cada " + secs(v));
    const secs = (v) => (!v ? "por defecto" : v < 120 ? v + " s" : v < 7200 ? Math.round(v / 60) + " min" : (v / 3600).toFixed(1).replace(".0", "") + " h");
    const G = []; // [título, filas]
    const sec = (t, rows) => { rows = rows.filter((r) => r[1] !== undefined && r[1] !== null && r[1] !== ""); if (rows.length) G.push([t, rows]); };
    const hw = me?.hwModel ? HW_MODELS[me.hwModel] || Protobuf.Mesh.HardwareModel[me.hwModel] : undefined;
    const roleName = dev ? C.Config_DeviceConfig_Role[dev.role] || { 12: "CLIENT_BASE" }[dev.role] : undefined;
    sec("📟 Identidad", [
      ["Nombre", me ? `${me.longName || ""} (${me.shortName || ""})` : "—"],
      ["ID", s.myNum ? hexId(s.myNum) + " · nº " + s.myNum : "—"],
      ["Mi clave", s.config?.security?.publicKey?.length ? b64s(s.config.security.publicKey).slice(0, 8) + "…" : undefined],
      ["Modelo", hw ? prettyHw(hw) : undefined],
      ["Firmware", s.firmware],
      ["Rol", roleName ? ROLES[roleName]?.[0] || roleName : undefined, roleName && ROLES[roleName]?.[1]],
      ["Licencia radioaf.", s.myUser?.isLicensed ? "Sí (sin cifrado)" : undefined],
    ]);
    const bat = m.batteryLevel || me?.battery;
    sec("🔋 Estado ahora", [
      ["Batería", bat ? (bat > 100 ? "Enchufada (USB)" : bat + " %") + (m.voltage ? " · " + m.voltage.toFixed(2) + " V" : "") : undefined],
      ["Encendida hace", st.uptimeSeconds || m.uptimeSeconds ? dur(st.uptimeSeconds || m.uptimeSeconds) : undefined],
      ["Uso del canal", pct(st.channelUtilization ?? m.channelUtilization), "Ocupación del aire que oye la radio (por encima de 25 % la malla va saturada)"],
      ["Mi tiempo TX", pct(st.airUtilTx ?? m.airUtilTx), "Tiempo que esta radio pasa transmitiendo (última hora)"],
      ["Nodos", st.numTotalNodes ? `${st.numOnlineNodes} activos de ${st.numTotalNodes}` : s.nodes.size ? s.nodes.size + " en la lista" : undefined],
      ["Paquetes", st.numPacketsTx || st.numPacketsRx ? `enviados ${num(st.numPacketsTx)} · recibidos ${num(st.numPacketsRx)}` : undefined],
      ["Errores / duplic.", st.numPacketsRx ? `${num(st.numPacketsRxBad)} malos · ${num(st.numRxDupe)} duplicados` : undefined],
      ["Repetidos", st.numTxRelay != null && st.numPacketsTx ? `${num(st.numTxRelay)} retransmitidos · ${num(st.numTxRelayCanceled)} cancelados` : undefined],
      ["Memoria libre", st.heapTotalBytes ? `${Math.round(st.heapFreeBytes / 1024)} de ${Math.round(st.heapTotalBytes / 1024)} KB` : undefined],
      ["Hora de la radio", s.badClock ? "⚠️ Estaba mal (ya se le envió la del móvil)" : undefined],
    ]);
    const fq = l ? loraFreq(l, s.channels.get(0)?.name) : null;
    sec("📻 LoRa", [
      ["Región", l ? C.Config_LoRaConfig_RegionCode[l.region] : undefined],
      ["Modo", l ? loraText(l) : undefined],
      ["Frecuencia", fq ? (l.overrideFrequency ? "" : "≈ ") + fq.toFixed(3) + " MHz" + (l.frequencyOffset ? ` (desvío ${l.frequencyOffset} MHz)` : "") : undefined],
      ["Potencia TX", l ? (l.txPower ? l.txPower + " dBm" : "máxima legal (por defecto)") : undefined],
      ["Saltos máx.", l?.hopLimit],
      ["Transmitir", l ? (l.txEnabled ? "Sí" : "⚠️ NO (radio solo escucha)") : undefined],
      ["Amplificador RX", l?.sx126xRxBoostedGain ? "Sí" : undefined],
      ["Desde/hacia MQTT", l ? `ignorar MQTT: ${yn(l.ignoreMqtt)} · permitir subir: ${yn(l.configOkToMqtt)}` : undefined],
    ]);
    sec("📶 Canales", [...s.channels.values()].sort((a, b) => a.index - b.index).map((c) => {
      const raw = s.channelsRaw?.get(c.index)?.settings;
      const k = raw?.psk?.length; const enc = !k ? "🔓 sin cifrar" : k === 1 ? (raw.psk[0] === 0 ? "🔓 sin cifrar" : "🔑 clave por defecto") : "🔒 AES-" + k * 8;
      return [`${c.index}${c.role === 1 ? " · primario" : ""}`, `${c.name} · ${enc}${raw?.uplinkEnabled ? " · ⬆MQTT" : ""}${raw?.downlinkEnabled ? " · ⬇MQTT" : ""}`];
    }));
    const gm = pos ? C.Config_PositionConfig_GpsMode?.[pos.gpsMode] : undefined;
    sec("📍 Posición", [
      ["Coordenadas", me?.lat ? `${me.lat.toFixed(5)}, ${me.lon.toFixed(5)}${me.alt ? " · " + me.alt + " m" : ""}` : "sin posición"],
      ["GPS", gm ? { ENABLED: "Activado", DISABLED: "Desactivado", NOT_PRESENT: "No tiene" }[gm] || gm : undefined],
      ["Posición fija", pos?.fixedPosition ? "Sí" : undefined],
      ["GPS del móvil", this.pgps ? (this.pgps.sent ? `dándolo · último hace ${Math.max(1, Math.round((Date.now() - this.pgps.sent) / 1000))} s (±${Math.round(this.pgps.acc || 0)} m)` : "esperando posición…") : undefined],
      ["Envía posición", pos ? every(pos.positionBroadcastSecs) + (pos.positionBroadcastSmartEnabled ? " (inteligente)" : "") : undefined],
    ]);
    sec("⚙️ Dispositivo", [
      ["Repetición", dev ? { ALL: "Todo", ALL_SKIP_DECODING: "Todo sin descifrar", LOCAL_ONLY: "Solo mis canales", KNOWN_ONLY: "Solo nodos conocidos", NONE: "Nada", CORE_PORTNUMS_ONLY: "Solo básicos" }[C.Config_DeviceConfig_RebroadcastMode[dev.rebroadcastMode]] : undefined],
      ["Anuncia su nombre", dev ? every(dev.nodeInfoBroadcastSecs) : undefined],
      ["Zona horaria", dev?.tzdef],
      ["Sonido", dev?.buzzerMode != null ? ["Todo", "Silenciado", "Solo avisos", "Solo sistema"][dev.buzzerMode] : undefined],
      ["Ahorro energía", pw ? yn(pw.isPowerSaving) : undefined],
      ["Apagar sin USB", pw?.onBatteryShutdownAfterSecs ? "tras " + secs(pw.onBatteryShutdownAfterSecs) : undefined],
      ["Pantalla", dsp ? (dsp.screenOnSecs ? "se apaga a los " + secs(dsp.screenOnSecs) : "se apaga por defecto") : undefined],
      ["Bluetooth", bt ? (bt.enabled ? "Activo" : "Apagado") + (bt.mode === 1 ? " · PIN fijo" : bt.mode === 2 ? " · sin PIN" : " · PIN aleatorio") : undefined],
      ["WiFi", net ? (net.wifiEnabled ? "Activo · " + (net.wifiSsid || "?") : "Apagado") : undefined],
    ]);
    const MODS = { mqtt: "MQTT", serial: "Serie", externalNotification: "Avisos externos", storeForward: "Guardar y reenviar", rangeTest: "Test de alcance", cannedMessage: "Mensajes rápidos", neighborInfo: "Vecinos", detectionSensor: "Sensor detección", paxcounter: "Contador personas", audio: "Audio", remoteHardware: "GPIO remoto", ambientLighting: "Luz ambiente" };
    const on = Object.entries(MODS).filter(([k]) => mc[k]?.enabled || (k === "cannedMessage" && mc[k]?.enabled)).map(([, v]) => v);
    const tel = mc.telemetry;
    sec("🧩 Módulos", [
      ["Activos", Object.keys(mc).length ? on.join(", ") || "ninguno" : undefined],
      ["Telemetría", tel ? "dispositivo " + every(tel.deviceUpdateInterval) + (tel.environmentMeasurementEnabled ? " · ambiente " + every(tel.environmentUpdateInterval) : "") : undefined],
    ]);
    const pg = this.q(".btnPhoneGps");
    if (pg) { pg.hidden = !s.device || !navigator.geolocation; pg.textContent = this.pgps ? "📱 Dejar de dar mi GPS" : "📱 Dar mi GPS a la radio"; pg.classList.toggle("primary", !!this.pgps); }
    const txb = this.q(".btnTx");
    if (txb) { const off = l?.txEnabled === false; txb.textContent = off ? "📡 Activar emisión (TX)" : "📴 Apagar emisión (TX)"; txb.className = "btnTx small " + (off ? "primary" : "danger"); txb.hidden = !s.device; }
    // Resumen de un vistazo (lo que más se mira) y, debajo, una tarjeta por tema. En Básico, solo lo esencial.
    const cu = st.channelUtilization ?? m.channelUtilization, tx = st.airUtilTx ?? m.airUtilTx;
    const tiles = [
      [bat ? (bat > 100 ? "🔌 USB" : "🔋 " + bat + " %") : null, "Batería", bat && bat <= 20 ? "bad" : bat && bat <= 40 ? "warn" : ""],
      [cu != null ? "📡 " + cu.toFixed(0) + " %" : null, "Uso del canal", cu > 40 ? "bad" : cu > 25 ? "warn" : ""],
      [tx != null ? "⬆️ " + tx.toFixed(1) + " %" : null, "Mi tiempo TX", tx > 8 ? "warn" : ""],
      [st.numTotalNodes ? `👥 ${st.numOnlineNodes}/${st.numTotalNodes}` : null, "Nodos activos"],
      [fq ? "📻 " + fq.toFixed(3) : null, l ? loraText(l) : "MHz"],
      [l && l.txEnabled === false ? "⚠️ NO emite" : null, "Transmisión", "bad"],
      [st.uptimeSeconds || m.uptimeSeconds ? "⏱ " + dur(st.uptimeSeconds || m.uptimeSeconds) : null, "Encendida"],
    ].filter((t) => t[0]);
    this.q(".radioSum").innerHTML = tiles.map(([v, k, c]) => `<div class="rtile ${c || ""}"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("");
    const EASY = new Set(["📟 Identidad", "📶 Canales", "📍 Posición"]);
    const netCard = s.device ? `<div class="rcard"><h4>📈 Red en las últimas 24 h</h4>${this.netChart()}</div>` : "";
    this.q(".radioInfo").innerHTML = (s.device ? "" : `<p class="mut">Conecta una radio para ver su estado.</p>`) + netCard + G.filter(([t]) => app.mode === "advanced" || EASY.has(t)).map(([t, rows]) => `<div class="rcard"><h4>${t}</h4><dl>` + rows.map(([k, v, tip]) => `<dt${tip ? ` title="${esc(tip)}"` : ""}>${k}</dt><dd${tip ? ` title="${esc(tip)}"` : ""}>${esc(String(v ?? "—"))}</dd>`).join("") + `</dl></div>`).join("");
    this.q(".log").textContent = s.log.slice(-200).join("\n");
  }

  // Ping, traceroute y petición de posición. No se fía de la promesa de la librería (que solo acaba con un
  // ACK de ruta y da "tiempo agotado" cuando el destino contesta con datos): se escucha todo lo que llega.
  // Ping = mi ficha de usuario (NODEINFO) pidiendo la suya: puerto básico que reenvían todos los repetidores,
  // sin cifrado PKI y que no aparece como mensaje.
  probe(n, kind, opts = {}) {
    const s = this.state, P = Protobuf;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    const field = { ping: "ping", trace: "trace", pos: "posq", bat: "batq" }[kind];
    if (n[field]?.pending) return;
    let bytes, port;
    // Ping normal = petición de traceroute: todo nodo la contesta siempre (la ficha NODEINFO solo se contesta
    // una vez cada pocos minutos y las bases lejanas parecían «no responder»). Con opts.info se manda la ficha
    // (intercambio de claves, lo usa Renovar clave).
    if (kind === "ping" && !opts.info) [bytes, port] = [toBinary(P.Mesh.RouteDiscoverySchema, create(P.Mesh.RouteDiscoverySchema, { route: [] })), P.Portnums.PortNum.TRACEROUTE_APP];
    else if (kind === "ping") {
      [bytes, port] = [toBinary(P.Mesh.UserSchema, this.myUserPb()), P.Portnums.PortNum.NODEINFO_APP];
    } else if (kind === "trace") [bytes, port] = [toBinary(P.Mesh.RouteDiscoverySchema, create(P.Mesh.RouteDiscoverySchema, { route: [] })), P.Portnums.PortNum.TRACEROUTE_APP];
    else if (kind === "bat") [bytes, port] = [toBinary(P.Telemetry.TelemetrySchema, create(P.Telemetry.TelemetrySchema, { variant: { case: "deviceMetrics", value: {} } })), P.Portnums.PortNum.TELEMETRY_APP];
    else [bytes, port] = [new Uint8Array(), P.Portnums.PortNum.POSITION_APP];
    const d = s.device, id = d.generateRandId();
    const pkt = create(P.Mesh.MeshPacketSchema, { payloadVariant: { case: "decoded", value: { payload: bytes, portnum: port, wantResponse: true } }, from: s.myNum, to: n.num, id, wantAck: true, channel: 0 });
    const pr = { id, kind, field, to: n.num, n, t0: performance.now(), cov: !!opts.cov };
    s.probes.set(id, pr);
    n[field] = { pending: true };
    this.renderSoon();
    pr.timer = setTimeout(() => this.probeDone(pr, { ok: false, why: pr.relay ? "salió por un repetidor, el destino no contestó" : "tiempo agotado" }), kind === "trace" ? 120e3 : 75e3);
    d.sendRaw(toBinary(P.Mesh.ToRadioSchema, create(P.Mesh.ToRadioSchema, { payloadVariant: { case: "packet", value: pkt } })), id).catch(() => {});
    this.addLog(`${{ ping: "Ping", trace: "Traceroute", pos: "Petición de posición", bat: "Petición de batería" }[kind]} a ${this.nodeName(n.num)} enviado`);
    if (kind === "trace" && !document.querySelector(".routepop")) this.traceSplash(n);
  }

  // Dibuja en el mapa la ruta del último traceroute (ida y vuelta) de un nodo.
  routeOnMap(n) {
    const tr = n.trace;
    if (!tr?.ok || !tr.goN) return this.toast("No hay ruta de traceroute para dibujar");
    this.mapRoute = { to: n.num, go: tr.goN, back: tr.backN || null, snrTo: tr.snrTo, snrBack: tr.snrBack };
    this.map && (this.map._fitted = false);
    this.openMap();
  }

  // Abre el mapa desde otra pantalla (ficha, traceroute, punto…) recordando de dónde vienes para «✕ Cerrar».
  openMap() {
    const from = this.state.tab, ov = document.querySelector(".trSplash, .nodeSheet");
    ov?.remove?.();
    this.mapBack = from !== "map" ? from : this.mapBack;
    this._openingMap = true; this.setTab("map"); this._openingMap = false;
  }
  // Filtro del mapa (LS mesh.mapFilter): todos, solo favoritos o solo al alcance. Mi radio y el nodo enfocado salen siempre.
  mapKeep(n) {
    const f = localStorage.getItem("mesh.mapFilter") || "all";
    if (f === "all" || n.num === this.state.myNum || n.num === this.mapFocus) return true;
    const R = this.mapRoute;
    if (R && (R.to === n.num || R.go?.includes(n.num) || R.back?.includes(n.num))) return true;
    return !!NODE_CHIPS[f]?.f(n, this);
  }
  cycleMapFilter() {
    const order = ["all", "fav", "ok"], cur = localStorage.getItem("mesh.mapFilter") || "all";
    const next = order[(order.indexOf(cur) + 1) % order.length];
    localStorage.setItem("mesh.mapFilter", next);
    this.toast({ all: "🗺️ Mapa: todos los nodos", fav: "🗺️ Mapa: solo favoritos", ok: "🗺️ Mapa: solo los que están al alcance" }[next]);
    Adv.renderMap(this);
  }
  closeMap() {
    const back = this.mapBack || "chat";
    this.mapBack = null; this.mapRoute = null; this.mapPoint = null;
    this.setTab(back);
  }

  // Ventana con el resultado del traceroute: se abre al lanzarlo y se rellena al llegar la respuesta.
  traceSplash(n) {
    document.querySelector(".trSplash")?.remove();
    const ov = document.createElement("div");
    ov.className = "bwOverlay trSplash";
    ov.innerHTML = `<div class="bwBox trBox"></div>`;
    document.body.append(ov);
    const box = ov.querySelector(".trBox"), t0 = Date.now();
    const close = () => { ov.remove(); clearInterval(timer); document.removeEventListener("keydown", onKey); };
    const onKey = (e) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    ov.addEventListener("click", (e) => { if (e.target === ov) close(); });
    const nm = (x) => x === BROADCAST ? `<i class="mut">${UNK_HOP}</i>` : `<span class="nlink" data-num="${x}">${esc(this.nodeName(x))}</span>`;
    const chain = (nums, snrs) => `<ol class="trChain">${nums.map((x, i) => `<li>${i ? `<span class="trSnr">${snrs?.[i - 1] != null ? snrHtml(snrs[i - 1], "SNR") : '<span class="mut">SNR ?</span>'}</span> ` : ""}${nm(x)}${x === this.state.myNum ? ' <small class="mut">(tú)</small>' : ""}</li>`).join("")}</ol>`;
    let lastKey = "";
    const draw = () => {
      if (!ov.isConnected) return clearInterval(timer);
      const tr = n.trace;
      const key = JSON.stringify(tr) + (tr?.pending ? Math.floor((Date.now() - t0) / 1000) : "");
      if (key === lastKey) return;
      lastKey = key;
      let body;
      if (!tr || tr.pending) body = `<p class="trSt">⏳ Buscando la ruta… ${Math.floor((Date.now() - t0) / 1000)} s <small class="mut">(puede tardar hasta 2 minutos)</small></p>`;
      else if (tr.ok) body = `<p class="trSt okbox">✅ Ruta encontrada en ${fmtMs(tr.ms)} · ${tr.backN && tr.backN.length - 2 !== tr.hops ? `ida ${hopsTxt(tr.hops)}, vuelta ${hopsTxt(tr.backN.length - 2)}` : hopsTxt(tr.hops)}</p>
        <div class="trCols"><div><h4>➡️ Ida</h4>${tr.goN ? chain(tr.goN, tr.snrTo) : `<p>${esc(tr.route)}</p>`}</div>
        <div><h4>⬅️ Vuelta</h4>${tr.backN ? chain(tr.backN, tr.snrBack) : tr.back ? `<p>${esc(tr.back)}</p>` : '<p class="mut">La radio de destino no informó de la vuelta (firmware antiguo).</p>'}</div></div>
        <p class="mut trNote">El SNR de cada paso es cómo oyó ese nodo al anterior (más alto = mejor).${[...(tr.goN || []), ...(tr.backN || [])].includes(BROADCAST) ? " «Repetidor desconocido»: pasó el mensaje sin apuntar su nombre, normalmente porque no tiene la clave de ese canal o lleva un firmware antiguo." : ""}</p>`;
      else body = `<p class="trSt whyhelp">❌ Sin respuesta: ${esc(tr.why || "")}${tr.ms ? ` (${fmtMs(tr.ms)})` : ""}</p>`;
      box.innerHTML = `<button class="small bwClose" style="float:right" title="Cerrar">✕</button>
        <h3>🧭 Traceroute a ${esc(this.nodeName(n.num))}</h3>${body}
        <p class="btns"><button class="small primary trAgain" ${tr?.pending ? "disabled" : ""}>🔁 Repetir</button> ${tr?.ok && tr.goN ? `<button class="small trMap">🗺️ Ver en el mapa</button> ` : ""}<button class="small trNode">Ficha de ${esc(this.nodeName(n.num))}</button> <button class="small trClose">Cerrar</button></p>`;
      box.querySelector(".bwClose").onclick = close;
      box.querySelector(".trClose").onclick = close;
      box.querySelector(".trNode").onclick = () => { close(); this.showNode(n.num); };
      const tm = box.querySelector(".trMap");
      if (tm) tm.onclick = () => { close(); this.routeOnMap(n); };
      box.querySelector(".trAgain").onclick = () => { close(); this.probe(n, "trace"); };
      box.querySelectorAll(".nlink").forEach((a) => (a.onclick = () => { close(); this.showNode(Number(a.dataset.num)); }));
    };
    const timer = setInterval(draw, 500);
    draw();
  }

  probeAnswer(pr, p, dec, heardOnly) {
    const s = this.state, P = Protobuf;
    if (dec?.portnum === 5) {
      const r = fromBinary(P.Mesh.RoutingSchema, dec.payload);
      const err = r.variant?.case === "errorReason" ? r.variant.value : 0;
      if (err) {
        const why = { MAX_RETRANSMIT: "no confirmó tras varios intentos", NO_ROUTE: "sin ruta", TIMEOUT: "tiempo agotado", NO_CHANNEL: "canal no compartido", PKI_FAILED: "fallo de cifrado", PKI_UNKNOWN_PUBKEY: "no tiene mi clave", NO_RESPONSE: "no quiso contestar", NO_INTERFACE: "sin interfaz", DUTY_CYCLE_LIMIT: "límite de emisión", RATE_LIMIT_EXCEEDED: "demasiadas peticiones, espera" }[P.Mesh.Routing_Error[err]] || P.Mesh.Routing_Error[err] || "error " + err;
        // NO_RESPONSE del propio destino = llegó pero no manda datos (p. ej. no comparte posición).
        if (p.from === pr.to && P.Mesh.Routing_Error[err] === "NO_RESPONSE") return this.probeDone(pr, { ok: pr.kind === "ping", why: pr.kind === "pos" ? "llegó, pero no comparte su posición" : pr.kind === "bat" ? "llegó, pero no manda telemetría" : "llegó, pero no contesta" });
        return this.probeDone(pr, { ok: false, why });
      }
      if (p.from !== pr.to) { pr.relay = true; return; } // solo lo confirmó mi radio/un repetidor: seguir esperando la respuesta
      if (pr.kind === "ping") return this.probeDone(pr, { ok: true });
      pr.acked = true; return; // traceroute/posición: el destino lo recibió; se espera la respuesta con datos
    }
    if (pr.kind === "trace" && dec?.portnum === P.Portnums.PortNum.TRACEROUTE_APP) {
      const rd = fromBinary(P.Mesh.RouteDiscoverySchema, dec.payload);
      const goN = [s.myNum, ...rd.route, pr.to], backN = rd.routeBack?.length || rd.snrBack?.length ? [pr.to, ...(rd.routeBack || []), s.myNum] : null;
      const hn = (x) => (x === BROADCAST ? UNK_HOP : this.nodeName(x));
      const go = goN.map(hn), back = backN?.map(hn);
      const snr = (a) => [...(a || [])].map((v) => (v === -128 ? null : v / 4));
      return this.probeDone(pr, { ok: true, route: go.join(" → "), back: back?.join(" → "), hops: rd.route.length, goN, backN, snrTo: snr(rd.snrTowards), snrBack: snr(rd.snrBack) });
    }
    if (pr.kind === "pos" && dec?.portnum === P.Portnums.PortNum.POSITION_APP) {
      const pos = posFields(fromBinary(P.Mesh.PositionSchema, dec.payload));
      return this.probeDone(pr, pos.lat ? { ok: true } : { ok: false, why: "no comparte su posición" });
    }
    if (pr.kind === "bat" && dec?.portnum === P.Portnums.PortNum.TELEMETRY_APP) {
      const t = fromBinary(P.Telemetry.TelemetrySchema, dec.payload);
      if (t.variant?.case !== "deviceMetrics") return; // otra telemetría (ambiente…): seguir esperando
      const dm = t.variant.value, n = this.getNode(pr.to);
      if (dm.batteryLevel) n.battery = dm.batteryLevel;
      if (dm.voltage) n.voltage = dm.voltage;
      this.checkBattery(pr.to);
      return this.probeDone(pr, dm.batteryLevel ? { ok: true, level: dm.batteryLevel, volt: dm.voltage } : { ok: false, why: "no tiene medidor de batería" });
    }
    if (pr.kind === "ping" && (heardOnly || dec)) return this.probeDone(pr, { ok: true });
  }

  probeDone(pr, r) {
    const s = this.state;
    if (!s.probes?.has(pr.id)) return;
    s.probes.delete(pr.id); clearTimeout(pr.timer);
    const ms = performance.now() - pr.t0;
    pr.n[pr.field] = { ...r, ms, t: Date.now() };
    const name = this.nodeName(pr.to);
    const txt = pr.kind === "ping" ? (r.ok ? `responde en ${fmtMs(ms)}` : `no responde (${r.why})`)
      : pr.kind === "trace" ? (r.ok ? `ruta: ${r.route}` : `traceroute sin respuesta (${r.why})`)
      : pr.kind === "bat" ? (r.ok ? `batería ${r.level > 100 ? "con cable" : r.level + " %"}${r.volt ? " · " + r.volt.toFixed(2) + " V" : ""}` : `batería: ${r.why}`)
      : r.ok ? "posición recibida" : `posición: ${r.why}`;
    if (pr.cov) Cov.covResult(this, pr, r, ms);
    else if (!(pr.kind === "trace" && document.querySelector(".trSplash"))) this.toast(`${name}: ${txt}`);
    this.addLog(`${{ ping: "Ping", trace: "Traceroute", pos: "Posición", bat: "Batería" }[pr.kind]} ${name}: ${txt}${r.back ? " · vuelta: " + r.back : ""} (${fmtMs(ms)})`);
    this.savePings();
    this.renderSoon();
  }

  savePings() {
    const s = this.state;
    if (!s.myNum) return;
    const out = {}, keep = (x) => (x && !x.pending ? x : undefined);
    for (const n of s.nodes.values()) { const r = { ping: keep(n.ping), trace: keep(n.trace), pos: keep(n.posq), bat: keep(n.batq) }; if (r.ping || r.trace || r.pos || r.bat) out[n.num] = r; }
    try { localStorage.setItem("mesh.pings." + s.myNum, JSON.stringify(out)); } catch {}
  }


  // Mi ficha de usuario CON mi clave pública: sin la clave, el otro nodo no puede cifrarme privados
  // (y las bases MeshTerminal no contestan a quien no tiene clave).
  // 🏠 Filtro de casa: lista de nodos para elegir el de casa (favoritos primero).
  // 🌐 Internet por el móvil (MQTT client proxy): la radio llega al servidor MQTT a través de la app.
  netChans() { return [...(this.state.channelsRaw?.values?.() || [])].filter((c) => c.role && c.settings); }
  netChName(c) { return c.settings.name || (c.index === 0 ? "principal" : "canal " + c.index); }
  netMissing() { return this.netChans().filter((c) => !c.settings.uplinkEnabled || !c.settings.downlinkEnabled); }
  // Una base (WiFi o cable propios) hace el MQTT ella sola: sus canales no se tocan.
  netOwn() { const n = this.state.config?.network; return !!(n?.wifiEnabled || n?.ethEnabled); }
  netMarked() { return this.netChans().filter((c) => c.settings.uplinkEnabled || c.settings.downlinkEnabled); }
  // Escrituras que quitan la subida y bajada de esos canales, y la misma quita en lo que ya tiene leído la app.
  netOffWrites(chs) {
    const s = this.state, P = Protobuf;
    return chs.map((ch) => { const nc = clone(P.Channel.ChannelSchema, ch); nc.settings.uplinkEnabled = false; nc.settings.downlinkEnabled = false; return () => s.device.setChannel(nc); });
  }
  netOffDone(chs) {
    if (!chs.length) return;
    for (const ch of chs) { ch.settings.uplinkEnabled = false; ch.settings.downlinkEnabled = false; }
    this.addLog("🌐 Quitada la subida y bajada a internet en: " + chs.map((c) => this.netChName(c)).join(", "));
    if (this.cfgSection === "channels") Adv.renderConfig(this);
  }
  // Restos de MQTT en una radio que no es base y no usa el puente: canales con subida/bajada o módulo MQTT activado.
  netLeft() {
    const s = this.state;
    if (s.status !== 7 || this.netProxyOn() || this.netOwn()) return null;
    const chs = this.netMarked(), mod = !!s.moduleConfig?.mqtt?.enabled;
    return chs.length || mod ? { chs, mod, txt: [mod && "módulo MQTT", chs.length && "subida y bajada de " + chs.map((c) => this.netChName(c)).join(", ")].filter(Boolean).join(" y ") } : null;
  }
  async netClear() {
    const s = this.state, P = Protobuf, l = this.netLeft();
    if (!l) return this.renderNetProxy();
    if (!confirm("Se apaga en la radio: " + l.txt + ". La radio puede reiniciarse. ¿Seguir?")) return;
    const writes = this.netOffWrites(l.chs);
    let m = null;
    if (l.mod) {
      m = clone(P.ModuleConfig.ModuleConfig_MQTTConfigSchema, s.moduleConfig.mqtt); m.enabled = false; m.proxyToClientEnabled = false;
      writes.push(() => s.device.setModuleConfig(create(P.ModuleConfig.ModuleConfigSchema, { payloadVariant: { case: "mqtt", value: m } })));
    }
    try { await Adv.adminBatch(this, writes, true); } catch (e) { return this.toast("La radio no confirmó: " + (e?.message || e)); }
    if (m) s.moduleConfig.mqtt = m;
    this.netOffDone(l.chs);
    this.toast("🌐 MQTT apagado del todo en esta radio.");
    this.addLog("🌐 MQTT apagado en la radio: " + l.txt);
    this.renderNetProxy(); this.syncNetProxy();
  }
  async netFixChans() {
    const s = this.state, P = Protobuf, miss = this.netMissing();
    if (!miss.length) return this.renderNetProxy();
    if (!confirm("Se activa la subida y bajada a internet en: " + miss.map((c) => this.netChName(c)).join(", ") + ". La radio se reiniciará. ¿Seguir?")) return;
    const writes = miss.map((ch) => { const nc = clone(P.Channel.ChannelSchema, ch); nc.settings.uplinkEnabled = true; nc.settings.downlinkEnabled = true; return () => s.device.setChannel(nc); });
    try { await Adv.adminBatch(this, writes, true); } catch (e) { return this.toast("La radio no confirmó: " + (e?.message || e)); }
    for (const ch of miss) { ch.settings.uplinkEnabled = true; ch.settings.downlinkEnabled = true; }
    this.toast("🌐 Subida activada en todos los canales. La radio se reinicia.");
    this.addLog("🌐 Subida y bajada a internet en: " + miss.map((c) => this.netChName(c)).join(", "));
    this.renderNetProxy(); this.syncNetProxy();
  }
  netUplinkList() { return [...(this.state.channelsRaw?.values?.() || [])].filter((c) => c.role && c.settings?.uplinkEnabled).map((c) => c.settings.name || (c.index === 0 ? "principal" : "canal " + c.index)).join(", "); }
  netUplinkOk() { for (const c of this.state.channelsRaw?.values?.() || []) if (c.role && c.settings?.uplinkEnabled) return true; return false; }
  netProxyOn() { const m = this.state.moduleConfig?.mqtt; return !!(m?.enabled && m?.proxyToClientEnabled); }
  syncNetProxy() {
    const s = this.state, want = proxyAvailable && s.device && s.status === 7 && this.netProxyOn();
    if (want) { if (!s.mqttBridge) { s.mqttBridge = new MqttBridge(this); s.mqttBridge.start(); } }
    else if (s.mqttBridge) { s.mqttBridge.stop(); s.mqttBridge = null; }
    this.renderAll();
  }
  renderNetProxy() {
    const s = this.state, b = s.mqttBridge, cb = this.q(".mpOn"), st = this.q(".mpSt");
    if (!cb) return;
    cb.checked = this.netProxyOn(); cb.disabled = !proxyAvailable || s.status !== 7;
    const miss = proxyAvailable && s.status === 7 && this.netProxyOn() ? this.netMissing() : [], ab = this.q(".mpAll");
    const sv = this.q(".mpSaveRow"); if (sv) sv.hidden = !(proxyAvailable && s.status === 7 && this.netProxyOn());
    if (ab) { ab.parentElement.hidden = !miss.length; this.q(".mpMiss").textContent = miss.map((c) => this.netChName(c)).join(", "); }
    const left = this.netLeft(), cl = this.q(".mpClr");
    if (cl) { cl.parentElement.hidden = !left; this.q(".mpLeft").textContent = left?.txt || ""; }
    st.textContent = !proxyAvailable ? "Solo en la app Android (APK): el navegador no puede abrir esa conexión."
      : s.status !== 7 ? "Conecta la radio."
      : !b ? (this.netProxyOn() ? "Activado en la radio." : "Apagado.")
      : !this.netUplinkOk() ? "⚠️ La radio no tiene la subida activada en ningún canal, así que no manda nada a internet. Pulsa «Activado» otra vez (apágalo y enciéndelo) para corregirlo."
      : ({ on: `✅ Funcionando · ${b.sent} enviados a internet, ${b.recv} recibidos · la radio ha pasado ${b.fromRadioN || 0} para subir${b.lost ? ` (${b.lost} sin poder subir)` : ""} · subida en: ${this.netUplinkList() || "ningún canal"}`, connecting: "⏳ Conectando con el servidor…", retry: "⚠️ Sin internet, reintentando… " + (b.why || ""), error: "❌ " + b.why }[b.state] || "");
  }
  async setNetProxy(on) {
    const s = this.state, P = Protobuf;
    if (!proxyAvailable) return this.toast("Solo en la app Android (APK)");
    if (s.status !== 7) return this.toast("Conecta la radio primero");
    const cur = s.moduleConfig?.mqtt;
    const m = cur ? clone(P.ModuleConfig.ModuleConfig_MQTTConfigSchema, cur) : create(P.ModuleConfig.ModuleConfig_MQTTConfigSchema);
    const writes = [], off = on || this.netOwn() ? [] : this.netMarked();
    if (on) {
      Object.assign(m, { enabled: true, proxyToClientEnabled: true, tlsEnabled: false, encryptionEnabled: true });
      if (!m.address) m.address = "mqtt.meshtastic.org";
      if (m.address === "mqtt.meshtastic.org") { if (!m.username) m.username = "meshdev"; if (!m.password) m.password = "large4cats"; }
      if (!m.root) m.root = "msh/EU_868";
      // El canal principal (Clan G) con subida y bajada: es el que comparte con las bases (TERR).
      // Subida y bajada en TODOS los canales activos: un privado va por el canal que comparte con el destino
      // (p. ej. Clan G) y, sin subida en ese canal, la radio no lo pasa a internet.
      for (const ch of this.netChans()) if (!(ch.settings.uplinkEnabled && ch.settings.downlinkEnabled)) {
        const nc = clone(P.Channel.ChannelSchema, ch); nc.settings.uplinkEnabled = true; nc.settings.downlinkEnabled = true;
        writes.push(() => s.device.setChannel(nc));
      }
    } else {
      m.proxyToClientEnabled = false;
      if (!this.netOwn()) m.enabled = false; // con WiFi propia la radio sigue con su MQTT
      writes.push(...this.netOffWrites(off));
    }
    writes.unshift(() => s.device.setModuleConfig(create(P.ModuleConfig.ModuleConfigSchema, { payloadVariant: { case: "mqtt", value: m } })));
    if (!confirm(on ? "Se activa el MQTT de la radio a través de este móvil (servidor " + m.address + ") y la subida/bajada de todos los canales. La radio se reiniciará. ¿Seguir?" : "Se apaga Internet por el móvil" + (this.netOwn() ? "" : " y el MQTT de la radio") + (off.length ? ", y se quita la subida y bajada de los canales: " + off.map((c) => this.netChName(c)).join(", ") : "") + ". La radio se reiniciará. ¿Seguir?")) { this.renderNetProxy(); return; }
    try { await Adv.adminBatch(this, writes, true); } catch (e) { this.toast("La radio no confirmó: " + (e?.message || e)); this.renderNetProxy(); return; }
    s.moduleConfig.mqtt = m;
    this.netOffDone(off);
    this.toast(on ? "🌐 Activado. La radio se reinicia; al reconectar, la app hace de puente." : off.length ? "🌐 Apagado, también en los canales." : "🌐 Apagado.");
    this.addLog(on ? "🌐 Internet por el móvil activado en la radio" : "🌐 Internet por el móvil apagado");
    this.syncNetProxy();
  }
  fillHomeSel() {
    const s = this.state, sel = this.q(".hfHome"); if (!sel) return;
    const keep = sel.value || (s.homeF?.home || "");
    const ns = [...s.nodes.values()].filter((n) => n.num && n.num !== s.myNum)
      .sort((a, b) => (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || this.nodeName(a.num).localeCompare(this.nodeName(b.num)));
    sel.innerHTML = "";
    sel.add(new Option("— elige —", ""));
    for (const n of ns) sel.add(new Option((n.fav ? "⭐ " : "") + this.nodeName(n.num) + (n.longName ? " · " + n.longName : ""), n.num.toString(16).padStart(8, "0")));
    if (keep && ![...sel.options].some((o) => o.value === keep)) sel.add(new Option(keep, keep));
    sel.value = keep;
  }
  homeAsk(text) {
    const s = this.state, st = this.q(".hfSt");
    if (s.status !== 7 || !s.myNum) { st.textContent = "Conecta la radio primero."; return; }
    st.textContent = "Preguntando a la radio…";
    s.homeAskT = Date.now();
    const P = Protobuf, id = s.device.generateRandId();
    const pkt = create(P.Mesh.MeshPacketSchema, { payloadVariant: { case: "decoded", value: { payload: new TextEncoder().encode(text), portnum: P.Portnums.PortNum.PRIVATE_APP } }, from: s.myNum, to: s.myNum, id, channel: 0 });
    s.device.sendRaw(toBinary(P.Mesh.ToRadioSchema, create(P.Mesh.ToRadioSchema, { payloadVariant: { case: "packet", value: pkt } })), id).catch(() => {});
    const t0 = s.homeAskT;
    setTimeout(() => { if (s.homeAskT === t0) { s.homeAskT = 0; st.textContent = "La radio no contesta: su firmware no tiene el filtro de casa (hace falta MeshOS 0.1.20, Wio RC5.17, M1 3.52 o Cardputer 1.2)."; } }, 8000);
  }
  onHomeReply(txt) {
    const s = this.state, m = /^HOMEF:(\d),([0-9a-f]+),(-?\d+),(\d),(\d+),(-?\d+)/i.exec(txt); if (!m) return;
    const was = s.homeAskT; s.homeAskT = 0;
    const home = parseInt(m[2], 16) ? m[2].toLowerCase().padStart(8, "0") : "";
    s.homeF = { on: m[1] === "1", home, cut: +m[3], active: m[4] === "1", dropped: +m[5], ago: +m[6] };
    if (!this.q(".hfOn")) return;
    this.q(".hfOn").checked = s.homeF.on; this.q(".hfCut").value = String(s.homeF.cut);
    this.fillHomeSel(); this.q(".hfHome").value = home;
    const hn = home ? this.nodeName(parseInt(home, 16)) : "—";
    this.q(".hfSt").textContent = !s.homeF.on ? "Apagado: la radio no descarta nada."
      : (s.homeF.active ? `🟢 En casa: oye bien a ${hn} (hace ${Math.max(0, s.homeF.ago)} s). Descarta lo débil que no pase por ${hn}.`
        : `⚪ Fuera de casa: ${s.homeF.ago < 0 ? "aún no ha oído bien a " + hn : "no oye bien a " + hn + " desde hace " + Math.round(s.homeF.ago / 60) + " min"}, así que no descarta nada.`)
        + ` Descartados desde que se encendió: ${s.homeF.dropped}.`;
    if (was) this.addLog(`Filtro de casa: ${s.homeF.on ? "activado, nodo " + hn + ", corte " + s.homeF.cut + " dB" : "apagado"}`);
  }
  myUserPb() {
    const s = this.state, P = Protobuf, me = s.nodes.get(s.myNum) || {};
    const pk = s.config?.security?.publicKey?.length ? s.config.security.publicKey : me.pk?.length ? me.pk : new Uint8Array();
    return create(P.Mesh.UserSchema, { id: me.userId || hexId(s.myNum), longName: me.longName || "", shortName: me.shortName || "", hwModel: me.hwModel || 0, role: me.role || 0, publicKey: pk });
  }

  // ¿Tiene ese nodo nuestra ficha? Sí, si la confirmó o nos escribió en las últimas 24 h y después no ha fallado una orden.
  cardMark(num, v) {
    let all = {};
    try { all = JSON.parse(localStorage.getItem("mesh.cardOk") || "{}") || {}; } catch {}
    const k = `${this.state.myNum}>${num}`;
    if (v) { all[k] = { ...all[k], ...v }; try { localStorage.setItem("mesh.cardOk", JSON.stringify(all)); } catch {} }
    return all[k] || {};
  }
  lastFrom(num) {
    return (this.state.convs["dm:" + num] || []).reduce((t, m) => (!m.mine && m.time > t ? m.time : t), 0);
  }
  knowsMe(num) {
    const { ok = 0, bad = 0 } = this.cardMark(num), t = ok || this.lastFrom(num);
    return t > bad && Date.now() - t < 24 * 3600e3;
  }
  // Orden sin respuesta en 90 s: quizá la base nos olvidó; la próxima irá con la ficha delante.
  watchOrder(num) {
    const t0 = Date.now(), my = this.state.myNum;
    setTimeout(() => { if (this.state.myNum === my && (this.cardMark(num).ok || 0) < t0) this.cardMark(num, { bad: Date.now() }); }, 90e3);
  }

  // Se manda CON confirmación (wantAck) y se espera a que el nodo la confirme (máx. 25 s) antes de la orden:
  // sin confirmación se perdía por el camino y la base, sin nuestra clave, no contestaba.
  async sendMyInfo(to) {
    const s = this.state, P = Protobuf;
    const id = s.device.generateRandId();
    const pkt = create(P.Mesh.MeshPacketSchema, { payloadVariant: { case: "decoded", value: { payload: toBinary(P.Mesh.UserSchema, this.myUserPb()), portnum: P.Portnums.PortNum.NODEINFO_APP } }, from: s.myNum, to, id, wantAck: true, channel: 0 });
    this.toast(`Mandando mi ficha a ${this.nodeName(to)} antes de la orden…`);
    this.addLog(`Mi ficha (con mi clave) enviada a ${this.nodeName(to)}`);
    const ok = await Promise.race([
      s.device.sendRaw(toBinary(P.Mesh.ToRadioSchema, create(P.Mesh.ToRadioSchema, { payloadVariant: { case: "packet", value: pkt } })), id).then(() => true, () => false),
      new Promise((r) => setTimeout(() => r(false), 25e3)),
    ]);
    if (ok) this.cardMark(to, { ok: Date.now() });
    this.addLog(ok ? `${this.nodeName(to)} confirmó mi ficha` : `${this.nodeName(to)} no confirmó mi ficha (mando la orden igualmente)`);
  }

  // Clave vieja: la radio no sustituye la clave pública guardada de un nodo, así que los privados
  // no se pueden descifrar (el ping sí va, sin cifrar). Olvidarlo y pedir su ficha de nuevo; si era favorito, se repone.
  async renewKey(n) {
    const s = this.state;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    if (!confirm(`¿Renovar la clave de ${this.nodeName(n.num)}?\n\nTu radio lo olvida un momento y le pide su ficha otra vez. Si era favorito, vuelve a serlo.`)) return;
    const wasFav = !!n.fav;
    try { await s.device.removeNodeByNum(n.num); } catch { return this.toast("La radio no confirmó"); }
    this.toast("Clave olvidada: le pido la nueva…");
    await new Promise((r) => setTimeout(r, 1500));
    n.ping = null; this.probe(n, "ping", { info: true });
    const t0 = Date.now();
    while (n.ping?.pending && Date.now() - t0 < 80e3) await new Promise((r) => setTimeout(r, 1000));
    const nn = s.nodes.get(n.num) || n;
    if (wasFav) { nn.fav = false; await this.toggleFav(nn); }
    this.toast(n.ping?.ok ? `🔑 Clave de ${this.nodeName(n.num)} renovada. Prueba ahora el privado.` : `${this.nodeName(n.num)} no contestó; la clave se renovará cuando se vuelva a oír.`);
  }

  // Favoritos: se guardan en la propia radio (igual que en la app oficial).
  async toggleFav(n) {
    const s = this.state;
    if (!this.ready()) return this.toast("Conecta una radio primero");
    const fav = !n.fav;
    const admin = create(Protobuf.Admin.AdminMessageSchema, { payloadVariant: { case: fav ? "setFavoriteNode" : "removeFavoriteNode", value: n.num } });
    n.fav = fav;
    this.renderSoon();
    try {
      await s.device.sendPacket(toBinary(Protobuf.Admin.AdminMessageSchema, admin), Protobuf.Portnums.PortNum.ADMIN_APP, "self");
      this.toast(fav ? `★ ${this.nodeName(n.num)} añadido a favoritos` : `${this.nodeName(n.num)} quitado de favoritos`);
    } catch (e) {
      n.fav = !fav;
      this.toast("La radio no confirmó el cambio de favorito");
      this.renderSoon();
    }
  }

  async devCall(fn, okMsg) {
    if (!this.ready()) return this.toast("Conecta una radio primero");
    this.toast(okMsg);
    try { await fn(); } catch (e) { this.addLog("Sin respuesta: " + (e?.message || Protobuf.Mesh.Routing_Error[e?.error] || "")); }
  }
  addLog(t) { this.state.log.push(new Date().toLocaleTimeString() + "  " + t); if (this.state.log.length > 500) this.state.log.shift(); this.renderSoon(); }
  toast(t) {
    const el = this.q(".toast");
    el.textContent = t; el.hidden = false;
    clearTimeout(this._toastT);
    this._toastT = setTimeout(() => (el.hidden = true), Math.max(3500, String(t).length * 65)); // los avisos largos, más rato
  }
}

// ---------- Funciones comunes ----------

// Coordenadas dentro de un texto: enlaces de mapas (q=, mlat=/mlon=, @lat,lon) o «lat, lon» con decimales.
function coordsIn(t) {
  if (!t) return null;
  const m = /[?&](?:q|query|ll)=(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/.exec(t) || /mlat=(-?\d{1,2}\.\d+)&mlon=(-?\d{1,3}\.\d+)/.exec(t)
    || /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/.exec(t) || /(?:^|[^\d.])(-?\d{1,2}\.\d{3,}),\s*(-?\d{1,3}\.\d{3,})(?![\d.])/.exec(t);
  if (!m) return null;
  const lat = +m[1], lon = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat || lon) ? { lat, lon } : null;
}
// 📱 Datos de esta app (no de la radio): permisos y claves de Remoto, chats guardados, frases, ajustes…
// Todo lo que guarda en el navegador (localStorage «mesh.*»). Sirve para pasarlo de la web a la APK o a otro móvil.
function exportAppData(ctx) {
  const datos = {};
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith("mesh.")) datos[k] = localStorage.getItem(k); }
  const d = new Date(), date = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const radio = (ctx.state.myNum && ctx.nodeName(ctx.state.myNum).replace(/[^\p{L}\p{N}_-]+/gu, "_")) || "app";
  Adv.download(new Blob([JSON.stringify({ tipo: "meshlora-app", version: 1, exportado: d.toISOString(), datos }, null, 1)], { type: "application/json" }), `MeshLoRa_${radio}_${date}_datos-app.json`);
  ctx.toast(`📱 Datos de la app guardados (${Object.keys(datos).length} apartados)`);
}
function importAppData(ctx, data) {
  const d = data.datos || {}, keys = Object.keys(d).filter((k) => k.startsWith("mesh."));
  if (!keys.length) return ctx.toast("Ese archivo no tiene datos de la app");
  let pairs = 0, radios = 0;
  try { pairs = JSON.parse(d["mesh.pairs"] || "[]").length; radios = Object.keys(JSON.parse(d["mesh.myRadios"] || "{}")).length; } catch {}
  // Ventana propia (no confirm()): en la APK el diálogo nativo puede no salir.
  document.querySelector(".appDataOv")?.remove();
  const ov = document.createElement("div");
  ov.className = "bwOverlay appDataOv";
  ov.innerHTML = `<div class="bwBox"><h3>📱 Cargar datos de la app</h3>
    <p>Copia del <b>${esc(new Date(data.exportado).toLocaleString("es-ES"))}</b>:</p>
    <ul><li><b>${pairs}</b> permisos de Remoto y <b>${radios}</b> radios guardadas</li><li>chats guardados, frases rápidas, ajustes y avisos (${keys.length} apartados)</li></ul>
    <p class="mut">Los permisos y radios se juntan con los que ya haya; lo demás se sustituye. No cambia nada en las radios. La app se recargará.</p>
    <p class="btns"><button class="primary adGo">Cargar</button> <button class="adNo">Cancelar</button></p></div>`;
  document.body.append(ov);
  ov.querySelector(".adNo").onclick = () => ov.remove();
  ov.querySelector(".adGo").onclick = () => { ov.remove(); applyAppData(ctx, d, keys, pairs, radios); };
}
function applyAppData(ctx, d, keys, pairs, radios) {
  // Permisos y radios guardadas se juntan con los que ya hubiera; el resto se sustituye.
  const merge = (k, fn) => { try { const a = JSON.parse(localStorage.getItem(k) || "null"), b = JSON.parse(d[k] || "null"); if (a && b) d[k] = JSON.stringify(fn(a, b)); } catch {} };
  merge("mesh.myRadios", (a, b) => ({ ...a, ...b }));
  merge("mesh.pairs", (a, b) => [...b, ...a.filter((x) => !b.some((y) => y.boss === x.boss && y.target === x.target))]);
  let fail = 0;
  for (const k of keys) try { localStorage.setItem(k, d[k]); } catch { fail++; }
  if (fail) alert(`Aviso: ${fail} de ${keys.length} apartados no cabían en esta app y no se han cargado (normalmente chats muy largos).`);
  try { sessionStorage.setItem("mesh.loadedMsg", `📱 Datos cargados: ${pairs} permisos de Remoto y ${radios} radios guardadas`); } catch {}
  // Hasta recargar, que nada de lo que hay en memoria (chats, nombres…) pise lo recién cargado.
  try { Storage.prototype.setItem = function () {}; } catch {}
  ctx.toast("Datos cargados. Recargando…");
  setTimeout(() => location.reload(), 800);
}
// Distancia del aviso de favorito cerca (km); 0 = no avisar.
function nearKm() { const v = localStorage.getItem("mesh.nearKm"); return v == null ? 1 : +v || 0; }
// Límite práctico de un mensaje de texto Meshtastic (bytes UTF-8).
const MSG_MAX = 200;
// Parte un texto largo en trozos de ≤ MSG_MAX bytes con prefijo «1/3 », cortando por espacios si se puede.
function splitMsg(text) {
  const enc = new TextEncoder(), len = (t) => enc.encode(t).length;
  if (len(text) <= MSG_MAX) return [text];
  for (let total = 2; total <= 20; total++) {
    const out = []; let rest = text;
    while (rest) {
      const pre = `${out.length + 1}/${total} `, room = MSG_MAX - len(pre);
      if (len(rest) <= room) { out.push(pre + rest); rest = ""; break; }
      let cut = 0, chars = [...rest], b = 0;
      for (let j = 0; j < chars.length; j++) { b += len(chars[j]); if (b > room) break; cut = j + 1; }
      const head = chars.slice(0, cut).join(""), sp = head.lastIndexOf(" ");
      const piece = sp > room * 0.5 ? head.slice(0, sp) : head;
      out.push(pre + piece.trimEnd()); rest = rest.slice(piece.length).trimStart();
      if (out.length > total) break;
    }
    if (out.length === total) return out;
  }
  return Array(99);
}

const b64s = (u8) => btoa(String.fromCharCode(...u8));
function userFields(u) { const r = { longName: u.longName, shortName: u.shortName, hwModel: u.hwModel, userId: u.id, role: u.role }; if (u.publicKey?.length) r.pk = u.publicKey; return r; }
// Rol del nodo: texto corto, explicación y clase de color.
const ROLES = {
  CLIENT: ["Cliente", "Uso normal: envía, recibe y repite mensajes", ""],
  CLIENT_MUTE: ["Cliente mudo", "No repite mensajes de otros", "rmute"],
  CLIENT_HIDDEN: ["Oculto", "Apenas emite; casi invisible en la malla", "rmute"],
  CLIENT_BASE: ["Base", "Cliente fijo que repite para sus favoritos", "rrouter"],
  TRACKER: ["Localizador", "Prioriza enviar su posición", "rtrack"],
  LOST_AND_FOUND: ["Perdido", "Envía su posición para encontrarlo", "rtrack"],
  TAK: ["TAK", "Optimizado para ATAK", "rtrack"],
  TAK_TRACKER: ["TAK localizador", "ATAK + envío de posición", "rtrack"],
  SENSOR: ["Sensor", "Prioriza enviar telemetría", "rsensor"],
  ROUTER: ["Router", "Repetidor fijo: siempre repite", "rrouter"],
  ROUTER_CLIENT: ["Router+cliente", "Repetidor que también se usa como cliente", "rrouter"],
  ROUTER_LATE: ["Router tardío", "Repite solo si nadie más lo ha hecho", "rrouter"],
  REPEATER: ["Repetidor", "Solo repite, no aparece en la lista", "rrouter"],
};
// Ficha resumida de un nodo al pasar el ratón por su nombre en el chat (solo PC).
let npv = null, npvEl = null;
// La ficha flotante se cierra sola al pulsar, escribir, cambiar de pestaña o si su nombre desaparece.
for (const ev of ["pointerdown", "keydown", "wheel"]) addEventListener(ev, () => nodePreview(null), { capture: true, passive: true });
setInterval(() => { if (npv && !npv.hidden && (!npvEl?.isConnected || !npvEl.offsetParent)) nodePreview(null); }, 500);
function nodePreview(panel, el) {
  if (!panel) { if (npv) npv.hidden = true; npvEl = null; return; }
  npvEl = el;
  const s = panel.state, n = s.nodes.get(Number(el.dataset.num));
  if (!n) return;
  if (!npv) { npv = document.createElement("div"); npv.className = "npreview"; document.body.append(npv); }
  const me = s.nodes.get(s.myNum) || {}, rc = reach(n);
  const hw = n.hwModel ? HW_MODELS[n.hwModel] || Protobuf.Mesh.HardwareModel[n.hwModel] : "";
  const role = n.role != null ? Protobuf.Config.Config_DeviceConfig_Role[n.role] || { 12: "CLIENT_BASE" }[n.role] || "" : "";
  const km = me.lat && n.lat ? distKm(me.lat, me.lon, n.lat, n.lon) : null;
  const rows = [
    hw ? "📟 " + esc(prettyHw(hw)) + (role ? " · " + esc(ROLES[role]?.[0] || role) : "") : role ? esc(ROLES[role]?.[0] || role) : "",
    `<span class="reach ${rc.cls}">${rc.label}</span>${n.lastHeard ? " · " + ago(n.lastHeard) : ""}`,
    [n.viaMqtt ? "🌐 MQTT" : n.hops !== undefined ? (n.hops === 0 ? "directo" : n.hops + " 🐇") : "", snrHtml(n.snr), rssiHtml(n.rssi)].filter(Boolean).join(" · "),
    [n.battery ? "🔋 " + (n.battery > 100 ? "USB" : n.battery + "%") : "", km !== null ? "📏 " + (km < 1 ? Math.round(km * 1000) + " m" : km.toFixed(1) + " km") : ""].filter(Boolean).join(" · "),
  ].filter(Boolean);
  npv.innerHTML = `${el.dataset.relay ? `<div class="mut">Último repetidor (probable: la radio solo dice que su ID termina en ${esc(el.dataset.relay)})</div>` : ""}<b>${esc(n.shortName || "?")}</b> <span class="mut">${esc(n.longName || "")} · ${hexId(n.num)}</span>${rows.map((r) => `<div>${r}</div>`).join("")}<div class="mut">Pulsa para abrir su ficha</div>`;
  npv.hidden = false;
  const r = el.getBoundingClientRect(), w = npv.offsetWidth, h = npv.offsetHeight;
  npv.style.left = Math.max(6, Math.min(innerWidth - w - 6, r.left)) + "px";
  npv.style.top = (r.bottom + h + 8 > innerHeight ? r.top - h - 6 : r.bottom + 6) + "px";
}
function prettyHw(h) {
  const special = { M5STACK_CARDPUTER_ADV: "M5Stack Cardputer ADV", TBEAM: "T-Beam", TBEAM_V0P7: "T-Beam 0.7", T_DECK: "T-Deck", T_ECHO: "T-Echo", T_WATCH_S3: "T-Watch S3", TLORA_V2: "T-LoRa V2", TLORA_V1: "T-LoRa V1", TLORA_T3_S3: "T3-S3", LILYGO_TBEAM_S3_CORE: "T-Beam S3", WIO_WM1110: "Wio Tracker WM1110", TRACKER_T1000_E: "SenseCAP T1000-E", PRIVATE_HW: "DIY / privado", UNSET: "sin definir" };
  if (special[h]) return special[h];
  return h.split("_").map((w) => (/\d/.test(w) && w.length > 3 ? w : w[0] + w.slice(1).toLowerCase())).join(" ").replace(/^M5stack/, "M5Stack").replace(/^Heltec /, "Heltec ");
}
function roleHtml(r) {
  const name = Protobuf.Config.Config_DeviceConfig_Role[r] || { 12: "CLIENT_BASE" }[r];
  if (!name) return "";
  const [t, d, c] = ROLES[name] || [name, "", ""];
  return `<span class="role ${c}" title="Rol: ${esc(d || name)}">${esc(t)}</span>`;
}
function errWhy(name) {
  if (!name) return undefined;
  return { MAX_RETRANSMIT: "no confirmó", NO_ROUTE: "sin ruta", TIMEOUT: "sin respuesta", NO_CHANNEL: "canal no compartido", PKI_FAILED: "fallo de cifrado", PKI_UNKNOWN_PUBKEY: "no tiene mi clave", DUTY_CYCLE_LIMIT: "límite de emisión", TOO_LARGE: "muy largo", NO_RESPONSE: "sin respuesta", NOT_AUTHORIZED: "no autorizado", GOT_NAK: "rechazado", NO_INTERFACE: "sin interfaz" }[name] || name;
}
// Explicación en palabras sencillas de por qué un mensaje no llegó, con qué hacer.
function whyHelp(why, conv) {
  const dm = (conv || "").startsWith("dm:");
  const H = {
    "no confirmó": dm ? "Tu radio lo envió varias veces pero el otro equipo no contestó «recibido». Suele ser que está fuera de alcance, apagado, o que la respuesta no vuelve. Prueba el botón de Ping/Probar en su ficha (Personas/Nodos) o acércate." : "Nadie confirmó haberlo oído.",
    "sin respuesta": "No llegó confirmación a tiempo. Puede que sí lo recibiera pero la confirmación se perdió; o está fuera de alcance o apagado.",
    "tiempo agotado": "No llegó confirmación a tiempo: fuera de alcance, apagado o la respuesta se perdió.",
    "sin ruta": "Tu radio no sabe cómo llegar a ese equipo. Espera a oírlo (o haz un Traceroute) y vuelve a probar.",
    "no tiene mi clave": "El otro equipo aún no conoce la clave de tu radio, así que no puede leer el privado. Espera a que reciba tu ficha (o pulsa Ping en su ficha) y reintenta.",
    "fallo de cifrado": "No se pudo cifrar el privado: tu radio no tiene la clave del otro. Espera a recibir su ficha (o haz Ping) y reintenta.",
    "canal no compartido": dm ? "El otro equipo recibió tu privado pero NO pudo descifrarlo. Casi siempre es que una de las dos radios guarda una clave antigua de la otra (tras resetear, reinstalar o cambiar de radio). Solución: en las DOS radios, olvida al otro (Nodos › 🗑️ Olvidar), espera a que se vuelvan a oír o haz Ping, y reintenta. Mientras, podéis hablar por un canal común." : "Nadie con este canal lo pudo descifrar: el otro no tiene este canal con el mismo nombre y clave.",
    "límite de emisión": "Tu radio ha llegado al límite legal de tiempo de emisión (10 % en Europa). Espera unos minutos.",
    "muy largo": "El mensaje es demasiado largo. Acórtalo.",
  };
  return "ℹ️ " + (H[why] || "No llegó la confirmación. Puede que esté fuera de alcance o apagado.");
}

// Error aproximado de una precisión de posición en bits (como la app oficial).
function fmtPrec(b) {
  const m = 23905787 / 2 ** b; // ~ medio lado de la celda en metros
  return m >= 1000 ? Math.round(m / 1000) + " km" : Math.round(m) + " m";
}
function posFields(p) {
  if (!p.latitudeI && !p.longitudeI) return {};
  return { lat: p.latitudeI / 1e7, lon: p.longitudeI / 1e7, alt: p.altitude, latI: p.latitudeI, lonI: p.longitudeI, ...(p.time ? { posT: p.time * 1000 } : {}) };
}
// Calidad de señal a partir del SNR (aprox.: LoRa decodifica hasta unos -20 dB con LongFast).
function signal(snr) {
  if (snr === undefined || snr === 0) return null;
  if (snr >= 5) return { bars: 4, label: "Excelente", cls: "s4" };
  if (snr >= -3) return { bars: 3, label: "Buena", cls: "s3" };
  if (snr >= -10) return { bars: 2, label: "Regular", cls: "s2" };
  return { bars: 1, label: "Débil", cls: "s1" };
}
function hexId(num) { return num == null ? "" : "!" + (num >>> 0).toString(16).padStart(8, "0"); }
function fmtMs(ms) { return ms < 1000 ? Math.round(ms) + " ms" : (ms / 1000).toFixed(1) + " s"; }
// ¿Se le puede llegar ahora? Según cuándo se le oyó por última vez y el último ping.
function reach(n) {
  const now = Date.now(), heard = n.lastHeard || 0, p = n.ping && !n.ping.pending ? n.ping : null;
  if (p && !p.ok && !p.relay && p.t > heard) return { cls: "no", label: "🔴 No responde", title: "El último ping no tuvo respuesta" };
  if ((p?.ok && now - p.t < 15 * 60e3) || now - heard < 15 * 60e3) return { cls: "ok", label: "🟢 Accesible", title: "Oído o con ping correcto en los últimos 15 min" };
  if (now - heard < 2 * 3600e3) return { cls: "maybe", label: "🟡 Dudoso", title: "Oído en las últimas 2 h; haz ping para comprobarlo" };
  return { cls: "no", label: "🔴 No accesible", title: heard ? "No se le oye desde hace más de 2 h" : "Nunca se le ha oído" };
}

// Resultado guardado de Ping / Traceroute / Posición, bajo los botones de la tarjeta del nodo.
function batHtml(n) {
  if (n.battery) return ` · <span title="Batería${n.voltage ? " " + n.voltage.toFixed(2) + " V" : ""}">${n.battery > 100 ? "🔌" : n.battery <= 20 ? `<b class="lowbat">🪫${n.battery}%</b>` : "🔋" + n.battery + "%"}</span>`;
  if (n.batq?.pending) return ` · <span class="mut">🔋…</span>`;
  return ` · <button class="askbat" title="${n.batq && !n.batq.ok ? "Última vez: " + esc(n.batq.why || "sin respuesta") + ". " : ""}Pedirle su batería">🔋?</button>`;
}
function resHtml(n) {
  const line = (r, icon, label, okTxt) => {
    if (!r) return "";
    if (r.pending) return `<div class="pingline wait">${icon} ${label}: esperando…</div>`;
    const tip = esc(`${label} · ${new Date(r.t).toLocaleString()}${r.why ? " · " + r.why : ""}${r.route ? " · ida: " + r.route : ""}${r.back ? " · vuelta: " + r.back : ""}`);
    return `<div class="pingline ${r.ok ? "ok" : "bad"}" title="${tip}">${icon} ${label} <b>${esc(r.ok ? okTxt(r) : r.why || "sin resp.")}</b> · ${ago(r.t)}</div>`;
  };
  return line(n.ping, "⏱", "Ping", (r) => fmtMs(r.ms))
    + line(n.trace, "🧭", "Ruta", (r) => (r.hops ? r.hops + (r.hops === 1 ? " salto" : " saltos") : "directo") + (r.route ? " · " + r.route.split(" → ").slice(1, -1).join(" → ") : ""))
    + line(n.posq, "📍", "Posición", () => "recibida")
    + line(n.batq, "🔋", "Batería", (r) => (r.level > 100 ? "con cable" : r.level + " %") + (r.volt ? " · " + r.volt.toFixed(2) + " V" : ""));
}
function tbtn(label, title, fn) { const b = document.createElement("button"); b.className = "tiny"; b.textContent = label; b.title = title; b.onclick = fn; return b; }
function btn(label, fn) { const b = document.createElement("button"); b.className = "small"; b.textContent = label; b.onclick = fn; return b; }
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function hhmm(t) { return new Date(t).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }); } // en el chat la fecha la da el separador de día
function dayLabel(t) {
  const d = new Date(t), today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  if (diff === 0) return "Hoy";
  if (diff === 1) return "Ayer";
  return d.toLocaleDateString("es-ES", { weekday: "short", day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}
function isNarrow() { return matchMedia("(max-width: 640px)").matches; }
function fmtTime(t) { const d = new Date(t); return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }) : d.toLocaleString("es-ES", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }); }
function ago(t) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "ahora";
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  if (s < 86400) return `hace ${Math.floor(s / 3600)} h`;
  return `hace ${Math.floor(s / 86400)} d`;
}
const MAX_MSGS = 2000; // mensajes guardados por conversación
function storeKey(p) { return "mesh.msgs." + (p.state.myNum || "sin-radio"); }
function loadMessages(p) {
  try { p.state.convs = JSON.parse(localStorage.getItem(storeKey(p))) || {}; } catch { p.state.convs = {}; }
  for (const l of Object.values(p.state.convs)) for (const m of l) if (m.status === "sending") m.status = "error";
}
const NODE_CHIPS = {
  ok: { label: "🟢 Al alcance", title: "Accesibles ahora", f: (n) => reach(n).cls === "ok" },
  direct: { label: "🐇 Directos", title: "Te oyen directo (sin repetidores)", f: (n) => n.hops === 0 && !n.viaMqtt && reach(n).cls !== "no" },
  fav: { label: "⭐ Favoritos", title: "Favoritos", f: (n) => n.fav },
  new: { label: "🆕 Nuevos", title: "Nuevos (oídos por primera vez en 24 h)", f: (n, p) => p.isNewNode(n) },
  quiet: { label: "💤 Favoritos callados", title: "Favoritos que no se oyen desde hace más de 2 h", warn: true, f: (n) => n.fav && reach(n).cls === "no" },
  low: { label: "🪫 Batería baja", title: "Batería baja (20 % o menos)", f: (n) => n.battery > 0 && n.battery <= 20 },
};
const isSos = (t) => !!t && (t.includes("\u0007") || /^🆘|\bSOS\b/.test(t));
// Enlaces clicables en el texto (ya escapado).
const linkify = (h) => h.replace(/\bhttps?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${/maps\.google\.|openstreetmap\.org/.test(u) ? "🗺️ abrir mapa" : u.length > 40 ? u.slice(0, 38) + "…" : u}</a>`);
const QUICK_DEFAULT = ["OK 👍", "Recibido", "Voy de camino", "Llego en 10 min", "Estoy bien", "¿Dónde estás?", "Sin cobertura, luego te escribo", "Necesito ayuda 🆘"];
function quickPhrases() { try { const l = JSON.parse(localStorage.getItem("mesh.quick") || "null"); if (Array.isArray(l) && l.length) return l; } catch {} return QUICK_DEFAULT; }
function saveMessages(p) { if (p.state.myNum) try { localStorage.setItem(storeKey(p), JSON.stringify(p.state.convs)); } catch {} }

// ---------- Gestión de paneles y modo ----------
// En el coche, tras tus mensajes: si ha llegado o no (como las marcas del chat).
function carStatus(m, dm) {
  return ({ queued: " (🕓 en cola)", sending: " (enviando…)", ack: dm ? " (✓ recibido)" : " (✓ enviado)", relay: " (✓ salió a la malla)", sent: " (✓ enviado, nadie lo repitió)", error: " (✗ no ha llegado)" })[m.status] || "";
}
// Pantalla del coche (Android Auto): últimas conversaciones de la radio conectada, como mucho cada 1,5 s.
var carT = 0;
function carSync() {
  if (carT) return;
  carT = setTimeout(() => {
    carT = 0;
    const p = app.panels.find((x) => x.state.myNum && x.ready()) || app.panels.find((x) => x.state.myNum);
    if (!p) return carSetConvs({ me: "Tú", online: false, convs: [] });
    const s = p.state, last = (k) => s.convs[k]?.[s.convs[k].length - 1]?.time || 0;
    // Primero los chats con mensajes nuevos, luego los más recientes; después, favoritos sin chat (para escribirles). Máx. 10.
    const keys = Object.keys(s.convs).filter((k) => s.convs[k]?.length).sort((a, b) => (!!s.unread[b] - !!s.unread[a]) || last(b) - last(a)).slice(0, 7);
    const favs = [...s.nodes.values()].filter((n) => n.fav && n.num !== s.myNum && !keys.includes("dm:" + n.num))
      .sort((a, b) => (b.lastHeard || 0) - (a.lastHeard || 0)).slice(0, 10 - keys.length);
    const convOf = (k) => {
      const [t, v] = k.split(":"), ch = t === "ch" ? s.channels.get(Number(v)) : null;
      const list = s.convs[k].slice(-5), un = s.unread[k] || 0;
      return {
        key: s.myNum + "|" + k, group: t === "ch",
        title: t === "ch" ? "#" + (ch?.name || (Number(v) === 0 ? "General" : "Canal " + v)) : p.nodeName(Number(v)),
        msgs: list.map((m, i) => ({ sender: m.mine ? "" : p.nodeName(m.from), mine: !!m.mine, text: String(m.text || "").replace(/\u0007/g, "").slice(0, 300) + (m.mine ? carStatus(m, t === "dm") : ""), time: +new Date(m.time || m.rxTime || Date.now()), read: m.mine || i < list.length - un })),
      };
    };
    const convs = keys.map(convOf);
    const favOnly = (n, star) => ({ key: s.myNum + "|dm:" + n.num, group: false, title: (star ? "⭐ " : "") + p.nodeName(n.num),
      msgs: [{ sender: p.nodeName(n.num), mine: false, read: true, time: n.lastHeard || Date.now(),
        text: "Favorito sin mensajes" + (n.lastHeard ? ", oído " + ago(n.lastHeard) : "") + ". Responde para escribirle." }] });
    // Pantalla ⭐ Favoritos del coche: todos (máx. 10), con su chat si lo hay, para empezar a escribirles.
    const favList = [...s.nodes.values()].filter((n) => n.fav && n.num !== s.myNum).sort((a, b) => (b.lastHeard || 0) - (a.lastHeard || 0)).slice(0, 10)
      .map((n) => (s.convs["dm:" + n.num]?.length ? { ...convOf("dm:" + n.num), title: p.nodeName(n.num) } : favOnly(n, false)));
    for (const n of favs) convs.push(favOnly(n, true));
    // Cabecera del coche: batería de tu radio y nodos al alcance. Frases rápidas para mandar con un toque.
    const mine = s.nodes.get(s.myNum), bat = mine?.battery, near = [...s.nodes.values()].filter((n) => n.num !== s.myNum && reach(n).cls === "ok").length;
    const status = [bat ? (bat > 100 ? "🔌" : "🔋" + bat + " %") : "", near + " al alcance"].filter(Boolean).join(" · ");
    carSetConvs({ me: p.nodeName(s.myNum), online: p.ready(), status, quick: quickPhrases().slice(0, 12), convs, favs: favList,
      // Órdenes de nodo base que se mandan con un toque (sin las que piden nombre o cambian ajustes).
      cmds: BASE_CMDS.flatMap(([, l]) => l).filter((x) => !x[4]).map(([c, ico, lbl, tip]) => ({ c, d: ico + " " + lbl + " · " + tip })) });
  }, 1500);
}

// Android Auto / avisos de la APK: «Responder» y «Marcar como leído» llegan aquí (clave «miRadio|conversación»).
onCar(function car(e, tries = 0) {
  const i = (e?.key || "").indexOf("|"); if (i < 0 || e.key.endsWith("|aviso") || e.key.endsWith("|prueba")) return;
  const num = e.key.slice(0, i), key = e.key.slice(i + 1);
  const p = app.panels.find((x) => String(x.state.myNum) === num);
  // Con la app recién abierta la radio aún no está: se reintenta durante un minuto.
  if (!p) { if (tries < 30) setTimeout(() => car(e, tries + 1), 2000); return; }
  if (e.type === "reply" && e.text) p.sendFromCar(key, e.text);
  else if (e.type === "read") { p.readConv(key); updateAppBadge(); p.renderSoon(); }
});

function addPanel() {
  if (app.panels.length >= MAX_PANELS) return;
  const p = new Panel();
  app.panels.push(p);
  app.active = p;
  layout();
  return p;
}

async function closePanel(p) {
  await p.disconnect();
  p.map?.remove();
  p.root.remove();
  app.panels = app.panels.filter((x) => x !== p);
  layout();
}

function layout() {
  const n = app.panels.length;
  $("#panels").dataset.count = n;
  $("#btnAdd").disabled = n >= MAX_PANELS;
  if (!app.panels.includes(app.active)) app.active = app.panels[app.panels.length - 1];
  renderRadioTabs();
  app.panels.forEach((p) => p.renderAll());
}

// En el móvil se ve una radio a la vez; estas pestañas (con el color de cada radio) cambian entre ellas.
function renderRadioTabs() {
  const nav = $("#radioTabs");
  nav.hidden = app.panels.length < 2;
  app.panels.forEach((p) => p.root.classList.toggle("mhide", app.panels.length > 1 && p !== app.active));
  nav.innerHTML = "";
  for (const p of app.panels) {
    const b = document.createElement("button");
    const unread = p.unreadTotal();
    b.className = p === app.active ? "on" : "";
    b.style.borderColor = p.color;
    if (p === app.active) b.style.background = `color-mix(in srgb, ${p.color} 45%, var(--panel))`;
    b.innerHTML = `<i style="background:${p.color}"></i>${esc(p.state.myNum ? p.shortName(p.state.myNum) : "Radio " + (app.panels.indexOf(p) + 1))}${unread ? ` <span class="badge tabbadge">${unread}</span>` : ""}`;
    b.onclick = () => { app.active = p; renderRadioTabs(); p.map?.invalidateSize(); p.markSeen(); };
    nav.append(b);
  }
}

function setMode(m) {
  app.mode = m === "advanced" ? "advanced" : "easy";
  localStorage.setItem("mesh.mode", app.mode);
  document.body.classList.toggle("advanced", app.mode === "advanced");
  document.body.classList.toggle("easy", app.mode === "easy");
  $("#btnEasy").classList.toggle("on", app.mode === "easy");
  $("#btnAdvanced").classList.toggle("on", app.mode === "advanced");
  app.panels.forEach((p) => { p.setTab(p.state.tab); p.renderAll(); });
}

$("#btnEasy").onclick = () => setMode("easy");
$("#btnAdvanced").onclick = () => setMode("advanced");
$("#btnAdd").onclick = addPanel;
if (localStorage.getItem("mesh.welcomed")) document.body.classList.add("welcomed");
$("#btnHelp").onclick = showGuide;
// ☀️/🌙 Tema claro u oscuro (LS mesh.theme). El claro se lee mejor al sol.
function applyTheme(t) {
  document.body.classList.toggle("light", t === "light");
  $("#btnTheme").textContent = "◐"; $("#btnTheme").title = t === "light" ? "Pasar a tema oscuro" : "Pasar a tema claro (para el sol)";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "light" ? "#ffffff" : "#0f1720");
}
applyTheme(localStorage.getItem("mesh.theme"));
$("#btnTheme").onclick = () => { const t = document.body.classList.contains("light") ? "dark" : "light"; localStorage.setItem("mesh.theme", t); applyTheme(t); };
// Guía rápida: qué hay en cada pestaña, en pocas líneas.
function showGuide() {
  document.querySelector(".guideOv")?.remove();
  const ov = document.createElement("div");
  ov.className = "bwOverlay guideOv";
  ov.innerHTML = `<div class="bwBox trBox guide">
    <div style="display:flex;align-items:center;gap:8px"><b style="font-size:17px">❓ Guía rápida</b><span style="flex:1"></span><button class="small gClose">✕</button></div>
    <h4>🔵 Conectar</h4><p>Enciende la radio, pulsa <b>Conectar mi radio</b> y elígela. Si pide PIN, sale en su pantalla (sin pantalla suele ser 123456). Con <b>➕ Añadir radio</b> puedes tener varias a la vez.</p>
    <h4>💬 Mensajes</h4><p><b>Canales</b> (cuadrado verde #): lo leen todos los que tienen ese canal. <b>Contactos</b> (círculo azul): mensajes privados; <b>＋ Nuevo</b> empieza uno. ✓ = la radio lo envió; «✓✓ entregado» = el otro lo recibió.</p>
    <p><b>Toca un mensaje</b> para reaccionar (👍❤️…), responder o copiar. 🔎 arriba de la lista busca en todos los chats. 😀 tiene <b>frases rápidas</b> (✏️ para cambiarlas). 🔔 en la cabecera silencia ese chat. Sin conexión, lo que escribas queda <b>🕓 en cola</b> y sale al reconectar.</p>
    <h4>👥 Nodos</h4><p>Las radios que se oyen. 🟢 accesible, 🟡 dudoso, 🔴 hace mucho que no se oye. 🐇 = saltos (0 = te oye directo). <b>📶</b> comprueba si responde; <b>🔋?</b> le pide la batería. Tocar la ficha abre todos sus datos: distancia y rumbo, traceroute, posición. <b>NUEVO</b> = oído por primera vez hoy; ⭐ avisa cuando un favorito vuelve a oírse.</p>
    <h4>🗺️ Mapa</h4><p>Dónde están las radios. <b>📌 Punto</b>: toca el mapa para marcar un sitio y enviarlo al canal (lo ve también la app oficial). <b>📍</b> muestra dónde estás tú. Desde un traceroute, «Ver en el mapa» dibuja la ruta. <b>〰</b> enseña el recorrido de los nodos que se mueven. <b>💾 Sin datos</b> guarda el mapa de la zona que ves para usarlo sin cobertura (solo desde la web o la app instalada).</p>
    <h4>⚙️ Radio</h4><p>Estado de tu radio, añadir canales o contactos con QR, y guardar o cargar copias en un archivo. <b>📈 Red en 24 h</b>: uso del canal y nodos activos (un dato cada 5 min con la app conectada). Avisos: 🪫 si tu radio o un favorito baja del 20 % y 💤 si un favorito deja de oírse más de 2 h (chip «Favoritos callados» en Nodos). 📍 Avisa también cuando un favorito se acerca a menos de la distancia que elijas (por defecto 1 km).</p>
    <h4>Básico y Avanzado</h4><p>Básico enseña lo necesario con letra grande. Avanzado añade telemetría, configuración completa (con buscador), paquetes y control remoto de otras radios.</p>
    <h4>◐ Tema</h4><p>Cambia entre oscuro y claro (el claro se lee mejor al sol).</p>
    <p class="mut">Puedes probarlo todo sin radio con «Probar sin radio (modo demo)».</p></div>`;
  document.body.append(ov);
  const close = () => ov.remove();
  ov.addEventListener("click", (e) => { if (e.target === ov || e.target.closest(".gClose")) close(); });
}
setInterval(() => app.panels.forEach((p) => p.state.tab === "nodes" && p.renderSoon()), 30000);
{ const lm = sessionStorage.getItem("mesh.loadedMsg"); if (lm) { sessionStorage.removeItem("mesh.loadedMsg"); setTimeout(() => app.panels[0]?.toast(lm), 1200); } }
setInterval(() => app.panels.forEach((p) => { p.checkQuiet(); p.sampleNet(); p.checkNear(); }), 60000);
addPanel();
setMode(app.mode);
resumeBle();
window.meshApp = app; // útil para depurar desde la consola

function hopsTxt(h) { return h === 0 ? "0 saltos (directo)" : h + (h === 1 ? " salto" : " saltos"); }
function fmtKm(km) { return km < 1 ? Math.round(km * 1000) + " m" : km.toFixed(km < 10 ? 1 : 0).replace(".", ",") + " km"; }
// Rumbo de A a B: flecha + punto cardinal + grados («↗ NE 47°»).
function bearingTxt(la1, lo1, la2, lo2) {
  const r = Math.PI / 180, y = Math.sin((lo2 - lo1) * r) * Math.cos(la2 * r);
  const x = Math.cos(la1 * r) * Math.sin(la2 * r) - Math.sin(la1 * r) * Math.cos(la2 * r) * Math.cos((lo2 - lo1) * r);
  const b = (Math.atan2(y, x) / r + 360) % 360, i = Math.round(b / 45) % 8;
  return `<span title="Rumbo ${Math.round(b)}° (0° = norte)">${"↑↗→↘↓↙←↖"[i]} ${["N", "NE", "E", "SE", "S", "SO", "O", "NO"][i]} ${Math.round(b)}°</span>`;
}
function distKm(la1, lo1, la2, lo2) {
  const r = Math.PI / 180, dLa = (la2 - la1) * r, dLo = (lo2 - lo1) * r;
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1 * r) * Math.cos(la2 * r) * Math.sin(dLo / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

// ---------- PWA: instalar como app y funcionar sin conexión ----------
if (!isNative && "serviceWorker" in navigator && window.isSecureContext && location.protocol !== "file:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
  // Aviso de versión nueva: compara la versión publicada (en sw.js) con la que está abierta.
  // Sin radios conectadas se recarga sola; con radios, aparece una barra para recargar cuando quieras.
  const myVer = (document.querySelector("h1 small")?.textContent || "").replace(/^v/, "");
  const checkUpdate = async () => {
    try {
      const txt = await (await fetch("sw.js?t=" + Date.now(), { cache: "no-store" })).text();
      const ver = txt.match(/mesh-lora-([\d-]+)/)?.[1];
      if (!ver || !myVer || ver <= myVer) return;
      // Recargar solo si nunca se ha conectado una radio en esta sesión (si no, se perdería la conexión al volver a la app).
      if (!app.panels.some((p) => p.state.device || p.last)) { location.reload(); return; }
      let bar = document.getElementById("updBar");
      if (!bar) {
        bar = document.createElement("button"); bar.id = "updBar";
        bar.style.cssText = "position:fixed;left:50%;top:6px;transform:translateX(-50%);z-index:9999;background:#2f8f5a;color:#fff;border:0;border-radius:20px;padding:6px 14px;font-weight:600;box-shadow:0 2px 10px #0008";
        bar.onclick = () => location.reload();
        document.body.append(bar);
      }
      bar.textContent = `🆕 Versión nueva v${ver} · tocar para actualizar`;
    } catch {}
  };
  setTimeout(checkUpdate, 3000);
  setInterval(checkUpdate, 5 * 60e3);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkUpdate(); });
}
let installEvt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; $("#btnInstall").hidden = false; });
window.addEventListener("appinstalled", () => { installEvt = null; $("#btnInstall").hidden = true; });
$("#btnInstall").onclick = async () => {
  if (!installEvt) return;
  installEvt.prompt();
  await installEvt.userChoice.catch(() => {});
  installEvt = null;
  $("#btnInstall").hidden = true;
};

// Nombres de nodos recordados entre sesiones: si la radio aún no ha mandado la info de un nodo
// (o ya no lo tiene en su lista), la conversación sigue mostrando su nombre en vez del ID.
const NAMES = (() => { try { return JSON.parse(localStorage.getItem("mesh.names")) || {}; } catch { return {}; } })();
let namesTimer = null;
function rememberName(num, u) {
  if (!u?.longName && !u?.shortName) return;
  const prev = NAMES[num];
  if (prev && prev[0] === u.longName && prev[1] === u.shortName) return;
  NAMES[num] = [u.longName || "", u.shortName || ""];
  clearTimeout(namesTimer);
  namesTimer = setTimeout(() => { try { localStorage.setItem("mesh.names", JSON.stringify(NAMES)); } catch {} }, 2000);
}

// Permiso de red local de Chrome/Edge: "granted" | "prompt" | "denied", o null si el navegador no lo dice.
async function lanPermission() {
  if (isNative || location.protocol !== "https:") return null;
  try { return (await navigator.permissions.query({ name: "local-network" })).state; } catch { return null; }
}
// Conexión por WiFi. Una base con WiFi floja puede tardar más de 8 s en contestar o perder el primer intento: se prueba
// 3 veces. Si el navegador está preguntando por el permiso, se espera a que el usuario conteste (la petición queda parada).
async function openWifi(addr, say) {
  const url = "http://" + addr, asked = (await lanPermission()) === "prompt";
  if (asked) say("El navegador va a preguntar por tu red local: pulsa Permitir");
  let slow = false;
  for (let i = 1; i <= 3; i++) {
    if (i > 1) { say(`La radio no contesta; intento ${i} de 3…`); await new Promise((r) => setTimeout(r, 1500)); }
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), asked && i === 1 ? 60000 : 12000);
    try {
      await fetch(url + "/api/v1/toradio", { method: "OPTIONS", cache: "no-store", signal: ctl.signal });
      return tameHttp(new TransportHTTP(url));
    } catch (e) { slow = e?.name === "AbortError"; }
    finally { clearTimeout(to); }
    const now = await lanPermission();
    if (now === "prompt") break; // no ha contestado a la pregunta
    if (now === "denied") throw new Error("el navegador tiene bloqueada la «Red local» para esta página. Pulsa el icono junto a la dirección › Configuración del sitio › Red local › Permitir, y recarga.");
  }
  const perm = await lanPermission();
  if (perm === "prompt") throw new Error("falta pulsar Permitir cuando el navegador pregunta por tu red local. Vuelve a pulsar WiFi.");
  throw new Error((slow ? `la radio no contesta en ${addr} (3 intentos).` : `no se llega a ${addr} (3 intentos).`)
    + ` Abre ${url}/json/report en otra pestaña: si tampoco carga, es la radio o la red (reiníciala, o acerca la WiFi), no la app.`
    + (isNative || perm === "granted" ? "" : " Si ahí sí carga, usa Chrome o Edge recientes y permite la «Red local» en Configuración del sitio."));
}

// Android solo admite UNA operación Bluetooth (GATT) a la vez: si se lee y se escribe a la vez falla
// y la librería lo trata como desconexión. Aquí se ponen en fila. También se evita perder un aviso
// de "hay datos nuevos" que llegue mientras ya se está leyendo.
function fixBle(t, log) {
  const st0 = t.emitStatus.bind(t);
  let sent2 = false;
  t.emitStatus = (next, reason) => {
    if (next === 2) { if (sent2) return; sent2 = true; } else sent2 = false; // no repetir el aviso de desconexión
    if (next === 2 && reason && reason !== "user") log("Bluetooth desconectado: " + ({ "gatt-disconnected": "la radio o el móvil cortaron la conexión", "notify-failed": "no se pudieron activar los avisos", "write-error": "fallo al escribir", "read-error": "fallo al leer" }[reason] || reason));
    st0(next, reason);
  };
  let chain = Promise.resolve();
  const serial = (fn) => (chain = chain.then(fn, fn));
  const rd = t.fromRadioCharacteristic, wr = t.toRadioCharacteristic;
  const read0 = rd.readValue.bind(rd), write0 = wr.writeValue.bind(wr);
  // Calidad del enlace: lo que tarda cada lectura GATT (media móvil). Se muestra en la cabecera (ᛒ de color).
  t.bleQ = { ms: 0, ok: Date.now(), err: false };
  const note = (ms, err) => {
    const q = t.bleQ;
    if (err) q.err = true; else { q.err = false; q.ok = Date.now(); q.last = ms; q.ms = q.ms ? Math.round(q.ms * 0.7 + ms * 0.3) : ms; }
    try { t.onQ?.(); } catch {}
  };
  rd.readValue = () => serial(async () => {
    const t0 = performance.now();
    try { const v = await read0(); note(Math.round(performance.now() - t0)); return v; }
    catch (e) { note(0, true); throw e; }
  });
  wr.writeValue = (v) => serial(() => write0(v));
  // Android a veces corta el Bluetooth sin avisar: si la conexión real ya no está, se marca desconectado
  // (y se intenta reconectar) en vez de seguir mostrando "conectado".
  const watch = setInterval(() => {
    if (t.closingByUser || t.lastStatus === 2) return clearInterval(watch);
    if (!t.gattServer?.connected) { log("Bluetooth: la conexión real se había perdido"); clearInterval(watch); t.emitStatus(2, "gatt-disconnected"); }
  }, 3000);
  const orig = t.readFromRadio.bind(t);
  let again = false;
  t.readFromRadio = async function () {
    if (this.reading) { again = true; return; }
    do { again = false; try { await orig(); } catch (e) { log("Bluetooth: error leyendo (" + (e?.message || e) + ")"); return; } } while (again);
  };
  // Algunos móviles pierden avisos de "hay datos" de la radio: entonces confirmaciones y respuestas se quedan
  // esperando dentro de la radio. Se lee cada 3 s por si acaso (si no hay nada, es una lectura vacía).
  const poll = setInterval(() => {
    if (t.closingByUser || t.lastStatus === 2) return clearInterval(poll);
    if (t.gattServer?.connected && !t.reading) t.readFromRadio();
  }, 3000);
}

// Mantener la pantalla encendida mientras haya una radio por Bluetooth (Android corta el Bluetooth
// de las webs al apagarse la pantalla). Se suelta al desconectar.
let wakeLock = null;
async function updateWakeLock() {
  const want = app.panels.some((p) => p.state.kind === "ble" && p.state.device) && !document.hidden;
  try {
    if (want && !wakeLock && navigator.wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => (wakeLock = null)); }
    else if (!want && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch {}
}
document.addEventListener("visibilitychange", () => {
  updateWakeLock();
  if (!document.hidden) app.panels.forEach((p) => p.markSeen());
  if (!document.hidden) for (const p of app.panels) if (p.bleDev && !p.state.device) { p.retries = 0; p.reconnect(); }
});

// Preset LoRa legible. Si la radio usa ajustes propios (usePreset = false), el campo preset vale 0
// (LONG_FAST) por defecto aunque no se use: entonces se muestran los ajustes reales.
const PRESETS = ["LONG_FAST", "LONG_SLOW", "VERY_LONG_SLOW", "MEDIUM_SLOW", "MEDIUM_FAST", "SHORT_SLOW", "SHORT_FAST", "LONG_MODERATE", "SHORT_TURBO", "LONG_TURBO", "LITE_FAST", "LITE_SLOW", "NARROW_FAST", "NARROW_SLOW", "TINY_FAST", "TINY_SLOW", "MEDIUM_TURBO"];
export function loraText(l) {
  if (!l.usePreset) {
    const parts = [l.bandwidth ? "BW " + l.bandwidth + " kHz" : "", l.spreadFactor ? "SF " + l.spreadFactor : "", l.codingRate ? "CR 4/" + l.codingRate : "", l.overrideFrequency ? l.overrideFrequency.toFixed(3) + " MHz" : l.channelNum ? "slot " + l.channelNum : ""].filter(Boolean);
    return "Personalizado" + (parts.length ? " (" + parts.join(", ") + ")" : "");
  }
  return PRESETS[l.modemPreset] || "preset " + l.modemPreset;
}

// Frecuencia aproximada como la calcula el firmware: inicio de banda + medio ancho + ranura * ancho.
// La ranura sale de channelNum o, si es 0, del hash djb2 del nombre del canal primario.
const BANDS = { US: [902, 928], EU_433: [433, 434], EU_868: [869.4, 869.65], CN: [470, 510], JP: [920.5, 923.5], ANZ: [915, 928], KR: [920, 923], TW: [920, 925], RU: [868.7, 869.2], IN: [865, 867], NZ_865: [864, 868], TH: [920, 925], LORA_24: [2400, 2483.5], UA_433: [433, 434.7], UA_868: [868, 868.6], MY_433: [433, 435], MY_919: [919, 924], SG_923: [917, 925], PH_433: [433, 434.7], PH_868: [868, 869.4], PH_915: [915, 918], ANZ_433: [433.05, 434.79] };
const PRESET_BW = [250, 125, 125, 250, 250, 250, 250, 125, 500, 500];
const PRESET_NAME = ["LongFast", "LongSlow", "VLongSlow", "MediumSlow", "MediumFast", "ShortSlow", "ShortFast", "LongMod", "ShortTurbo", "LongTurbo"];
function loraFreq(l, chName) {
  if (l.overrideFrequency) return l.overrideFrequency + (l.frequencyOffset || 0);
  const band = BANDS[Protobuf.Config.Config_LoRaConfig_RegionCode[l.region]];
  let bw = l.usePreset ? PRESET_BW[l.modemPreset] : l.bandwidth;
  if (!band || !bw) return null;
  if (!l.usePreset) bw = { 31: 31.25, 62: 62.5, 200: 203.125, 400: 406.25, 800: 812.5, 1600: 1625 }[bw] || bw;
  const n = Math.floor((band[1] - band[0]) / (bw / 1000));
  if (n < 1) return null;
  let slot;
  if (l.channelNum) slot = (l.channelNum - 1) % n;
  else {
    const name = chName && chName !== "General" ? chName : l.usePreset ? PRESET_NAME[l.modemPreset] || "" : "Custom";
    let h = 5381; for (const ch of name) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
    slot = h % n;
  }
  return band[0] + bw / 2000 + slot * (bw / 1000) + (l.frequencyOffset || 0);
}
function dur(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

// Altura real visible (Android cambia la altura al mostrar/ocultar la barra de Chrome o el teclado).
// APK: todas las cajas de texto se rellenan con un cuadro nativo de Android. El cuadro de la web, con
// algunos teclados (SwiftKey), perdía el cursor: no se veía lo escrito y salía al revés.
if (isNative) {
  const TEXTY = /^(text|search|number|email|url|tel|password|)$/;
  const isBox = (el) => el && ((el.tagName === "TEXTAREA") || (el.tagName === "INPUT" && TEXTY.test(el.type || ""))) && !el.disabled && !el.dataset.realRo;
  const prep = (el) => {
    if (!isBox(el) || el.dataset.nat) return;
    if (el.readOnly) { el.dataset.realRo = "1"; return; }
    el.dataset.nat = "1"; el.readOnly = true; el.setAttribute("inputmode", "none");
  };
  let asking = false, lastEnd = 0;
  const ask = (el) => {
    if (asking || Date.now() - lastEnd < 700) return; asking = true; el.blur();
    const panel = app.panels.find((p) => p.root?.contains?.(el)) || app.panels[0];
    const isMsg = el.classList.contains("msgInput");
    let title = "";
    if (isMsg && panel) {
      const [t, v] = (panel.state.current || "").split(":");
      title = t === "dm" ? "Para " + panel.nodeName(Number(v)) : t === "ch" ? "Canal " + (panel.state.channels.get(Number(v))?.name || (Number(v) === 0 ? "General" : v)) : "";
    } else {
      const lab = el.labels?.[0] || el.closest("label");
      title = (lab?.textContent || el.getAttribute("aria-label") || el.title || "").replace(/\s+/g, " ").trim().slice(0, 60);
    }
    nativeAsk({ text: el.value, hint: el.placeholder || "", title, multi: el.tagName === "TEXTAREA",
      kind: el.type === "number" ? "number" : el.type === "password" ? "password" : "text", ok: isMsg ? "Enviar" : "Aceptar" }).then((r) => {
      asking = false; lastEnd = Date.now();
      if (!r) return;
      el.value = r.text || "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      if (r.send) {
        if (isMsg) { if (el.value.trim()) panel?.send(); }
        else el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      }
    });
  };
  document.addEventListener("pointerdown", (e) => prep(e.target), true);
  document.addEventListener("focusin", (e) => { const el = e.target; if (!isBox(el)) return; prep(el); if (el.dataset.nat) ask(el); }, true);
  document.addEventListener("click", (e) => { const el = e.target; if (isBox(el) && el.dataset.nat && document.activeElement !== el) ask(el); }, true);
}

// Tocar el logo enseña la versión (en el móvil no cabe en la cabecera).
document.querySelector("header.top h1")?.addEventListener("click", () => {
  // Aviso propio, fijo en la pantalla: el de la radio 0 no se ve si en el móvil está abierta otra radio,
  // y alert() puede no salir en la APK.
  const v = document.querySelector("header.top h1 small")?.textContent || "";
  let el = document.querySelector(".verToast");
  if (!el) { el = document.createElement("div"); el.className = "toast verToast"; document.body.append(el); }
  el.textContent = "MeshOS " + v; el.hidden = false;
  clearTimeout(el._t); el._t = setTimeout(() => (el.hidden = true), 3500);
});

function fitHeight() {
  // En la APK el alto lo pone Android (deja sitio a barras y teclado): aquí no se toca, o se encogía dos veces
  // y la pantalla quedaba en blanco al abrir el teclado.
  if (isNative) { document.documentElement.style.setProperty("--appH", "100%"); return; }
  const h = window.visualViewport?.height || window.innerHeight;
  document.documentElement.style.setProperty("--appH", Math.round(h) + "px");
  window.scrollTo(0, 0);
}
fitHeight();
// body.kb = hay una caja de texto activa (teclado del móvil): el CSS esconde entonces las cabeceras si queda poca altura.
const isTyping = (el) => !!el?.matches?.("textarea, input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=range]):not([type=file]):not([type=color]), [contenteditable=true]");
document.addEventListener("focusin", (e) => document.body.classList.toggle("kb", isTyping(e.target)));
document.addEventListener("focusout", () => setTimeout(() => document.body.classList.toggle("kb", isTyping(document.activeElement)), 0));
window.visualViewport?.addEventListener("resize", fitHeight);
window.addEventListener("resize", fitHeight);
window.addEventListener("orientationchange", () => setTimeout(fitHeight, 300));

// Número en el icono de la app instalada (Android/PC) con el total de mensajes sin leer.
function updateAppBadge() {
  const total = app.panels.reduce((a, p) => a + p.unreadTotal(), 0);
  try { total ? navigator.setAppBadge?.(total) : navigator.clearAppBadge?.(); } catch {}
}
// Aviso del sistema con la app en segundo plano. En Android hay que hacerlo a través del service worker.
async function notify(title, body) {
  // En la APK (y en Android Auto, que los lee en voz alta): aviso con formato de mensaje en la conversación «Avisos».
  if (isNative) return carNotify({ key: "0|aviso", conv: "Avisos", sender: "MeshOS", text: title + ": " + body, group: false, me: "Tú" });
  if (window.Notification?.permission !== "granted") return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) return reg.showNotification(title, { body, icon: "icon-192.png", badge: "icon-192.png", tag: "mesh-msg", renotify: true });
    new Notification(title, { body });
  } catch {}
}

// Deslizar hacia abajo desde arriba del todo (tipo cortinilla) = reconectar la radio.
function pullToReconnect(panel) {
  const area = panel.q(".views");
  const tip = document.createElement("div");
  tip.className = "pulltip";
  panel.root.append(tip);
  let y0 = null, dy = 0;
  const atTop = (el) => { for (let e = el; e && e !== area; e = e.parentElement) if (e.scrollTop > 0) return false; return true; };
  area.addEventListener("touchstart", (e) => { y0 = e.touches.length === 1 && atTop(e.target) ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  area.addEventListener("touchmove", (e) => {
    if (y0 === null) return;
    dy = e.touches[0].clientY - y0;
    if (dy < 10) { tip.style.opacity = 0; return; }
    const ready = dy > 110;
    tip.textContent = ready ? "↻ Suelta para reconectar" : "↓ Desliza para reconectar";
    tip.className = "pulltip" + (ready ? " ready" : "");
    tip.style.opacity = Math.min(1, dy / 110);
    tip.style.transform = `translate(-50%, ${Math.min(dy, 140) / 2}px)`;
  }, { passive: true });
  area.addEventListener("touchend", () => {
    if (y0 !== null && dy > 110) panel.reconnectNow();
    y0 = null; dy = 0; tip.style.opacity = 0; tip.style.transform = "translate(-50%, 0)";
  });
}

// ---------- Volver a la app tras cerrarla Android ----------
// Android puede cerrar la página en segundo plano para ahorrar memoria; al volver se carga de nuevo.
// Se guardan las radios Bluetooth conectadas y, si el navegador deja (getDevices), se reconectan solas.
function rememberBle() {
  const ids = app.panels.map((p) => (!p.manualOff && p.last?.kind === "ble" && p.last.dev?.id) || null);
  try { localStorage.setItem("mesh.bleIds", JSON.stringify({ t: Date.now(), ids })); } catch {}
}
async function resumeBle() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem("mesh.bleIds")); } catch {}
  const ids = (saved?.ids || []).filter(Boolean);
  if (!ids.length || Date.now() - saved.t > 12 * 3600e3) return;
  const p0 = app.panels[0];
  if (!navigator.bluetooth?.getDevices) { p0.addLog("La app se reinició (Android la cerró). Este navegador no deja reconectar solo: pulsa Bluetooth."); return; }
  let devs = [];
  try { devs = await navigator.bluetooth.getDevices(); } catch {}
  let i = 0;
  for (const id of saved.ids) {
    if (!id) continue;
    const dev = devs.find((d) => d.id === id);
    if (!dev) continue;
    const p = app.panels[i] || addPanel();
    i++;
    if (!p) break;
    p.bleDev = dev; p.last = { kind: "ble", dev }; p.retries = 0;
    p.addLog(`La app se reinició: reconectando con ${dev.name || "la radio"}…`);
    p.toast(`Reconectando con ${dev.name || "la radio"}…`);
    p.reconnect();
  }
  if (!i) p0.addLog("La app se reinició (Android la cerró). Pulsa Bluetooth para volver a conectar.");
}

// App Android: aviso fijo "Conectada a …" mientras haya radios por Bluetooth o USB (así sigue viva en segundo plano).
let kaText = "";
function updateKeepAlive() {
  if (!isNative) return;
  const on = app.panels.filter((p) => (p.last?.kind === "ble" && !p.manualOff && (p.state.device || p.bleDev))
    || (p.last?.kind === "usb" && (p.state.device || p.usbPort)));
  const txt = on.map((p) => (p.state.status === 7 ? "" : "⏳ ") + (p.state.myNum ? p.shortName(p.state.myNum) : p.bleDev?.name || "radio")).join(", ");
  if (!on.length) { if (kaText) keepAlive(false); kaText = ""; return; }
  if (window.Notification?.permission === "default" && !updateKeepAlive.asked) { updateKeepAlive.asked = true; window.Notification.requestPermission().catch(() => {}); }
  const t = "Conectada a " + txt;
  if (t !== kaText) { kaText = t; keepAlive(true, t); }
}
