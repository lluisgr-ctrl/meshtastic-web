// WiFi más rápida. La librería pide los datos de la radio de uno en uno (una petición HTTP por nodo, ~0,2 s cada una en
// un ESP32) y solo mira si hay novedades cada 3 s. El firmware sabe vaciar toda su cola en una sola respuesta
// (fromradio?all=true), pero pega los mensajes FromRadio seguidos, sin separador: aquí se vuelven a separar.
const READ_MS = 25000, POLL_MS = 1000, AFTER_WRITE_MS = 150;

// Cada FromRadio lleva como mucho un `id` (campo 1) y un único campo de contenido: el mensaje acaba con ese campo.
// Devuelve los mensajes completos; si el último llegó cortado, se descarta.
export function splitFromRadio(buf) {
  const out = [];
  let p = 0, start = 0;
  const varint = () => {
    let v = 0, m = 1;
    for (let i = 0; i < 10; i++) {
      if (p >= buf.length) return -1;
      const b = buf[p++];
      v += (b & 127) * m; m *= 128;
      if (b < 128) return v;
    }
    return -1;
  };
  while (p < buf.length) {
    const tag = varint();
    if (tag < 8) break;
    const type = tag % 8, field = Math.floor(tag / 8);
    if (type === 0) { if (varint() < 0) break; }
    else if (type === 1) p += 8;
    else if (type === 5) p += 4;
    else if (type === 2) { const n = varint(); if (n < 0) break; p += n; }
    else break;
    if (p > buf.length) break;
    if (field !== 1) { out.push(buf.slice(start, p)); start = p; }
  }
  return out;
}

// Se cambia en la clase, no en cada conexión: el constructor ya empieza a leer (y con lo viejo seguiría de uno en uno).
export function speedUpHttp(T, { pollMs = POLL_MS } = {}) {
  const P = T.prototype, write = P.writeToRadio, poll = P.safePoll;
  P.readFromRadio = async function () {
    for (;;) {
      const ctl = new AbortController();
      this.inflightReadController = ctl;
      const to = setTimeout(() => ctl.abort(), READ_MS);
      try {
        const r = await fetch(`${this.url}/api/v1/fromradio?all=true`, { headers: { Accept: "application/x-protobuf" }, signal: ctl.signal });
        if (!r.ok) throw new Error(`fromradio ${r.status} ${r.statusText}`);
        const buf = new Uint8Array(await r.arrayBuffer());
        this.emitStatus(5); // conectada
        if (!buf.length) return;
        for (const data of splitFromRadio(buf)) this.fromDeviceController?.enqueue({ type: "packet", data });
      } finally {
        clearTimeout(to);
        this.inflightReadController = undefined;
      }
    }
  };
  // Primera ronda (desde el constructor): cambia el reloj de 3 s de la librería por el nuestro.
  P.safePoll = function () {
    if (!this.fastTimer) this.fastTimer = setTimeout(() => {
      if (this.closingByUser) return;
      clearInterval(this.interval);
      this.interval = setInterval(() => void this.safePoll(), pollMs);
    }, 0);
    return poll.call(this);
  };
  // La respuesta a lo que se manda suele estar lista enseguida: no esperar a la siguiente ronda.
  P.writeToRadio = async function (d) {
    await write.call(this, d);
    setTimeout(() => { if (!this.closingByUser) void this.safePoll(); }, AFTER_WRITE_MS);
  };
}
