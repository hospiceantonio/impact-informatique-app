package com.impactinformatique.apps;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * (4.10.0) LES ÉCRANS SE METTENT À JOUR SANS RÉINSTALLER L'APPLICATION.
 *
 * L'application embarque ses écrans (assets/www) : elle s'ouvre toujours,
 * même sans réseau. Mais chaque correction demandait une nouvelle
 * application. Désormais elle va voir sur le site s'il existe des écrans
 * plus récents, les range dans le téléphone, et s'en sert à l'ouverture
 * suivante. L'adresse des pages ne change pas : personne n'est déconnecté,
 * et rien n'est perdu sans réseau.
 *
 * LE SITE PUBLIE UNE LISTE, « maj.txt », à côté des écrans :
 *
 *     version 143
 *     coquille 143
 *     <empreinte sha-256> <taille> <chemin>
 *     …
 *
 * « version » : le numéro de la livraison. « coquille » : la plus ancienne
 * application capable de faire tourner ces écrans — une application plus
 * vieille les ignore (il lui faut une vraie mise à jour).
 *
 * CE QUI PROTÈGE :
 *   — la liste et les fichiers ne viennent que de l'adresse du site, en
 *     HTTPS, sans redirection ;
 *   — chaque fichier est comparé à son empreinte ; un seul qui ne
 *     correspond pas, et rien n'est gardé ;
 *   — les écrans neufs sont posés d'un seul geste (un dossier renommé) :
 *     jamais un mélange de deux versions ;
 *   — des écrans qui ne démarrent pas trois fois de suite sont écartés, et
 *     l'application revient à ceux qu'elle embarque.
 *
 * Cette classe n'utilise rien d'Android : elle s'éprouve sur un
 * ordinateur (tools/eprouver-ecrans.sh).
 */
public final class Ecrans {

    private Ecrans() { }

    static final String LISTE = "maj.txt";
    private static final int FICHIERS_MAXI = 2000;
    private static final long OCTETS_PAR_FICHIER = 8L * 1024 * 1024;
    private static final long OCTETS_EN_TOUT = 40L * 1024 * 1024;
    /* Des écrans qui ne démarrent pas : au troisième essai, on les écarte. */
    static final int ESSAIS_MAXI = 3;
    /* Le banc d'essai seul sert ses fichiers depuis l'ordinateur, sans HTTPS. */
    static boolean banc = false;

    /** D'où lire un fichier embarqué dans l'application. */
    public interface Embarques {
        InputStream ouvrir(String chemin) throws IOException;
    }

    /** Une ligne de la liste. */
    static final class Fichier {
        final String empreinte;
        final long taille;
        Fichier(String empreinte, long taille) { this.empreinte = empreinte; this.taille = taille; }
    }

    /** La liste publiée par le site, ou embarquée dans l'application. */
    static final class Liste {
        int version;
        int coquille;
        final Map<String, Fichier> fichiers = new LinkedHashMap<>();
    }

    /* ---------- Lire la liste ---------- */

    static boolean cheminSur(String chemin) {
        if (chemin == null || chemin.isEmpty() || chemin.length() > 200) return false;
        if (!chemin.matches("[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*")) return false;
        return !chemin.contains("..") && !chemin.equals(LISTE);
    }

