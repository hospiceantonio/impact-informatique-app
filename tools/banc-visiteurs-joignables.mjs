/* =========================================================
   Des notifications sans compte (4.15.0)
   =========================================================
     1. un produit en rupture : « Me prévenir » demande la permission,
        déclare l'appareil SANS SESSION, note le produit ; se retire ;
     2. un produit disponible n'a pas ce bouton ;
     3. l'invitation de l'accueil : pas avant trois produits vus, pas
        après « Plus tard » ; la permission n'est jamais demandée seule ;
     4. l'écran Notifications : offres, produits attendus, tout arrêter ;
     5. navigateur de Facebook : Chrome, et le lien ouvre le produit ;
        iPhone, application iPhone, refus : dit, ou tu ;
     6. Android : le jeton du téléphone ; notifications coupées ;
     7. connecté : rien ne relie l'appareil au compte ; se déconnecter
        garde « Me prévenir », « Désactiver » arrête tout ;
     8. (4.16.0) les rappels selon ce qu'on regarde : rien sans l'accord ;
        avec : produits vus, panier, recherche vaine, achat ; retirable ;
     9. (4.16.0) sur le reçu d'une commande payée : le suivi et les offres
        d'un toucher, la commande seule, ou plus tard ;
    10. (4.17.0) la notification touchée : l'écran s'ouvre, l'ouverture et
        l'achat se disent sans dire qui ; les recherches vaines se comptent.

     PLAYWRIGHT=… CHROMIUM=… BANC_URL=… node tools/banc-visiteurs-joignables.mjs
   ========================================================= */
let chromium;
try { chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default.chromium; }
catch (_) { console.error("Playwright est introuvable."); process.exit(2); }
const BASE = process.env.BANC_URL || "http://localhost:5180";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const titre = (t) => console.log("\n== " + t + " ==");
const nav = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const POINT = "https://fcm.googleapis.com/fcm/send/visiteur-1";
const VAPID = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
const FB = "Mozilla/5.0 (Linux; Android 13; SM-A155F) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/440.0.0.0;]";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const SESSION = { access_token: b64({ alg: "HS256" }) + "." + b64({ sub: "bbbbbbbb-0000-0000-0000-00000000000b" }) + ".s",
  refresh_token: "r", expire_a: Date.now() + 3600000, email: "awa@exemple.bj" };

function simuler(o) {
  const abo = { endpoint: o.point, toJSON: () => ({ endpoint: o.point, keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } }),
    unsubscribe: async () => { localStorage.removeItem("banc-abo"); window.__desabonne = true; return true; } };
  const reg = { active: {}, unregister: async () => true, showNotification: async () => {}, pushManager: {
    getSubscription: async () => (localStorage.getItem("banc-abo") ? abo : null),
    subscribe: async () => { localStorage.setItem("banc-abo", "1"); return abo; } } };
  const sw = { ready: Promise.resolve(reg), controller: null, register: async () => reg, getRegistration: async () => reg,
    getRegistrations: async () => [], addEventListener() {}, removeEventListener() {} };
  Object.defineProperty(Navigator.prototype, "serviceWorker", { configurable: true, get: () => sw });
  window.PushManager = function PushManager() {};
  window.Notification = class { static get permission() { return localStorage.getItem("banc-permission") || "default"; }
    static async requestPermission() { window.__demandee = (window.__demandee || 0) + 1;
      localStorage.setItem("banc-permission", o.accorder); return o.accorder; } };
  if (o.android) window.AndroidPont = { jetonPush: () => "jeton-du-telephone-0001", notificationsPermises: () => o.permis,
    reglerNotifications: () => { window.__reglages = true; } };
  if (o.iphoneApp) window.BizzooIOS = {};
}
const prod = (id, nom, stock) => ({ id, boutique_id: "b1", nom, prix: 5000, stock, disponible: stock > 0, categorie_id: "c1",
  description: "", photos: [], images: [], cree_le: "2026-12-01T00:00:00Z" });
