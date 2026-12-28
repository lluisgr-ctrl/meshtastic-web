package com.lluisgr.meshlora;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

// Conexión TCP en bruto para la web (el WebView no puede abrir sockets). La usa el puente MQTT
// («🌐 Internet por el móvil»): la web habla MQTT y este plugin solo mueve bytes.
// Eventos "tcp": { id, type: "data", data: base64 } y { id, type: "close", error? }.
@CapacitorPlugin(name = "TcpSocket")
public class TcpSocketPlugin extends Plugin {
    private final Map<Integer, Socket> socks = new ConcurrentHashMap<>();
    private final AtomicInteger next = new AtomicInteger(1);
    private final ExecutorService writer = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void open(PluginCall call) {
        final String host = call.getString("host");
        final int port = call.getInt("port", 1883);
        if (host == null || host.isEmpty()) { call.reject("sin servidor"); return; }
        new Thread(() -> {
            final Socket s = new Socket();
            try {
                s.connect(new InetSocketAddress(host, port), 10000);
                s.setTcpNoDelay(true);
                s.setKeepAlive(true);
            } catch (Exception e) {
                try { s.close(); } catch (Exception ignored) { }
                call.reject("no se pudo conectar con " + host + ":" + port + " (" + e.getMessage() + ")");
                return;
            }
            final int id = next.getAndIncrement();
            socks.put(id, s);
            JSObject r = new JSObject();
            r.put("id", id);
            call.resolve(r);
            String err = null;
            try {
                InputStream in = s.getInputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) > 0) {
                    JSObject ev = new JSObject();
                    ev.put("id", id);
                    ev.put("type", "data");
                    ev.put("data", Base64.encodeToString(buf, 0, n, Base64.NO_WRAP));
                    notifyListeners("tcp", ev);
                }
            } catch (Exception e) {
                err = e.getMessage();
            }
            socks.remove(id);
            try { s.close(); } catch (Exception ignored) { }
            JSObject ev = new JSObject();
            ev.put("id", id);
            ev.put("type", "close");
            if (err != null) ev.put("error", err);
            notifyListeners("tcp", ev);
        }).start();
    }

    @PluginMethod
    public void write(PluginCall call) {
        final Socket s = socks.get(call.getInt("id", 0));
        final String data = call.getString("data", "");
        if (s == null) { call.reject("conexión cerrada"); return; }
        writer.execute(() -> {
            try {
                OutputStream out = s.getOutputStream();
                out.write(Base64.decode(data, Base64.DEFAULT));
                out.flush();
                call.resolve();
            } catch (Exception e) {
                try { s.close(); } catch (Exception ignored) { }
                call.reject("error al escribir: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        Socket s = socks.remove(call.getInt("id", 0));
        if (s != null) try { s.close(); } catch (Exception ignored) { }
        call.resolve();
    }
}
