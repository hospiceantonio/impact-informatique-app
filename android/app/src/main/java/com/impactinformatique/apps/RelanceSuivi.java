package com.impactinformatique.apps;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * (4.11.0) Le téléphone se rallume, ou BIZZOO Admin vient d'être mise à
 * jour : le suivi de position du livreur « disponible » repart sans qu'il
 * ait à rouvrir l'application. Sans effet si aucun suivi n'était demandé.
 * Déclaré pour BIZZOO Admin seulement (src/admin/AndroidManifest.xml).
 */
public class RelanceSuivi extends BroadcastReceiver {
    @Override
    public void onReceive(Context contexte, Intent intention) {
        if (intention == null || intention.getAction() == null) return;
        String action = intention.getAction();
        if (!Intent.ACTION_BOOT_COMPLETED.equals(action)
                && !Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) return;
        try {
            if (!contexte.getResources().getBoolean(R.bool.suivi_position)) return;
            ServiceSuiviPosition.relancer(contexte.getApplicationContext());
        } catch (Exception e) { /* la prochaine ouverture le relancera */ }
    }
}
