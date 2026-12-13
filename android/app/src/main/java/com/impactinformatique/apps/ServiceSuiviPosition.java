package com.impactinformatique.apps;

import android.Manifest;
import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

import org.json.JSONObject;

import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Scanner;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;

/**
 * La position du livreur pendant ses courses, même application fermée
 * (BIZZOO Admin). BIZZOO Personnel la montre sur « Localiser un livreur ».
 *
 * (3.70.0) ET QUAND IL EST LIBRE, S'IL S'EST DIT « DISPONIBLE » : la course
 * va d'abord au livreur le plus proche, encore faut-il savoir où il est. Le
 * service appelle « position_livreur », qui dit s'il faut continuer et si le
 * livreur est en course : en course, une position toutes les 20 secondes ;
 * libre, toutes les 3 minutes (la batterie compte). Une base d'avant (sans
 * « position_livreur ») : il revient à « position_en_course », comme avant.
 *
 * Le service tourne au premier plan (notification permanente « BIZZOO
 * suit votre position pendant vos courses »), comme l'exige Android pour
 * une localisation hors de l'écran. Il envoie la position toutes les
 * 20 secondes environ, et au moins toutes les 2 minutes s'il ne bouge
 * pas, à « position_en_course », avec un JETON DE SUIVI que la page lui
 * a donné : il ne tient pas la session du compte, et ce jeton ne permet
 * que cela. Quand la base répond « continuer : false » (plus de course),
 * ou refuse le jeton, il s'arrête de lui-même.
 *
 * (4.11.0) IL REPART TOUT SEUL. Jusqu'ici, dès qu'Android l'arrêtait — le
 * livreur balaie l'application, le téléphone économise sa batterie, il
 * redémarre —, le suivi était perdu jusqu'à la prochaine ouverture : le
 * jeton était effacé, et rien ne le relançait. Désormais le jeton RESTE
 * gardé tant que le livreur n'a pas dit « je ne suis plus disponible » (ou
 * que la base ne l'a pas dit), et le service est relancé :
 *   — par son alarme, toutes les 3 minutes ;
 *   — quand l'application est balayée des applications récentes ;
 *   — au rallumage du téléphone et après une mise à jour (RelanceSuivi) ;
 *   — par un signal silencieux du serveur, quand un livreur disponible ne
 *     donne plus de position (ServiceNotifications) — et par toute
 *     notification reçue.
 * Android n'accepte ces relances hors de l'écran que si le livreur a donné
 * la position « Toujours » et sorti l'application de l'économie de
 * batterie : l'écran des courses l'exige avant « Disponible ».
 */
public class ServiceSuiviPosition extends Service implements LocationListener {

    static final String EXTRA_URL = "bizzoo.suivi.url";
    static final String EXTRA_CLE = "bizzoo.suivi.cle";
    static final String EXTRA_JETON = "bizzoo.suivi.jeton";
    /* (3.70.0) Le réveil programmé : une alarme Android, qui réveille le
       téléphone même endormi (Doze), toutes les 3 minutes libre. */
    static final String ACTION_REVEIL = "bizzoo.suivi.reveil";
    private static final int NUMERO_INTERRUPTION = 7311;
    private static final String PREFERENCES = "bizzoo-suivi-position";
    private static final String CANAL = "suivi-position";
    private static final int NUMERO = 7310;
    private static final long INTERVALLE_MS = 20_000;
    private static final long BATTEMENT_MS = 120_000;
    private static final float DISTANCE_M = 15f;
    /* (3.70.0) Libre et disponible : plus rarement. */
    private static final long INTERVALLE_LIBRE_MS = 180_000;
    private static final float DISTANCE_LIBRE_M = 50f;