    /** null si la liste est mal formée : on ne devine rien. */
    static Liste lire(byte[] octets) {
        if (octets == null || octets.length == 0 || octets.length > 1024 * 1024) return null;
        Liste liste = new Liste();
        long total = 0;
        try (BufferedReader lecteur = new BufferedReader(new InputStreamReader(
                new ByteArrayInputStream(octets), StandardCharsets.UTF_8))) {
            String ligne;
            while ((ligne = lecteur.readLine()) != null) {
                ligne = ligne.trim();
                if (ligne.isEmpty() || ligne.startsWith("#")) continue;
                String[] mots = ligne.split(" ");
                if (mots.length == 2 && mots[0].equals("version")) {
                    liste.version = Integer.parseInt(mots[1]);
                } else if (mots.length == 2 && mots[0].equals("coquille")) {
                    liste.coquille = Integer.parseInt(mots[1]);
                } else if (mots.length == 3 && mots[0].matches("[0-9a-f]{64}")) {
                    long taille = Long.parseLong(mots[1]);
                    if (taille < 0 || taille > OCTETS_PAR_FICHIER || !cheminSur(mots[2])) return null;
                    if (liste.fichiers.put(mots[2], new Fichier(mots[0], taille)) != null) return null;
                    total += taille;
                } else {
                    return null;
                }
            }
        } catch (Exception e) {
            return null;
        }
        if (liste.version <= 0 || liste.coquille <= 0) return null;
        if (liste.fichiers.isEmpty() || liste.fichiers.size() > FICHIERS_MAXI || total > OCTETS_EN_TOUT) return null;
        if (!liste.fichiers.containsKey("index.html")) return null;
        return liste;
    }

    /* ---------- Ce que le téléphone a déjà ---------- */

    private static File dossierDe(File racine, int version) { return new File(racine, "v" + version); }

    private static int lireNombre(File fichier) {
        try {
            return Integer.parseInt(new String(lireTout(new FileInputStream(fichier), 64), StandardCharsets.UTF_8).trim());
        } catch (Exception e) {
            return 0;
        }
    }

    private static void ecrireNombre(File fichier, int nombre) {
        try {
            File neuf = new File(fichier.getPath() + ".neuf");
            try (FileOutputStream sortie = new FileOutputStream(neuf)) {
                sortie.write(String.valueOf(nombre).getBytes(StandardCharsets.UTF_8));
            }
            if (!neuf.renameTo(fichier)) {
                //noinspection ResultOfMethodCallIgnored
                fichier.delete();
                //noinspection ResultOfMethodCallIgnored
                neuf.renameTo(fichier);
            }
        } catch (IOException e) { /* on réessaiera */ }
    }

    /** La version des écrans rangés dans le téléphone et prêts à servir (0 : aucune). */
    static int versionRangee(File racine) {
        int version = lireNombre(new File(racine, "actif"));
        if (version <= 0) return 0;
        File dossier = dossierDe(racine, version);
        return new File(dossier, "index.html").isFile() && new File(dossier, LISTE).isFile() ? version : 0;
    }

    /**
     * Le dossier d'écrans à servir, ou null pour ceux que l'application
     * embarque. Des écrans rangés ne servent que s'ils sont PLUS RÉCENTS
     * que l'application elle-même (après une vraie mise à jour, ce sont
     * les siens qui valent), et s'ils n'ont pas été écartés.
     */
    public static File dossierActif(File racine, int versionApplication) {
        int version = versionRangee(racine);
        if (version <= versionApplication) {
            if (version > 0 || lireNombre(new File(racine, "actif")) > 0) vider(racine, 0);
            return null;
        }
        if (lireNombre(new File(racine, "ecarte")) == version) return null;
        return dossierDe(racine, version);
    }

    /**
     * À appeler quand l'application charge des écrans rangés : compte
     * l'essai. Rend « faux » si ces écrans ont déjà raté trop d'ouvertures
     * — ils sont alors écartés, et l'appelant sert les écrans embarqués.
     */
    public static boolean compterEssai(File racine, int version) {
        File essais = new File(racine, "essais");
        int deja = lireNombre(new File(racine, "essais-version")) == version ? lireNombre(essais) : 0;
        if (deja >= ESSAIS_MAXI) {
            ecrireNombre(new File(racine, "ecarte"), version);
            return false;
        }
        ecrireNombre(new File(racine, "essais-version"), version);
        ecrireNombre(essais, deja + 1);
        return true;
    }

    /** La page a démarré : ces écrans marchent, le compteur repart de zéro. */
    public static void vivants(File racine) {
        ecrireNombre(new File(racine, "essais"), 0);
    }

