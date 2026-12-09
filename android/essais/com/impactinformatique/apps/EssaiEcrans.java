package com.impactinformatique.apps;

import com.sun.net.httpserver.HttpServer;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Banc des écrans mis à jour depuis le site (4.10.0) — tools/eprouver-ecrans.sh.
 * Un faux site tourne sur cet ordinateur ; rien ne sort.
 */
public final class EssaiEcrans {
    static int echecs = 0;
    static void ok(boolean vrai, String quoi) {
        if (!vrai) echecs++;
        System.out.println((vrai ? "  ok     " : "  ÉCHEC  ") + quoi);
    }
    static void titre(String t) { System.out.println("\n== " + t + " =="); }

    static String sha(byte[] o) throws Exception {
        StringBuilder h = new StringBuilder();
        for (byte b : MessageDigest.getInstance("SHA-256").digest(o)) h.append(String.format("%02x", b));
        return h.toString();
    }
    static byte[] o(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    static String liste(int version, int coquille, Map<String, byte[]> fichiers) throws Exception {
        StringBuilder t = new StringBuilder("version " + version + "\ncoquille " + coquille + "\n");
        for (Map.Entry<String, byte[]> e : fichiers.entrySet())
            t.append(sha(e.getValue())).append(' ').append(e.getValue().length).append(' ').append(e.getKey()).append('\n');
        return t.toString();
    }
    static String lireFichier(File f) throws Exception { return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8); }
    static void effacer(File f) { File[] c = f.listFiles(); if (c != null) for (File g : c) effacer(g); f.delete(); }

    /* Le faux site : ce qu'il sert, et ce qu'on lui a demandé. */
    static final Map<String, byte[]> site = new LinkedHashMap<>();
    static final List<String> demandes = new ArrayList<>();
    static volatile int statut = 200;
    static volatile String redirection = null;