async function ouvrir(chemin, o = {}) {
  o = { accorder: "granted", permis: true, point: POINT, ...o };
  const ctx = await nav.newContext({ viewport: { width: 390, height: 1400 }, serviceWorkers: "block",
    ...(o.agent ? { userAgent: o.agent } : {}) });
  const page = await ctx.newPage();
  const x = { ctx, page, appels: [], erreurs: [], visiteur: null };
  page.on("pageerror", (e) => x.erreurs.push(e.message));
  await page.addInitScript((l) => { if (!localStorage.getItem("banc-pret")) {
    localStorage.setItem("banc-pret", "1");
    localStorage.setItem("impact-config", JSON.stringify({ url: "https://base-absente.invalid", cle: "k" }));
    for (const [k, v] of Object.entries(l)) localStorage.setItem(k, v); } },
    { ...(o.session ? { "bizzoo-session": JSON.stringify(SESSION) } : {}), ...(o.local || {}) });
  await page.addInitScript(simuler, o);
  await page.route("**/auth/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/realtime/**", (r) => r.abort());
  await page.route("**/rest/v1/**", (route) => {
    const req = route.request();
    const c = new URL(req.url()).pathname.replace(/^.*\/rest\/v1\//, "");
    const d = (v, s = 200) => route.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(v) });
    if (c.startsWith("rpc/")) {
      const nom = c.slice(4); let corps = {}; try { corps = req.postDataJSON() || {}; } catch (_) { /* vide */ }
      x.appels.push({ nom, corps, session: !!req.headers().authorization });
      if (nom === "cle_push_web") return d(VAPID);
      if (nom === "enregistrer_navigateur" || nom === "oublier_navigateur") return d(true);
      if (nom === "declarer_visiteur") {
        if (o.panne) return d({ code: "42883", message: "function does not exist" }, 404);
        x.visiteur = x.visiteur || { bons_plans: false, attentes: [] };
        if (corps.veut_bons_plans !== null) x.visiteur.bons_plans = corps.veut_bons_plans;
        return d(x.visiteur);
      }
      if (nom === "attendre_produit") {
        if (!x.visiteur) return d(null);
        x.visiteur.attentes = x.visiteur.attentes.filter((p) => p !== corps.le_produit);
        if (corps.oui) x.visiteur.attentes.unshift(corps.le_produit);
        return d(x.visiteur);
      }
      if (nom === "regler_visiteur") { x.visiteur.bons_plans = corps.veut_bons_plans; return d(x.visiteur); }
      if (nom === "regler_gouts") {
        if (o.sansGouts) return d({ code: "PGRST202", message: "not found" }, 404);
        x.visiteur.gouts = corps.veut_rappels; return d(x.visiteur);
      }
      if (nom === "noter_visiteur") return d(x.visiteur && x.visiteur.gouts ? true : null);
      if (nom === "oublier_visiteur") { x.visiteur = null; return d(true); }
      return d(null);
    }
    if (c === "clients") return d([{ id: "bbbbbbbb-0000-0000-0000-00000000000b", nom: "Awa", tel: "0196000000", tel_verifie: true, type_compte: "client", revendeur_etat: "aucune" }]);
    if (c === "boutiques") return d([{ id: "b1", nom: "IMPACT", actif: true, whatsapp: "0197000000" }]);
    if (c === "boutique") return d([{ id: 1, nom: "BIZZOO", devise: "FCFA", indicatif: "229" }]);
    if (c === "categories") return d([{ id: "c1", boutique_id: "b1", nom: "Claviers", ordre: 1 }]);
    if (c === "produits") return d([prod("epuise", "Clavier épuisé", 0), prod("dispo", "Souris", 50), prod("p3", "Écran", 50)]);
    return d([]);
  });
  await page.goto(BASE + "/client/index.html" + chemin, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.querySelector("#vue") && !document.querySelector("#vue .chargement") &&
    document.querySelector("#vue").innerText.trim(), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  return x;
}
const texte = (x, s) => x.page.evaluate((q) => { const z = document.querySelector(q);
  return z && !z.hidden ? z.innerText.replace(/\s+/g, " ").trim() : ""; }, s);
