import Foundation
import CryptoKit

/// (4.10.0) LES ÉCRANS SE METTENT À JOUR SANS RÉINSTALLER L'APPLICATION.
///
/// Le jumeau, pour l'iPhone, de `Ecrans.java` (Android) — mêmes règles,
/// même liste « maj.txt » publiée par le site à côté des écrans :
///
///     version 143
///     coquille 143
///     <empreinte sha-256> <taille> <chemin>
///
/// L'application embarque ses écrans ; elle va voir sur le site s'il en
/// existe de plus récents, ne télécharge que les fichiers qui ont changé,
/// vérifie chaque empreinte, et s'en sert à l'ouverture suivante. Les
/// pages restent lues dans les fichiers du téléphone : personne n'est
/// déconnecté, et l'application s'ouvre toujours sans réseau.
///
/// Ce qui protège : HTTPS vers le site seulement, sans redirection ; un
/// seul fichier qui ne correspond pas à son empreinte, et rien n'est
/// gardé ; les écrans neufs se posent d'un geste (un dossier renommé) ;
/// des écrans qui ne démarrent pas trois fois de suite sont écartés.
///
/// Rien ici ne dépend d'UIKit : ce fichier s'éprouve seul
/// (ios/essais/EssaiEcrans.swift).
enum Ecrans {
    static let liste = "maj.txt"
    static let essaisMaxi = 3
    /// Le banc d'essai seul sert ses fichiers depuis l'ordinateur, sans HTTPS.
    static var banc = false

    private static let fichiersMaxi = 2000
    private static let octetsParFichier = 8 * 1024 * 1024
    private static let octetsEnTout = 40 * 1024 * 1024

    struct Fichier { let empreinte: String; let taille: Int }
    struct Liste {
        var version = 0
        var coquille = 0
        var chemins: [String] = []
        var fichiers: [String: Fichier] = [:]
    }
    enum Resultat { case rienDeNeuf, ecransPrets, applicationTropAncienne, echec }

    // MARK: Lire la liste

    private static let permis = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-")

    static func cheminSur(_ chemin: String) -> Bool {
        if chemin.isEmpty || chemin.count > 200 || chemin == liste || chemin.contains("..") { return false }
        for partie in chemin.split(separator: "/", omittingEmptySubsequences: false) {
            guard let premier = partie.first, premier != "." else { return false }
            if !partie.allSatisfy({ permis.contains($0) }) { return false }
        }
        return true
    }

    private static func estEmpreinte(_ mot: Substring) -> Bool {
        mot.count == 64 && mot.allSatisfy { "0123456789abcdef".contains($0) }
    }

    /// nil si la liste est mal formée : on ne devine rien.
    static func lire(_ donnees: Data?) -> Liste? {
        guard let donnees = donnees, !donnees.isEmpty, donnees.count <= 1024 * 1024,
              let texte = String(data: donnees, encoding: .utf8) else { return nil }
        var resultat = Liste()
        var total = 0
        for brute in texte.split(whereSeparator: { $0 == "\n" || $0 == "\r\n" || $0 == "\r" }) {
            let ligne = brute.trimmingCharacters(in: .whitespaces)
            if ligne.isEmpty || ligne.hasPrefix("#") { continue }
            let mots = ligne.split(separator: " ", omittingEmptySubsequences: false)
            if mots.count == 2, mots[0] == "version", let n = Int(mots[1]) {
                resultat.version = n
            } else if mots.count == 2, mots[0] == "coquille", let n = Int(mots[1]) {
                resultat.coquille = n
            } else if mots.count == 3, estEmpreinte(mots[0]), let taille = Int(mots[1]) {
                let chemin = String(mots[2])
                if taille < 0 || taille > octetsParFichier || !cheminSur(chemin) { return nil }
                if resultat.fichiers[chemin] != nil { return nil }
                resultat.fichiers[chemin] = Fichier(empreinte: String(mots[0]), taille: taille)
                resultat.chemins.append(chemin)
                total += taille
            } else {
                return nil
            }
        }
        if resultat.version <= 0 || resultat.coquille <= 0 { return nil }
        if resultat.chemins.isEmpty || resultat.chemins.count > fichiersMaxi || total > octetsEnTout { return nil }
        if resultat.fichiers["index.html"] == nil { return nil }
        return resultat
    }