    /** Retire tout, sauf le dossier de la version à garder (0 : rien à garder). */
    static void vider(File racine, int garder) {
        File[] contenu = racine.listFiles();
        if (contenu == null) return;
        for (File f : contenu) {
            if (garder > 0 && f.getName().equals("v" + garder)) continue;
            if (f.isDirectory() && f.getName().startsWith("v")) effacer(f);
            else if (garder == 0 && f.isFile()) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
    }

    private static void effacer(File f) {
        File[] contenu = f.listFiles();
        if (contenu != null) for (File g : contenu) effacer(g);
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    /* ---------- Aller chercher les écrans plus récents ---------- */

    public static final int RIEN_DE_NEUF = 0;
    public static final int ECRANS_PRETS = 1;
    public static final int APPLICATION_TROP_ANCIENNE = 2;
    public static final int ECHEC = 3;

    /**
     * Regarde la liste du site ; s'il y a plus récent, range les écrans.
     * `adresse` finit par « / ». Ne touche jamais aux écrans en service :
     * les nouveaux se préparent à côté, et ne deviennent « actifs » qu'une
     * fois complets et vérifiés.
     */
    public static synchronized int mettreAJour(File racine, int versionApplication, String adresse,
                                               Embarques embarques) {
        File preparation = null;
        try {
            if (adresse == null || !adresse.endsWith("/")) return ECHEC;
            if (!adresse.startsWith("https://") && !(banc && adresse.startsWith("http://127.0.0.1:"))) return ECHEC;
            //noinspection ResultOfMethodCallIgnored
            racine.mkdirs();
            Liste site = lire(telecharger(adresse + LISTE, 1024 * 1024));
            if (site == null) return ECHEC;

            int rangee = versionRangee(racine);
            int enService = Math.max(versionApplication, rangee);
            if (site.version <= enService) return RIEN_DE_NEUF;
            if (lireNombre(new File(racine, "ecarte")) == site.version) return RIEN_DE_NEUF;
            if (versionApplication < site.coquille) return APPLICATION_TROP_ANCIENNE;

            /* Ce qu'on a déjà, pour ne télécharger que ce qui a changé :
               les écrans rangés s'il y en a, sinon ceux de l'application. */
            File dossierRange = rangee > 0 ? dossierDe(racine, rangee) : null;
            Liste connue = null;
            try {
                connue = dossierRange != null
                        ? lire(lireTout(new FileInputStream(new File(dossierRange, LISTE)), 1024 * 1024))
                        : lire(lireTout(embarques.ouvrir(LISTE), 1024 * 1024));
            } catch (Exception e) { /* pas de liste connue : tout se télécharge */ }

            preparation = new File(racine, "preparation");
            effacer(preparation);
            if (!preparation.mkdirs()) return ECHEC;

            for (Map.Entry<String, Fichier> e : site.fichiers.entrySet()) {
                String chemin = e.getKey();
                Fichier voulu = e.getValue();
                File cible = new File(preparation, chemin);
                File parent = cible.getParentFile();
                if (parent != null && !parent.isDirectory() && !parent.mkdirs()) return ECHEC;

                boolean pose = false;
                Fichier connu = connue == null ? null : connue.fichiers.get(chemin);
                if (connu != null && connu.empreinte.equals(voulu.empreinte)) {
                    try (InputStream source = dossierRange != null
                            ? new FileInputStream(new File(dossierRange, chemin)) : embarques.ouvrir(chemin)) {
                        pose = voulu.empreinte.equals(copier(source, cible, OCTETS_PAR_FICHIER));
                    } catch (Exception ex) {
                        pose = false;
                    }
                }
                if (!pose) {
                    HttpURLConnection connexion = ouvrir(adresse + chemin);
                    try (InputStream source = connexion.getInputStream()) {
                        if (connexion.getResponseCode() != 200) return ECHEC;
                        if (!voulu.empreinte.equals(copier(source, cible, voulu.taille))) return ECHEC;
                    } finally {
                        connexion.disconnect();
                    }
                }
                if (cible.length() != voulu.taille) return ECHEC;
            }

            /* La liste accompagne les écrans : elle servira à la prochaine
               mise à jour, pour savoir ce qui a changé. */
            try (FileOutputStream sortie = new FileOutputStream(new File(preparation, LISTE))) {
                sortie.write(ecrire(site));
            }

            File definitif = dossierDe(racine, site.version);
            effacer(definitif);
            if (!preparation.renameTo(definitif)) return ECHEC;
            preparation = null;
            ecrireNombre(new File(racine, "actif"), site.version);
            /* L'ancien dossier reste tant que l'application ouverte s'en
               sert : il sera retiré au prochain démarrage (nettoyer). */
            return ECRANS_PRETS;
        } catch (Exception e) {
            return ECHEC;
        } finally {
            if (preparation != null) effacer(preparation);
        }
    }

    /** Au démarrage : ne garder que les écrans en service. */
    public static void nettoyer(File racine, int versionApplication) {
        File actif = dossierActif(racine, versionApplication);
        if (actif != null) vider(racine, versionRangee(racine));
    }

    static byte[] ecrire(Liste liste) {
        StringBuilder texte = new StringBuilder();
        texte.append("version ").append(liste.version).append('\n');
        texte.append("coquille ").append(liste.coquille).append('\n');
        for (Map.Entry<String, Fichier> e : liste.fichiers.entrySet()) {
            texte.append(e.getValue().empreinte).append(' ').append(e.getValue().taille)
                    .append(' ').append(e.getKey()).append('\n');
        }
        return texte.toString().getBytes(StandardCharsets.UTF_8);
    }

    /* ---------- Le réseau et les fichiers ---------- */

    private static HttpURLConnection ouvrir(String adresse) throws IOException {
        HttpURLConnection connexion = (HttpURLConnection) new URL(adresse).openConnection();
        connexion.setConnectTimeout(15000);
        connexion.setReadTimeout(30000);
        connexion.setUseCaches(false);
        /* Jamais ailleurs que sur le site : une redirection est un échec. */
        connexion.setInstanceFollowRedirects(false);
        connexion.setRequestProperty("Cache-Control", "no-cache");
        return connexion;
    }

    private static byte[] telecharger(String adresse, int maxi) throws IOException {
        HttpURLConnection connexion = ouvrir(adresse);
        try (InputStream flux = connexion.getInputStream()) {
            if (connexion.getResponseCode() != 200) throw new IOException("réponse " + connexion.getResponseCode());
            return lireTout(flux, maxi);
        } finally {
            connexion.disconnect();
        }
    }

    private static byte[] lireTout(InputStream flux, int maxi) throws IOException {
        try (InputStream source = flux) {
            ByteArrayOutputStream tampon = new ByteArrayOutputStream();
            byte[] bloc = new byte[8192];
            int lus;
            while ((lus = source.read(bloc)) > 0) {
                if (tampon.size() + lus > maxi) throw new IOException("trop gros");
                tampon.write(bloc, 0, lus);
            }
            return tampon.toByteArray();
        }
    }

    /** Copie, et rend l'empreinte sha-256 de ce qui a été écrit. */
    private static String copier(InputStream source, File cible, long maxi) throws Exception {
        MessageDigest empreinte = MessageDigest.getInstance("SHA-256");
        long total = 0;
        try (OutputStream sortie = new FileOutputStream(cible)) {
            byte[] bloc = new byte[8192];
            int lus;
            while ((lus = source.read(bloc)) > 0) {
                total += lus;
                if (total > maxi) throw new IOException("trop gros");
                empreinte.update(bloc, 0, lus);
                sortie.write(bloc, 0, lus);
            }
        }
        StringBuilder hexa = new StringBuilder();
        for (byte b : empreinte.digest()) hexa.append(String.format("%02x", b));
        return hexa.toString();
    }
}