    private final ExecutorService envois = Executors.newSingleThreadExecutor();
    private final Handler horloge = new Handler(Looper.getMainLooper());
    private LocationManager localisation;
    private Location derniere;
    private long dernierEnvoi = 0;
    private String url = "";
    private String cle = "";
    private volatile String jeton = "";
    /* (3.70.0) Le service tourne-t-il vraiment ? La page le demande au pont
       (« suiviActif ») avant de croire qu'il n'y a rien à relancer. */
    static volatile boolean actif = false;
    /* Le jeton avec lequel il tourne : la page vérifie que c'est le sien. */
    static volatile String jetonActuel = "";
    /* (4.11.0) Le service en marche, pour lui passer un jeton neuf sans le
       relancer (la page, même cachée, peut ainsi le lui donner). */
    private static volatile ServiceSuiviPosition courant;
    private volatile boolean detruit = false;
    private volatile boolean arrete = false;
    /* (3.70.0) En course (rythme serré) ou libre et disponible (rythme lâche). */
    private volatile boolean enCourse = false;
    private volatile boolean ancienneBase = false;
    /* (3.75.0) Une base d'avant ne connaît pas « localisation » ni « age_s » :
       on renvoie alors la position sans eux. */
    private volatile boolean baseSansLocalisation = false;

