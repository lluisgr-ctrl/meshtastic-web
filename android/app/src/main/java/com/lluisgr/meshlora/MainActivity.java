package com.lluisgr.meshlora;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import androidx.activity.EdgeToEdge;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(KeepAlivePlugin.class);
        registerPlugin(CarMsgPlugin.class);
        super.onCreate(savedInstanceState);
        // Android 15+ obliga a dibujar de borde a borde: la web quedaba debajo de la barra de estado
        // (arriba) y de la de navegación (abajo). Se deja el borde a borde, pero el contenido se separa
        // de las barras, del recorte de la cámara y del teclado con márgenes calculados aquí.
        EdgeToEdge.enable(this);
        View content = findViewById(android.R.id.content);
        content.setBackgroundColor(Color.parseColor("#0f1720")); // color de fondo de la app bajo las barras
        WindowCompat.getInsetsController(getWindow(), content).setAppearanceLightStatusBars(false);
        WindowCompat.getInsetsController(getWindow(), content).setAppearanceLightNavigationBars(false);
        ViewCompat.setOnApplyWindowInsetsListener(content, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            return WindowInsetsCompat.CONSUMED; // la web ya no necesita sus propios márgenes (env(safe-area-inset-*) = 0)
        });
    }
}
