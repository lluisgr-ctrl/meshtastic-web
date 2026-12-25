package com.lluisgr.meshlora;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.text.InputType;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// Cuadro de escribir nativo de Android para el chat: con algunos teclados (SwiftKey) el cuadro de la web
// perdía el cursor y escribía al revés. Un EditText nativo funciona con cualquier teclado.
@CapacitorPlugin(name = "NativeInput")
public class NativeInputPlugin extends Plugin {
    @PluginMethod
    public void ask(PluginCall call) {
        final String text = call.getString("text", ""), hint = call.getString("hint", ""), title = call.getString("title", "");
        final String kind = call.getString("kind", "text"), ok = call.getString("ok", "Aceptar");
        final boolean multi = Boolean.TRUE.equals(call.getBoolean("multi", false));
        final Activity act = getActivity();
        act.runOnUiThread(() -> {
            final boolean[] done = { false };
            final AlertDialog[] dlg = { null };
            final EditText et = new EditText(act);
            et.setText(text);
            et.setHint(hint);
            if ("number".equals(kind)) et.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_SIGNED | InputType.TYPE_NUMBER_FLAG_DECIMAL);
            else if ("password".equals(kind)) et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
            else if (multi) { et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES); et.setMinLines(2); et.setMaxLines(6); }
            else { et.setInputType(InputType.TYPE_CLASS_TEXT); et.setSingleLine(true); }
            if (!multi) et.setOnEditorActionListener((v, id, ev) -> { if (dlg[0] != null) { finish(call, done, et, true); dlg[0].dismiss(); } return true; });
            et.setGravity(Gravity.TOP | Gravity.START);
            et.setSelection(text.length());
            // Colores fijos (el tema del sistema dejaba letra oscura sobre fondo oscuro).
            et.setTextColor(Color.WHITE);
            et.setHintTextColor(Color.parseColor("#8a9aa8"));
            et.setTextSize(18);
            et.setBackgroundTintList(ColorStateList.valueOf(Color.parseColor("#22c55e")));
            FrameLayout box = new FrameLayout(act);
            int p = (int) (18 * act.getResources().getDisplayMetrics().density);
            box.setPadding(p, p / 2, p, 0);
            box.addView(et);
            AlertDialog d = new AlertDialog.Builder(act, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle(title.isEmpty() ? null : title)
                .setView(box)
                .setPositiveButton(ok, (x, w) -> finish(call, done, et, true))
                .setNegativeButton("Cancelar", (x, w) -> finish(call, done, et, false))
                .setOnCancelListener((x) -> finish(call, done, et, false))
                .create();
            dlg[0] = d;
            if (d.getWindow() != null) {
                d.getWindow().setBackgroundDrawable(new ColorDrawable(Color.parseColor("#1b2530")));
                d.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE);
                d.getWindow().setGravity(Gravity.BOTTOM);
            }
            d.show();
            int green = Color.parseColor("#22c55e");
            if (d.getButton(AlertDialog.BUTTON_POSITIVE) != null) d.getButton(AlertDialog.BUTTON_POSITIVE).setTextColor(green);
            if (d.getButton(AlertDialog.BUTTON_NEGATIVE) != null) d.getButton(AlertDialog.BUTTON_NEGATIVE).setTextColor(Color.parseColor("#c7d2de"));
            android.widget.TextView tt = d.findViewById(android.R.id.title);
            if (tt == null) tt = d.findViewById(act.getResources().getIdentifier("alertTitle", "id", "android"));
            if (tt != null) tt.setTextColor(Color.WHITE);
            et.requestFocus();
        });
    }

    private void finish(PluginCall call, boolean[] done, EditText et, boolean send) {
        if (done[0]) return;
        done[0] = true;
        JSObject r = new JSObject();
        r.put("text", et.getText().toString());
        r.put("send", send);
        call.resolve(r);
    }
}
