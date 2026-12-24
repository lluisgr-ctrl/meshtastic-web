package com.lluisgr.meshlora;

import android.content.Intent;
import androidx.annotation.NonNull;
import androidx.car.app.CarAppService;
import androidx.car.app.Screen;
import androidx.car.app.Session;
import androidx.car.app.validation.HostValidator;

// App propia en la pantalla del coche (Android Auto): lista de conversaciones de la malla.
public class CarAppSvc extends CarAppService {
    // Diagnóstico: apunta cuándo Android Auto se conecta a la pantalla propia.
    static void mark(android.content.Context c, String k, long v) {
        c.getSharedPreferences("coche", 0).edit().putLong(k, v).apply();
    }

    @Override
    public void onCreate() { super.onCreate(); mark(this, "bind", System.currentTimeMillis()); }

    @NonNull
    @Override
    public HostValidator createHostValidator() {
        // La APK no viene de Google Play (se instala a mano): se acepta cualquier anfitrión.
        return HostValidator.ALLOW_ALL_HOSTS_VALIDATOR;
    }

    @NonNull
    @Override
    public Session onCreateSession() {
        return new Session() {
            @NonNull
            @Override
            public Screen onCreateScreen(@NonNull Intent intent) {
                mark(getCarContext(), "screen", System.currentTimeMillis());
                mark(getCarContext(), "api", getCarContext().getCarAppApiLevel());
                return new CarChatsScreen(getCarContext());
            }
        };
    }
}
