// Banc des écrans mis à jour depuis le site, côté iPhone (4.10.0).
// Compilé avec ios/Sources/Ecrans.swift, sans UIKit :
//   swiftc ios/Sources/Ecrans.swift ios/essais/main.swift -o essai
//   (un serveur de fichiers local sert le dossier « site ») ./essai <dossier site> <adresse>
// Voir .github/workflows/ios.yml. Rien ne sort de la machine.
import Foundation

var echecs = 0
func ok(_ vrai: Bool, _ quoi: String) {
    if !vrai { echecs += 1 }
    print((vrai ? "  ok     " : "  ÉCHEC  ") + quoi)
}
func titre(_ t: String) { print("\n== " + t + " ==") }

let fm = FileManager.default
let site = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let adresse = CommandLine.arguments[2]          // http://127.0.0.1:PORT/
let temp = fm.temporaryDirectory.appendingPathComponent("ecrans-essai-" + UUID().uuidString, isDirectory: true)
let racine = temp.appendingPathComponent("rangement", isDirectory: true)
let embarques = temp.appendingPathComponent("embarques", isDirectory: true)

func poser(_ dossier: URL, _ fichiers: [(String, String)], version: Int, coquille: Int, abime: String? = nil) {
    try? fm.removeItem(at: dossier)
    var liste = Ecrans.Liste()
    liste.version = version
    liste.coquille = coquille
    for (chemin, contenu) in fichiers {
        let cible = dossier.appendingPathComponent(chemin)
        try! fm.createDirectory(at: cible.deletingLastPathComponent(), withIntermediateDirectories: true)
        let octets = Data(contenu.utf8)
        try! (chemin == abime ? Data("PIRATÉ".utf8) : octets).write(to: cible)
        liste.chemins.append(chemin)
        liste.fichiers[chemin] = Ecrans.Fichier(empreinte: Ecrans.empreinte(octets), taille: octets.count)
    }
    try! Ecrans.ecrire(liste).write(to: dossier.appendingPathComponent(Ecrans.liste))
}
func lireTexte(_ url: URL) -> String { (try? String(contentsOf: url, encoding: .utf8)) ?? "<absent>" }
func maj(_ application: Int, _ ou: String? = nil) -> Ecrans.Resultat {
    Ecrans.mettreAJour(racine: racine, versionApplication: application, adresse: ou ?? adresse, embarques: embarques)
}

Ecrans.banc = true
let v143 = [("index.html", "<html>143</html>"), ("js/app.js", "var version = 143;"), ("css/style.css", "body{}"), ("icons/vieux.png", "vieux")]
poser(embarques, v143, version: 143, coquille: 143)

titre("1. Le site n'a rien de plus récent")
poser(site, v143, version: 143, coquille: 143)
ok(maj(143) == .rienDeNeuf, "même version : rien à faire")
ok(Ecrans.dossierActif(racine, versionApplication: 143) == nil, "l'application sert ses écrans embarqués")

titre("2. Une livraison : un fichier changé, un nouveau, un retiré")
let v144 = [("index.html", "<html>143</html>"), ("js/app.js", "var version = 144; // corrigé"), ("css/style.css", "body{}"), ("js/vues/securite.js", "// nouvel écran")]
poser(site, v144, version: 144, coquille: 143)
ok(maj(143) == .ecransPrets, "les écrans 144 sont rangés")
let actif = Ecrans.dossierActif(racine, versionApplication: 143)
ok(actif?.lastPathComponent == "v144" && Ecrans.versionRangee(racine) == 144, "ils serviront à la prochaine ouverture")
if let a = actif {
    ok(lireTexte(a.appendingPathComponent("js/app.js")).contains("144")
        && lireTexte(a.appendingPathComponent("index.html")) == "<html>143</html>"
        && lireTexte(a.appendingPathComponent("js/vues/securite.js")) == "// nouvel écran", "le changé, l'inchangé et le nouveau sont là")
    ok(!fm.fileExists(atPath: a.appendingPathComponent("icons/vieux.png").path), "le fichier retiré n'y est pas")
}
ok(!fm.fileExists(atPath: racine.appendingPathComponent("preparation").path), "rien ne traîne après coup")
ok(maj(143) == .rienDeNeuf, "redemander ne change rien")

titre("3. Un fichier abîmé sur le site : rien n'est gardé")
let v145 = [("index.html", "<html>143</html>"), ("js/app.js", "var version = 145;"), ("css/style.css", "body{}"), ("js/vues/securite.js", "// nouvel écran"), ("js/neuf.js", "// 145")]
poser(site, v145, version: 145, coquille: 143, abime: "js/neuf.js")
ok(maj(143) == .echec, "une empreinte qui ne correspond pas : échec")
ok(Ecrans.versionRangee(racine) == 144 && !fm.fileExists(atPath: racine.appendingPathComponent("v145").path)
    && !fm.fileExists(atPath: racine.appendingPathComponent("preparation").path), "les écrans 144 restent, rien de 145 n'est gardé")
try? fm.removeItem(at: site.appendingPathComponent("js/neuf.js"))
ok(maj(143) == .echec, "un fichier absent du site : échec")

