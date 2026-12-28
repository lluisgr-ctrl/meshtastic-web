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
    private final int[] pad = new int[4];
    private final Runnable applyPad = () -> {
        View c = findViewById(android.R.id.content);
        if (c != null && (c.getPaddingLeft() != pad[0] || c.getPaddingTop() != pad[1] || c.getPaddingRight() != pad[2] || c.getPaddingBottom() != pad[3]))
            c.setPadding(pad[0], pad[1], pad[2], pad[3]);
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(KeepAlivePlugin.class);
        registerPlugin(CarMsgPlugin.class);
        registerPlugin(NativeInputPlugin.class);
        registerPlugin(TcpSocketPlugin.class);
        registerPlugin(UsbSerialPlugin.class);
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
            final int l = bars.left, t = bars.top, r = bars.right, b = Math.max(bars.bottom, ime.bottom);
            // El teclado manda cambios a cada fotograma de su animación y al cambiar la barra de sugerencias:
            // redimensionar la web tantas veces dejaba la pantalla en blanco y descolocaba el cursor del teclado.
            // Se aplica solo el valor final (120 ms sin cambios) y solo si cambia.
            v.removeCallbacks(applyPad);
            pad[0] = l; pad[1] = t; pad[2] = r; pad[3] = b;
            v.postDelayed(applyPad, 120);
            return WindowInsetsCompat.CONSUMED; // la web ya no necesita sus propios márgenes (env(safe-area-inset-*) = 0)
        });
    }
}
