import UIKit
import WebKit
import CoreLocation

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        return true
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = BizzooController()
        window.makeKeyAndVisible()
        self.window = window
    }
}

final class BizzooController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply, CLLocationManagerDelegate {
    private var web: WKWebView!
    private let locationManager = CLLocationManager()
    private var positionReply: ((Any?, String?) -> Void)?
    private let variant = Bundle.main.bundleIdentifier?.hasSuffix(".admin") == true ? "admin" : "client"

    // (4.10.0) Les écrans mis à jour depuis le site (voir Ecrans.swift) :
    // le dossier servi — celui de l'application, ou un plus récent rangé
    // dans le téléphone. Choisi à l'ouverture, jamais changé sans recharger.
    private var racineServie: URL?
    private var versionEcrans = 0
    private var quitteLe: Date?
    private var derniereVerification: Date?
    private static let absencePourRecharger: TimeInterval = 30 * 60
    private static let entreDeuxVerifications: TimeInterval = 30 * 60

    private var ecransEmbarques: URL? { Bundle.main.resourceURL?.appendingPathComponent(variant, isDirectory: true) }
    private var racineEcrans: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("ecrans", isDirectory: true)
    }
    private var adresseEcrans: String { "https://www.bizzoomarket.com/" + variant + "/" }
    /// Le numéro des écrans que l'application embarque (lu dans leur liste).
    private var versionEmbarquee: Int {
        guard let embarques = ecransEmbarques else { return Int.max }
        return Ecrans.lire(try? Data(contentsOf: embarques.appendingPathComponent(Ecrans.liste)))?.version ?? Int.max
    }

    /// À l'ouverture : les écrans rangés s'ils sont plus récents et sains, sinon les embarqués.
    private func choisirEcrans() {
        let application = versionEmbarquee
        Ecrans.nettoyer(racineEcrans, versionApplication: application)
        var dossier = Ecrans.dossierActif(racineEcrans, versionApplication: application)
        let version = dossier == nil ? 0 : Ecrans.versionRangee(racineEcrans)
        // Des écrans qui n'ont pas démarré trois fois de suite sont écartés.
        if dossier != nil && !Ecrans.compterEssai(racineEcrans, version: version) { dossier = nil }
        racineServie = dossier ?? ecransEmbarques
        versionEcrans = dossier == nil ? application : version
    }

    private func chargerEcrans() {
        guard let root = racineServie, FileManager.default.fileExists(atPath: root.appendingPathComponent("index.html").path) else { return }
        web.loadFileURL(root.appendingPathComponent("index.html"), allowingReadAccessTo: root)
    }

    /// Va voir le site, hors du fil de l'écran. Les écrans trouvés serviront à la prochaine ouverture.
    private func verifierEcrans() {
        if let derniere = derniereVerification, Date().timeIntervalSince(derniere) < Self.entreDeuxVerifications { return }
        derniereVerification = Date()
        guard let embarques = ecransEmbarques else { return }
        let racine = racineEcrans, application = versionEmbarquee, adresse = adresseEcrans
        if application == Int.max { return }   // pas de liste embarquée : on ne sait pas comparer
        DispatchQueue.global(qos: .utility).async {
            _ = Ecrans.mettreAJour(racine: racine, versionApplication: application, adresse: adresse, embarques: embarques)
        }
    }

    @objc private func partiEnArrierePlan() { quitteLe = Date() }

    @objc private func revenuAuPremierPlan() {
        let absence = quitteLe.map { Date().timeIntervalSince($0) } ?? 0
        quitteLe = nil
        // De retour après une longue absence : les écrans arrivés entre-temps
        // se posent. Jamais après une courte sortie (un paiement à valider).
        if absence >= Self.absencePourRecharger,
           Ecrans.dossierActif(racineEcrans, versionApplication: versionEmbarquee) != nil,
           Ecrans.versionRangee(racineEcrans) > versionEcrans {
            choisirEcrans()
            chargerEcrans()
        }
        verifierEcrans()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "bizzoo")
        if let path = Bundle.main.url(forResource: "bridge", withExtension: "js"), let script = try? String(contentsOf: path) {
            configuration.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        web = WKWebView(frame: .zero, configuration: configuration)
        web.translatesAutoresizingMaskIntoConstraints = false
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        view.addSubview(web)
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            web.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor)
        ])
        locationManager.delegate = self
        choisirEcrans()
        chargerEcrans()
        verifierEcrans()
        NotificationCenter.default.addObserver(self, selector: #selector(partiEnArrierePlan),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(revenuAuPremierPlan),
                                               name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    // Le pont natif reste réservé au contenu embarqué de l'application.
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.isFileURL == true,
              let data = message.body as? [String: Any], let action = data["action"] as? String else {
            replyHandler(nil, "Origine refusée"); return
        }
        switch action {
        case "vivants":
            // (4.10.0) La page a démarré : les écrans en service marchent.
            Ecrans.vivants(racineEcrans)
            replyHandler(true, nil)
        case "position":
            guard positionReply == nil else { replyHandler(nil, "Une demande de position est déjà en cours"); return }
            positionReply = replyHandler
            if locationManager.authorizationStatus == .notDetermined {
                locationManager.requestWhenInUseAuthorization()
            } else { requestPosition() }
        case "share":
            guard let encoded = data["base64"] as? String, encoded.count <= 84_000_000,
                  let bytes = Data(base64Encoded: encoded), let name = data["name"] as? String else {
                replyHandler(nil, "Fichier invalide"); return
            }
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let url = folder.appendingPathComponent(URL(fileURLWithPath: name).lastPathComponent)
                try bytes.write(to: url)
                let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
                sheet.popoverPresentationController?.sourceView = view
                sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
                sheet.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: folder) }
                present(sheet, animated: true)
                replyHandler(true, nil)
            } catch { replyHandler(nil, "Impossible de préparer le fichier") }
        default: replyHandler(nil, "Action inconnue")
        }
    }

    private func requestPosition() {
        if [.authorizedWhenInUse, .authorizedAlways].contains(locationManager.authorizationStatus) {
            locationManager.desiredAccuracy = kCLLocationAccuracyHundredMeters
            locationManager.requestLocation()
        } else {
            positionReply?(nil, "Localisation refusée. Vous pouvez saisir votre adresse.")
            positionReply = nil
        }
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if positionReply != nil && manager.authorizationStatus != .notDetermined { requestPosition() }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last else { return }
        positionReply?(["coords": ["latitude": location.coordinate.latitude, "longitude": location.coordinate.longitude, "accuracy": location.horizontalAccuracy], "timestamp": location.timestamp.timeIntervalSince1970 * 1000], nil)
        positionReply = nil
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        positionReply?(nil, "Position indisponible. Vous pouvez saisir votre adresse.")
        positionReply = nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if url.isFileURL {
            // (4.10.0) Le dossier servi : celui de l'application, ou les écrans rangés.
            guard let root = racineServie?.standardizedFileURL.path,
                  url.standardizedFileURL.path.hasPrefix(root + "/") else { decisionHandler(.cancel); return }
            decisionHandler(.allow); return
        }
        if navigationAction.targetFrame?.isMainFrame == false { decisionHandler(.allow); return }
        if ["https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, url.scheme == "https" { UIApplication.shared.open(url) }
        return nil
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: "BIZZOO", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: "BIZZOO", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Annuler", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "Confirmer", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }
}
