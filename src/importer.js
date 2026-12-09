// Importador de chats de la app oficial Meshtastic para Android.
// La app oficial (v2.8.3 o posterior) guarda una copia de su base de datos en
// Ajustes > Copia de seguridad y restauración > "Copia de seguridad de la base de datos".
// Ese archivo (.db) es SQLite. Aquí se lee sin librerías: un lector mínimo del formato SQLite
// (solo lectura, solo tablas) y luego se pasan los mensajes de texto al formato de esta app.

// ---------- Lector mínimo de SQLite ----------
// Entero de longitud variable de SQLite. Los de 9 bytes son enteros de 64 bits con signo
// (p. ej. números de nodo negativos tal y como los guarda Room).
function varint2(b, p) {
  let v = 0;
  for (let i = 0; i < 6; i++) { const x = b[p + i]; v = v * 128 + (x & 0x7f); if (!(x & 0x80)) return [v, i + 1]; }
  let big = BigInt(v);
  for (let i = 6; i < 8; i++) { const x = b[p + i]; big = big * 128n + BigInt(x & 0x7f); if (!(x & 0x80)) return [Number(big), i + 1]; }
  return [Number(BigInt.asIntN(64, big * 256n + BigInt(b[p + 8]))), 9];
}
function openSqlite(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  if (new TextDecoder().decode(u8.subarray(0, 15)) !== "SQLite format 3") throw new Error("El archivo no es una base de datos SQLite");
  let pageSize = dv.getUint16(16);
  if (pageSize === 1) pageSize = 65536;
  const reserved = u8[20];
  const usable = pageSize - reserved;
  const enc = dv.getUint32(56);
  if (enc && enc !== 1) throw new Error("Codificación de texto no soportada");
  const userVersion = dv.getUint32(60);
  const td = new TextDecoder();
  const pageOff = (n) => (n - 1) * pageSize;

  const varint = (p) => varint2(u8, p);

  // Contenido completo de una celda, siguiendo páginas de desbordamiento si hace falta.
  function payload(p, len) {
    const X = usable - 35;
    if (len <= X) return u8.subarray(p, p + len);
    const M = Math.floor(((usable - 12) * 32) / 255) - 23;
    let K = M + ((len - M) % (usable - 4));
    const local = K <= X ? K : M;
    const out = new Uint8Array(len);
    out.set(u8.subarray(p, p + local), 0);
    let got = local, ov = dv.getUint32(p + local);
    while (got < len && ov) {
      const o = pageOff(ov);
      const n = Math.min(usable - 4, len - got);
      out.set(u8.subarray(o + 4, o + 4 + n), got);
      got += n;
      ov = dv.getUint32(o);
    }
    return out;
  }

  function record(b) {
    const bv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let [hlen, n] = varint2(b, 0);
    const types = [];
    let p = n;
    while (p < hlen) { const [t, k] = varint2(b, p); types.push(t); p += k; }
    const vals = [];
    let q = hlen;
    for (const t of types) {
      if (t === 0) vals.push(null);
      else if (t >= 1 && t <= 6) {
        const sz = [0, 1, 2, 3, 4, 6, 8][t];
        let v = 0;
        if (sz === 8) v = Number(bv.getBigInt64(q));
        else { for (let i = 0; i < sz; i++) v = v * 256 + b[q + i]; if (b[q] & 0x80) v -= 2 ** (8 * sz); }
        vals.push(v); q += sz;
      } else if (t === 7) { vals.push(bv.getFloat64(q)); q += 8; }
      else if (t === 8) vals.push(0);
      else if (t === 9) vals.push(1);
      else if (t >= 12 && t % 2 === 0) { const l = (t - 12) / 2; vals.push(b.slice(q, q + l)); q += l; }
      else if (t >= 13) { const l = (t - 13) / 2; vals.push(td.decode(b.subarray(q, q + l))); q += l; }
      else vals.push(null);
    }
    return vals;
  }

  // Recorre una tabla (árbol B de tabla) y devuelve [rowid, valores].
  function* scan(root) {
    const stack = [root];
    while (stack.length) {
      const pg = stack.pop();
      const base = pageOff(pg), h = pg === 1 ? base + 100 : base;
      const type = u8[h], cells = dv.getUint16(h + 3);
      if (type === 0x05) {
        const kids = [];
        for (let i = 0; i < cells; i++) kids.push(dv.getUint32(base + dv.getUint16(h + 12 + i * 2)));
        kids.push(dv.getUint32(h + 8));
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
      } else if (type === 0x0d) {
        for (let i = 0; i < cells; i++) {
          let p = base + dv.getUint16(h + 8 + i * 2);
          const [len, a] = varint(p); p += a;
          const [rowid, b] = varint(p); p += b;
          yield [rowid, record(payload(p, len))];
        }
      } else throw new Error("Página de base de datos inesperada (" + type + ")");
    }
  }

  const tables = {};
  for (const [, v] of scan(1)) if (v[0] === "table") tables[v[1]] = { root: v[3], sql: v[4] };

  function rows(name) {
    const t = tables[name];
    if (!t) return [];
    const cols = columnsOf(t.sql);
    const out = [];
    for (const [rowid, v] of scan(t.root)) {
      const o = {};
      cols.forEach((c, i) => (o[c.name] = c.pk && v[i] === null ? rowid : v[i] ?? null));
      out.push(o);
    }
    return out;
  }
  return { userVersion, tables: Object.keys(tables), rows };
}

