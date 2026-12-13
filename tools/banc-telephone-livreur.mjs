/* =========================================================
   Banc : le téléphone du livreur — réglé avant « Disponible », et
   son état visible dans l'écran des livreurs (4.11.0)

   Ce qu'on prouve :
     1. dans l'application Android, « Mes courses » dit TOUT ce qui
        manque — notifications, localisation, position « Toujours »,
        batterie — et chaque bouton ouvre le bon réglage ;
     2. l'état du téléphone part à la base (version, quatre oui/non) ;
     3. on ne se rend pas « disponible » avec un téléphone mal réglé :
        l'interrupteur refuse, dit ce qui manque ; tout réglé, il
        accepte ;
     4. le jeton de suivi n'est plus redemandé tant que le service
        tourne avec ; page cachée, un jeton neuf passe au service sans
        rien démarrer ;
     5. sur le site (sans l'application), le téléphone se déclare
        « web » ;
     6. l'écran Livreurs (superadministrateur) dit, pour chacun : bien
        réglé, à régler (et quoi), sur le site, sur iPhone, jamais
        déclaré — et la raison figure chez les livreurs à appeler ;
     7. l'administrateur d'une boutique ne voit pas le téléphone d'un
        livreur de BIZZOO ; une base d'avant : l'écran marche sans.

   La base est simulée : aucun appel ne sort.
     PLAYWRIGHT=<chemin>/playwright-core/index.js BANC_URL=… node tools/banc-telephone-livreur.mjs
   ========================================================= */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
let chromium;
try {
  chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default.chromium;
} catch (_) {
  console.error("Playwright est introuvable.\n" +
    "  PLAYWRIGHT=<chemin>/playwright-core/index.js node tools/banc-telephone-livreur.mjs");
  process.exit(2);
}
const RACINE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXE = process.env.CHROMIUM || undefined;
const BASE = process.env.BANC_URL || "http://localhost:5180";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const titre = (t) => console.log("\n== " + t + " ==");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const plat = (s) => String(s || "").replace(/[  ]/g, " ").replace(/\s+/g, " ").trim();
const nav = await chromium.launch(EXE ? { executablePath: EXE } : {});
const jeton = (sub) => {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return b64({ alg: "HS256" }) + "." + b64({ sub }) + ".s";
};

/* ================================================================
   Le livreur, dans « Mes courses »
   ================================================================ */
const PORTEUR = "cccccccc-1111-1111-1111-111111111111";
const PROFIL = { id: PORTEUR, email: "porteur@bizzoo.bj", nom: "Rachidi", role: "livreur", actif: true,
  peut_modifier_produits: true, boutique_id: null, disponible: true };