    static func ecrire(_ l: Liste) -> Data {
        var texte = "version \(l.version)\ncoquille \(l.coquille)\n"
        for chemin in l.chemins {
            if let f = l.fichiers[chemin] { texte += "\(f.empreinte) \(f.taille) \(chemin)\n" }
        }
        return Data(texte.utf8)
    }

    // MARK: Ce que le téléphone a déjà

    private static let fm = FileManager.default

    private static func dossierDe(_ racine: URL, _ version: Int) -> URL {
        racine.appendingPathComponent("v\(version)", isDirectory: true)
    }
    private static func lireNombre(_ fichier: URL) -> Int {
        guard let d = try? Data(contentsOf: fichier), d.count <= 64, let t = String(data: d, encoding: .utf8) else { return 0 }
        return Int(t.trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
    }
    private static func ecrireNombre(_ fichier: URL, _ nombre: Int) {
        try? Data(String(nombre).utf8).write(to: fichier, options: .atomic)
    }
    private static func existe(_ url: URL) -> Bool { fm.fileExists(atPath: url.path) }

    /// La version des écrans rangés dans le téléphone et prêts à servir (0 : aucune).
    static func versionRangee(_ racine: URL) -> Int {
        let version = lireNombre(racine.appendingPathComponent("actif"))
        if version <= 0 { return 0 }
        let dossier = dossierDe(racine, version)
        return existe(dossier.appendingPathComponent("index.html")) && existe(dossier.appendingPathComponent(liste)) ? version : 0
    }

    /// Le dossier d'écrans à servir, ou nil pour ceux que l'application
    /// embarque. Des écrans rangés ne servent que s'ils sont PLUS RÉCENTS
    /// que ceux de l'application, et s'ils n'ont pas été écartés.
    static func dossierActif(_ racine: URL, versionApplication: Int) -> URL? {
        let version = versionRangee(racine)
        if version <= versionApplication {
            if version > 0 || lireNombre(racine.appendingPathComponent("actif")) > 0 { vider(racine, garder: 0) }
            return nil
        }
        if lireNombre(racine.appendingPathComponent("ecarte")) == version { return nil }
        return dossierDe(racine, version)
    }

    /// À appeler quand l'application charge des écrans rangés. « false » :
    /// ils ont déjà raté trop d'ouvertures, ils sont écartés.
    static func compterEssai(_ racine: URL, version: Int) -> Bool {
        let essais = racine.appendingPathComponent("essais")
        let deja = lireNombre(racine.appendingPathComponent("essais-version")) == version ? lireNombre(essais) : 0
        if deja >= essaisMaxi {
            ecrireNombre(racine.appendingPathComponent("ecarte"), version)
            return false
        }
        ecrireNombre(racine.appendingPathComponent("essais-version"), version)
        ecrireNombre(essais, deja + 1)
        return true
    }

    /// La page a démarré : ces écrans marchent, le compteur repart de zéro.
    static func vivants(_ racine: URL) {
        ecrireNombre(racine.appendingPathComponent("essais"), 0)
    }

    /// Retire tout, sauf le dossier de la version à garder (0 : rien à garder).
    static func vider(_ racine: URL, garder: Int) {
        guard let contenu = try? fm.contentsOfDirectory(at: racine, includingPropertiesForKeys: nil) else { return }
        for f in contenu {
            let nom = f.lastPathComponent
            var estDossier: ObjCBool = false
            _ = fm.fileExists(atPath: f.path, isDirectory: &estDossier)
            if garder > 0 && nom == "v\(garder)" { continue }
            if estDossier.boolValue && nom.hasPrefix("v") { try? fm.removeItem(at: f) }
            else if garder == 0 && !estDossier.boolValue { try? fm.removeItem(at: f) }
        }
    }

    /// Au démarrage : ne garder que les écrans en service.
    static func nettoyer(_ racine: URL, versionApplication: Int) {
        if dossierActif(racine, versionApplication: versionApplication) != nil {
            vider(racine, garder: versionRangee(racine))
        }
    }

    // MARK: Aller chercher les écrans plus récents

    private static let verrou = NSLock()

    /// Regarde la liste du site ; s'il y a plus récent, range les écrans.
    /// `adresse` finit par « / ». `embarques` : le dossier des écrans de
    /// l'application. À appeler HORS du fil de l'écran. Ne touche jamais
    /// aux écrans en service.
    static func mettreAJour(racine: URL, versionApplication: Int, adresse: String, embarques: URL) -> Resultat {
        verrou.lock()
        defer { verrou.unlock() }
        guard adresse.hasSuffix("/") else { return .echec }
        guard adresse.hasPrefix("https://") || (banc && adresse.hasPrefix("http://127.0.0.1:")) else { return .echec }
        try? fm.createDirectory(at: racine, withIntermediateDirectories: true)
        guard let site = lire(telecharger(adresse + liste, maxi: 1024 * 1024)) else { return .echec }

        let rangee = versionRangee(racine)
        if site.version <= max(versionApplication, rangee) { return .rienDeNeuf }
        if lireNombre(racine.appendingPathComponent("ecarte")) == site.version { return .rienDeNeuf }
        if versionApplication < site.coquille { return .applicationTropAncienne }

        // Ce qu'on a déjà, pour ne télécharger que ce qui a changé.
        let source = rangee > 0 ? dossierDe(racine, rangee) : embarques
        let connue = lire(try? Data(contentsOf: source.appendingPathComponent(liste)))

        let preparation = racine.appendingPathComponent("preparation", isDirectory: true)
        try? fm.removeItem(at: preparation)
        var reussi = false
        defer { if !reussi { try? fm.removeItem(at: preparation) } }
        do {
            try fm.createDirectory(at: preparation, withIntermediateDirectories: true)
            for chemin in site.chemins {
                guard let voulu = site.fichiers[chemin] else { return .echec }
                let cible = preparation.appendingPathComponent(chemin)
                try fm.createDirectory(at: cible.deletingLastPathComponent(), withIntermediateDirectories: true)
                var contenu: Data?
                if let connu = connue?.fichiers[chemin], connu.empreinte == voulu.empreinte,
                   let deja = try? Data(contentsOf: source.appendingPathComponent(chemin)), empreinte(deja) == voulu.empreinte {
                    contenu = deja
                }
                if contenu == nil {
                    guard let recu = telecharger(adresse + chemin, maxi: voulu.taille), empreinte(recu) == voulu.empreinte else { return .echec }
                    contenu = recu
                }
                guard let octets = contenu, octets.count == voulu.taille else { return .echec }
                try octets.write(to: cible)
            }
            try ecrire(site).write(to: preparation.appendingPathComponent(liste))
            let definitif = dossierDe(racine, site.version)
            try? fm.removeItem(at: definitif)
            try fm.moveItem(at: preparation, to: definitif)
            reussi = true
            ecrireNombre(racine.appendingPathComponent("actif"), site.version)
            return .ecransPrets
        } catch {
            return .echec
        }
    }

    // MARK: Le réseau

    static func empreinte(_ donnees: Data) -> String {
        SHA256.hash(data: donnees).map { String(format: "%02x", $0) }.joined()
    }

    /// Jamais ailleurs que sur le site : une redirection est un échec.
    private final class SansRedirection: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private final class Boite { var donnees: Data? }

    private static func telecharger(_ adresse: String, maxi: Int) -> Data? {
        guard let url = URL(string: adresse) else { return nil }
        var demande = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 30)
        demande.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        let session = URLSession(configuration: .ephemeral, delegate: SansRedirection(), delegateQueue: nil)
        let attente = DispatchSemaphore(value: 0)
        let boite = Boite()
        session.dataTask(with: demande) { donnees, reponse, erreur in
            if erreur == nil, let http = reponse as? HTTPURLResponse, http.statusCode == 200,
               let d = donnees, d.count <= maxi {
                boite.donnees = d
            }
            attente.signal()
        }.resume()
        attente.wait()
        session.finishTasksAndInvalidate()
        return boite.donnees
    }
}