    /** Démarrer (ou relancer avec un nouveau jeton) depuis la page. */
    static void demarrer(Context contexte, String url, String cle, String jeton) {
        Intent intention = new Intent(contexte, ServiceSuiviPosition.class)
                .putExtra(EXTRA_URL, url).putExtra(EXTRA_CLE, cle).putExtra(EXTRA_JETON, jeton);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) contexte.startForegroundService(intention);
        else contexte.startService(intention);
    }

    /**
     * (4.11.0) La page a obtenu un jeton neuf : on le garde, et le service
     * en marche s'en sert aussitôt — sans démarrage, donc même page cachée.
     */
    static void changerJeton(Context contexte, String nouveau) {
        if (nouveau == null || nouveau.isEmpty()) return;
        SharedPreferences prefs = contexte.getSharedPreferences(PREFERENCES, MODE_PRIVATE);
        if (prefs.getString(EXTRA_URL, "").isEmpty()) return;   // rien n'a jamais été demandé
        prefs.edit().putString(EXTRA_JETON, nouveau).apply();
        ServiceSuiviPosition service = courant;
        if (service != null) {
            service.jeton = nouveau;
            jetonActuel = nouveau;
        }
    }

    /** (4.11.0) Un suivi est-il demandé (le livreur est disponible ou en course) ? */
    static boolean voulu(Context contexte) {
        SharedPreferences prefs = contexte.getSharedPreferences(PREFERENCES, MODE_PRIVATE);
        return !prefs.getString(EXTRA_JETON, "").isEmpty() && !prefs.getString(EXTRA_URL, "").isEmpty();
    }

    /**
     * (4.11.0) Relancer un suivi qu'Android a arrêté : au rallumage, sur un
     * signal du serveur, sur une notification. Sans effet s'il tourne, ou si
     * rien n'est demandé. Android peut refuser hors de l'écran : on ne perd
     * alors rien, la prochaine occasion réessaiera.
     */
    static void relancer(Context contexte) {
        if (actif || !voulu(contexte)) return;
        /* Hors de l'écran, Android n'accepte un service de localisation que
           si la position est permise « Toujours » : sans elle, inutile
           d'essayer — l'écran des courses la réclame au livreur. */
        if (!MainActivity.auPremierPlan && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                && contexte.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                    != PackageManager.PERMISSION_GRANTED) return;
        try {
            Intent intention = new Intent(contexte, ServiceSuiviPosition.class).setAction(ACTION_REVEIL);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) contexte.startForegroundService(intention);
            else contexte.startService(intention);
        } catch (Exception e) { /* refusé hors de l'écran : la prochaine fois */ }
    }

    static void arreter(Context contexte) {
        contexte.getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit().clear().apply();
        /* (3.70.0) Le réveil programmé ne doit pas le relancer. */
        AlarmManager alarmes = (AlarmManager) contexte.getSystemService(Context.ALARM_SERVICE);
        if (alarmes != null) {
            try { alarmes.cancel(intentionReveil(contexte)); } catch (Exception e) { /* vide */ }
        }
        contexte.stopService(new Intent(contexte, ServiceSuiviPosition.class));
    }

    @Override
    public int onStartCommand(Intent intention, int drapeaux, int numero) {
        boolean reveil = intention != null && ACTION_REVEIL.equals(intention.getAction());
        /* Le réveil d'un service qui tourne : une position, et le prochain
           réveil. Rien d'autre à refaire. */
        if (reveil && actif && !arrete && !detruit && jeton != null && !jeton.isEmpty()) {
            reveiller();
            return START_STICKY;
        }
        /* Relancé hors de la page (Android, ou l'alarme après un arrêt) :
           si cela échoue, le livreur doit le savoir. */
        boolean relance = intention == null || reveil;
        arrete = false;
        SharedPreferences prefs = getSharedPreferences(PREFERENCES, MODE_PRIVATE);
        if (intention != null && intention.hasExtra(EXTRA_JETON)) {
            url = intention.getStringExtra(EXTRA_URL);
            cle = intention.getStringExtra(EXTRA_CLE);
            jeton = intention.getStringExtra(EXTRA_JETON);
            prefs.edit().putString(EXTRA_URL, url).putString(EXTRA_CLE, cle)
                    .putString(EXTRA_JETON, jeton).apply();
        } else {
            /* Relancé par Android après l'avoir arrêté : le jeton gardé. */
            url = prefs.getString(EXTRA_URL, "");
            cle = prefs.getString(EXTRA_CLE, "");
            jeton = prefs.getString(EXTRA_JETON, "");
        }
        if (url == null || url.isEmpty() || jeton == null || jeton.isEmpty()) {
            arreterTout(false, true);
            return START_NOT_STICKY;
        }
        if (!positionPermise()) {
            /* (4.11.0) La permission a été retirée : on ne peut rien suivre,
               mais le jeton reste — elle rendue, le suivi repartira. */
            arreterTout(relance, false);
            return START_NOT_STICKY;
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NUMERO, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NUMERO, notification());
            }
        } catch (Exception e) {
            /* Android refuse un service de localisation lancé hors de
               l'écran : le livreur en est prévenu, s'il ne l'a pas lancé
               lui-même. (4.11.0) Le jeton reste gardé : le prochain signal
               du serveur, ou la prochaine ouverture, le relancera. */
            arreterTout(relance, false);
            return START_NOT_STICKY;
        }
        actif = true;
        courant = this;
        jetonActuel = jeton;
        NotificationManager gestionnaire = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (gestionnaire != null) gestionnaire.cancel(NUMERO_INTERRUPTION);
        ecouter();
        /* Une première position tout de suite : celle qu'on connaît. */
        if (derniere != null) envoyer(derniere);
        return START_STICKY;
    }

    private boolean positionPermise() {
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    /** Les fournisseurs à écouter : en course, GPS et réseau ; libre, le
        réseau seul s'il est là (la batterie compte), le GPS sinon. */
    private String[] fournisseurs() {
        if (!enCourse && localisation != null && localisation.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
            return new String[]{LocationManager.NETWORK_PROVIDER};
        }
        return new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER};
    }

    @SuppressWarnings("MissingPermission")
    private void ecouter() {
        if (arrete || detruit) return;
        if (localisation == null) localisation = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (localisation == null) return;
        try {
            localisation.removeUpdates(this);
            for (String fournisseur : fournisseurs()) {
                if (localisation.isProviderEnabled(fournisseur)) {
                    localisation.requestLocationUpdates(fournisseur,
                            enCourse ? INTERVALLE_MS : INTERVALLE_LIBRE_MS,
                            enCourse ? DISTANCE_M : 0f, this, Looper.getMainLooper());
                }
            }
            plusRecente();
        } catch (SecurityException e) {
            arreterTout(true, false);
            return;
        }
        horloge.removeCallbacksAndMessages(null);
        horloge.post(battement);
        programmerReveil();
    }

    /** La position la plus récente que le téléphone connaît. */
    @SuppressWarnings("MissingPermission")
    private void plusRecente() {
        if (localisation == null) return;
        for (String fournisseur : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try {
                Location connue = localisation.getLastKnownLocation(fournisseur);
                if (connue != null && (derniere == null || connue.getTime() > derniere.getTime())) derniere = connue;
            } catch (Exception e) { /* fournisseur absent */ }
        }
    }

    /* (3.70.0) LE RÉVEIL. Un Handler ne compte pas le temps où le téléphone
       dort : écran éteint, immobile, plus rien ne partait. Une alarme
       Android, elle, le réveille — même en Doze (au plus toutes les 9 minutes
       alors, bien sous l'heure de fraîcheur de la cascade). Elle renvoie la
       dernière position connue : immobile, c'est la bonne, et la base sait
       qu'il est toujours là. */
    private void programmerReveil() {
        if (arrete || detruit) return;
        AlarmManager alarmes = (AlarmManager) getSystemService(ALARM_SERVICE);
        if (alarmes == null) return;
        long quand = SystemClock.elapsedRealtime() + (enCourse ? BATTEMENT_MS : INTERVALLE_LIBRE_MS);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                alarmes.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, quand, intentionReveil());
            } else {
                alarmes.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, quand, intentionReveil());
            }
        } catch (Exception e) { /* le battement de la page reste */ }
    }

    private PendingIntent intentionReveil() {
        return intentionReveil(this);
    }

    /* (4.11.0) « getForegroundService » : depuis Android 8, une alarme ne
       peut pas démarrer un service ordinaire quand l'application est
       fermée — l'alarme réveillait bien un service en marche, mais ne
       relançait jamais un service arrêté. */
    private static PendingIntent intentionReveil(Context contexte) {
        Intent reveil = new Intent(contexte, ServiceSuiviPosition.class);
        reveil.setAction(ACTION_REVEIL);
        int drapeaux = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            return PendingIntent.getForegroundService(contexte, NUMERO, reveil, drapeaux);
        }
        return PendingIntent.getService(contexte, NUMERO, reveil, drapeaux);
    }

    /** (4.11.0) Une alarme proche, pour repartir après un arrêt par Android. */
    private static void programmerRelance(Context contexte, long dansMs) {
        if (!voulu(contexte)) return;
        AlarmManager alarmes = (AlarmManager) contexte.getSystemService(Context.ALARM_SERVICE);
        if (alarmes == null) return;
        long quand = SystemClock.elapsedRealtime() + dansMs;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                alarmes.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, quand, intentionReveil(contexte));
            } else {
                alarmes.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, quand, intentionReveil(contexte));
            }
        } catch (Exception e) { /* le signal du serveur reste */ }
    }

    /* (4.11.0) LE LIVREUR BALAIE L'APPLICATION des applications récentes :
       sur bien des téléphones, le service part avec elle. On demande à
       repartir dans quelques secondes. */
    @Override
    public void onTaskRemoved(Intent intention) {
        if (!arrete) programmerRelance(getApplicationContext(), 5_000);
        super.onTaskRemoved(intention);
    }

    private void annulerReveil() {
        AlarmManager alarmes = (AlarmManager) getSystemService(ALARM_SERVICE);
        if (alarmes == null) return;
        try { alarmes.cancel(intentionReveil()); } catch (Exception e) { /* vide */ }
    }

    private void reveiller() {
        plusRecente();
        if (derniere != null && System.currentTimeMillis() - dernierEnvoi >= 20_000) envoyer(derniere);
        programmerReveil();
    }

    /* Immobile, le téléphone ne donne plus de position : on renvoie la
       dernière toutes les 2 minutes, ce qui dit aussi « toujours là » et
       demande à la base s'il reste une course. */
    private final Runnable battement = new Runnable() {
        @Override
        public void run() {
            long battement = enCourse ? BATTEMENT_MS : INTERVALLE_LIBRE_MS;
            if (derniere != null && System.currentTimeMillis() - dernierEnvoi >= battement - 1000) {
                envoyer(derniere);
            }
            horloge.postDelayed(this, battement);
        }
    };

    @Override
    public void onLocationChanged(Location position) {
        if (derniere != null && position.getAccuracy() > 200 && derniere.getAccuracy() < position.getAccuracy()
                && position.getTime() - derniere.getTime() < 60_000) {
            return;   // moins précise qu'une position récente : on la laisse
        }
        derniere = position;
        if (System.currentTimeMillis() - dernierEnvoi >= (enCourse ? INTERVALLE_MS : INTERVALLE_LIBRE_MS - 5_000)) {
            envoyer(position);
        }
    }

    @Override public void onStatusChanged(String fournisseur, int etat, Bundle extras) { }

    /* (3.75.0) LA LOCALISATION COUPÉE OU RALLUMÉE : la base le sait aussitôt
       (elle alerte BIZZOO si c'est pendant une course), et l'écoute reprend
       sur les fournisseurs revenus. */
    @Override public void onProviderEnabled(String fournisseur) { signalerLocalisation(); }
    @Override public void onProviderDisabled(String fournisseur) { signalerLocalisation(); }

    private void signalerLocalisation() {
        horloge.post(() -> {
            if (detruit || arrete) return;
            ecouter();
            envoyer(derniere != null ? derniere : new Location("aucune"));
        });
    }

    /** La localisation du téléphone est-elle allumée (GPS ou réseau) ? */
    private boolean localisationActive() {
        if (localisation == null) localisation = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (localisation == null) return true;
        try {
            return localisation.isProviderEnabled(LocationManager.GPS_PROVIDER)
                    || localisation.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
        } catch (Exception e) {
            return true;
        }
    }

    private void envoyer(final Location position) {
        if (detruit || arrete) return;
        dernierEnvoi = System.currentTimeMillis();
        /* Le réveil suivant, dès maintenant : si le téléphone se rendort
           avant la fin de cet envoi, la chaîne des réveils ne casse pas. */
        programmerReveil();
        final double lat = position.getLatitude();
        final double lng = position.getLongitude();
        final int precision = Math.round(position.getAccuracy());
        /* (3.75.0) L'état de la localisation, et l'âge de la position : le
           battement renvoie la dernière connue, qui peut dater. */
        final boolean active = localisationActive();
        final long ageS = position.getElapsedRealtimeNanos() > 0
                ? Math.max(0, (SystemClock.elapsedRealtimeNanos() - position.getElapsedRealtimeNanos()) / 1_000_000_000L)
                : 864_000L;
        /* (3.70.0) Le jeton de CET envoi : si la page en a donné un nouveau
           entre-temps, le refus de l'ancien ne coupe pas le service. */
        final String jetonEnvoye = jeton;
        /* Le processeur ne s'endort pas au milieu de l'envoi. */
        PowerManager energie = (PowerManager) getSystemService(POWER_SERVICE);
        final PowerManager.WakeLock eveil = energie == null ? null
                : energie.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "bizzoo:position");
        if (eveil != null) eveil.acquire(30_000);
        try {
            envois.execute(() -> {
            HttpURLConnection connexion = null;
            try {
                JSONObject corps = new JSONObject();
                corps.put("jeton", jetonEnvoye);
                corps.put("lat", lat);
                corps.put("lng", lng);
                corps.put("precision_m", precision);
                if (!ancienneBase && !baseSansLocalisation) {
                    corps.put("localisation", active);
                    corps.put("age_s", ageS);
                }
                connexion = (HttpURLConnection) new URL(url + "/rest/v1/rpc/"
                        + (ancienneBase ? "position_en_course" : "position_livreur")).openConnection();
                connexion.setRequestMethod("POST");
                connexion.setConnectTimeout(15_000);
                connexion.setReadTimeout(15_000);
                connexion.setDoOutput(true);
                connexion.setRequestProperty("apikey", cle);
                connexion.setRequestProperty("Content-Type", "application/json");
                try (OutputStream sortie = connexion.getOutputStream()) {
                    sortie.write(corps.toString().getBytes(StandardCharsets.UTF_8));
                }
                int statut = connexion.getResponseCode();
                if (statut == 404 && !ancienneBase && !baseSansLocalisation) {
                    /* (3.75.0) Base d'avant : « position_livreur » sans les deux
                       nouveaux champs. On renvoie tout de suite, sans eux. */
                    baseSansLocalisation = true;
                    horloge.post(() -> envoyer(position));
                    return;
                }
                if (statut == 404 && !ancienneBase) {
                    /* Base d'avant la 3.70.0 : pas de « position_livreur ». Elle
                       ne suit que les courses : même point, tout de suite, à
                       « position_en_course ». */
                    ancienneBase = true;
                    horloge.post(() -> { changerDeRythme(true); envoyer(position); });
                    return;
                }
                if (statut == 401 || statut == 403) {
                    /* Jeton expiré ou refusé : la page en redonnera un. Le
                       livreur le sait : sans cela, il se croirait disponible.
                       (4.11.0) Seul ce refus-là fait oublier le jeton : une
                       autre erreur (base occupée, limite) ne coupe rien. */
                    horloge.post(() -> { if (jetonEnvoye.equals(jeton)) arreterTout(true, true); });
                    return;
                }
                if (statut >= 200 && statut < 300) {
                    String reponse;
                    try (InputStream entree = connexion.getInputStream();
                         Scanner lecteur = new Scanner(entree, "UTF-8").useDelimiter("\\A")) {
                        reponse = lecteur.hasNext() ? lecteur.next() : "";
                    }
                    if (reponse.contains("\"continuer\": false") || reponse.contains("\"continuer\":false")) {
                        horloge.post(() -> { if (jetonEnvoye.equals(jeton)) arreterTout(false, true); });
                        return;
                    }
                    /* (3.70.0) En course, ou libre : le rythme et la notification suivent. */
                    final boolean course = ancienneBase
                            || reponse.contains("\"en_course\": true") || reponse.contains("\"en_course\":true");
                    horloge.post(() -> changerDeRythme(course));
                }
            } catch (Exception e) {
                /* Réseau absent : la prochaine position repartira. */
            } finally {
                if (connexion != null) connexion.disconnect();
                if (eveil != null && eveil.isHeld()) eveil.release();
            }
            });
        } catch (RejectedExecutionException e) {
            /* Service déjà arrêté : rien à envoyer. */
            if (eveil != null && eveil.isHeld()) eveil.release();
        }
    }

    /** (3.70.0) Passe du rythme « course » au rythme « libre », ou l'inverse. */
    private void changerDeRythme(boolean course) {
        if (detruit || arrete || course == enCourse) return;
        enCourse = course;
        NotificationManager gestionnaire = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (gestionnaire != null) gestionnaire.notify(NUMERO, notification());
        ecouter();
    }

    private Notification notification() {
        Notification.Builder constructeur;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager gestionnaire = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
            NotificationChannel canal = new NotificationChannel(CANAL, Textes.t(this, "Position pour les courses", "Location for deliveries"),
                    NotificationManager.IMPORTANCE_LOW);
            canal.setDescription(Textes.t(this, "Pendant vos courses, et tant que vous êtes disponible, BIZZOO voit où vous êtes "
                    + "pour vous proposer les courses les plus proches.",
                    "During your deliveries, and while you're available, BIZZOO sees where you are "
                    + "to offer you the nearest deliveries."));
            canal.setShowBadge(false);
            if (gestionnaire != null) gestionnaire.createNotificationChannel(canal);
            constructeur = new Notification.Builder(this, CANAL);
        } else {
            constructeur = new Notification.Builder(this).setPriority(Notification.PRIORITY_LOW);
        }
        Intent ouverture = new Intent(this, MainActivity.class);
        ouverture.putExtra(MainActivity.EXTRA_LIEN, "#/livraisons");
        ouverture.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int drapeaux = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        return constructeur
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(enCourse ? Textes.t(this, "Course en cours", "Delivery in progress")
                        : Textes.t(this, "Disponible pour les courses", "Available for deliveries"))
                .setContentText(enCourse
                        ? Textes.t(this, "BIZZOO suit votre position jusqu'à la fin de vos courses.",
                            "BIZZOO follows your location until your deliveries are done.")
                        : Textes.t(this, "BIZZOO vous propose les courses les plus proches. Livraisons → « Disponible » pour arrêter.",
                            "BIZZOO offers you the nearest deliveries. Deliveries → “Available” to stop."))
                .setContentIntent(PendingIntent.getActivity(this, NUMERO, ouverture, drapeaux))
                .setOngoing(true)
                .build();
    }

    /** (3.70.0) Le suivi s'est arrêté sans que le livreur le demande. */
    private void prevenirInterruption() {
        NotificationManager gestionnaire = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (gestionnaire == null) return;
        Notification.Builder constructeur = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CANAL) : new Notification.Builder(this);
        Intent ouverture = new Intent(this, MainActivity.class);
        ouverture.putExtra(MainActivity.EXTRA_LIEN, "#/livraisons");
        ouverture.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int drapeaux = PendingIntent.FLAG_UPDATE_CURRENT
                | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        gestionnaire.notify(NUMERO_INTERRUPTION, constructeur
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(Textes.t(this, "Position interrompue", "Location stopped"))
                .setContentText(Textes.t(this, "Ouvrez BIZZOO Admin pour rester disponible pour les courses.",
                        "Open BIZZOO Admin to stay available for deliveries."))
                .setContentIntent(PendingIntent.getActivity(this, NUMERO_INTERRUPTION, ouverture, drapeaux))
                .setAutoCancel(true)
                .build());
    }

    /**
     * (4.11.0) « oublier » : le suivi n'est plus demandé (le livreur n'est
     * plus disponible, la base refuse le jeton) — le jeton s'efface, plus
     * rien ne relancera. Sinon c'est Android qui empêche : le jeton reste,
     * et le suivi repartira à la première occasion.
     */
    private void arreterTout(boolean prevenir, boolean oublier) {
        if (detruit || arrete) return;
        arrete = true;
        actif = false;
        jetonActuel = "";
        if (courant == this) courant = null;
        annulerReveil();
        if (prevenir) prevenirInterruption();
        horloge.removeCallbacksAndMessages(null);
        if (localisation != null) {
            try { localisation.removeUpdates(this); } catch (Exception e) { /* vide */ }
        }
        if (oublier) getSharedPreferences(PREFERENCES, MODE_PRIVATE).edit().clear().apply();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        if (!arrete) {
            /* (4.11.0) Android détruit le service sans qu'on l'ait demandé :
               l'alarme n'est plus annulée, elle le relancera. */
            actif = false;
            jetonActuel = "";
            programmerRelance(getApplicationContext(), 30_000);
        }
        if (courant == this) courant = null;
        detruit = true;
        horloge.removeCallbacksAndMessages(null);
        NotificationManager gestionnaire = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (gestionnaire != null) gestionnaire.cancel(NUMERO);
        if (localisation != null) {
            try { localisation.removeUpdates(this); } catch (Exception e) { /* vide */ }
        }
        envois.shutdown();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intention) {
        return null;
    }
}