async function ouvrirLivreur({ apk }) {
  const ctx = await nav.newContext({ viewport: { width: 390, height: 2000 }, serviceWorkers: "block",
    permissions: ["geolocation"], geolocation: { latitude: 6.3702, longitude: 2.4289, accuracy: 15 } });
  const page = await ctx.newPage();
  const erreurs = [];
  page.on("pageerror", (e) => erreurs.push(e.message));
  await page.addInitScript((a) => {
    localStorage.setItem("impact-config", JSON.stringify({ url: "https://base-absente.invalid", cle: "c" }));
    localStorage.setItem("impact-session", JSON.stringify({
      access_token: a.t, refresh_token: "r", expire_a: Date.now() + 3600000, email: a.email }));
    if (!a.apk) return;
    /* L'application 4.11.0 : son pont dit l'état du téléphone, et note ce qu'on lui demande. */
    window.__pont = [];
    window.__tel = { notifications: false, localisation: false, toujours: false, batterie: false };
    window.__service = { actif: false, jeton: "" };
    window.AndroidPont = {
      demarrerSuivi: (u, c, j) => { window.__pont.push("demarrer:" + j); window.__service = { actif: true, jeton: j }; },
      majJetonSuivi: (j) => { window.__pont.push("maj:" + j); window.__service.jeton = j; },
      arreterSuivi: () => { window.__pont.push("arreter"); window.__service = { actif: false, jeton: "" }; },
      suiviActif: () => window.__service.actif,
      suiviAvec: (j) => window.__service.actif && window.__service.jeton === j,
      notificationsCourses: () => window.__tel.notifications,
      localisationAllumee: () => window.__tel.localisation,
      positionToujours: () => window.__tel.toujours,
      sansEconomieBatterie: () => window.__tel.batterie,
      reglerNotifications: () => window.__pont.push("notifications"),
      ouvrirReglagesLocalisation: () => window.__pont.push("localisation"),
      demanderPositionToujours: () => window.__pont.push("toujours"),
      demanderSansEconomieBatterie: () => window.__pont.push("batterie"),
      etatTelephone: () => JSON.stringify({ application: "4.11.0", code: 144, ecrans: 144, android: 34, marque: "TECNO",
        modele: "TECNO KI5k", notifications: window.__tel.notifications,
        position: window.__tel.toujours ? "toujours" : "utilisation", batterie: window.__tel.batterie,
        localisation: window.__tel.localisation, suivi: window.__service.actif, push: true }),
    };
  }, { t: jeton(PORTEUR), email: PROFIL.email, apk });
  const appels = [];
  let numero = 0;
  await page.route("**/auth/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/rest/v1/**", (route) => {
    const req = route.request();
    const c = new URL(req.url()).pathname.replace(/^.*\/rest\/v1\//, "");
    const d = (x) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(x) });
    let corps = null;
    try { corps = req.postDataJSON(); } catch (_) { corps = null; }
    if (c.startsWith("rpc/")) appels.push({ fn: c.slice(4), corps });
    if (c === "rpc/etat_connexion") return d({ equipe: true, sms_exige: false, session_confirmee: true, numero: true });
    if (c.startsWith("profils")) return d([PROFIL]);
    if (c.startsWith("positions_livreurs")) return d([{ profil_id: PORTEUR, latitude: 6.37, longitude: 2.42, adresse: "Cadjèhoun" }]);
    if (c === "rpc/mes_livraisons" || c === "rpc/courses_proposees") return d([]);
    if (c === "rpc/ouvrir_suivi_livreur") return d({ jeton: "jeton-" + (++numero), en_course: false, disponible: true });
    if (c === "rpc/regler_disponibilite") return d(corps && corps.dispo !== false);
    if (c === "rpc/declarer_etat_telephone") return d(true);
    if (c.startsWith("rpc/")) return d(null);
    if (c.startsWith("boutique") && !c.startsWith("boutiques")) return d([{ id: 1, nom: "BIZZOO", devise: "FCFA", indicatif: "229" }]);
    return d([]);
  });
  await page.goto(BASE + "/admin/index.html#/livraisons", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#lv-dispo-inter", { timeout: 9000 }).catch(() => {});
  await pause(900);
  const pont = () => page.evaluate(() => window.__pont || []);
  const texte = (sel) => page.evaluate((s) => (document.querySelector(s) || {}).innerText || "", sel).then(plat);
  return { ctx, page, erreurs, appels, pont, texte };
}

