package com.impactinformatique.apps;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.pm.PackageManager;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.GeolocationPermissions;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.exifinterface.media.ExifInterface;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;

/**
 * Coquille Android des applications BIZZOO :
 * la WebView charge les fichiers embarqués (assets/www) et
 * délègue au téléphone les liens externes (WhatsApp, appels…),
 * la prise de photos et l'enregistrement des sauvegardes.
 *
 * Les fichiers sont servis directement depuis les assets par
 * shouldInterceptRequest : une adresse appassets.androidx.dev
 * ne part JAMAIS sur le réseau (ce domaine ne répond pas).
 */
public class MainActivity extends Activity {

    private static final String ORIGINE = "https://appassets.androidx.dev";
    private static final String PAGE_ACCUEIL = ORIGINE + "/assets/www/index.html";
    /* L'application vendeur, quand on veut y sauter depuis celle-ci.
       Sur Android 11 et au-delà, une application ne VOIT pas les autres
       sans les avoir déclarées dans « queries » : sans cette
       déclaration, le système répond que rien n'est installé, même
       quand l'app est là. C'est dans AndroidManifest.xml. */
    private static final String PAQUET_ADMIN = "com.impactinformatique.admin";

    private static final int CODE_CHOIX_FICHIER = 41;
    private static final int CODE_POSITION = 42;
    private static final int CODE_NOTIFICATIONS = 43;
    private static final int CODE_SUIVI = 44;
    /* (3.70.0) La position « Toujours », pour le livreur disponible. */
    private static final int CODE_POSITION_TOUJOURS = 45;
    /* Le suivi demandé par la page, en attendant l'autorisation de position. */
    private String[] suiviEnAttente;

    /* (3.65.0) La page à ouvrir quand on touche une notification de
       course ou de commande (« #/livraisons », « #/commandes/… »). */
    static final String EXTRA_LIEN = "bizzoo.lien";
    /* L'application est-elle à l'écran ? Alors elle sonne elle-même, et
       la notification push n'a pas à sonner une seconde fois. */
    static volatile boolean auPremierPlan = false;
    private String lienEnAttente;
    private boolean pageChargee = false;

    /* (4.10.0) Les écrans téléchargés depuis le site (voir Ecrans) : le
       dossier servi à la place des écrans embarqués, ou null. Choisi à
       l'ouverture, jamais changé en cours de route sans recharger la page. */
    private volatile File dossierEcrans;
    private volatile int versionEcrans;
    private long derniereVerification;
    private long quitteLe;
    /* Revenu après une demi-heure d'absence : les écrans neufs se posent. */
    private static final long ABSENCE_POUR_RECHARGER = 30L * 60 * 1000;
    private static final long ENTRE_DEUX_VERIFICATIONS = 30L * 60 * 1000;

    private WebView vueWeb;
    private ValueCallback<Uri[]> rappelChoixFichier;
    private Uri photoEnCours;
    private String origineposition;
    private GeolocationPermissions.Callback rappelPosition;