titre("4. De 144 à 145")
poser(site, v145, version: 145, coquille: 143)
ok(maj(143) == .ecransPrets, "les écrans 145 sont rangés")
Ecrans.nettoyer(racine, versionApplication: 143)
ok(!fm.fileExists(atPath: racine.appendingPathComponent("v144").path)
    && fm.fileExists(atPath: racine.appendingPathComponent("v145/index.html").path), "au démarrage suivant, seuls les 145 sont gardés")

titre("5. Des écrans faits pour une application plus récente")
poser(site, v145.map { $0.0 == "js/app.js" ? ($0.0, "var version = 150;") : $0 }, version: 150, coquille: 148)
ok(maj(143) == .applicationTropAncienne && Ecrans.versionRangee(racine) == 145, "l'application 143 les ignore, les 145 restent")

titre("6. Une liste mal formée, une adresse douteuse")
let bon = Ecrans.empreinte(Data("x".utf8))
let mauvaises = [
    "", "version 151\n", "version 151\ncoquille 143\n",
    "version 151\ncoquille 143\n\(bon) 1 js/app.js\n",
    "version 151\ncoquille 143\n\(bon) 1 index.html\n\(bon) 1 ../../secret\n",
    "version 151\ncoquille 143\n\(bon) 1 index.html\n\(bon) 1 /etc/passwd\n",
    "version 151\ncoquille 143\n\(bon) 1 index.html\n\(bon) 1 js/..hidden/x.js\n",
    "version 151\ncoquille 143\n\(bon) 1 index.html\n\(bon) 1 index.html\n",
    "version 151\ncoquille 143\n\(bon) 1 index.html\n\(bon) 1 maj.txt\n",
    "version 151\ncoquille 143\n\(bon) 999999999999 index.html\n",
    "version 151\ncoquille 143\n\(bon) -1 index.html\n",
    "version 151\ncoquille 143\nPAS-UNE-EMPREINTE 1 index.html\n",
    "version abc\ncoquille 143\n\(bon) 1 index.html\n",
    "version 151\ncoquille 143\n\(bon) 1 index.html\nune ligne en trop\n",
    "<html>Page d'erreur de l'hébergeur</html>",
]
let refusees = mauvaises.filter { Ecrans.lire(Data($0.utf8)) == nil }.count
ok(refusees == mauvaises.count, "quinze listes mal formées, toutes refusées (\(refusees)/\(mauvaises.count))")
ok(Ecrans.lire(Data("version 151\ncoquille 143\n\(bon) 1 index.html\n\(bon) 1 vendor/leaflet/LICENSE\n".utf8)) != nil, "une liste saine passe")
poser(site, v145.map { $0.0 == "js/app.js" ? ($0.0, "var version = 151;") : $0 }, version: 151, coquille: 143)
Ecrans.banc = false
ok(maj(143) == .echec, "sans HTTPS : refusé (hors banc)")
Ecrans.banc = true
ok(maj(143, "ftp://exemple/") == .echec && maj(143, adresse + "maj") == .echec, "une adresse qui n'en est pas une : refusée")
ok(maj(143, "http://127.0.0.1:9/") == .echec && Ecrans.versionRangee(racine) == 145, "le site injoignable : échec, rien ne bouge")

titre("7. Des écrans qui ne démarrent pas sont écartés")
ok(maj(143) == .ecransPrets, "les écrans 151 sont rangés")
Ecrans.nettoyer(racine, versionApplication: 143)
ok(Ecrans.compterEssai(racine, version: 151), "première ouverture")
Ecrans.vivants(racine)
ok(Ecrans.compterEssai(racine, version: 151) && Ecrans.compterEssai(racine, version: 151) && Ecrans.compterEssai(racine, version: 151),
   "la page a fait signe : trois ouvertures de plus passent")
ok(!Ecrans.compterEssai(racine, version: 151), "trois ouvertures sans signe : ces écrans sont écartés")
ok(Ecrans.dossierActif(racine, versionApplication: 143) == nil, "l'application revient à ses écrans embarqués")
ok(maj(143) == .rienDeNeuf, "elle ne les reprend pas")
poser(site, v145.map { $0.0 == "js/app.js" ? ($0.0, "var version = 152; // réparé") : $0 }, version: 152, coquille: 143)
ok(maj(143) == .ecransPrets && Ecrans.dossierActif(racine, versionApplication: 143)?.lastPathComponent == "v152", "la livraison suivante est prise")

titre("8. Une vraie mise à jour de l'application reprend la main")
ok(Ecrans.dossierActif(racine, versionApplication: 152) == nil, "application 152, écrans rangés 152 : ce sont les siens qui valent")
ok(((try? fm.contentsOfDirectory(atPath: racine.path)) ?? ["?"]).isEmpty, "le téléphone est débarrassé des écrans rangés")

if CommandLine.arguments.count > 3 {
    titre("9. Les vraies listes embarquées se lisent")
    for dossier in CommandLine.arguments[3...] {
        let l = Ecrans.lire(try? Data(contentsOf: URL(fileURLWithPath: dossier).appendingPathComponent(Ecrans.liste)))
        ok(l != nil && (l?.fichiers["js/app.js"] != nil), dossier + (l == nil ? " : illisible" : " : version \(l!.version), \(l!.chemins.count) fichiers"))
    }
}

try? fm.removeItem(at: temp)
print(echecs == 0 ? "\nLes écrans de l'iPhone se mettent à jour sans risque ✔" : "\n\(echecs) constat(s) en échec ✘")
exit(echecs == 0 ? 0 : 1)
