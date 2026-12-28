package com.lluisgr.meshlora;

import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.hoho.android.usbserial.driver.UsbSerialDriver;
import com.hoho.android.usbserial.driver.UsbSerialPort;
import com.hoho.android.usbserial.driver.UsbSerialProber;
import com.hoho.android.usbserial.util.SerialInputOutputManager;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// Radio por cable USB (OTG). El WebView no trae Web Serial: native.js lo imita encima de este plugin,
// que solo mueve bytes. Los chips serie (USB propio del ESP32/nRF52, CP210x, CH34x, FTDI) los lleva
// la librería usb-serial-for-android.
// Eventos "usb": { id, type: "data", data: base64 } y { id, type: "close", error }.
@CapacitorPlugin(name = "UsbSerial")
public class UsbSerialPlugin extends Plugin {
    private static final int WRITE_TIMEOUT_MS = 3000;

    private static class Conn {
        final UsbSerialPort port;
        SerialInputOutputManager io;
        Conn(UsbSerialPort port) { this.port = port; }
    }

    private final Map<Integer, Conn> conns = new ConcurrentHashMap<>();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    private UsbManager usb() { return (UsbManager) getContext().getSystemService(Context.USB_SERVICE); }

    // Radios enchufadas que la app no está usando ya.
    private List<UsbSerialDriver> free() {
        List<UsbSerialDriver> out = new ArrayList<>();
        for (UsbSerialDriver d : UsbSerialProber.getDefaultProber().findAllDrivers(usb())) {
            boolean used = d.getPorts().isEmpty();
            for (Conn c : conns.values()) if (c.port.getDevice().getDeviceId() == d.getDevice().getDeviceId()) used = true;
            if (!used) out.add(d);
        }
        return out;
    }

    private static String nameOf(UsbDevice d) {
        String n = d.getProductName();
        return n != null && !n.trim().isEmpty() ? n.trim() : String.format("USB %04x:%04x", d.getVendorId(), d.getProductId());
    }

    private static JSObject info(UsbDevice d) {
        JSObject r = new JSObject();
        r.put("deviceId", d.getDeviceId());
        r.put("vendorId", d.getVendorId());
        r.put("productId", d.getProductId());
        r.put("name", nameOf(d));
        return r;
    }

    // Elige la radio: si solo hay una enchufada, esa; si hay varias, se pregunta.
    @PluginMethod
    public void pick(PluginCall call) {
        final List<UsbSerialDriver> all = free();
        if (all.isEmpty()) { call.reject("no hay ninguna radio enchufada", "NO_DEVICE"); return; }
        if (all.size() == 1) { call.resolve(info(all.get(0).getDevice())); return; }
        final String[] names = new String[all.size()];
        for (int i = 0; i < names.length; i++) names[i] = nameOf(all.get(i).getDevice());
        getActivity().runOnUiThread(() -> new AlertDialog.Builder(getActivity())
            .setTitle("Elige la radio")
            .setItems(names, (dlg, i) -> call.resolve(info(all.get(i).getDevice())))
            .setOnCancelListener((dlg) -> call.reject("cancelado", "CANCELLED"))
            .show());
    }

    // La misma radio cambia de deviceId al desenchufarla o reiniciarse: entonces se busca por modelo.
    private UsbSerialDriver find(PluginCall call) {
        final int dev = call.getInt("deviceId", -1), vid = call.getInt("vendorId", -1), pid = call.getInt("productId", -1);
        UsbSerialDriver same = null;
        for (UsbSerialDriver d : free()) {
            if (d.getDevice().getDeviceId() == dev) return d;
            if (same == null && d.getDevice().getVendorId() == vid && d.getDevice().getProductId() == pid) same = d;
        }
        return same;
    }

    @PluginMethod
    public void present(PluginCall call) {
        JSObject r = new JSObject();
        r.put("present", find(call) != null);
        call.resolve(r);
    }

