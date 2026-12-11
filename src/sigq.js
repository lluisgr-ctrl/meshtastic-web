// SNR y RSSI con color según lo buena que es la señal, y explicación al pasar el cursor.
export const SNR_TIP = "SNR: cuánto destaca la señal sobre el ruido (en dB). Más alto es mejor.\nVerde: más de 0, buena · Amarillo: de 0 a -10, justa · Rojo: menos de -10, mala (hacia -20 ya casi no se entiende).";
export const RSSI_TIP = "RSSI: fuerza con la que llega la señal (en dBm). Más cerca de 0 es más fuerte.\nVerde: más de -90, fuerte · Amarillo: de -90 a -115, normal · Rojo: menos de -115, muy débil.";
export const snrQ = (v) => (v > 0 ? "g" : v >= -10 ? "y" : "r");
export const rssiQ = (v) => (v > -90 ? "g" : v >= -115 ? "y" : "r");
export const snrHtml = (v, label = true) => (v ? `<span class="q ${snrQ(v)}" title="${SNR_TIP}">${label ? "SNR " : ""}${v.toFixed(1)}</span>` : "");
export const rssiHtml = (v, label = true) => (v ? `<span class="q ${rssiQ(v)}" title="${RSSI_TIP}">${label ? "RSSI " : ""}${v}</span>` : "");
