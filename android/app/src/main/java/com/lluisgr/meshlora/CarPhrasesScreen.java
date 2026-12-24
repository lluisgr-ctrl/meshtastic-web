package com.lluisgr.meshlora;

import androidx.annotation.NonNull;
import androidx.car.app.CarContext;
import androidx.car.app.CarToast;
import androidx.car.app.Screen;
import androidx.car.app.model.Action;
import androidx.car.app.model.Header;
import androidx.car.app.model.ItemList;
import androidx.car.app.model.ListTemplate;
import androidx.car.app.model.Row;
import androidx.car.app.model.Template;
import org.json.JSONArray;
import org.json.JSONObject;

// Frases rápidas en el coche: eliges la frase y luego a quién va (sin dictar).
public class CarPhrasesScreen extends Screen {
    private final String phrase; // null = lista de frases; si no, lista de destinos para esta frase
    private final String toKey, toTitle; // si se sabe ya a quién va (Android Auto antiguo: tocar una conversación)

    public CarPhrasesScreen(@NonNull CarContext ctx, String phrase) { this(ctx, phrase, null, null); }

    public CarPhrasesScreen(@NonNull CarContext ctx, String phrase, String toKey, String toTitle) {
        super(ctx);
        this.phrase = phrase;
        this.toKey = toKey;
        this.toTitle = toTitle;
    }

    private void sendTo(String key, String title, String text) {
        CarMsgPlugin.emit("reply", key, text);
        CarMsgPlugin.addOwnToData(key, text);
        CarToast.makeText(getCarContext(), "Enviado a " + title, CarToast.LENGTH_SHORT).show();
        getScreenManager().popToRoot();
        CarChatsScreen.refresh();
    }

    private void pick(String t) {
        if (toKey != null) sendTo(toKey, toTitle, t);
        else getScreenManager().push(new CarPhrasesScreen(getCarContext(), t));
    }

    @NonNull
    @Override
    public Template onGetTemplate() {
        ItemList.Builder list = new ItemList.Builder();
        JSONObject d = CarMsgPlugin.convData;
        int n = 0;
        if (phrase == null) {
            // Primero las órdenes de nodo base (/test, /estado, /bat…), luego tus frases.
            JSONArray oc = d == null ? null : d.optJSONArray("cmds");
            for (int i = 0; oc != null && i < oc.length() && n < 20; i++, n++) {
                JSONObject o = oc.optJSONObject(i);
                if (o == null) continue;
                final String t = o.optString("c");
                list.addItem(new Row.Builder().setTitle(t).addText(o.optString("d", "")).setOnClickListener(() -> pick(t)).build());
            }
            JSONArray q = d == null ? null : d.optJSONArray("quick");
            for (int i = 0; q != null && i < q.length() && n < 24; i++, n++) {
                final String t = q.optString(i);
                list.addItem(new Row.Builder().setTitle(t).setOnClickListener(() -> pick(t)).build());
            }
            if (n == 0) list.setNoItemsMessage("No hay frases (se cambian en la app: 😀 › Editar)");
        } else {
            JSONArray cs = d == null ? null : d.optJSONArray("convs");
            for (int i = 0; cs != null && i < cs.length() && n < 10; i++, n++) {
                JSONObject c = cs.optJSONObject(i);
                if (c == null) continue;
                if (phrase.startsWith("/") && c.optBoolean("group", false)) { n--; continue; } // las órdenes van a un nodo, no a un canal
                final String key = c.optString("key"), title = c.optString("title", "?");
                list.addItem(new Row.Builder().setTitle(title).setOnClickListener(() -> sendTo(key, title, phrase)).build());
            }
            if (n == 0) list.setNoItemsMessage("No hay conversaciones");
        }
        String t = phrase != null ? "¿A quién? «" + phrase + "»" : toTitle != null ? "Para " + toTitle : "Órdenes y frases";
        if (getCarContext().getCarAppApiLevel() < 7)
            return new ListTemplate.Builder().setTitle(t).setHeaderAction(Action.BACK).setSingleList(list.build()).build();
        Header h = new Header.Builder().setStartHeaderAction(Action.BACK).setTitle(t).build();
        return new ListTemplate.Builder().setHeader(h).setSingleList(list.build()).build();
    }
}