    @Override
    protected void onCreate(Bundle etat) {
        super.onCreate(etat);

        FrameLayout racine = new FrameLayout(this);
        racine.setBackgroundColor(ContextCompat.getColor(this, R.color.fond_demarrage));
        vueWeb = new WebView(this);
        vueWeb.setBackgroundColor(Color.TRANSPARENT);
        racine.addView(vueWeb, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(racine);

        /* Plein écran : ni barre d'état ni barre de navigation, l'application
           occupe tout l'écran. Un glissement depuis un bord les ramène le
           temps de s'en servir. */
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        passerEnPleinEcran();

        /* Ce qui reste à contourner : l'encoche de l'appareil photo, et le
           clavier quand il s'ouvre sur un formulaire. */
        ViewCompat.setOnApplyWindowInsetsListener(racine, (v, insets) -> {
            Insets bords = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout()
                    | WindowInsetsCompat.Type.ime());
            vueWeb.setPadding(bords.left, bords.top, bords.right, bords.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        WebSettings reglages = vueWeb.getSettings();
        reglages.setJavaScriptEnabled(true);
        reglages.setDomStorageEnabled(true);
        reglages.setAllowFileAccess(false);
        reglages.setAllowContentAccess(false);
        reglages.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        reglages.setGeolocationEnabled(true);

        vueWeb.addJavascriptInterface(new PontAndroid(), "AndroidPont");

        vueWeb.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView vue, WebResourceRequest requete) {
                Uri url = requete.getUrl();
                if (url == null || !"https".equals(url.getScheme())
                        || !"appassets.androidx.dev".equals(url.getAuthority())) {
                    return null; // vraie requête réseau (base Supabase, photos…)
                }
                String chemin = url.getPath() == null ? "" : url.getPath();
                /* Accepte les deux formes d'adresse : /assets/www/… et /www/… */
                if (chemin.startsWith("/assets/")) chemin = chemin.substring("/assets/".length());
                else if (chemin.startsWith("/")) chemin = chemin.substring(1);
                /* (4.10.0) Des écrans plus récents sont rangés dans le
                   téléphone : ce sont eux qu'on sert, et eux seuls —
                   jamais un mélange avec les écrans embarqués. */
                final File dossier = dossierEcrans;
                WebResourceResponse reponse = dossier != null
                        ? reponseDepuisEcrans(dossier, chemin) : reponseDepuisAssets(chemin);
                if (reponse != null) return reponse;
                /* Introuvable : réponse 404 claire, jamais le réseau. */
                byte[] corps = ("<!doctype html><meta charset=\"utf-8\"><title>Introuvable</title>" +
                        "<p>Fichier absent de l'application : " + chemin + "</p>")
                        .getBytes(StandardCharsets.UTF_8);
                return new WebResourceResponse("text/html", "utf-8", 404, "Not Found",
                        new HashMap<String, String>(), new ByteArrayInputStream(corps));
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView vue, WebResourceRequest requete) {
                Uri url = requete.getUrl();
                if (url.toString().startsWith(ORIGINE)) return false;

                /* La page de paiement s'ouvre dans un cadre à l'intérieur de
                   l'application. Deux raisons de ne pas l'expédier dehors :
                   un cadre n'est pas une navigation du client, et sortir au
                   milieu d'une transaction ferait perdre l'argent de vue. */
                if (!requete.isForMainFrame()) return false;
                if (estPaiement(url)) return false;

                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException e) {
                    Toast.makeText(MainActivity.this,
                            Textes.t(MainActivity.this, "Aucune application pour ouvrir ce lien.", "No app can open this link."), Toast.LENGTH_SHORT).show();
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView vue, String adresse) {
                pageChargee = true;
                ouvrirLienEnAttente();
            }

            @Override
            public void onReceivedError(WebView vue, WebResourceRequest requete, WebResourceError erreur) {
                if (!requete.isForMainFrame()) return;
                /* Page de diagnostic : version visible + bouton réessayer. */
                String page = "<!doctype html><html lang=\"fr\"><meta charset=\"utf-8\">" +
                        "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
                        "<body style=\"margin:0;font-family:sans-serif;background:#0B4FA0;color:#fff;" +
                        "min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center\">" +
                        "<div style=\"padding:24px\"><h2 style=\"margin:0 0 10px\">Ouverture impossible</h2>" +
                        "<p style=\"opacity:.85;font-size:14px;word-break:break-all\">" +
                        erreur.getDescription() + "<br>" + requete.getUrl() + "</p>" +
                        "<p style=\"font-size:13px;opacity:.7\">Application version " + versionApplication() + "</p>" +
                        "<p><a href=\"" + PAGE_ACCUEIL + "\" style=\"display:inline-block;margin-top:8px;" +
                        "padding:12px 22px;background:#E62329;color:#fff;border-radius:10px;" +
                        "text-decoration:none;font-weight:bold\">Réessayer</a></p></div>";
                vue.loadDataWithBaseURL(ORIGINE + "/assets/www/erreur.html", page, "text/html", "utf-8", null);
            }
        });

        vueWeb.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView vue, ValueCallback<Uri[]> rappel,
                                             FileChooserParams parametres) {
                if (rappelChoixFichier != null) rappelChoixFichier.onReceiveValue(null);
                rappelChoixFichier = rappel;
                ouvrirChoixPhoto(parametres);
                return true;
            }

