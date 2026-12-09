package com.impactinformatique.apps;

import android.content.Context;
import android.content.res.AssetManager;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.io.File;
import java.util.concurrent.TimeUnit;

/**
 * (4.10.0) Va voir sur le site s'il existe des écrans plus récents, même
 * application fermée : à l'ouverture suivante, ils sont déjà là.
 * La logique est dans Ecrans ; ici, seulement ce qui tient à Android.
 */
public class MiseAJourEcrans extends Worker {

    private static final String NOM_TACHE = "mise-a-jour-ecrans";

    public MiseAJourEcrans(@NonNull Context contexte, @NonNull WorkerParameters parametres) {
        super(contexte, parametres);
    }

    /** Où les écrans téléchargés sont rangés : dans les fichiers privés de l'application. */
    static File racine(Context contexte) {
        return new File(contexte.getFilesDir(), "ecrans");
    }

    /** Le numéro de l'application installée — et donc des écrans qu'elle embarque. */
    @SuppressWarnings("deprecation")
    static int versionApplication(Context contexte) {
        try {
            return contexte.getPackageManager().getPackageInfo(contexte.getPackageName(), 0).versionCode;
        } catch (Exception e) {
            return Integer.MAX_VALUE; // dans le doute : les écrans embarqués, rien d'autre
        }
    }

    /** Une vérification, tout de suite (jamais sur le fil de l'écran). */
    static int verifier(Context contexte) {
        final AssetManager embarques = contexte.getApplicationContext().getAssets();
        return Ecrans.mettreAJour(racine(contexte), versionApplication(contexte),
                contexte.getString(R.string.ecrans_adresse),
                chemin -> embarques.open("www/" + chemin));
    }

    /** Toutes les six heures, quand il y a du réseau. */
    static void programmer(Context contexte) {
        Constraints contraintes = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();
        PeriodicWorkRequest demande = new PeriodicWorkRequest.Builder(
                MiseAJourEcrans.class, 6, TimeUnit.HOURS)
                .setConstraints(contraintes)
                .build();
        WorkManager.getInstance(contexte).enqueueUniquePeriodicWork(
                NOM_TACHE, ExistingPeriodicWorkPolicy.KEEP, demande);
    }

    @NonNull
    @Override
    public Result doWork() {
        try {
            verifier(getApplicationContext());
        } catch (Throwable e) { /* on réessaiera dans six heures */ }
        return Result.success();
    }
}