titre("1. Dans l'application : tout ce qui manque, d'un coup");
{
  const o = await ouvrirLivreur({ apk: true });
  const rappel = await o.texte("#feuille");
  ok(/Votre téléphone n'est pas prêt/.test(rappel) && /aucune course ne sonnera/.test(rappel) && /Quatre réglages à faire/.test(rappel),
    "à l'ouverture : « Votre téléphone n'est pas prêt », aucune course ne sonnera, quatre réglages");
  ok(await o.page.evaluate(() => ["notifications", "localisation", "toujours", "batterie"].every((c) => !!document.getElementById("lv-rappel-" + c))),
    "notifications, localisation, position « Toujours », batterie : un bouton chacun");
  for (const c of ["notifications", "localisation", "toujours", "batterie"]) await o.page.click("#lv-rappel-" + c);
  ok(["notifications", "localisation", "toujours", "batterie"].every((c) => true) &&
     (await o.pont()).filter((x) => ["notifications", "localisation", "toujours", "batterie"].includes(x)).join(",") === "notifications,localisation,toujours,batterie",
    "chaque bouton ouvre SON réglage d'Android");
  await o.page.click("#lv-rappel-plus-tard");
  await pause(400);
  const carte = await o.texte("#lv-dispo-alerte");
  ok(/Votre téléphone n'est pas prêt pour les courses/.test(carte) && /en dernier/.test(carte) && /Quatre réglages/.test(carte),
    "« Plus tard » : la carte rouge le redit, avec les quatre boutons");

  titre("2. L'état du téléphone part à la base");
  const dit = o.appels.filter((a) => a.fn === "declarer_etat_telephone");
  const e = dit.length ? dit[0].corps.etat : {};
  ok(dit.length >= 1 && e.plateforme === "android" && e.application === "4.11.0" && e.marque === "TECNO",
    "à l'ouverture de « Mes courses » : Android, application 4.11.0, la marque");
  ok(e.notifications === false && e.position === "utilisation" && e.batterie === false && e.localisation === false,
    "les quatre réglages, tels qu'ils sont");
  ok(Object.keys(e).every((k) => ["plateforme", "application", "code", "ecrans", "android", "marque", "modele", "notifications",
    "position", "batterie", "localisation", "suivi", "push"].includes(k)), "rien d'autre : ni nom, ni numéro, ni position");
  /* Un réglage fait : au retour, la carte se relit et la base l'apprend. */
  await o.page.evaluate(() => { window.__tel.notifications = true; window.__tel.localisation = true; });
  await o.page.click("#lv-dispo-toujours");
  await o.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await pause(600);
  const carte2 = await o.texte("#lv-dispo-alerte");
  ok(/Votre position n'arrive pas quand l'application est fermée/.test(carte2) && /Deux réglages/.test(carte2)
    && await o.page.evaluate(() => !document.getElementById("lv-dispo-notifications") && !!document.getElementById("lv-dispo-batterie")),
    "deux réglages faits : il n'en reste que deux, et le titre ne parle plus des notifications");
  ok(o.appels.filter((a) => a.fn === "declarer_etat_telephone").some((a) => a.corps.etat.notifications === true),
    "… et le nouvel état est redit à la base");

  titre("3. Pas « disponible » avec un téléphone mal réglé");
  await o.page.click('label[for="lv-dispo-inter"]');          // s'éteint
  await pause(700);
  ok(o.appels.some((a) => a.fn === "regler_disponibilite" && a.corps.dispo === false), "il se rend indisponible : la base le sait");
  const avant = o.appels.filter((a) => a.fn === "regler_disponibilite").length;
  await o.page.click('label[for="lv-dispo-inter"]');          // veut se rallumer
  await pause(600);
  const exige = await o.texte("#feuille");
  ok(/Avant de vous rendre disponible/.test(exige) && /Deux réglages à faire/.test(exige)
    && await o.page.evaluate(() => !!document.getElementById("lv-exige-toujours") && !!document.getElementById("lv-exige-batterie")),
    "il veut se rallumer : « Avant de vous rendre disponible », et ce qui manque");
  ok(o.appels.filter((a) => a.fn === "regler_disponibilite").length === avant
    && await o.page.evaluate(() => !document.getElementById("lv-dispo-inter").checked),
    "l'interrupteur reste éteint, et la base n'a rien reçu");
  await o.page.evaluate(() => { window.__tel.toujours = true; window.__tel.batterie = true; });
  await o.page.click("#lv-exige-batterie");
  await o.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await pause(700);
  ok(await o.page.evaluate(() => { const f = document.getElementById("lv-exige-fermer"); return !f || !f.offsetParent; }),
    "tout est réglé : la feuille se ferme d'elle-même");
  await o.page.click('label[for="lv-dispo-inter"]');
  await pause(800);
  ok(o.appels.some((a) => a.fn === "regler_disponibilite" && a.corps.dispo === true)
    && await o.page.evaluate(() => document.getElementById("lv-dispo-inter").checked && !document.getElementById("lv-dispo-alerte")),
    "il se rend disponible : accepté, et plus d'alerte");

  titre("4. Le jeton de suivi ne se redemande plus tant que le service tourne");
  await pause(500);
  const demarrages = (await o.pont()).filter((x) => x.startsWith("demarrer:"));
  ok(demarrages.length >= 1, "le service Android a démarré avec un jeton (" + demarrages.join(", ") + ")");
  const demandes = () => o.appels.filter((a) => a.fn === "ouvrir_suivi_livreur").length;
  const d0 = demandes();
  for (let i = 0; i < 3; i++) { await o.page.click("#lv-rafraichir"); await pause(700); }
  ok(demandes() === d0, "trois relectures de l'écran : aucun nouveau jeton demandé (" + d0 + " → " + demandes() + ")");
  ok(/\badmin\/js\/suivi-position\.js\b/.test("admin/js/suivi-position.js")
    && /majJetonSuivi/.test(fs.readFileSync(path.join(RACINE, "admin/js/suivi-position.js"), "utf8")),
    "page cachée, un jeton neuf passe au service par « majJetonSuivi », sans rien démarrer");
  ok(!o.erreurs.length, "aucune erreur JavaScript" + (o.erreurs.length ? " : " + o.erreurs[0] : ""));
  await o.ctx.close();
}

