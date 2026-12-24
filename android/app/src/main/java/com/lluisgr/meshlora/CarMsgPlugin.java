package com.lluisgr.meshlora;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import androidx.core.app.RemoteInput;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

// Avisos de mensajes en el formato de mensajería de Android (MessagingStyle + Responder + Marcar como leído).
// Con este formato Android Auto lee los mensajes en voz alta en el coche y deja contestar dictando.
// La respuesta llega a CarMsgReceiver, que la pasa a la web (evento "reply") para mandarla por la radio.
@CapacitorPlugin(name = "CarMsg")
public class CarMsgPlugin extends Plugin {
    static final String CH = "mensajes_coche";
    static final String KEY_REPLY = "respuesta";
    static CarMsgPlugin inst;
    static final List<JSObject> pending = new ArrayList<>();
    // Por conversación: últimos mensajes { remitente (null = tú), texto, hora }.
    static final Map<String, List<Object[]>> hist = new HashMap<>();
    static final Map<String, String[]> info = new HashMap<>(); // key -> { título, grupo "1"/"0", mi nombre }
    // Lo que se ve en la pantalla del coche: { me, online, convs: [{ key, title, group, msgs: [{ sender, text, time, read, mine }] }] }
    static volatile org.json.JSONObject convData;

    static volatile int carType = 0; // 0 = sin coche, 1 = coche con Android nativo, 2 = Android Auto (proyección)

    @Override
    public void load() {
        inst = this;
        channel(getContext());
        final Context ctx = getContext();
        new android.os.Handler(android.os.Looper.getMainLooper()).post(() -> {
            try { new androidx.car.app.connection.CarConnection(ctx).getType().observeForever(t -> carType = t == null ? 0 : t); } catch (Exception e) { /* nada */ }
        });
    }

    // Diagnóstico para la app: ¿hay coche conectado? ¿avisos permitidos?
    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("car", carType);
        r.put("notif", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        android.content.SharedPreferences sp = getContext().getSharedPreferences("coche", 0);
        r.put("bind", sp.getLong("bind", 0));
        r.put("screen", sp.getLong("screen", 0));
        r.put("api", sp.getLong("api", 0));
        call.resolve(r);
    }

    // Aviso de prueba (para ver si llega al coche sin esperar un mensaje de la malla).
    @PluginMethod
    public void test(PluginCall call) {
        String key = "0|prueba";
        info.put(key, new String[] { "Prueba", "0", "Tú" });
        List<Object[]> l = new ArrayList<>();
        l.add(new Object[] { "Mesh LoRa", "Mensaje de prueba: si lo oyes en el coche, funciona.", System.currentTimeMillis() });
        hist.put(key, l);
        post(getContext(), key, false);
        call.resolve();
    }

