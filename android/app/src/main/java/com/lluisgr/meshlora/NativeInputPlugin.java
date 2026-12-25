package com.lluisgr.meshlora;

import android.app.Activity;
import android.app.AlertDialog;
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
        final Activity act = getActivity();
        act.runOnUiThread(() -> {
            final boolean[] done = { false };
            final EditText et = new EditText(act);
            et.setText(text);
            et.setHint(hint);
            et.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
            et.setMinLines(2);
            et.setMaxLines(6);
            et.setGravity(Gravity.TOP | Gravity.START);
            et.setSelection(text.length());
            FrameLayout box = new FrameLayout(act);
            int p = (int) (18 * act.getResources().getDisplayMetrics().density);
            box.setPadding(p, p / 2, p, 0);
            box.addView(et);
            AlertDialog d = new AlertDialog.Builder(act, android.R.style.Theme_DeviceDefault_Dialog_Alert)
                .setTitle(title.isEmpty() ? null : title)
                .setView(box)
                .setPositiveButton("Enviar", (x, w) -> finish(call, done, et, true))
                .setNegativeButton("Cancelar", (x, w) -> finish(call, done, et, false))
                .setOnCancelListener((x) -> finish(call, done, et, false))
                .create();
            if (d.getWindow() != null) {
                d.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE);
                d.getWindow().setGravity(Gravity.BOTTOM);
            }
            d.show();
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