    public static void main(String[] args) throws Exception {
        Ecrans.banc = true;
        HttpServer serveur = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        serveur.createContext("/", echange -> {
            String chemin = echange.getRequestURI().getPath().replaceFirst("^/client/", "");
            synchronized (demandes) { demandes.add(chemin); }
            byte[] corps = site.get(chemin);
            if (redirection != null) {
                echange.getResponseHeaders().add("Location", redirection + chemin);
                echange.sendResponseHeaders(302, -1);
            } else if (corps == null || statut != 200) {
                echange.sendResponseHeaders(corps == null ? 404 : statut, -1);
            } else {
                echange.sendResponseHeaders(200, corps.length);
                echange.getResponseBody().write(corps);
            }
            echange.close();
        });
        serveur.start();
        String adresse = "http://127.0.0.1:" + serveur.getAddress().getPort() + "/client/";

        File racine = Files.createTempDirectory("ecrans-essai").toFile();

        /* L'application 143 embarque trois fichiers. */
        final Map<String, byte[]> embarques = new LinkedHashMap<>();
        embarques.put("index.html", o("<html>143</html>"));
        embarques.put("js/app.js", o("var version = 143;"));
        embarques.put("css/style.css", o("body{}"));
        embarques.put("icons/vieux.png", o("vieux"));
        final String listeEmbarquee = liste(143, 143, embarques);
        final List<String> lusEmbarques = new ArrayList<>();
        Ecrans.Embarques source = chemin -> {
            lusEmbarques.add(chemin);
            if (chemin.equals("maj.txt")) return new ByteArrayInputStream(o(listeEmbarquee));
            byte[] c = embarques.get(chemin);
            if (c == null) throw new FileNotFoundException(chemin);
            return new ByteArrayInputStream(c);
        };

        titre("1. Le site n'a rien de plus récent");
        site.putAll(embarques);
        site.put("maj.txt", o(listeEmbarquee));
        ok(Ecrans.mettreAJour(racine, 143, adresse, source) == Ecrans.RIEN_DE_NEUF, "même version : rien à faire");
        ok(demandes.size() == 1 && demandes.get(0).equals("maj.txt"), "seule la liste a été demandée (" + demandes + ")");
        ok(Ecrans.dossierActif(racine, 143) == null, "l'application sert ses écrans embarqués");

        titre("2. Une livraison : un fichier changé, un nouveau, un retiré");
        Map<String, byte[]> v144 = new LinkedHashMap<>();
        v144.put("index.html", embarques.get("index.html"));
        v144.put("js/app.js", o("var version = 144; // corrigé"));
        v144.put("css/style.css", embarques.get("css/style.css"));
        v144.put("js/vues/securite.js", o("// nouvel écran"));
        site.clear(); site.putAll(v144); site.put("maj.txt", o(liste(144, 143, v144)));
        demandes.clear();
        ok(Ecrans.mettreAJour(racine, 143, adresse, source) == Ecrans.ECRANS_PRETS, "les écrans 144 sont rangés");
        ok(demandes.toString().equals("[maj.txt, js/app.js, js/vues/securite.js]"),
            "seuls le fichier changé et le nouveau ont été téléchargés (" + demandes + ")");
        File actif = Ecrans.dossierActif(racine, 143);
        ok(actif != null && actif.getName().equals("v144") && Ecrans.versionRangee(racine) == 144, "ils serviront à la prochaine ouverture");
        ok(actif != null && lireFichier(new File(actif, "js/app.js")).contains("144")
            && lireFichier(new File(actif, "index.html")).equals("<html>143</html>")
            && lireFichier(new File(actif, "js/vues/securite.js")).equals("// nouvel écran"),
            "le changé, l'inchangé (repris de l'application) et le nouveau sont là");
        ok(actif != null && !new File(actif, "icons/vieux.png").exists(), "le fichier retiré n'y est pas");
        ok(!new File(racine, "preparation").exists(), "rien ne traîne après coup");
        demandes.clear();
        ok(Ecrans.mettreAJour(racine, 143, adresse, source) == Ecrans.RIEN_DE_NEUF && demandes.size() == 1,
            "redemander ne retélécharge rien");

        titre("3. Un fichier abîmé sur le site : rien n'est gardé");
        Map<String, byte[]> v145 = new LinkedHashMap<>(v144);
        v145.put("js/app.js", o("var version = 145;"));
        v145.put("js/neuf.js", o("// 145"));
        site.clear(); site.putAll(v145); site.put("maj.txt", o(liste(145, 143, v145)));
        site.put("js/neuf.js", o("// PIRATÉ"));
        ok(Ecrans.mettreAJour(racine, 143, adresse, source) == Ecrans.ECHEC, "une empreinte qui ne correspond pas : échec");
        ok(Ecrans.versionRangee(racine) == 144 && !new File(racine, "v145").exists() && !new File(racine, "preparation").exists(),
            "les écrans 144 restent en service, rien de 145 n'est gardé");
        site.put("js/neuf.js", o("// 145 mais plus long que la taille annoncée"));
        ok(Ecrans.mettreAJour(racine, 143, adresse, source) == Ecrans.ECHEC, "un fichier plus gros qu'annoncé : échec");
        site.remove("js/neuf.js");
        ok(Ecrans.mettreAJour(racine, 143, adresse, source) == Ecrans.ECHEC, "un fichier absent du site : échec");
        ok(Ecrans.versionRangee(racine) == 144, "toujours les écrans 144");

        titre("4. De 144 à 145 : seule la différence, reprise des écrans rangés");
        site.put("js/neuf.js", v145.get("js/neuf.js"));
        demandes.clear(); lusEmbarques.clear();
        ok(Ecrans.mettreAJour(racine, 143, adresse, source) == Ecrans.ECRANS_PRETS, "les écrans 145 sont rangés");
        ok(demandes.toString().equals("[maj.txt, js/app.js, js/neuf.js]") && lusEmbarques.isEmpty(),
            "deux fichiers téléchargés, le reste repris des écrans 144 (" + demandes + ")");
        ok(new File(racine, "v144").isDirectory(), "les écrans 144 restent tant que l'application ouverte s'en sert");
        Ecrans.nettoyer(racine, 143);
        ok(!new File(racine, "v144").exists() && new File(racine, "v145/index.html").isFile(), "au démarrage suivant, seuls les 145 sont gardés");

        titre("5. Des écrans faits pour une application plus récente");
        Map<String, byte[]> v150 = new LinkedHashMap<>(v145);
        v150.put("js/app.js", o("var version = 150; AndroidPont.nouveau();"));
        site.clear(); site.putAll(v150); site.put("maj.txt", o(liste(150, 148, v150)));
        demandes.clear();
        ok(Ecrans.mettreAJour(racine, 143, adresse, source) == Ecrans.APPLICATION_TROP_ANCIENNE, "l'application 143 les ignore");
        ok(demandes.size() == 1 && Ecrans.versionRangee(racine) == 145, "rien n'est téléchargé, les 145 restent");
        ok(Ecrans.mettreAJour(racine, 148, adresse, source) == Ecrans.ECRANS_PRETS, "l'application 148, elle, les prend");
        Ecrans.nettoyer(racine, 148);

        titre("6. Une liste mal formée, une adresse douteuse");
        String bon = sha(o("x"));
        String[] mauvaises = {
            "", "version 151\n", "version 151\ncoquille 143\n",
            "version 151\ncoquille 143\n" + bon + " 1 js/app.js\n",
            "version 151\ncoquille 143\n" + bon + " 1 index.html\n" + bon + " 1 ../../secret\n",
            "version 151\ncoquille 143\n" + bon + " 1 index.html\n" + bon + " 1 /etc/passwd\n",
            "version 151\ncoquille 143\n" + bon + " 1 index.html\n" + bon + " 1 js/..hidden/x.js\n",
            "version 151\ncoquille 143\n" + bon + " 1 index.html\n" + bon + " 1 index.html\n",
            "version 151\ncoquille 143\n" + bon + " 1 index.html\n" + bon + " 1 maj.txt\n",
            "version 151\ncoquille 143\n" + bon + " 999999999999 index.html\n",
            "version 151\ncoquille 143\n" + bon + " -1 index.html\n",
            "version 151\ncoquille 143\nPAS-UNE-EMPREINTE 1 index.html\n",
            "version abc\ncoquille 143\n" + bon + " 1 index.html\n",
            "version 151\ncoquille 143\n" + bon + " 1 index.html\nune ligne en trop\n",
            "<html>Page d'erreur de l'hébergeur</html>",
        };
        int refusees = 0;
        for (String m : mauvaises) if (Ecrans.lire(o(m)) == null) refusees++;
        ok(refusees == mauvaises.length, "quinze listes mal formées, toutes refusées (" + refusees + "/" + mauvaises.length + ")");
        site.put("maj.txt", o(mauvaises[4]));
        ok(Ecrans.mettreAJour(racine, 148, adresse, source) == Ecrans.ECHEC && Ecrans.versionRangee(racine) == 150,
            "le site sert une liste piégée : échec, rien ne change");
        ok(Ecrans.lire(o("version 151\ncoquille 143\n" + bon + " 1 index.html\n" + bon + " 1 vendor/leaflet/LICENSE\n")) != null,
            "une liste saine passe");
        Map<String, byte[]> v151 = new LinkedHashMap<>(v150);
        v151.put("js/app.js", o("var version = 151;"));
        site.clear(); site.putAll(v151); site.put("maj.txt", o(liste(151, 143, v151)));
        Ecrans.banc = false;
        ok(Ecrans.mettreAJour(racine, 148, adresse, source) == Ecrans.ECHEC, "sans HTTPS : refusé (hors banc)");
        Ecrans.banc = true;
        ok(Ecrans.mettreAJour(racine, 148, "ftp://exemple/", source) == Ecrans.ECHEC
            && Ecrans.mettreAJour(racine, 148, adresse + "maj", source) == Ecrans.ECHEC, "une adresse qui n'en est pas une : refusée");
        redirection = "http://127.0.0.1:1/ailleurs/";
        ok(Ecrans.mettreAJour(racine, 148, adresse, source) == Ecrans.ECHEC, "le site renvoie ailleurs : on ne suit pas");
        redirection = null;
        statut = 500;
        ok(Ecrans.mettreAJour(racine, 148, adresse, source) == Ecrans.ECHEC, "le site en panne : échec");
        statut = 200;
        ok(Ecrans.versionRangee(racine) == 150, "… et les écrans en service n'ont pas bougé");

        titre("7. Des écrans qui ne démarrent pas sont écartés");
        ok(Ecrans.mettreAJour(racine, 148, adresse, source) == Ecrans.ECRANS_PRETS, "les écrans 151 sont rangés");
        Ecrans.nettoyer(racine, 148);
        ok(Ecrans.compterEssai(racine, 151), "première ouverture");
        Ecrans.vivants(racine);
        ok(Ecrans.compterEssai(racine, 151) && Ecrans.compterEssai(racine, 151) && Ecrans.compterEssai(racine, 151),
            "la page a fait signe : le compteur est reparti, trois ouvertures de plus passent");
        ok(!Ecrans.compterEssai(racine, 151), "trois ouvertures sans signe : à la suivante, ces écrans sont écartés");
        ok(Ecrans.dossierActif(racine, 148) == null, "l'application revient à ses écrans embarqués");
        ok(Ecrans.mettreAJour(racine, 148, adresse, source) == Ecrans.RIEN_DE_NEUF, "elle ne les reprend pas");
        Map<String, byte[]> v152 = new LinkedHashMap<>(v151);
        v152.put("js/app.js", o("var version = 152; // réparé"));
        site.clear(); site.putAll(v152); site.put("maj.txt", o(liste(152, 143, v152)));
        ok(Ecrans.mettreAJour(racine, 148, adresse, source) == Ecrans.ECRANS_PRETS && Ecrans.dossierActif(racine, 148) != null
            && Ecrans.dossierActif(racine, 148).getName().equals("v152"), "la livraison suivante, elle, est prise");
        ok(Ecrans.compterEssai(racine, 152), "… avec un compteur neuf");

        titre("8. Une vraie mise à jour de l'application reprend la main");
        ok(Ecrans.dossierActif(racine, 152) == null, "application 152, écrans rangés 152 : ce sont les siens qui valent");
        String[] reste = racine.list();
        ok(reste != null && reste.length == 0, "le téléphone est débarrassé des écrans rangés");
        ok(Ecrans.mettreAJour(racine, 152, adresse, source) == Ecrans.RIEN_DE_NEUF, "et rien n'est à reprendre");

        titre("9. Les vraies listes du dépôt se lisent");
        for (String app : args) {
            File f = new File(app, "maj.txt");
            Ecrans.Liste l = Ecrans.lire(Files.readAllBytes(f.toPath()));
            ok(l != null && l.version > 0 && l.coquille <= l.version && l.fichiers.containsKey("js/app.js"),
                f.getPath() + (l == null ? " : illisible" : " : version " + l.version + ", " + l.fichiers.size() + " fichiers"));
            boolean tout = l != null;
            if (l != null) for (Map.Entry<String, Ecrans.Fichier> e : l.fichiers.entrySet()) {
                File g = new File(app, e.getKey());
                if (!g.isFile() || g.length() != e.getValue().taille || !sha(Files.readAllBytes(g.toPath())).equals(e.getValue().empreinte)) tout = false;
            }
            ok(tout, "… et chaque fichier embarqué correspond à sa ligne");
        }

        serveur.stop(0);
        effacer(racine);
        System.out.println(echecs == 0 ? "\nLes écrans se mettent à jour sans risque ✔" : "\n" + echecs + " constat(s) en échec ✘");
        System.exit(echecs == 0 ? 0 : 1);
    }
}