// Nombres de columna a partir del CREATE TABLE (suficiente para las tablas de Room).
function columnsOf(sql) {
  const body = sql.slice(sql.indexOf("(") + 1, sql.lastIndexOf(")"));
  const parts = [];
  let depth = 0, cur = "";
  for (const ch of body) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && !depth) { parts.push(cur); cur = ""; } else cur += ch;
  }
  parts.push(cur);
  const cols = [];
  let tablePk = null;
  for (let p of parts) {
    p = p.trim();
    const pk = p.match(/^PRIMARY\s+KEY\s*\(\s*[`"\[]?([^`"\]\s,)]+)[`"\]]?\s*\)$/i);
    if (pk) tablePk = pk[1];
    if (/^(PRIMARY|UNIQUE|FOREIGN|CHECK|CONSTRAINT)\b/i.test(p)) continue;
    const m = p.match(/^[`"\[]?([^`"\]\s]+)[`"\]]?\s*(\S*)/);
    if (m) cols.push({ name: m[1], int: /^INTEGER$/i.test(m[2]), pk: /INTEGER\s+PRIMARY\s+KEY/i.test(p) });
  }
  // Una sola columna INTEGER como clave primaria es el propio rowid (SQLite no la guarda en la fila).
  for (const c of cols) if (c.name === tablePk && c.int) c.pk = true;
  return cols;
}

// ---------- De la base de datos oficial a las conversaciones de esta app ----------
const BROADCAST = 0xffffffff;
const idToNum = (id) => (typeof id === "string" && /^![0-9a-f]{1,8}$/i.test(id) ? parseInt(id.slice(1), 16) >>> 0 : null);

function bytesToText(b) {
  if (!Array.isArray(b)) return "";
  try { return new TextDecoder().decode(Uint8Array.from(b, (x) => x & 0xff)); } catch { return ""; }
}

// Devuelve { radios: { [miNodo]: { convs, count } }, names: { [num]: [largo, corto] }, version, total }.
export function parseOfficialBackup(buf) {
  const db = openSqlite(buf);
  if (!db.tables.includes("packet")) throw new Error("No parece una copia de la app Meshtastic (no tiene mensajes)");
  const myNodes = db.rows("my_node").map((r) => r.myNodeNum >>> 0).filter(Boolean);
  const names = {};
  for (const n of db.rows("nodes")) if (n.long_name || n.short_name) names[n.num >>> 0] = [n.long_name || "", n.short_name || ""];

  const radios = {};
  let total = 0, skipped = 0;
  for (const r of db.rows("packet")) {
    if (r.port_num !== 1) continue; // solo mensajes de texto
    let d;
    try { d = JSON.parse(r.data); } catch { skipped++; continue; }
    if (d.emoji) continue; // reacciones antiguas
    const text = r.message_text || bytesToText(d.bytes);
    if (!text) { skipped++; continue; }
    const me = (r.myNodeNum >>> 0) || myNodes[0] || 0;
    const fromNum = d.from === "^local" ? me : idToNum(d.from);
    const mine = d.from === "^local" || (me && fromNum === me);
    const toNum = d.to === "^all" ? BROADCAST : d.to === "^local" ? me : idToNum(d.to);
    // contact_key = "<canal><destino>", p. ej. "0^all" (canal 0) o "8!a1b2c3d4" (privado).
    const ck = String(r.contact_key || "");
    if (ck.startsWith("~")) continue; // conversación retirada
    const m = ck.match(/^(\d+)(.*)$/);
    let key;
    if (m && m[2] === "^all") key = "ch:" + Number(m[1]);
    else if (m && idToNum(m[2]) !== null) key = "dm:" + idToNum(m[2]);
    else if (toNum === BROADCAST) key = "ch:" + (d.channel || 0);
    else key = "dm:" + (mine ? toNum : fromNum);
    if (key === "dm:null") { skipped++; continue; }
    const st = d.status;
    const msg = {
      id: d.id || r.packet_id || 0,
      from: fromNum ?? 0,
      to: toNum ?? BROADCAST,
      channel: d.channel || 0,
      text,
      time: d.time > 0 ? d.time : r.received_time,
      mine: !!mine,
      status: mine ? (st === "DELIVERED" || st === "SFPP_CONFIRMED" ? "ack" : st === "ERROR" ? "error" : "imp") : "rx",
      imp: 1,
    };
    if (!mine) {
      if (r.snr != null && r.snr !== 0) msg.snr = r.snr;
      if (r.rssi != null && r.rssi !== 0) msg.rssi = r.rssi;
      if (r.hopsAway >= 0) msg.hops = r.hopsAway;
      if (d.viaMqtt) msg.mqtt = true;
    }
    const radio = (radios[me] ||= { convs: {}, count: 0 });
    (radio.convs[key] ||= []).push(msg);
    radio.count++;
    total++;
  }
  for (const r of Object.values(radios)) for (const l of Object.values(r.convs)) l.sort((a, b) => a.time - b.time);
  return { radios, names, version: db.userVersion, total, skipped };
}

// Junta mensajes importados con los ya guardados, sin duplicar (mismo id y remitente, o mismo texto y hora).
export function mergeConvs(into, add, max) {
  let added = 0;
  for (const [key, list] of Object.entries(add)) {
    const cur = (into[key] ||= []);
    const seen = new Set(cur.filter((m) => m.id).map((m) => m.from + ":" + m.id));
    const seenT = new Set(cur.map((m) => m.text + "@" + Math.round(m.time / 60000)));
    const fresh = new Set();
    for (const m of list) {
      if ((m.id && seen.has(m.from + ":" + m.id)) || seenT.has(m.text + "@" + Math.round(m.time / 60000))) continue;
      cur.push(m); fresh.add(m);
    }
    cur.sort((a, b) => (a.time || 0) - (b.time || 0));
    if (cur.length > max) cur.splice(0, cur.length - max);
    for (const m of cur) if (fresh.has(m)) added++;
  }
  return added;
}