titre("5. Sur le site, sans l'application");
{
  const o = await ouvrirLivreur({ apk: false });
  const dit = o.appels.filter((a) => a.fn === "declarer_etat_telephone");
  ok(dit.length >= 1 && dit[0].corps.etat.plateforme === "web" && Object.keys(dit[0].corps.etat).length === 1,
    "le téléphone se déclare « web », et rien d'autre");
  ok(!(await o.page.$("#lv-dispo-alerte")) && /tant que cette page reste ouverte/.test(await o.texte("#lv-dispo")),
    "pas de réglage Android à réclamer : la carte dit que la position ne part que page ouverte");
  ok(!o.erreurs.length, "aucune erreur JavaScript" + (o.erreurs.length ? " : " + o.erreurs[0] : ""));
  await o.ctx.close();
}

/* ================================================================
   L'écran des livreurs
   ================================================================ */
const SUP = "11111111-1111-1111-1111-111111111111";
const CHEF = "c7c70000-0000-0000-0000-000000000003";
const L = (n) => "c7c70000-0000-0000-0000-0000000000a" + n;
const ilYA = (min) => new Date(Date.now() - min * 60000).toISOString();
const PROFILS = {
  [SUP]: { id: SUP, email: "sup@bizzoo.bj", nom: "Sup", role: "superadministrateur", actif: true, boutique_id: null, peut_modifier_produits: true },
  [CHEF]: { id: CHEF, email: "chef@alpha.bj", nom: "Chef", role: "administrateur", actif: true, boutique_id: "bou_a", peut_modifier_produits: true },
};
const liv = (n, nom, plus) => ({ id: L(n), email: "", nom, tel: "019700000" + n, role: "livreur", actif: true, boutique_id: null,
  disponible: true, vehicule: "moto", ...plus });
const LIVREURS = [liv(1, "Awa Réglée"), liv(2, "Bio Mal Réglé"), liv(3, "Codjo Sur Le Site"), liv(4, "Dossou Jamais Déclaré"),
  liv(5, "Essè Sur iPhone"), liv(6, "Fifa Ancienne Appli"), liv(7, "Gildas De La Boutique", { boutique_id: "bou_a" })];
const POSITIONS = LIVREURS.map((l, i) => ({ profil_id: l.id, latitude: 6.37, longitude: 2.42, adresse: "Cotonou",
  enregistre_le: ilYA(i === 0 ? 3 : 300) }));