const aller = async (x, h) => { await x.page.evaluate((u) => { location.hash = u; }, h); await x.page.waitForTimeout(700); };
const toucher = async (x, s) => { await x.page.click(s); await x.page.waitForTimeout(500); };
const des = (x, nom) => x.appels.filter((a) => a.nom === nom);
const demandee = (x) => x.page.evaluate(() => window.__demandee || 0);
const fin = async (x) => { ok(!x.erreurs.length, "aucune erreur JavaScript" + (x.erreurs[0] ? " : " + x.erreurs[0] : "")); await x.ctx.close(); };

titre("1. « Me prévenir » sur un produit en rupture");
let x = await ouvrir("#/produit/epuise");
ok(/Me prévenir/.test(await texte(x, "#p-prevenir")) && await demandee(x) === 0, "le bouton est là, rien n'est demandé tout seul");
await toucher(x, "#vj-prevenir");
ok(await demandee(x) === 1, "au toucher, la permission est demandée");
let a = des(x, "declarer_visiteur")[0];
ok(a && a.corps.le_canal === "web" && a.corps.l_adresse === POINT && /^[a-z0-9]{48}$/.test(a.corps.la_cle) && a.corps.la_p256dh.length === 87, "l'appareil est déclaré, avec sa clé tirée au hasard");
ok(a.corps.veut_bons_plans === null, "sans accepter les offres à sa place");
a = des(x, "attendre_produit")[0];
ok(a && a.corps.le_produit === "epuise" && a.corps.oui === true, "le produit est noté");
ok(/Vous serez prévenu/.test(await texte(x, "#p-prevenir")), "la fiche le dit");
await x.page.reload(); await x.page.waitForTimeout(1500);
ok(/Vous serez prévenu/.test(await texte(x, "#p-prevenir")), "et s'en souvient à la prochaine visite");
ok(des(x, "declarer_visiteur").length === 2, "à l'ouverture, l'appareil redonne son adresse");
await toucher(x, "#vj-retirer");
ok(/Prévenez-moi de son retour/.test(await texte(x, "#p-prevenir")) && des(x, "attendre_produit").at(-1).corps.oui === false, "« Ne plus me prévenir » le retire");

titre("2. Un produit disponible");
await aller(x, "#/produit/dispo");
ok(!await x.page.$("#p-prevenir"), "pas de « Me prévenir »");
await fin(x);

titre("3. L'invitation de l'accueil");
x = await ouvrir("#/");
ok(!await texte(x, "#vj-accueil"), "premier passage : rien");
for (const p of ["epuise", "dispo", "p3"]) await aller(x, "#/produit/" + p);
await aller(x, "#/");
ok(/bonnes affaires/.test(await texte(x, "#vj-accueil")) && await demandee(x) === 0, "après trois produits : l'invitation, sans rien demander d'office");
if (process.env.PHOTOS) await x.page.screenshot({ path: process.env.PHOTOS + "/invitation.png" });
await toucher(x, "#vj-non"); await aller(x, "#/produit/dispo"); await aller(x, "#/");
ok(!await texte(x, "#vj-accueil"), "« Plus tard » : elle se tait");
await x.page.evaluate(() => localStorage.setItem("bizzoo-visiteur-taire", String(Date.now() - 31 * 864e5)));
await aller(x, "#/produit/dispo"); await aller(x, "#/");
await toucher(x, "#vj-oui");
ok(des(x, "declarer_visiteur").at(-1).corps.veut_bons_plans === true && !await texte(x, "#vj-accueil"), "un mois plus tard, « Me prévenir » : les offres sont acceptées");