    static void channel(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel c = new NotificationChannel(CH, "Mensajes de la malla", NotificationManager.IMPORTANCE_HIGH);
            c.setDescription("Mensajes recibidos (también en Android Auto)");
            ctx.getSystemService(NotificationManager.class).createNotificationChannel(c);
        }
    }

    @PluginMethod
    public void notify(PluginCall call) {
        String key = call.getString("key", "");
        info.put(key, new String[] { call.getString("conv", "Mesh LoRa"), call.getBoolean("group", false) ? "1" : "0", call.getString("me", "Tú") });
        List<Object[]> l = hist.get(key);
        if (l == null) hist.put(key, l = new ArrayList<>());
        l.add(new Object[] { call.getString("sender", "?"), call.getString("text", ""), System.currentTimeMillis() });
        while (l.size() > 8) l.remove(0);
        post(getContext(), key, false);
        call.resolve();
    }

    @PluginMethod
    public void clear(PluginCall call) {
        String key = call.getString("key", "");
        hist.remove(key);
        NotificationManagerCompat.from(getContext()).cancel(key.hashCode());
        call.resolve();
    }

    @PluginMethod
    public void setConversations(PluginCall call) {
        convData = call.getData();
        CarChatsScreen.refresh();
        call.resolve();
    }

    // Tras responder desde el coche, la respuesta se ve ya en la lista (antes de que la web la confirme).
    static void addOwnToData(String key, String text) {
        try {
            org.json.JSONObject d = convData;
            org.json.JSONArray cs = d == null ? null : d.optJSONArray("convs");
            for (int i = 0; cs != null && i < cs.length(); i++) {
                org.json.JSONObject c = cs.getJSONObject(i);
                if (!key.equals(c.optString("key"))) continue;
                org.json.JSONArray ms = c.optJSONArray("msgs");
                if (ms == null) c.put("msgs", ms = new org.json.JSONArray());
                org.json.JSONObject m = new org.json.JSONObject();
                m.put("text", text + " (enviando…)"); m.put("mine", true); m.put("read", true); m.put("time", System.currentTimeMillis());
                ms.put(m);
            }
        } catch (Exception e) { /* nada */ }
    }

    // Respuestas/lecturas hechas con la web aún sin cargar: la web las recoge al arrancar.
    @PluginMethod
    public void takePending(PluginCall call) {
        JSArray a = new JSArray();
        synchronized (pending) { for (JSObject o : pending) a.put(o); pending.clear(); }
        JSObject r = new JSObject();
        r.put("events", a);
        call.resolve(r);
    }

    static void emit(String type, String key, String text) {
        JSObject o = new JSObject();
        o.put("type", type);
        o.put("key", key);
        if (text != null) o.put("text", text);
        if (inst != null && inst.hasListeners("car")) inst.notifyListeners("car", o);
        else synchronized (pending) { pending.add(o); }
    }

    static void addOwn(Context ctx, String key, String text) {
        List<Object[]> l = hist.get(key);
        if (l == null) return;
        l.add(new Object[] { null, text, System.currentTimeMillis() });
        while (l.size() > 8) l.remove(0);
        post(ctx, key, true);
    }

    static void post(Context ctx, String key, boolean silent) {
        List<Object[]> l = hist.get(key);
        String[] in = info.get(key);
        if (l == null || l.isEmpty() || in == null) return;
        channel(ctx);
        int id = key.hashCode();
        boolean group = "1".equals(in[1]);
        Person me = new Person.Builder().setName(in[2]).setKey("yo").build();
        NotificationCompat.MessagingStyle st = new NotificationCompat.MessagingStyle(me);
        if (group) st.setConversationTitle(in[0]);
        st.setGroupConversation(group);
        for (Object[] m : l) {
            Person p = m[0] == null ? null : new Person.Builder().setName((String) m[0]).setKey((String) m[0]).build();
            st.addMessage(new NotificationCompat.MessagingStyle.Message((String) m[1], (Long) m[2], p));
        }
        int mut = Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0;
        Intent ri = new Intent(ctx, CarMsgReceiver.class).setAction("com.lluisgr.meshlora.REPLY").putExtra("key", key);
        PendingIntent rpi = PendingIntent.getBroadcast(ctx, id, ri, PendingIntent.FLAG_UPDATE_CURRENT | mut);
        RemoteInput input = new RemoteInput.Builder(KEY_REPLY).setLabel("Responder").build();
        NotificationCompat.Action reply = new NotificationCompat.Action.Builder(R.drawable.ic_stat_mesh, "Responder", rpi)
            .addRemoteInput(input).setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY).setShowsUserInterface(false).build();
        Intent mi = new Intent(ctx, CarMsgReceiver.class).setAction("com.lluisgr.meshlora.READ").putExtra("key", key);
        PendingIntent mpi = PendingIntent.getBroadcast(ctx, id + 1, mi, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Action read = new NotificationCompat.Action.Builder(R.drawable.ic_stat_mesh, "Marcar como leído", mpi)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_MARK_AS_READ).setShowsUserInterface(false).build();
        Intent open = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        PendingIntent opi = open == null ? null : PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, CH)
            .setSmallIcon(R.drawable.ic_stat_mesh)
            .setStyle(st)
            .addAction(reply)
            .addInvisibleAction(read)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setOnlyAlertOnce(silent)
            .setSilent(silent)
            .setAutoCancel(true);
        if (opi != null) b.setContentIntent(opi);
        // Sin "notification" en automotive_app_desc el coche solo enseña avisos con CarAppExtender (aviso emergente).
        Object[] lastM = l.get(l.size() - 1);
        String who = lastM[0] == null ? "Tú" : (String) lastM[0];
        b.extend(new androidx.car.app.notification.CarAppExtender.Builder()
            .setContentTitle(group ? in[0] : who)
            .setContentText((group ? who + ": " : "") + lastM[1])
            .setSmallIcon(R.drawable.ic_stat_mesh)
            .setImportance(androidx.core.app.NotificationManagerCompat.IMPORTANCE_HIGH)
            .build());
        try { NotificationManagerCompat.from(ctx).notify(id, b.build()); } catch (SecurityException e) { /* sin permiso de avisos */ }
    }
}