            /* Relevé de la position de la boutique (réglages de l'admin). */
            @Override
            public void onGeolocationPermissionsShowPrompt(String origine,
                                                           GeolocationPermissions.Callback rappel) {
                if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                        == PackageManager.PERMISSION_GRANTED) {
                    rappel.invoke(origine, true, false);
                    return;
                }
                origineposition_memoriser(origine, rappel);
                requestPermissions(new String[]{
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION}, CODE_POSITION);
            }
        });

        lienEnAttente = lienDe(getIntent());
        choisirEcrans();
        vueWeb.loadUrl(PAGE_ACCUEIL);
        verifierEcrans();
        MiseAJourEcrans.programmer(this);

        demanderNotifications();
        VerificateurCatalogue.programmer(this);
        /* Les lives TikTok des boutiques : s'abonner au sujet « tous »
           (application client seulement, et seulement si Firebase est
           réglé dans android/firebase.properties). */
        if (getResources().getBoolean(R.bool.notifications_actives)) {
            ServiceNotifications.abonner(this);
        }
        /* (3.65.0) L'équipe — livreurs et boutiques : le jeton Firebase de
           ce téléphone, que la page déclarera à la base une fois connectée. */
        /* (3.70.0) Le client aussi : sa commande le prévient, application fermée. */
        if (getResources().getBoolean(R.bool.push_equipe) || getResources().getBoolean(R.bool.push_client)) {
            ServiceNotifications.preparerPush(this);
        }
    }

    /* ---------- (3.65.0) Ouvrir la page d'une notification ---------- */

    @Override
    protected void onNewIntent(Intent intention) {
        super.onNewIntent(intention);
        setIntent(intention);
        String lien = lienDe(intention);
        if (lien != null) {
            lienEnAttente = lien;
            ouvrirLienEnAttente();
        }
    }

    /**
     * Seulement une adresse interne (« #/… ») : rien d'autre ne s'ouvre d'une
     * notification. (3.73.0) Les paramètres d'un écran passent aussi
     * (« #/stock?filtre=rupture ») : refusés jusqu'ici, ils renvoyaient à
     * l'accueil au lieu de l'écran annoncé. Le lien n'est jamais qu'affecté
     * à location.hash, entre guillemets JSON : il ne peut rien exécuter.
     */
    private static String lienDe(Intent intention) {
        if (intention == null) return null;
        String lien = intention.getStringExtra(EXTRA_LIEN);
        if (lien == null || !lien.matches("#/[A-Za-z0-9_/\\-.:?=&%]{0,200}")) return null;
        return lien;
    }

    private void ouvrirLienEnAttente() {
        if (!pageChargee || lienEnAttente == null || vueWeb == null) return;
        final String lien = lienEnAttente;
        lienEnAttente = null;
        /* (3.73.0) Déjà sur cet écran : on le redessine quand même — la
           notification annonce du nouveau, l'écran doit le montrer. */
        String cible = org.json.JSONObject.quote(lien);
        vueWeb.evaluateJavascript("if (location.hash === " + cible + ") "
                + "window.dispatchEvent(new HashChangeEvent('hashchange')); "
                + "else location.hash = " + cible + ";", null);
    }

    /* ---------- (4.10.0) Les écrans mis à jour depuis le site ---------- */

    /** À l'ouverture : les écrans rangés s'ils sont plus récents et sains, sinon les embarqués. */
    private void choisirEcrans() {
        File racine = MiseAJourEcrans.racine(this);
        int application = MiseAJourEcrans.versionApplication(this);
        try {
            Ecrans.nettoyer(racine, application);
            File dossier = Ecrans.dossierActif(racine, application);
            int version = dossier == null ? 0 : Ecrans.versionRangee(racine);
            /* Des écrans qui n'ont pas démarré trois fois de suite sont
               écartés : on revient à ceux de l'application. */
            if (dossier != null && !Ecrans.compterEssai(racine, version)) dossier = null;
            dossierEcrans = dossier;
            versionEcrans = dossier == null ? application : version;
        } catch (Throwable e) {
            dossierEcrans = null;
            versionEcrans = application;
        }
    }

    /** Va voir le site, hors du fil de l'écran. Les écrans trouvés serviront à la prochaine ouverture. */
    private void verifierEcrans() {
        long maintenant = System.currentTimeMillis();
        if (derniereVerification != 0 && maintenant - derniereVerification < ENTRE_DEUX_VERIFICATIONS) return;
        derniereVerification = maintenant;
        final android.content.Context contexte = getApplicationContext();
        new Thread(() -> {
            try {
                MiseAJourEcrans.verifier(contexte);
            } catch (Throwable e) { /* pas de réseau : la prochaine fois */ }
        }).start();
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (vueWeb == null || quitteLe == 0) return;
        long absence = System.currentTimeMillis() - quitteLe;
        quitteLe = 0;
        /* De retour après une longue absence : si des écrans plus récents
           sont arrivés entre-temps, on les pose maintenant. Jamais après
           une courte sortie — un paiement à valider, une photo à prendre. */
        if (absence >= ABSENCE_POUR_RECHARGER) {
            try {
                File racine = MiseAJourEcrans.racine(this);
                int application = MiseAJourEcrans.versionApplication(this);
                File neuf = Ecrans.dossierActif(racine, application);
                if (neuf != null && Ecrans.versionRangee(racine) > versionEcrans) {
                    choisirEcrans();
                    pageChargee = false;
                    vueWeb.loadUrl(PAGE_ACCUEIL);
                }
            } catch (Throwable e) { /* on garde les écrans en service */ }
        }
        verifierEcrans();
    }

    @Override
    protected void onStop() {
        quitteLe = System.currentTimeMillis();
        super.onStop();
    }

    @Override
    protected void onResume() {
        super.onResume();
        auPremierPlan = true;
        /* L'application est là : elle prend le relais des sonneries. */
        if (getResources().getBoolean(R.bool.push_equipe)) ServiceNotifications.taireEquipe(this);
    }

    @Override
    protected void onPause() {
        auPremierPlan = false;
        super.onPause();
    }

    /**
     * Les adresses de KkiaPay, qui portent le paiement Mobile Money.
     * Elles restent DANS l'application : c'est le seul moyen que le
     * client revienne sur sa commande une fois payée.
     */
    private static boolean estPaiement(Uri url) {
        String hote = url.getAuthority();
        if (hote == null) return false;
        hote = hote.toLowerCase();
        return hote.equals("kkiapay.me") || hote.endsWith(".kkiapay.me");
    }

    /* ---------- Plein écran ---------- */

    private void passerEnPleinEcran() {
        if (vueWeb == null) return;
        WindowInsetsControllerCompat controleur =
                WindowCompat.getInsetsController(getWindow(), vueWeb);
        controleur.setSystemBarsBehavior(
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controleur.hide(WindowInsetsCompat.Type.systemBars());
    }

    /**
     * Le système remet ses barres après un appel, une notification déroulée
     * ou le choix d'une photo : on repasse en plein écran au retour.
     */
    @Override
    public void onWindowFocusChanged(boolean aLeFocus) {
        super.onWindowFocusChanged(aLeFocus);
        if (aLeFocus) passerEnPleinEcran();
    }

    /* ---------- Notifications ---------- */

    /**
     * Autorisation d'afficher les nouveautés du catalogue dans la barre
     * de notifications. Obligatoire à partir d'Android 13 ; avant, elle
     * est acquise à l'installation.
     */
    private void demanderNotifications() {
        if (!getResources().getBoolean(R.bool.notifications_actives)
                && !getResources().getBoolean(R.bool.push_equipe)) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},
                CODE_NOTIFICATIONS);
    }

    /* ---------- Position ---------- */

    private void origineposition_memoriser(String origine, GeolocationPermissions.Callback rappel) {
        origineposition = origine;
        rappelPosition = rappel;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] resultats) {
        super.onRequestPermissionsResult(code, permissions, resultats);
        if (code == CODE_SUIVI) {
            /* (3.70.0) La position « approximative » seule suffit aussi. */
            boolean permis = false;
            for (int r : resultats) if (r == PackageManager.PERMISSION_GRANTED) permis = true;
            if (permis && suiviEnAttente != null) {
                ServiceSuiviPosition.demarrer(this, suiviEnAttente[0], suiviEnAttente[1], suiviEnAttente[2]);
            }
            suiviEnAttente = null;
            return;
        }
        if (code != CODE_POSITION || rappelPosition == null) return;
        boolean accordee = resultats.length > 0 && resultats[0] == PackageManager.PERMISSION_GRANTED;
        rappelPosition.invoke(origineposition, accordee, false);
        rappelPosition = null;
        origineposition = null;
    }

    /* ---------- Fichiers embarqués ---------- */

    private WebResourceResponse reponseDepuisAssets(String chemin) {
        if (chemin.isEmpty() || chemin.endsWith("/")) chemin = chemin + "index.html";
        try {
            InputStream flux = getAssets().open(chemin);
            return new WebResourceResponse(typeMime(chemin), "utf-8", flux);
        } catch (IOException e) {
            return null;
        }
    }

    /**
     * (4.10.0) Un fichier des écrans rangés dans le téléphone. L'adresse
     * « www/js/app.js » désigne « js/app.js » dans le dossier. Tout chemin
     * douteux est refusé : rien ne se lit hors du dossier.
     */
    private WebResourceResponse reponseDepuisEcrans(File dossier, String chemin) {
        if (!chemin.startsWith("www/")) return null;
        chemin = chemin.substring("www/".length());
        if (chemin.isEmpty() || chemin.endsWith("/")) chemin = chemin + "index.html";
        if (!Ecrans.cheminSur(chemin)) return null;
        try {
            File fichier = new File(dossier, chemin);
            if (!fichier.isFile()) return null;
            return new WebResourceResponse(typeMime(chemin), "utf-8", new java.io.FileInputStream(fichier));
        } catch (IOException e) {
            return null;
        }
    }

    private static String typeMime(String chemin) {
        String c = chemin.toLowerCase();
        if (c.endsWith(".html")) return "text/html";
        if (c.endsWith(".js")) return "application/javascript";
        if (c.endsWith(".css")) return "text/css";
        if (c.endsWith(".json")) return "application/json";
        if (c.endsWith(".webmanifest")) return "application/manifest+json";
        if (c.endsWith(".svg")) return "image/svg+xml";
        if (c.endsWith(".png")) return "image/png";
        if (c.endsWith(".jpg") || c.endsWith(".jpeg")) return "image/jpeg";
        if (c.endsWith(".ico")) return "image/x-icon";
        if (c.endsWith(".webp")) return "image/webp";
        if (c.endsWith(".woff2")) return "font/woff2";
        if (c.endsWith(".mp3")) return "audio/mpeg";
        if (c.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    private String versionApplication() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    /* ---------- Choix / prise de photo ---------- */

    private void ouvrirChoixPhoto(WebChromeClient.FileChooserParams parametres) {
        /* La page indique ce qu'elle attend : image/* ou video/*. */
        String attendu = "image/*";
        if (parametres != null && parametres.getAcceptTypes() != null) {
            for (String t : parametres.getAcceptTypes()) {
                if (t != null && t.startsWith("video")) { attendu = "video/*"; break; }
            }
        }
        final boolean video = attendu.startsWith("video");

        Intent galerie = new Intent(Intent.ACTION_GET_CONTENT);
        galerie.addCategory(Intent.CATEGORY_OPENABLE);
        galerie.setType(attendu);
        boolean plusieurs = parametres != null
                && parametres.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
        if (plusieurs) galerie.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);

        Intent choix = Intent.createChooser(galerie,
                video ? Textes.t(MainActivity.this, "Vidéo du produit", "Product video") : Textes.t(MainActivity.this, "Photo du produit", "Product photo"));

        if (video) {
            /* Filmer directement, sans passer par la galerie. */
            photoEnCours = null;
            Intent camera = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
            choix.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{camera});
            try {
                startActivityForResult(choix, CODE_CHOIX_FICHIER);
            } catch (ActivityNotFoundException e) {
                repondreAuChoix(null);
            }
            return;
        }

        try {
            File dossier = new File(getCacheDir(), "photos");
            //noinspection ResultOfMethodCallIgnored
            dossier.mkdirs();
            File fichier = new File(dossier, "capture-" + System.currentTimeMillis() + ".jpg");
            //noinspection ResultOfMethodCallIgnored
            fichier.createNewFile();
            photoEnCours = FileProvider.getUriForFile(this,
                    getPackageName() + ".fichiers", fichier);
            Intent appareil = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            appareil.putExtra(MediaStore.EXTRA_OUTPUT, photoEnCours);
            appareil.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            choix.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{appareil});
        } catch (Exception e) {
            photoEnCours = null; // pas d'appareil photo disponible : galerie seule
        }

        try {
            startActivityForResult(choix, CODE_CHOIX_FICHIER);
        } catch (ActivityNotFoundException e) {
            repondreAuChoix(null);
        }
    }

    @Override
    protected void onActivityResult(int code, int resultat, Intent donnees) {
        super.onActivityResult(code, resultat, donnees);
        if (code != CODE_CHOIX_FICHIER || rappelChoixFichier == null) return;

        Uri[] resultats = null;
        if (resultat == RESULT_OK) {
            if (donnees != null && donnees.getClipData() != null) {
                ArrayList<Uri> liste = new ArrayList<>();
                for (int i = 0; i < donnees.getClipData().getItemCount(); i++) {
                    liste.add(donnees.getClipData().getItemAt(i).getUri());
                }
                resultats = liste.toArray(new Uri[0]);
            } else if (donnees != null && donnees.getData() != null) {
                resultats = new Uri[]{donnees.getData()};
            } else if (photoEnCours != null) {
                resultats = new Uri[]{photoEnCours}; // photo prise avec l'appareil
            }
        }
        repondreAuChoix(resultats);
    }

    /**
     * Rend la main à la page. Les photos sont d'abord reconverties en JPEG
     * par Android : les téléphones récents enregistrent en HEIC/HEIF, un
     * format que la WebView ne sait pas décoder. Les vidéos passent telles
     * quelles.
     */
    private void repondreAuChoix(final Uri[] sources) {
        final ValueCallback<Uri[]> rappel = rappelChoixFichier;
        rappelChoixFichier = null;
        if (rappel == null) return;
        if (sources == null || sources.length == 0) {
            rappel.onReceiveValue(null);
            return;
        }
        new Thread(() -> {
            final Uri[] sorties = new Uri[sources.length];
            for (int i = 0; i < sources.length; i++) {
                Uri convertie = convertirImageEnJpeg(sources[i]);
                sorties[i] = convertie != null ? convertie : sources[i];
            }
            runOnUiThread(() -> rappel.onReceiveValue(sorties));
        }).start();
    }

    /** Renvoie un JPEG lisible par la WebView, ou null si rien à convertir. */
    private Uri convertirImageEnJpeg(Uri source) {
        String type = getContentResolver().getType(source);
        if (type != null && type.startsWith("video/")) return null; // vidéo : telle quelle

        try {
            /* Taille de lecture réduite : une photo de 12 Mpx tient en mémoire. */
            BitmapFactory.Options mesure = new BitmapFactory.Options();
            mesure.inJustDecodeBounds = true;
            try (InputStream flux = getContentResolver().openInputStream(source)) {
                BitmapFactory.decodeStream(flux, null, mesure);
            }
            int cote = Math.max(mesure.outWidth, mesure.outHeight);
            if (cote <= 0) return null; // format inconnu d'Android aussi

            BitmapFactory.Options lecture = new BitmapFactory.Options();
            lecture.inSampleSize = Math.max(1, Integer.highestOneBit(cote / 2200));
            Bitmap image;
            try (InputStream flux = getContentResolver().openInputStream(source)) {
                image = BitmapFactory.decodeStream(flux, null, lecture);
            }
            if (image == null) return null;

            image = redresser(image, source);

            File dossier = new File(getCacheDir(), "photos");
            //noinspection ResultOfMethodCallIgnored
            dossier.mkdirs();
            File fichier = new File(dossier, "photo-" + System.currentTimeMillis() + "-"
                    + Math.abs(source.hashCode()) + ".jpg");
            try (FileOutputStream sortie = new FileOutputStream(fichier)) {
                image.compress(Bitmap.CompressFormat.JPEG, 90, sortie);
            }
            image.recycle();
            return FileProvider.getUriForFile(this, getPackageName() + ".fichiers", fichier);
        } catch (Throwable e) {
            return null; // on laissera passer le fichier d'origine
        }
    }

    /** Applique l'orientation EXIF (photo prise en portrait, appareil tourné…). */
    private Bitmap redresser(Bitmap image, Uri source) {
        try (InputStream flux = getContentResolver().openInputStream(source)) {
            if (flux == null) return image;
            int orientation = new ExifInterface(flux).getAttributeInt(
                    ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            Matrix matrice = new Matrix();
            switch (orientation) {
                case ExifInterface.ORIENTATION_ROTATE_90: matrice.postRotate(90); break;
                case ExifInterface.ORIENTATION_ROTATE_180: matrice.postRotate(180); break;
                case ExifInterface.ORIENTATION_ROTATE_270: matrice.postRotate(270); break;
                case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: matrice.postScale(-1, 1); break;
                case ExifInterface.ORIENTATION_FLIP_VERTICAL: matrice.postScale(1, -1); break;
                default: return image;
            }
            Bitmap redressee = Bitmap.createBitmap(image, 0, 0,
                    image.getWidth(), image.getHeight(), matrice, true);
            if (redressee != image) image.recycle();
            return redressee;
        } catch (Throwable e) {
            return image;
        }
    }

    /* ---------- Retour ---------- */

    @Override
    public void onBackPressed() {
        if (vueWeb.canGoBack()) vueWeb.goBack();
        else super.onBackPressed();
    }

    /* ---------- Pont JavaScript : enregistrer un fichier ---------- */

    private class PontAndroid {
        /**
         * (4.10.0) La page a démarré : les écrans en service marchent.
         * Sans ce signe trois ouvertures de suite, des écrans téléchargés
         * sont écartés au profit de ceux de l'application.
         */
        @JavascriptInterface
        public void ecransVivants() {
            try {
                Ecrans.vivants(MiseAJourEcrans.racine(MainActivity.this));
            } catch (Throwable e) { /* sans conséquence */ }
        }

        /** (4.10.0) Le numéro des écrans en service (celui de l'application, ou plus récent). */
        @JavascriptInterface
        public int versionEcrans() {
            return versionEcrans;
        }

        /** (3.73.0) La langue de la page (FR / EN), pour les textes du téléphone. */
        @JavascriptInterface
        public void langue(String langue) {
            Textes.retenir(MainActivity.this, langue);
        }

        @JavascriptInterface
        public void enregistrerFichier(String nom, String base64, String type) {
            enregistrer(nom, base64, type, true);
        }

        /** Même chose sans message : la page annonce elle-même le résultat. */
        @JavascriptInterface
        public void enregistrerFichierDiscret(String nom, String base64, String type) {
            enregistrer(nom, base64, type, false);
        }

        private void enregistrer(String nom, String base64, String type, boolean annoncer) {
            try {
                byte[] octets = Base64.decode(base64, Base64.DEFAULT);
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues valeurs = new ContentValues();
                    valeurs.put(MediaStore.Downloads.DISPLAY_NAME, nom);
                    valeurs.put(MediaStore.Downloads.MIME_TYPE,
                            type == null || type.isEmpty() ? "application/octet-stream" : type);
                    Uri uri = getContentResolver().insert(
                            MediaStore.Downloads.EXTERNAL_CONTENT_URI, valeurs);
                    if (uri == null) throw new Exception("insertion refusée");
                    try (OutputStream sortie = getContentResolver().openOutputStream(uri)) {
                        sortie.write(octets);
                    }
                    if (annoncer) annoncer(Textes.t(MainActivity.this, "Fichier enregistré dans Téléchargements : ", "File saved to Downloads: ") + nom);
                } else {
                    File dossier = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    File fichier = new File(dossier, nom);
                    try (FileOutputStream sortie = new FileOutputStream(fichier)) {
                        sortie.write(octets);
                    }
                    if (annoncer) annoncer(Textes.t(MainActivity.this, "Fichier enregistré : ", "File saved: ") + fichier.getAbsolutePath());
                }
            } catch (Exception e) {
                annoncer(Textes.t(MainActivity.this, "Enregistrement impossible : ", "Couldn't save: ") + e.getMessage());
            }
        }

        /**
         * L'application BIZZOO Admin est-elle installée sur ce
         * téléphone ? La page s'en sert pour proposer de l'OUVRIR plutôt
         * que de promettre un bouton qui ne mènerait nulle part.
         */
        @JavascriptInterface
        public boolean espaceVendeurPresent() {
            try {
                return getPackageManager()
                        .getLaunchIntentForPackage(PAQUET_ADMIN) != null;
            } catch (Exception e) {
                return false;
            }
        }

        /**
         * Passer à l'application vendeur.
         *
         * Elle ne donne aucun droit : elle demande de s'identifier, et
         * c'est la base qui décide ensuite de ce que ce compte peut
         * faire. Ce pont ne fait qu'éviter de sortir de l'application
         * pour aller chercher une icône sur l'écran d'accueil.
         */
        /**
         * Partager un lien — une boutique, son catalogue, un produit —
         * par le partage du téléphone : WhatsApp, Messenger, SMS… ce que
         * la personne a installé. Le navigateur de l'application n'en a
         * pas : sans ce pont, il ne resterait que « copier le lien ».
         */
        @JavascriptInterface
        public void partager(String titre, String texte) {
            runOnUiThread(() -> {
                try {
                    Intent envoi = new Intent(Intent.ACTION_SEND);
                    envoi.setType("text/plain");
                    envoi.putExtra(Intent.EXTRA_SUBJECT, titre);
                    envoi.putExtra(Intent.EXTRA_TEXT, texte);
                    startActivity(Intent.createChooser(envoi, Textes.t(MainActivity.this, "Partager", "Share")));
                } catch (Exception e) {
                    annoncer(Textes.t(MainActivity.this, "Impossible de partager : ", "Couldn't share: ") + e.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void ouvrirEspaceVendeur() {
            runOnUiThread(() -> {
                try {
                    Intent vers = getPackageManager()
                            .getLaunchIntentForPackage(PAQUET_ADMIN);
                    if (vers != null) {
                        vers.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(vers);
                        return;
                    }
                    annoncer(Textes.t(MainActivity.this, "BIZZOO Admin n'est pas installée sur ce téléphone.", "BIZZOO Admin isn't installed on this phone."));
                } catch (Exception e) {
                    annoncer(Textes.t(MainActivity.this, "Impossible d'ouvrir l'espace vendeur : ", "Couldn't open the vendor area: ") + e.getMessage());
                }
            });
        }

        /**
         * (3.65.0) Le jeton Firebase de ce téléphone, « » tant que Firebase
         * ne l'a pas donné (ou n'est pas réglé). La page le déclare à la
         * base avec la session du compte connecté.
         */
        @JavascriptInterface
        public String jetonPush() {
            return ServiceNotifications.jeton(MainActivity.this);
        }

        /**
         * (3.70.0) Ce téléphone AFFICHE-t-il les notifications de BIZZOO ?
         * Un client qui les a refusées n'est pas « prévenu » par le push :
         * la page ne déclare alors pas son téléphone, et la base lui envoie
         * le SMS à la place.
         */
        @JavascriptInterface
        public boolean notificationsPermises() {
            return ServiceNotifications.suiviPermis(MainActivity.this);
        }

        /**
         * (Localiser un livreur) Le livreur a une course en cours : son
         * téléphone envoie sa position, même application fermée, avec le
         * jeton de suivi donné par la base. BIZZOO Admin seulement.
         */
        @JavascriptInterface
        public void demarrerSuivi(String url, String cle, String jeton) {
            if (!getResources().getBoolean(R.bool.suivi_position)) return;
            runOnUiThread(() -> {
                try {
                    if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                            != PackageManager.PERMISSION_GRANTED
                            && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                            != PackageManager.PERMISSION_GRANTED) {
                        suiviEnAttente = new String[]{url, cle, jeton};
                        requestPermissions(new String[]{
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION}, CODE_SUIVI);
                        return;
                    }
                    ServiceSuiviPosition.demarrer(MainActivity.this, url, cle, jeton);
                } catch (Exception e) {
                    /* Android a refusé le service : la page réessaiera. */
                }
            });
        }

        /**
         * (4.11.0) Un jeton de suivi neuf, sans rien démarrer : le service en
         * marche s'en sert aussitôt, même quand la page est cachée.
         */
        @JavascriptInterface
        public void majJetonSuivi(String jeton) {
            if (!getResources().getBoolean(R.bool.suivi_position)) return;
            ServiceSuiviPosition.changerJeton(MainActivity.this, jeton);
        }

        /** (4.11.0) La localisation du téléphone est-elle allumée (GPS ou réseau) ? */
        @JavascriptInterface
        public boolean localisationAllumee() {
            try {
                android.location.LocationManager l =
                        (android.location.LocationManager) getSystemService(LOCATION_SERVICE);
                return l == null || l.isProviderEnabled(android.location.LocationManager.GPS_PROVIDER)
                        || l.isProviderEnabled(android.location.LocationManager.NETWORK_PROVIDER);
            } catch (Exception e) {
                return true;
            }
        }

        @JavascriptInterface
        public void ouvrirReglagesLocalisation() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(android.provider.Settings.ACTION_LOCATION_SOURCE_SETTINGS));
                } catch (Exception e) { /* réglage introuvable sur ce téléphone */ }
            });
        }

        /** (4.11.0) Les alertes de course peuvent-elles sonner ? */
        @JavascriptInterface
        public boolean notificationsCourses() {
            return ServiceNotifications.coursesPermises(MainActivity.this);
        }

        /** (4.11.0) Demander les notifications ; déjà refusées : mener au réglage. */
        @JavascriptInterface
        public void reglerNotifications() {
            runOnUiThread(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                            && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                            && shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
                        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, CODE_NOTIFICATIONS);
                        return;
                    }
                    Intent reglage = new Intent();
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        reglage.setAction(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                        reglage.putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName());
                    } else {
                        reglage.setAction(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                        reglage.setData(Uri.parse("package:" + getPackageName()));
                    }
                    startActivity(reglage);
                } catch (Exception e) { /* réglage introuvable sur ce téléphone */ }
            });
        }

        /**
         * (4.11.0) L'état de ce téléphone, en une fois : ce que la page
         * montre au livreur avant « Disponible », et ce qu'elle déclare à
         * la base pour que BIZZOO voie qui est mal réglé sans l'appeler.
         * Rien de personnel : la version, la marque, quatre oui/non.
         */
        @JavascriptInterface
        public String etatTelephone() {
            try {
                org.json.JSONObject etat = new org.json.JSONObject();
                etat.put("application", versionApplication());
                etat.put("code", MiseAJourEcrans.versionApplication(MainActivity.this));
                etat.put("ecrans", versionEcrans);
                etat.put("android", Build.VERSION.SDK_INT);
                etat.put("marque", Build.MANUFACTURER == null ? "" : Build.MANUFACTURER);
                etat.put("modele", Build.MODEL == null ? "" : Build.MODEL);
                etat.put("notifications", ServiceNotifications.coursesPermises(MainActivity.this));
                boolean utilisation = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                        || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
                etat.put("position", !utilisation ? "aucune" : positionToujours() ? "toujours" : "utilisation");
                etat.put("batterie", sansEconomieBatterie());
                etat.put("localisation", localisationAllumee());
                etat.put("suivi", ServiceSuiviPosition.actif);
                etat.put("push", !ServiceNotifications.jeton(MainActivity.this).isEmpty());
                return etat.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void arreterSuivi() {
            if (!getResources().getBoolean(R.bool.suivi_position)) return;
            ServiceSuiviPosition.arreter(MainActivity.this);
        }

        /** (3.70.0) Le service de position tourne-t-il vraiment ? */
        @JavascriptInterface
        public boolean suiviActif() {
            return ServiceSuiviPosition.actif;
        }

        /** (3.70.0) … et avec CE jeton (celui que la page vient de donner) ? */
        @JavascriptInterface
        public boolean suiviAvec(String jeton) {
            return ServiceSuiviPosition.actif && jeton != null && jeton.equals(ServiceSuiviPosition.jetonActuel);
        }

        /**
         * (3.70.0) Le livreur « disponible » est suivi application fermée.
         * Pour qu'Android ne coupe pas ce suivi — et puisse le relancer
         * s'il l'a arrêté —, deux réglages du téléphone : l'application
         * hors de l'économie de batterie, et la position « Toujours ».
         */
        @JavascriptInterface
        public boolean sansEconomieBatterie() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
            android.os.PowerManager energie = (android.os.PowerManager) getSystemService(POWER_SERVICE);
            return energie == null || energie.isIgnoringBatteryOptimizations(getPackageName());
        }

        @JavascriptInterface
        public void demanderSansEconomieBatterie() {
            if (!getResources().getBoolean(R.bool.suivi_position)) return;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || sansEconomieBatterie()) return;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                            Uri.parse("package:" + getPackageName())));
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    } catch (Exception ignoree) { /* réglage introuvable sur ce téléphone */ }
                }
            });
        }

        @JavascriptInterface
        public boolean positionToujours() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                        || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            }
            return checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED;
        }

        @JavascriptInterface
        public void demanderPositionToujours() {
            if (!getResources().getBoolean(R.bool.suivi_position)) return;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || positionToujours()) return;
            runOnUiThread(() -> {
                try {
                    if (checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) != PackageManager.PERMISSION_GRANTED
                            && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) != PackageManager.PERMISSION_GRANTED) {
                        /* D'abord la position « pendant l'utilisation ». */
                        requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION}, CODE_POSITION_TOUJOURS);
                        return;
                    }
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        /* Android 11 et plus : le choix « Autoriser tout le
                           temps » se fait dans les réglages de l'application
                           (Autorisations → Position). La demande seule est
                           ignorée après un premier refus : on y mène. */
                        startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:" + getPackageName())));
                        return;
                    }
                    requestPermissions(new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION},
                            CODE_POSITION_TOUJOURS);
                } catch (Exception e) { /* refusé par le système */ }
            });
        }

        /**
         * Le catalogue affiché à l'écran est à jour : la vérification de
         * fond ne préviendra donc pas d'une nouveauté déjà vue.
         */
        @JavascriptInterface
        public void majDerniereVue(String signature) {
            if (signature == null || signature.isEmpty()) return;
            VerificateurCatalogue.memoriserVue(MainActivity.this, signature);
        }

        private void annoncer(String message) {
            runOnUiThread(() ->
                    Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show());
        }
    }
}