titre("4. L'écran Notifications");
await aller(x, "#/produit/epuise"); await toucher(x, "#vj-prevenir");
await aller(x, "#/connexion");
await toucher(x, "#cp-notifications");
let t = await texte(x, "#vj-choix");
ok(/Offres et nouveautés/.test(t) && /Clavier épuisé/.test(t), "sans compte : les offres, et le produit attendu");
if (process.env.PHOTOS) await x.page.screenshot({ path: process.env.PHOTOS + "/choix.png" });
await toucher(x, "#vj-offres");
ok(des(x, "regler_visiteur").at(-1).corps.veut_bons_plans === false && !await x.page.isChecked("#vj-offres"), "les offres se coupent seules");
await toucher(x, "[data-vj-retirer]");
ok(/Aucun produit attendu/.test(await texte(x, "#vj-choix")), "le produit se retire");
await toucher(x, "#vj-stop");
ok(des(x, "oublier_visiteur").length === 1 && await x.page.evaluate(() => window.__desabonne === true && !localStorage.getItem("bizzoo-visiteur-push")), "« Ne plus rien recevoir » : tout s'efface, le navigateur se désabonne");
ok(await x.page.$("#vj-activer"), "et l'on peut réactiver");
await fin(x);

titre("5. Là où ça ne peut pas marcher");
x = await ouvrir("#/produit/epuise", { agent: FB });
ok(/Ouvrez BIZZOO dans Chrome/.test(await texte(x, "#p-prevenir")) && !await x.page.$("#vj-prevenir"), "navigateur de Facebook : on le dit");
const lien = await x.page.getAttribute("#vj-chrome", "href");
ok(lien.startsWith("intent://www.bizzoomarket.com/client/?ouvrir=produit%2Fepuise#Intent;scheme=https;package=com.android.chrome"), "le bouton ouvre Chrome sur ce produit");
if (process.env.PHOTOS) await x.page.screenshot({ path: process.env.PHOTOS + "/facebook.png" });
await fin(x);
x = await ouvrir("?ouvrir=produit%2Fepuise");
ok(/Clavier épuisé/.test(await texte(x, "#vue")) && !x.page.url().includes("ouvrir="), "« ?ouvrir=produit/… » arrive bien sur la fiche");
await fin(x);
x = await ouvrir("?ouvrir=" + encodeURIComponent("https://pirate.bj/x"));
ok(x.page.url().startsWith(BASE), "une autre adresse n'emmène nulle part");
await fin(x);
x = await ouvrir("#/produit/epuise", { agent: IPHONE });
ok(/écran d'accueil/.test(await texte(x, "#p-prevenir")), "iPhone : la marche à suivre");
await fin(x);
x = await ouvrir("#/produit/epuise", { iphoneApp: true });
ok(!await texte(x, "#p-prevenir"), "application iPhone : rien n'est promis");
await fin(x);
x = await ouvrir("#/produit/epuise", { accorder: "denied" });
await toucher(x, "#vj-prevenir");
ok(!des(x, "declarer_visiteur").length && /refusées/.test(await texte(x, "#p-prevenir")), "refusé : rien n'est déclaré, et c'est dit");
await fin(x);
x = await ouvrir("#/produit/epuise", { panne: true });
await toucher(x, "#vj-prevenir");
ok(/Me prévenir/.test(await texte(x, "#p-prevenir")) && /ne répondent pas/.test(await texte(x, "#toasts")), "base d'avant : un message clair, pas de fausse promesse");
await fin(x);

titre("6. L'application Android");
x = await ouvrir("#/produit/epuise", { android: true });
await toucher(x, "#vj-prevenir");
a = des(x, "declarer_visiteur")[0];
ok(a && a.corps.le_canal === "android" && a.corps.l_adresse === "jeton-du-telephone-0001" && /Vous serez prévenu/.test(await texte(x, "#p-prevenir")), "le jeton du téléphone, sans compte");
await fin(x);
x = await ouvrir("#/produit/epuise", { android: true, permis: false });
await toucher(x, "#vj-prevenir");
ok(await x.page.evaluate(() => window.__reglages === true) && !des(x, "declarer_visiteur").length, "notifications coupées : les réglages s'ouvrent, rien n'est déclaré");
await fin(x);

titre("7. Avec un compte");
x = await ouvrir("#/produit/epuise", { session: true });
await toucher(x, "#vj-prevenir");
ok(["declarer_visiteur", "attendre_produit"].every((n) => des(x, n).length && des(x, n).every((r) => !r.session)), "l'appareil se déclare SANS la session : rien ne le relie au compte");
await aller(x, "#/compte"); await toucher(x, "#pw-activer");
ok(des(x, "enregistrer_navigateur").length === 1, "le compte active aussi ses notifications, sur le même abonnement");
await x.page.evaluate(() => Compte.deconnecter()); await x.page.waitForTimeout(600);
ok(des(x, "oublier_navigateur").length === 1 && !await x.page.evaluate(() => window.__desabonne) && !des(x, "oublier_visiteur").length, "déconnexion : le compte s'oublie, « Me prévenir » reste");
await fin(x);
x = await ouvrir("#/produit/epuise", { session: true });
await toucher(x, "#vj-prevenir"); await aller(x, "#/compte"); await toucher(x, "#pw-activer"); await toucher(x, "#pw-desactiver");
ok(des(x, "oublier_visiteur").length === 1 && await x.page.evaluate(() => window.__desabonne === true), "« Désactiver » : ce navigateur ne reçoit plus rien du tout");
await fin(x);

titre("8. Les rappels selon ce qu'on regarde");
x = await ouvrir("#/produit/epuise");
await toucher(x, "#vj-prevenir");
await aller(x, "#/produit/dispo");
await x.page.evaluate(() => Panier.ajouter("dispo", 1)); await x.page.waitForTimeout(2500);
ok(!des(x, "noter_visiteur").length, "« Me prévenir » ne donne pas cet accord : rien n'est noté");
await aller(x, "#/notifications");
ok(!await x.page.isChecked("#vj-rappels") && /90 jours au plus, sans votre nom/.test(await texte(x, "#vj-choix")), "le choix est là, éteint, et dit ce qui est retenu");
await toucher(x, "#vj-rappels");
ok(await x.page.isChecked("#vj-rappels") && !await x.page.isChecked("#vj-offres"), "il s'allume seul, sans les offres");
const note = (g) => des(x, "noter_visiteur").filter((r) => r.corps.le_genre === g);
ok(note("panier").at(-1)?.corps.les_quoi.join() === "dispo", "le panier du moment est noté");
if (process.env.PHOTOS) await x.page.screenshot({ path: process.env.PHOTOS + "/rappels.png" });
await aller(x, "#/produit/p3"); await aller(x, "#/"); await aller(x, "#/produit/p3");
ok(note("vu").filter((r) => r.corps.les_quoi[0] === "p3").length === 1, "un produit regardé deux fois se note une fois");
ok(des(x, "noter_visiteur").every((r) => !r.session && !/prix|5000/.test(JSON.stringify(r.corps))), "sans session, et sans prix");
await aller(x, "#/recherche");
await x.page.fill("#recherche-champ", "clavier"); await x.page.waitForTimeout(1900);
ok(!note("recherche").length, "une recherche qui trouve ne se note pas");
await x.page.fill("#recherche-champ", "ventilateur"); await x.page.waitForTimeout(1900);
ok(note("recherche").length === 1 && note("recherche")[0].corps.les_quoi[0] === "ventilateur", "une recherche vaine, si");
await x.page.evaluate(() => Panier.vider()); await x.page.waitForTimeout(2500);
ok(note("panier").at(-1).corps.les_quoi.length === 0, "panier vidé : la base le sait");
await x.page.evaluate(() => { Panier.memoriser({ id: "c1", etat: "a_payer", boutiques: [{ lignes: [{ produit_id: "dispo", quantite: 1 }] }] }); Panier.majEtat("c1", "payee"); });
await x.page.waitForTimeout(300);
ok(note("achat").at(-1)?.corps.les_quoi.join() === "dispo", "acheté : on n'en parlera plus");
await aller(x, "#/notifications"); await toucher(x, "#vj-rappels");
const avant = des(x, "noter_visiteur").length;
await aller(x, "#/produit/dispo");
ok(des(x, "regler_gouts").at(-1).corps.veut_rappels === false && des(x, "noter_visiteur").length === avant, "retiré : plus rien n'est noté");
await fin(x);
x = await ouvrir("#/notifications");
await toucher(x, "#vj-activer");
ok(await x.page.isChecked("#vj-offres") && await x.page.isChecked("#vj-rappels"), "« Activer » allume les deux, comme l'écran l'annonce");
await fin(x);
x = await ouvrir("#/notifications", { sansGouts: true });
await toucher(x, "#vj-activer");
ok(await x.page.isChecked("#vj-offres") && !await x.page.isChecked("#vj-rappels"), "base d'avant : les offres marchent, les rappels restent éteints");
await fin(x);

titre("9. Sur le reçu d'une commande payée");
const CMD = (o = {}) => ({ id: "c9", numero: "BZ-9", etat: "payee", total: 5000, devise: "FCFA", client: { nom: "Awa", tel: "0196000000" }, le: Date.now(),
  boutiques: [{ id: "b1", nom: "IMPACT", montant: 5000, etat: "a_preparer", lignes: [{ produit_id: "dispo", nom: "Souris", prix: 5000, quantite: 1 }], ...o }] });
const recu = async (o = {}, c = CMD()) => { const x = await ouvrir("#/", o);
  await x.page.evaluate((c) => Panier.memoriser(c), c); await aller(x, "#/commande/c9"); await x.page.waitForTimeout(500); return x; };
x = await recu({ session: true });
ok(/Suivez votre livraison/.test(await texte(x, "#re-notif")) && await demandee(x) === 0, "connecté : proposé sous la commande confirmée, rien n'est demandé tout seul");
ok(/90 jours au plus/.test(await texte(x, "#re-notif")), "et dit ce qui est retenu");
if (process.env.PHOTOS) await x.page.screenshot({ path: process.env.PHOTOS + "/recu.png" });
await toucher(x, "#vj-tout"); await x.page.waitForTimeout(500);
ok(des(x, "enregistrer_navigateur").length === 1 && x.visiteur?.bons_plans === true && x.visiteur?.gouts === true, "« Tout accepter » : le suivi, les offres et les rappels, d'un seul toucher");
ok(await texte(x, "#re-notif") === "", "puis la proposition s'en va");
await fin(x);
x = await recu({ session: true });
await toucher(x, "#vj-commande"); await x.page.waitForTimeout(500);
ok(des(x, "enregistrer_navigateur").length === 1 && !x.visiteur && await texte(x, "#re-notif") === "", "« Seulement ma commande » : le suivi, et aucune offre");
await fin(x);
x = await recu({ session: true });
await toucher(x, "#vj-plus-tard"); await aller(x, "#/"); await aller(x, "#/commande/c9");
ok(await texte(x, "#re-notif") === "" && await demandee(x) === 0, "« Plus tard » : plus rien pour cette commande");
await x.page.evaluate((c) => Panier.memoriser({ ...c, id: "c10" }), CMD()); await aller(x, "#/commande/c10");
ok(/Suivez votre livraison/.test(await texte(x, "#re-notif")), "la commande suivante le propose à nouveau");
await fin(x);
x = await recu({ session: true, accorder: "denied" });
await toucher(x, "#vj-tout"); await x.page.waitForTimeout(500);
ok(!des(x, "enregistrer_navigateur").length && !x.visiteur && await texte(x, "#re-notif") === "", "refusé : rien n'est déclaré, et on n'insiste pas");
await fin(x);
x = await recu();
ok(/bonnes affaires/.test(await texte(x, "#re-notif")) && !/livraison en direct/.test(await texte(x, "#re-notif")), "sans compte : les offres, sans promettre un suivi impossible");
await fin(x);
x = await recu({ session: true }, CMD({ etat: "remise" }));
ok(await texte(x, "#re-notif") === "", "commande terminée : rien à suivre");
await fin(x);
x = await recu({ session: true }, { ...CMD(), etat: "a_payer" });
ok(!await x.page.$("#re-notif"), "pas encore payée : rien");
await fin(x);
x = await recu({ session: true, android: true });
await toucher(x, "#vj-non").catch(() => {});
ok(!/livraison en direct/.test(await texte(x, "#re-notif")), "Android déjà autorisé : le suivi marche, on ne le redemande pas");
await fin(x);
x = await recu({ session: true, android: true, permis: false });
await toucher(x, "#vj-commande");
ok(await x.page.evaluate(() => window.__reglages === true) && /Suivez votre livraison/.test(await texte(x, "#re-notif")), "Android coupé : les réglages s'ouvrent, la proposition reste");
await fin(x);

console.log(echecs ? "\n" + echecs + " échec(s)" : "\nTout passe.");
titre("10. La notification touchée, et ce qu'on ne trouve pas");
const N = "0a1b2c3d-0000-4000-8000-00000000c0de";
x = await ouvrir("#/produit/dispo?n=" + N, { session: true });
ok(/Souris/.test(await texte(x, "#vue")) && await x.page.evaluate(() => location.hash) === "#/produit/dispo", "le produit s'ouvre, et le numéro quitte l'adresse");
ok(des(x, "noter_ouverture").length === 1 && des(x, "noter_ouverture")[0].corps.le_jeton === N && !des(x, "noter_ouverture")[0].session,
  "l'ouverture se dit une fois, sans le compte");
await aller(x, "#/");
await aller(x, "#/promos?n=" + N.replace("0a", "ff"));
ok(await x.page.evaluate(() => location.hash) === "#/promos" && des(x, "noter_ouverture").length === 2, "application déjà ouverte : pareil");
await x.page.evaluate(() => { Panier.memoriser({ id: "c1", etat: "a_payer", boutiques: [] }); Panier.majEtat("c1", "payee"); });
await x.page.waitForTimeout(400);
a = des(x, "noter_vente_push");
ok(a.length === 1 && a[0].corps.le_jeton === N.replace("0a", "ff") && a[0].corps.la_commande === "c1" && !a[0].session, "l'achat revient à la dernière notification ouverte");
await fin(x);
x = await ouvrir("#/", { local: { "bizzoo-visiteur-push-ouverte": JSON.stringify({ n: N, le: Date.now() - 4 * 24 * 3600 * 1000, dit: true }) } });
await x.page.evaluate(() => { Panier.memoriser({ id: "c1", etat: "a_payer", boutiques: [] }); Panier.majEtat("c1", "payee"); });
await x.page.waitForTimeout(400);
ok(!des(x, "noter_vente_push").length, "quatre jours après : ce n'est plus elle");
await aller(x, "#/?n=pas-un-numero");
ok(!des(x, "noter_ouverture").length && !!await texte(x, "#vue"), "un lien mal formé n'est pas un numéro, et l'accueil s'ouvre");
await aller(x, "#/recherche");
await x.page.fill("#recherche-champ", "clavier"); await x.page.waitForTimeout(1900);
await x.page.fill("#recherche-champ", "ventilateur"); await x.page.waitForTimeout(1900);
await x.page.fill("#recherche-champ", ""); await x.page.fill("#recherche-champ", "Ventilateur"); await x.page.waitForTimeout(1900);
a = des(x, "noter_recherche_vide");
ok(a.length === 1 && a[0].corps.les_mots === "ventilateur" && Object.keys(a[0].corps).length === 1 && !des(x, "noter_visiteur").length,
  "sans accord : les mots introuvables se comptent une fois, et rien d'autre");
await fin(x);

await nav.close();
process.exit(echecs ? 1 : 0);