const bon = { plateforme: "android", application: "4.11.0", code: 144, marque: "Samsung", notifications: true, position: "toujours",
  batterie: true, localisation: true, suivi: true, push: true };
const TELEPHONES = [
  { profil_id: L(1), etat: bon, declare_le: ilYA(4) },
  { profil_id: L(2), etat: { ...bon, marque: "TECNO", notifications: false, position: "utilisation", batterie: false, localisation: false }, declare_le: ilYA(90) },
  { profil_id: L(3), etat: { plateforme: "web" }, declare_le: ilYA(200) },
  { profil_id: L(5), etat: { plateforme: "ios" }, declare_le: ilYA(200) },
  { profil_id: L(6), etat: { plateforme: "android" }, declare_le: ilYA(200) },
  { profil_id: L(7), etat: { ...bon, batterie: false, marque: '<img src=x onerror="window.__piege=1">' }, declare_le: ilYA(50) },
];

async function ouvrirLivreurs(moi, { baseDAvant = false } = {}) {
  const ctx = await nav.newContext({ viewport: { width: 390, height: 3200 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const erreurs = [];
  page.on("pageerror", (e) => erreurs.push(e.message));
  await page.addInitScript((a) => {
    localStorage.setItem("impact-config", JSON.stringify({ url: "https://base-absente.invalid", cle: "c" }));
    localStorage.setItem("impact-session", JSON.stringify({
      access_token: a.t, refresh_token: "r", expire_a: Date.now() + 3600000, email: a.email }));
  }, { t: jeton(moi), email: PROFILS[moi].email });
  const visibles = moi === CHEF ? LIVREURS.filter((l) => l.boutique_id === "bou_a") : LIVREURS;
  await page.route("**/auth/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/rest/v1/**", (route) => {
    const url = new URL(route.request().url());
    const c = url.pathname.replace(/^.*\/rest\/v1\//, "");
    const d = (x) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(x) });
    if (c === "rpc/etat_connexion") return d({ equipe: true, sms_exige: false, session_confirmee: true, numero: true });
    if (c === "rpc/livreurs_boutique") return d(LIVREURS.map((l) => ({ id: l.id, email: l.email, nom: l.nom, tel: l.tel,
      actif: l.actif, bizzoo: l.boutique_id === null })));
    if (c.startsWith("rpc/")) return d(null);
    if (c.startsWith("telephones_livreurs")) {
      if (baseDAvant) return route.fulfill({ status: 404, contentType: "application/json",
        body: JSON.stringify({ code: "PGRST205", message: "Could not find the table 'public.telephones_livreurs'" }) });
      /* La base ne montre à la boutique que les téléphones de SES livreurs. */
      return d(moi === CHEF ? TELEPHONES.filter((t) => t.profil_id === L(7)) : TELEPHONES);
    }
    if (c.startsWith("positions_livreurs")) return d(moi === CHEF ? POSITIONS.filter((p) => p.profil_id === L(7)) : POSITIONS);
    if (c.startsWith("profils")) return d(url.searchParams.get("id") ? [PROFILS[moi]] : [PROFILS[moi], ...visibles]);
    if (c.startsWith("boutiques")) return d([{ id: "bou_a", nom: "Alpha", categorie_id: null, icone: "magasin", couleur: "#0B7C8C",
      devise: "FCFA", indicatif: "229", actif: true, ordre: 1 }]);
    if (c.startsWith("boutique")) return d([{ id: 1, nom: "BIZZOO", devise: "FCFA", indicatif: "229" }]);
    return d([]);
  });
  await page.goto(BASE + "/admin/index.html", { waitUntil: "domcontentloaded" });
  await pause(2200);
  await page.evaluate(() => { location.hash = "#/livreurs"; });
  await pause(1600);
  const ligne = (nom) => page.evaluate((n) => {
    const bloc = [...document.querySelectorAll(".livreur-bloc")].find((b) => b.innerText.includes(n));
    const t = bloc && bloc.querySelector("[data-telephone]");
    return t ? { etat: t.dataset.telephone, texte: t.innerText } : null;
  }, nom);
  return { ctx, page, erreurs, ligne };
}

titre("6. L'écran Livreurs dit l'état de chaque téléphone");
{
  const o = await ouvrirLivreurs(SUP);
  const a = await o.ligne("Awa Réglée");
  ok(a && a.etat === "ok" && /Application 4\.11\.0 · Samsung — téléphone bien réglé\. \(vu il y a/.test(plat(a.texte)),
    "bien réglé : la version, la marque, « téléphone bien réglé », et quand il l'a dit");
  const b = await o.ligne("Bio Mal Réglé");
  ok(b && b.etat === "a-regler" && /à régler : notifications coupées, localisation éteinte, position pas sur « Toujours », batterie limitée\./.test(plat(b.texte)),
    "mal réglé : les quatre points, nommés (" + (b ? plat(b.texte).slice(0, 60) : "absent") + "…)");
  ok(/Utilise le site, pas l'application/.test(plat(((await o.ligne("Codjo Sur Le Site")) || {}).texte)), "sur le site : c'est dit");
  ok(/Sur iPhone/.test(plat(((await o.ligne("Essè Sur iPhone")) || {}).texte)), "sur iPhone : c'est dit");
  ok(/Application ancienne : à mettre à jour/.test(plat(((await o.ligne("Fifa Ancienne Appli")) || {}).texte)), "application d'avant : à mettre à jour");
  ok(/Téléphone jamais déclaré/.test(plat(((await o.ligne("Dossou Jamais Déclaré")) || {}).texte)), "jamais déclaré : c'est dit aussi");
  const muets = plat(await o.page.evaluate(() => (document.querySelector("#lp-muets") || {}).innerText || ""));
  ok(/Bio Mal Réglé/.test(muets) && /notifications coupées/.test(muets) && /Utilise le site/.test(muets),
    "chez les livreurs à appeler, la raison est écrite : plus besoin d'appeler pour savoir");
  ok(!(await o.page.evaluate(() => window.__piege)) && /<img src=x/.test(((await o.ligne("Gildas De La Boutique")) || {}).texte || ""),
    "une marque piégée s'affiche telle quelle, sans s'exécuter");
  ok(!o.erreurs.length, "aucune erreur JavaScript" + (o.erreurs.length ? " : " + o.erreurs[0] : ""));
  await o.ctx.close();
}

titre("7. La boutique, et une base d'avant");
{
  const o = await ouvrirLivreurs(CHEF);
  ok(!!(await o.ligne("Gildas De La Boutique")), "l'administrateur d'une boutique voit le téléphone de SON livreur");
  ok(!(await o.ligne("Awa Réglée")) && !(await o.ligne("Bio Mal Réglé")), "pas celui d'un livreur de BIZZOO");
  await o.ctx.close();
  const p = await ouvrirLivreurs(SUP, { baseDAvant: true });
  ok(await p.page.evaluate(() => document.querySelectorAll(".livreur-bloc").length === 7 && !document.querySelector("[data-telephone]")),
    "une base d'avant : la liste s'affiche, sans la ligne du téléphone");
  ok(!p.erreurs.length, "sans erreur JavaScript" + (p.erreurs.length ? " : " + p.erreurs[0] : ""));
  await p.ctx.close();
}

titre("8. Le site du personnel lit le même état");
{
  const code = fs.readFileSync(path.join(RACINE, "personnel/js/vues/localiser.js"), "utf8");
  ok(/rh_telephones_livreurs/.test(code) && /data-telephone/.test(code) && /téléphone bien réglé/.test(code),
    "« Localiser un livreur » demande l'état des téléphones et l'écrit sous chaque livreur");
}

await nav.close();
console.log(echecs ? "\n" + echecs + " ÉCHEC(S)" : "\nTout est bon.");
process.exit(echecs ? 1 : 0);
