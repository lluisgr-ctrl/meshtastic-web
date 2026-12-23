package com.lluisgr.meshlora;

import android.content.Intent;
import androidx.annotation.NonNull;
import androidx.car.app.CarAppService;
import androidx.car.app.Screen;
import androidx.car.app.Session;
import androidx.car.app.validation.HostValidator;

// App propia en la pantalla del coche (Android Auto): lista de conversaciones de la malla.
public class CarAppSvc extends CarAppService {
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
                return new CarChatsScreen(getCarContext());
            }
        };
    }
}
