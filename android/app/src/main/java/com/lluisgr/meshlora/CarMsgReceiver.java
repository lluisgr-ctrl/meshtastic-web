package com.lluisgr.meshlora;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.RemoteInput;

// Recibe «Responder» (texto dictado en el coche o escrito en el aviso) y «Marcar como leído».
public class CarMsgReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        String key = intent.getStringExtra("key");
        if (key == null) return;
        if ("com.lluisgr.meshlora.REPLY".equals(intent.getAction())) {
            Bundle r = RemoteInput.getResultsFromIntent(intent);
            CharSequence t = r == null ? null : r.getCharSequence(CarMsgPlugin.KEY_REPLY);
            if (t == null || t.toString().trim().isEmpty()) return;
            String text = t.toString().trim();
            CarMsgPlugin.addOwn(ctx, key, text); // el aviso se actualiza (si no, se queda «enviando…»)
            CarMsgPlugin.emit("reply", key, text);
        } else if ("com.lluisgr.meshlora.READ".equals(intent.getAction())) {
            CarMsgPlugin.hist.remove(key);
            NotificationManagerCompat.from(ctx).cancel(key.hashCode());
            CarMsgPlugin.emit("read", key, null);
        }
    }
}
