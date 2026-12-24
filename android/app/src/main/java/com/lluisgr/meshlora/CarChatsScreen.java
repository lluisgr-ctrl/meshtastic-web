package com.lluisgr.meshlora;

import android.os.Handler;
import android.os.Looper;
import androidx.annotation.NonNull;
import androidx.car.app.CarContext;
import androidx.car.app.Screen;
import androidx.car.app.model.Action;
import androidx.car.app.model.ActionStrip;
import androidx.car.app.model.Row;
import androidx.car.app.messaging.model.CarMessage;
import androidx.car.app.model.CarText;
import androidx.car.app.messaging.model.ConversationCallback;
import androidx.car.app.messaging.model.ConversationItem;
import androidx.car.app.model.Header;
import androidx.car.app.model.ItemList;
import androidx.car.app.model.ListTemplate;
import androidx.car.app.model.Template;
import androidx.core.app.Person;
import androidx.lifecycle.DefaultLifecycleObserver;
import androidx.lifecycle.LifecycleOwner;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

// Pantalla del coche: conversaciones (canales y contactos) con sus últimos mensajes.
// Los datos los manda la web (CarMsgPlugin.setConversations); leer y responder vuelven a la web.
public class CarChatsScreen extends Screen {
    static CarChatsScreen live, liveFavs;
    private static final Handler ui = new Handler(Looper.getMainLooper());
    private long lastInv = 0;
    private boolean invPending = false;

    private final boolean favs; // true = pantalla ⭐ Favoritos

    public CarChatsScreen(@NonNull CarContext ctx) { this(ctx, false); }

    public CarChatsScreen(@NonNull CarContext ctx, boolean favs) {
        super(ctx);
        this.favs = favs;
        getLifecycle().addObserver(new DefaultLifecycleObserver() {
            @Override public void onCreate(@NonNull LifecycleOwner o) { if (CarChatsScreen.this.favs) liveFavs = CarChatsScreen.this; else live = CarChatsScreen.this; }
            @Override public void onDestroy(@NonNull LifecycleOwner o) { if (live == CarChatsScreen.this) live = null; if (liveFavs == CarChatsScreen.this) liveFavs = null; }
        });
    }

    // Repintar como mucho cada 600 ms (Google pide no refrescar más a menudo).
    static void refresh() { refreshOne(false); refreshOne(true); }

    private static void refreshOne(boolean f) {
        ui.post(() -> {
            CarChatsScreen s = f ? liveFavs : live;
            if (s == null || s.invPending) return;
            long wait = Math.max(0, 600 - (System.currentTimeMillis() - s.lastInv));
            s.invPending = true;
            ui.postDelayed(() -> { s.invPending = false; s.lastInv = System.currentTimeMillis(); s.invalidate(); }, wait);
        });
    }

    @NonNull
    @Override
    public Template onGetTemplate() {
        // Android Auto abre su vista de avisos (no la nuestra) si la app se declara de mensajería,
        // así que la app va como categoría POI y usa siempre filas normales.
        if (true) return oldTemplate();
        ItemList.Builder list = new ItemList.Builder();
        JSONObject data = CarMsgPlugin.convData;
        String myName = data == null ? "Tú" : data.optString("me", "Tú");
        Person me = new Person.Builder().setName(myName).setKey("yo").build();
        int n = 0;
        // Android Auto con pantalla de mensajería no enseña la cabecera: batería, Frases y Favoritos van como filas arriba.
        if (!favs) {
            String st0 = data == null ? "" : data.optString("status", "");
            String head = data != null && data.optBoolean("online", false) ? myName + (st0.isEmpty() ? "" : " · " + st0) : "Mesh LoRa · sin radio";
            list.addItem(new Row.Builder().setTitle(head).addText("⚡ Toca para órdenes y frases")
                .setOnClickListener(() -> getScreenManager().push(new CarPhrasesScreen(getCarContext(), null))).build());
            list.addItem(new Row.Builder().setTitle("⭐ Favoritos").addText("Elige uno para escribirle")
                .setOnClickListener(() -> getScreenManager().push(new CarChatsScreen(getCarContext(), true))).build());
        }
        if (data != null) {
            JSONArray convs = data.optJSONArray(favs ? "favs" : "convs");
            for (int i = 0; convs != null && i < convs.length() && n < 10; i++) {
                JSONObject c = convs.optJSONObject(i);
                if (c == null) continue;
                JSONArray msgs = c.optJSONArray("msgs");
                List<CarMessage> cm = new ArrayList<>();
                for (int j = 0; msgs != null && j < msgs.length(); j++) {
                    JSONObject m = msgs.optJSONObject(j);
                    if (m == null) continue;
                    CarMessage.Builder mb = new CarMessage.Builder()
                        .setBody(CarText.create(m.optString("text", "")))
                        .setReceivedTimeEpochMillis(m.optLong("time", System.currentTimeMillis()))
                        .setRead(m.optBoolean("read", true));
                    if (!m.optBoolean("mine", false)) {
                        String snd = m.optString("sender", "?");
                        mb.setSender(new Person.Builder().setName(snd).setKey(snd).build());
                    } else mb.setSender(me);
                    cm.add(mb.build());
                }
                if (cm.isEmpty()) continue;
                final String key = c.optString("key");
                ConversationItem.Builder b = new ConversationItem.Builder(key, CarText.create(c.optString("title", "?")), me, cm,
                    new ConversationCallback() {
                        @Override public void onMarkAsRead() { CarMsgPlugin.emit("read", key, null); }
                        @Override public void onTextReply(@NonNull String text) {
                            CarMsgPlugin.emit("reply", key, text);
                            CarMsgPlugin.addOwnToData(key, text);
                            refresh();
                        }
                    });
                b.setGroupConversation(c.optBoolean("group", false));
                list.addItem(b.build());
                n++;
            }
        }
        if (n == 0 && favs) list.setNoItemsMessage(data == null
            ? "Abre Mesh LoRa en el móvil y conecta la radio"
            : favs ? "No tienes favoritos (márcalos con ☆ en la ficha del nodo)" : "Aún no hay mensajes");
        String st = data == null ? "" : data.optString("status", "");
        String title = data != null && data.optBoolean("online", false) ? myName + (st.isEmpty() ? "" : " · " + st) : "Mesh LoRa · sin radio";
        Header header = favs
            ? new Header.Builder().setStartHeaderAction(Action.BACK).setTitle("⭐ Favoritos").build()
            : new Header.Builder().setStartHeaderAction(Action.APP_ICON).setTitle(title)
                .addEndHeaderAction(new Action.Builder().setTitle("⭐ Favoritos")
                    .setOnClickListener(() -> getScreenManager().push(new CarChatsScreen(getCarContext(), true))).build())
                .addEndHeaderAction(new Action.Builder().setTitle("Frases")
                    .setOnClickListener(() -> getScreenManager().push(new CarPhrasesScreen(getCarContext(), null))).build())
                .build();
        return new ListTemplate.Builder().setHeader(header).setSingleList(list.build()).build();
    }