    @PluginMethod
    public void open(PluginCall call) {
        final UsbSerialDriver driver = find(call);
        if (driver == null) { call.reject("no hay ninguna radio enchufada", "NO_DEVICE"); return; }
        final UsbDevice device = driver.getDevice();
        if (usb().hasPermission(device)) { worker.execute(() -> openNow(call, driver)); return; }
        final Context ctx = getContext();
        final String action = ctx.getPackageName() + ".USB_PERMISSION." + call.getInt("id", 0);
        final BroadcastReceiver rx = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                ctx.unregisterReceiver(this);
                if (usb().hasPermission(device)) worker.execute(() -> openNow(call, driver));
                else call.reject("no has dado permiso para usar el USB", "DENIED");
            }
        };
        ContextCompat.registerReceiver(ctx, rx, new IntentFilter(action), ContextCompat.RECEIVER_NOT_EXPORTED);
        // Android añade el resultado a este aviso, por eso tiene que ser modificable (solo lo recibe esta app).
        final int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
        usb().requestPermission(device, PendingIntent.getBroadcast(ctx, 0, new Intent(action).setPackage(ctx.getPackageName()), flags));
    }

    private void openNow(PluginCall call, UsbSerialDriver driver) {
        final int id = call.getInt("id", 0);
        final UsbSerialPort port = driver.getPorts().get(0);
        try {
            UsbDeviceConnection link = usb().openDevice(driver.getDevice());
            if (link == null) throw new Exception("Android no deja abrir el USB");
            port.open(link);
            port.setParameters(call.getInt("baudRate", 115200), 8, UsbSerialPort.STOPBITS_1, UsbSerialPort.PARITY_NONE);
            // Primero DTR y luego RTS: al revés, las placas ESP32 se reinician.
            // Sin DTR, las radios con USB propio no envían nada.
            try { port.setDTR(true); port.setRTS(true); } catch (UnsupportedOperationException ignored) { }
        } catch (Exception e) {
            try { port.close(); } catch (Exception ignored) { }
            call.reject("no se pudo abrir el USB (" + e.getMessage() + ")");
            return;
        }
        final Conn c = new Conn(port);
        c.io = new SerialInputOutputManager(port, new SerialInputOutputManager.Listener() {
            @Override
            public void onNewData(byte[] data) {
                JSObject ev = new JSObject();
                ev.put("id", id);
                ev.put("type", "data");
                ev.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
                notifyListeners("usb", ev);
            }

            @Override
            public void onRunError(Exception e) { worker.execute(() -> lost(id, e)); }
        });
        c.io.setReadBufferSize(4096);
        conns.put(id, c);
        call.resolve();
        c.io.start();
    }

    private void lost(int id, Exception e) {
        if (!shut(id)) return; // la cerró la propia app
        JSObject ev = new JSObject();
        ev.put("id", id);
        ev.put("type", "close");
        ev.put("error", String.valueOf(e.getMessage()));
        notifyListeners("usb", ev);
    }

    private boolean shut(int id) {
        final Conn c = conns.remove(id);
        if (c == null) return false;
        c.io.stop();
        try { c.port.setRTS(false); c.port.setDTR(false); } catch (Exception ignored) { }
        try { c.port.close(); } catch (Exception ignored) { }
        return true;
    }

    @PluginMethod
    public void write(PluginCall call) {
        final int id = call.getInt("id", 0);
        final byte[] data = Base64.decode(call.getString("data", ""), Base64.DEFAULT);
        worker.execute(() -> {
            final Conn c = conns.get(id);
            if (c == null) { call.reject("USB cerrado"); return; }
            try {
                c.port.write(data, WRITE_TIMEOUT_MS);
                call.resolve();
            } catch (Exception e) {
                call.reject("error al escribir por USB: " + e.getMessage());
                lost(id, e);
            }
        });
    }

    @PluginMethod
    public void close(PluginCall call) {
        final int id = call.getInt("id", 0);
        worker.execute(() -> { shut(id); call.resolve(); });
    }

    @Override
    protected void handleOnDestroy() {
        for (Integer id : new ArrayList<>(conns.keySet())) shut(id);
        worker.shutdown();
    }
}