    static String headTitle(JSONObject data) {
        String myName = data == null ? "Tú" : data.optString("me", "Tú");
        String st = data == null ? "" : data.optString("status", "");
        return data != null && data.optBoolean("online", false) ? myName + (st.isEmpty() ? "" : " · " + st) : "Mesh LoRa · sin radio";
    }

    // Android Auto antiguo (sin plantillas de conversación): filas con el último mensaje; al tocar, frases para contestar.
    private Template oldTemplate() {
        ItemList.Builder list = new ItemList.Builder();
        JSONObject data = CarMsgPlugin.convData;
        int n = 0;
        if (!favs) {
            list.addItem(new Row.Builder().setTitle("⚡ Órdenes y frases").addText(headTitle(data))
                .setOnClickListener(() -> getScreenManager().push(new CarPhrasesScreen(getCarContext(), null))).build());
            list.addItem(new Row.Builder().setTitle("⭐ Favoritos").addText("Elige uno para escribirle")
                .setOnClickListener(() -> getScreenManager().push(new CarChatsScreen(getCarContext(), true))).build());
        }
        JSONArray convs = data == null ? null : data.optJSONArray(favs ? "favs" : "convs");
        for (int i = 0; convs != null && i < convs.length() && n < 10; i++) {
            JSONObject c = convs.optJSONObject(i);
            if (c == null) continue;
            JSONArray msgs = c.optJSONArray("msgs");
            JSONObject last = msgs == null || msgs.length() == 0 ? null : msgs.optJSONObject(msgs.length() - 1);
            final String key = c.optString("key"), title = c.optString("title", "?");
            Row.Builder r = new Row.Builder().setTitle(title)
                .setOnClickListener(() -> getScreenManager().push(new CarPhrasesScreen(getCarContext(), null, key, title)));
            if (last != null) r.addText((last.optBoolean("mine", false) ? "Tú" : last.optString("sender", "?")) + ": " + last.optString("text", ""));
            list.addItem(r.build());
            n++;
        }
        if (n == 0 && favs) list.setNoItemsMessage(data == null ? "Abre Mesh LoRa en el móvil y conecta la radio" : "No tienes favoritos (márcalos con ☆ en la ficha del nodo)");
        if (favs) return new ListTemplate.Builder().setTitle("⭐ Favoritos").setHeaderAction(Action.BACK).setSingleList(list.build()).build();
        ActionStrip strip = new ActionStrip.Builder()
            .addAction(new Action.Builder().setTitle("⭐").setOnClickListener(() -> getScreenManager().push(new CarChatsScreen(getCarContext(), true))).build())
            .addAction(new Action.Builder().setTitle("Frases")
            .setOnClickListener(() -> getScreenManager().push(new CarPhrasesScreen(getCarContext(), null))).build()).build();
        return new ListTemplate.Builder().setTitle(headTitle(data)).setHeaderAction(Action.APP_ICON).setActionStrip(strip).setSingleList(list.build()).build();
    }
}
