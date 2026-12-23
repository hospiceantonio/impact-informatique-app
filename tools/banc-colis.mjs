/* =========================================================
   Banc : livraison de colis — le client fait porter un colis d'un
   lieu à un autre (4.13.0)

   Ce qu'on prouve :
     1. l'accueil mène à « Livraison de colis » ; sans compte, l'écran
        invite à se connecter et ne montre pas le formulaire ;
     2. le service n'est pas réglé (pas de livraison au kilomètre) :
        l'écran le dit ;
     3. connecté : les deux lieux se choisissent par leur nom, l'adresse
        prend le nom du lieu, le contact de la récupération est celui du
        compte ; le PRIX est celui que la base rend, et il se redemande
        quand le véhicule change ;
     4. il manque quelque chose : rien ne part, et l'écran dit quoi ;
     5. « Payer » : la demande part à « creer_colis » au nom du compte,
        avec les deux lieux et les deux contacts ; puis le paiement
        s'ouvre pour CETTE demande ; le reçu parle d'une course, pas
        d'une boutique ; le panier du client n'est pas touché ;
     6. le reçu d'une course payée, relue en base : « Course
        confirmée ! », ses propres étapes, « Le colis est bien arrivé » ;
     8. (4.14.0) la route : le serveur la mesure au nom du compte AVANT
        le devis, et l'écran dit « par la route » ; s'il n'y arrive pas,
        le devis reste estimé ;
     7. une base d'avant : l'écran dit que le service n'est pas ouvert,
        et « Mes commandes » se lit toujours.

   La base et les fonctions sont simulées : aucun appel ne sort.
     PLAYWRIGHT=<chemin>/playwright-core/index.js BANC_URL=… node tools/banc-colis.mjs
   ========================================================= */
let chromium;
try {
  chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default.chromium;
} catch (_) {
  console.error("Playwright est introuvable.\n" +
    "  PLAYWRIGHT=<chemin>/playwright-core/index.js node tools/banc-colis.mjs");
  process.exit(2);
}
const EXE = process.env.CHROMIUM || undefined;
const BASE = process.env.BANC_URL || "http://localhost:5180";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const titre = (t) => console.log("\n== " + t + " ==");
const plat = (s) => String(s || "").replace(/[\u00a0\u202f]/g, " ").replace(/\s+/g, " ").trim();
const nav = await chromium.launch(EXE ? { executablePath: EXE } : {});

const MOI = "44444444-4444-4444-4444-444444444444";
const BOU = [{ id: "bou_a", nom: "Impact Informatique", secteur: "Informatique", categorie_id: "cat_hightech",
  icone: "portable", couleur: "#0047D9", devise: "FCFA", indicatif: "229", actif: true, ordre: 1 },
  { id: "bou_b", nom: "Marché Afi", secteur: "Mode", categorie_id: "cat_mode",
  icone: "tshirt", couleur: "#0047D9", devise: "FCFA", indicatif: "229", actif: true, ordre: 2 }];
const PRODUIT = { id: "prod_1", code: "100061", nom: "Souris sans fil", reference: "SOU-1", prix: 7500,
  boutique_id: "bou_a", categorie_id: "cat_hightech", sous_categorie_id: null, stock: 5,
  disponible: true, sur_commande: false, images: [], video: "", en_avant: false,
  cree_le: "2026-09-01T10:00:00Z", modifie_le: "2026-09-01T10:00:00Z" };
const FICHE = { id: MOI, nom: "Awa", tel: "0197000011", indicatif: "229", tel_verifie: true,
  type_compte: "client", revendeur_etat: "aucune", adresse: "Cotonou, Fidjrossè" };
const LIEUX = {
  agla: { nom: "Agla", detail: "Agla, Cotonou", latitude: 6.3654, longitude: 2.3783 },
  akpakpa: { nom: "Akpakpa", detail: "Akpakpa, Cotonou", latitude: 6.3601, longitude: 2.4612 },
};
const FICHE_COLIS = {
  retrait: { nom: "Awa", tel: "0197000011", indicatif: "229", adresse: "Agla, maison verte", latitude: 6.3654, longitude: 2.3783 },
  destinataire: { nom: "Maman Sika", tel: "0196000022", indicatif: "229", adresse: "Akpakpa", latitude: 6.3601, longitude: 2.4612 },
  description: "Un carton de livres", vehicule: "moto",
};
const DEVIS = (vehicule, route) => ({ colis: true, vehicule, distance_km: 13.2, calcul: route ? "route" : "vol_oiseau", rayon_km: 10,
  km_factures: 4, forfait: vehicule === "tricycle" ? 4000 : 1000, prix_km: vehicule === "tricycle" ? 500 : 100,
  frais: vehicule === "tricycle" ? 6000 : 1400 });

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64")
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (claims) => b64({ alg: "HS256", typ: "JWT" }) + "." + b64(claims) + ".signature";
const SESSION = {
  access_token: jwt({ sub: MOI, phone: "2290197000011", email: "", session_id: "a1000000-0000-4000-8000-000000000001" }),
  refresh_token: "r", expire_a: Date.now() + 3600000, email: "", tel: "2290197000011",
};
/** Une course, telle que la base la rend à son compte. */
const enBase = (etatLigne, confirme) => ({
  id: "cmd_colis1", numero: "BZ-000777", total: 1400, devise: "FCFA", etat: "payee", remarque: "",
  note: "Un carton de livres", cree_le: "2026-12-23T10:00:00Z", revendeur: false,
  client_nom: "Awa", client_tel: "0197000011", client_indicatif: "229", client_adresse: "Akpakpa",
  acompte: 1400, taux_acompte: 100, verse: 1400, restes: { reste: 0, boutiques: {} }, frais_livraison: 1400,
  livraison: { colis: true, vehicule: "moto", distance_km: 13.2, frais: 1400 },
  genre_commande: "colis", colis_fiche: FICHE_COLIS,
  commande_lignes: [{ boutique_id: "bou_colis", produit_id: "prod_colis", nom: "Colis à livrer", code: "100900",
    reference: "", prix: 0, quantite: 1, etat: etatLigne, confirme_le: confirme ? "2026-12-23T12:00:00Z" : null }],
});

/**
 *   connecte   : une session de client sur le téléphone
 *   km         : la livraison au kilomètre est réglée
 *   avant      : une base d'avant la livraison de colis
 *   commandes  : ce que la base rend pour « commandes »
 *   refus      : le message que « creer_colis » rend à la place d'une demande
 */
async function ouvrir(o = {}) {
  const ctx = await nav.newContext({ viewport: { width: 390, height: 2600 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const erreurs = [];
  page.on("pageerror", (e) => erreurs.push(e.message));
  await page.addInitScript(({ session }) => {
    localStorage.setItem("impact-config", JSON.stringify({ url: "https://base-absente.invalid", cle: "k" }));
    localStorage.removeItem("impact-boutique");
    if (session) localStorage.setItem("bizzoo-session", JSON.stringify(session));
    localStorage.setItem("bizzoo-panier", JSON.stringify([{ produitId: "prod_1", quantite: 1 }]));
    window.__toasts = [];
    document.addEventListener("DOMContentLoaded", () => {
      const zone = document.querySelector("#toasts");
      if (!zone) return;
      new MutationObserver(() => {
        for (const t of zone.querySelectorAll(".toast")) {
          if (!t.__vu) { t.__vu = true; window.__toasts.push(t.textContent); }
        }
      }).observe(zone, { childList: true });
    });
  }, { session: o.connecte === false ? null : SESSION });

  const note = { devis: [], creer: [], feexpay: [], lectures: [], route: [], ordre: [] };
  const json = (route, status, corps) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(corps) });

  /* Rien ne sort : ni tuiles de carte, ni Google. */
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => r.abort());
  await page.route("**/auth/v1/**", (route) => {
    const chemin = new URL(route.request().url()).pathname.replace(/^.*\/auth\/v1\//, "");
    if (chemin === "settings") return json(route, 200, { external: { email: true, phone: true }, disable_signup: false });
    if (chemin === "token") {
      return json(route, 200, { access_token: SESSION.access_token, token_type: "bearer", expires_in: 3600,
        refresh_token: "r2", user: { id: MOI, phone: "2290197000011", email: "" } });
    }
    return json(route, 200, {});
  });
  await page.route("**/functions/v1/**", (route) => {
    const req = route.request();
    const fn = new URL(req.url()).pathname.replace(/^.*\/functions\/v1\//, "");
    let corps = {};
    try { corps = req.postDataJSON() || {}; } catch (_) { corps = {}; }
    if (fn === "lieu") {
      if (corps.action === "chercher") {
        const q = String(corps.q || "").toLowerCase();
        return json(route, 200, { resultats: Object.keys(LIEUX).filter((k) => k.startsWith(q.slice(0, 3))).map((k) => LIEUX[k]) });
      }
      return json(route, 200, { nom: "" });
    }
    if (fn === "feexpay") {
      note.feexpay.push(corps);
      return json(route, 200, { ok: true, reference: "REF-COLIS-1" });
    }
    if (fn === "distance-route") {
      note.route.push({ corps, jeton: req.headers().authorization || "" });
      note.ordre.push("route");
      if (o.route === "panne") return json(route, 200, { actif: true, distance_km: null, message: "Google n'a pas rendu de trajet." });
      if (o.route) return json(route, 200, { actif: true, distance_km: 13.2, cache: false });
      return json(route, 200, { actif: false });
    }
    return json(route, 200, {});
  });
  await page.route("**/rest/v1/**", (r) => {
    const req = r.request();
    const url = new URL(req.url());
    const c = url.pathname.replace(/^.*\/rest\/v1\//, "");
    const d = (x) => json(r, 200, x);
    let corps = {};
    try { corps = req.postDataJSON() || {}; } catch (_) { corps = {}; }
    const absente = (fn) => json(r, 404, { code: "PGRST202", message: "Could not find the function public." + fn });
    if (c === "rpc/devis_colis") {
      if (o.avant) return absente("devis_colis");
      note.devis.push(corps);
      note.ordre.push("devis");
      return d(DEVIS(corps.vehicule, o.route === true));
    }
    if (c === "rpc/creer_colis") {
      if (o.avant) return absente("creer_colis");
      note.creer.push({ corps, jeton: req.headers().authorization || "" });
      if (o.refus) return json(r, 400, { code: "P0001", message: o.refus });
      return d({ id: "cmd_colis1", numero: "BZ-000777", total: 1400, devise: "FCFA", etat: "a_payer",
        genre_commande: "colis", colis_fiche: { ...FICHE_COLIS, description: corps.description || "" },
        code_promo: "", remise: 0, frais_livraison: 1400, livraison: DEVIS("moto"), taux_acompte: 100,
        acompte: 1400, reste: 0, parts: { bou_colis: { frais: 0, taux: 100, du: 0, acompte: 0 } },
        boutiques: [{ id: "bou_colis", nom: "Livraison de colis", whatsapp: "", indicatif: "229", montant: 0,
          a_encaisser: 0, lignes: [{ nom: "Colis à livrer", code: "100900", reference: "", prix: 0,
            produit_id: "prod_colis", quantite: 1 }] }] });
    }
    if (c === "rpc/mon_compte_livreur") return d({ livreur: false, double: false });
    if (c === "rpc/suivre_commande") return d(null);
    if (c.startsWith("rpc/")) return d([]);
    if (c.startsWith("clients")) return d([FICHE]);
    if (c.startsWith("profils")) return d([]);
    if (c.startsWith("reglages")) return d([{ compte_obligatoire: false }]);
    if (c.startsWith("commandes")) {
      const select = url.searchParams.get("select") || "";
      note.lectures.push(select);
      if (o.avant && /genre_commande|colis_fiche/.test(select)) {
        return json(r, 400, { code: "42703", message: "column commandes.genre_commande does not exist" });
      }
      return d(o.commandes || []);
    }
    if (c.startsWith("produits")) return d([PRODUIT]);
    if (c.startsWith("categories")) return d([]);
    if (c.startsWith("boutiques")) return d(BOU);
    if (c.startsWith("boutique")) return d([{ id: 1, nom: "BIZZOO", devise: "FCFA", indicatif: "229" }]);
    if (c.startsWith("paiement")) {
      return d([{ id: 1, actif: true, fournisseur: "feexpay", cle_publique: "", bac_a_sable: false,
        taux_acompte: 100, frais_livraison: 0,
        ...(o.km === false ? { livraison_latitude: null, livraison_longitude: null }
          : { livraison_latitude: 6.3654, livraison_longitude: 2.4183, livraison_rayon_km: 10, livraison_coef: 1.3,
              moto_forfait: 1000, moto_prix_km: 100, tricycle_forfait: 4000, tricycle_prix_km: 500 }) }]);
    }
    return d([]);
  });
  await page.goto(BASE + "/client/index.html", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1700);
  return { page, ctx, erreurs, note };
}

const aller = async (page, hash, attente = 1500) => {
  await page.evaluate((h) => { location.hash = h; }, hash);
  await page.waitForTimeout(attente);
};
const toasts = (page) => page.evaluate(() => (window.__toasts || []).join(" | "));
const texte = async (page) => plat(await page.evaluate(() => document.querySelector("#vue").textContent || ""));
const existe = (page, s) => page.evaluate((s) => !!document.querySelector(s), s);
const valeur = (page, s) => page.evaluate((s) => (document.querySelector(s) || {}).value || "", s);
const sansErreur = (erreurs) => ok(!erreurs.length, "aucune erreur dans la page" +
  (erreurs.length ? " : " + erreurs[0] : ""));
/** Choisir un lieu par son nom, comme le client. */
async function choisirLieu(page, cle, mot) {
  await page.fill("#cl-" + cle + "-q", mot);
  await page.click("#cl-" + cle + "-chercher .lieu-chercher");
  await page.waitForSelector("#cl-" + cle + "-chercher .lieu-resultat", { timeout: 4000 });
  await page.click("#cl-" + cle + "-chercher .lieu-resultat");
  await page.waitForTimeout(700);
}

titre("1. L'accueil y mène ; sans compte, on invite à se connecter");
{
  const { page, ctx, erreurs, note } = await ouvrir({ connecte: false });
  ok(await existe(page, 'a.colis-porte[href="#/colis"]'), "l'accueil porte « Faire livrer un colis »");
  await page.click("a.colis-porte");
  await page.waitForTimeout(1500);
  const t = await texte(page);
  ok(/Il faut un compte BIZZOO/.test(t), "sans compte : l'écran dit qu'il faut un compte");
  ok(await existe(page, 'a[href="#/connexion"]'), "avec « Se connecter »");
  ok(!(await existe(page, "#cl-payer")), "et pas de formulaire");
  ok(note.devis.length === 0 && note.creer.length === 0, "rien n'est demandé à la base");
  sansErreur(erreurs);
  await ctx.close();
}

titre("2. Le service n'est pas réglé : l'écran le dit");
{
  const { page, ctx, erreurs } = await ouvrir({ km: false });
  await aller(page, "#/colis");
  ok(/n'est pas encore en service/.test(await texte(page)), "« pas encore en service »");
  ok(!(await existe(page, "#cl-payer")), "pas de formulaire");
  sansErreur(erreurs);
  await ctx.close();
}

titre("3. Connecté : les deux lieux, les contacts, le prix de la base");
{
  const { page, ctx, erreurs, note } = await ouvrir();
  await aller(page, "#/colis");
  ok(await existe(page, "#cl-retrait") && await existe(page, "#cl-dest"), "deux blocs : où récupérer, où livrer");
  ok(await valeur(page, "#cl-retrait-nom") === "Awa" && await valeur(page, "#cl-retrait-tel") === "0197000011",
    "le contact de la récupération est celui du compte, à corriger si besoin");
  ok(await valeur(page, "#cl-dest-nom") === "" && await valeur(page, "#cl-dest-tel") === "",
    "le destinataire est à saisir");
  ok(/Choisissez les deux lieux/.test(await texte(page)), "sans les deux lieux : pas de prix");
  await choisirLieu(page, "retrait", "Agla");
  ok(await valeur(page, "#cl-retrait-adresse") === "Agla", "le lieu choisi remplit l'adresse de récupération");
  ok(note.devis.length === 0, "un seul lieu : le prix n'est pas encore demandé");
  await choisirLieu(page, "dest", "Akpakpa");
  ok(await valeur(page, "#cl-dest-adresse") === "Akpakpa", "et celle de livraison");
  ok(note.devis.length === 1, "les deux lieux : le prix est demandé à la base");
  const d = note.devis[0] || {};
  ok(d.de_lat === 6.3654 && d.de_lng === 2.3783 && d.a_lat === 6.3601 && d.a_lng === 2.4612 && d.vehicule === "moto",
    "avec les deux positions, à moto");
  let t = await texte(page);
  ok(/Prix de la course ?1 400 FCFA/.test(t), "l'écran montre le prix de la base (1 400 FCFA)");
  ok(/13,2 km \(estimée\), à moto/.test(t), "et la distance, dite estimée");
  ok(/Payer 1 400 FCFA et demander un livreur/.test(plat(await page.textContent("#cl-payer"))), "le bouton dit le montant");
  await page.click('#cl-vehicules [data-vehicule="tricycle"]');
  await page.waitForTimeout(600);
  ok(note.devis.length === 2 && note.devis[1].vehicule === "tricycle", "le tricycle : le prix est redemandé");
  ok(/6 000 FCFA/.test(await texte(page)), "et l'écran suit (6 000 FCFA)");
  await page.fill("#cl-retrait-adresse", "Agla, maison verte");
  await choisirLieu(page, "retrait", "Agla");
  ok(await valeur(page, "#cl-retrait-adresse") === "Agla, maison verte", "une adresse écrite à la main n'est pas écrasée");
  sansErreur(erreurs);
  await ctx.close();
}

titre("4. Il manque quelque chose : rien ne part");
{
  const { page, ctx, erreurs, note } = await ouvrir();
  await aller(page, "#/colis");
  await page.click("#cl-payer");
  await page.waitForTimeout(300);
  ok(/Indiquez où récupérer le colis/.test(await toasts(page)), "sans lieu de récupération : c'est dit");
  await choisirLieu(page, "retrait", "Agla");
  await choisirLieu(page, "dest", "Akpakpa");
  await page.click("#cl-payer");
  await page.waitForTimeout(300);
  ok(/le nom de la personne qui reçoit/.test(await toasts(page)), "sans nom du destinataire : c'est dit");
  await page.fill("#cl-dest-nom", "Maman Sika");
  await page.click("#cl-payer");
  await page.waitForTimeout(300);
  ok(/le numéro de la personne qui reçoit/.test(await toasts(page)), "sans son numéro : c'est dit");
  ok(note.creer.length === 0 && note.feexpay.length === 0, "aucune demande n'est partie, aucun paiement ouvert");
  sansErreur(erreurs);
  await ctx.close();
}

titre("5. « Payer » : la demande, puis le paiement, puis le reçu d'une course");
{
  const { page, ctx, erreurs, note } = await ouvrir();
  await aller(page, "#/colis");
  await choisirLieu(page, "retrait", "Agla");
  await page.fill("#cl-retrait-adresse", "Agla, maison verte");
  await choisirLieu(page, "dest", "Akpakpa");
  await page.fill("#cl-dest-nom", "Maman Sika");
  await page.fill("#cl-dest-tel", "01 96 00 00 22");
  await page.fill("#cl-quoi", "Un carton de livres");
  await page.click('#co-operateurs [data-reseau="MTN"]');
  await page.click("#cl-payer");
  await page.waitForTimeout(2200);
  ok(note.creer.length === 1, "une demande part à « creer_colis »");
  const k = (note.creer[0] || {}).corps || {};
  ok(/^Bearer .+\..+\..+/.test((note.creer[0] || {}).jeton || ""), "au nom du compte connecté");
  ok(k.demandeur && k.demandeur.nom === "Awa" && k.demandeur.tel === "0197000011", "le demandeur : le compte");
  ok(k.retrait && k.retrait.adresse === "Agla, maison verte" && k.retrait.latitude === 6.3654 &&
     k.retrait.nom === "Awa" && /0197000011$/.test(k.retrait.tel || ""), "où récupérer : l'adresse, la position, le contact");
  ok(k.destinataire && k.destinataire.nom === "Maman Sika" && /0196000022$/.test(k.destinataire.tel || "") &&
     k.destinataire.longitude === 2.4612, "à qui livrer : le nom, le numéro, la position");
  ok(k.description === "Un carton de livres" && k.vehicule === "moto", "ce qu'il y a à porter, et le véhicule");
  ok(note.feexpay.length >= 1 && note.feexpay[0].action === "payer" && note.feexpay[0].commande === "cmd_colis1" &&
     note.feexpay[0].reseau === "MTN", "le paiement s'ouvre pour CETTE demande, chez l'opérateur choisi");
  ok(await page.evaluate(() => location.hash) === "#/commande/cmd_colis1", "l'écran passe au reçu de la demande");
  const t = await texte(page);
  ok(/BZ-000777/.test(t) && /1 400 FCFA/.test(t), "le reçu porte son numéro et son prix");
  ok(/Livraison de colis/.test(t) && /Récupérer chez/.test(t) && /Maman Sika/.test(t), "il dit où récupérer et à qui livrer");
  ok(!/Sous-total/.test(t) && !/Colis à livrer/.test(t), "pas de ligne de produit à 0 franc");
  ok(!/Prévenir la boutique/.test(t), "pas de « Prévenir la boutique »");
  const panier = await page.evaluate(() => JSON.parse(localStorage.getItem("bizzoo-panier") || "[]"));
  ok(panier.length === 1 && panier[0].produitId === "prod_1", "le panier du client n'est pas touché");
  sansErreur(erreurs);
  await ctx.close();
}

titre("5 bis. La base refuse : son message s'affiche, pas de paiement");
{
  const { page, ctx, erreurs, note } = await ouvrir({ refus: "Le lieu de récupération et le lieu de livraison sont au même endroit." });
  await aller(page, "#/colis");
  await choisirLieu(page, "retrait", "Agla");
  await choisirLieu(page, "dest", "Akpakpa");
  await page.fill("#cl-dest-nom", "Maman Sika");
  await page.fill("#cl-dest-tel", "0196000022");
  await page.click('#co-operateurs [data-reseau="MOOV"]');
  await page.click("#cl-payer");
  await page.waitForTimeout(900);
  ok(/au même endroit/.test(await toasts(page)), "le refus de la base est cité");
  ok(note.feexpay.length === 0, "aucun paiement n'est ouvert");
  ok(await page.evaluate(() => location.hash) === "#/colis", "on reste sur l'écran, la saisie intacte");
  ok(await valeur(page, "#cl-dest-nom") === "Maman Sika", "le destinataire est toujours là");
  sansErreur(erreurs);
  await ctx.close();
}

titre("6. Le reçu d'une course payée, relue en base");
{
  const { page, ctx, erreurs } = await ouvrir({ commandes: [enBase("preparee", false)] });
  await aller(page, "#/commande/cmd_colis1", 2000);
  let t = await texte(page);
  ok(/Course confirmée !/.test(t), "« Course confirmée ! »");
  ok(/proposée aux livreurs BIZZOO/.test(t), "elle est proposée aux livreurs");
  ok(/Course payée/.test(t) && /Colis récupéré/.test(t) && /Livré/.test(t), "ses étapes : payée, récupéré, livré");
  ok(!/Vue par la boutique/.test(t) && !/Préparée/.test(t), "aucune étape de boutique");
  ok(/Récupérer chez ?Awa/.test(t) && /Agla, maison verte/.test(t), "où récupérer");
  ok(/Livrer à ?Maman Sika/.test(t), "à qui livrer");
  ok(/Un carton de livres/.test(t), "ce qu'il y a à porter");
  ok(!/Prévenir la boutique/.test(t), "pas de « Prévenir la boutique »");
  const courante = plat(await page.evaluate(() => (document.querySelector(".re-etape.courante") || {}).textContent || ""));
  ok(/Course payée/.test(courante), "l'étape en cours : « Course payée »");
  sansErreur(erreurs);
  await ctx.close();
}
{
  const { page, ctx, erreurs } = await ouvrir({ commandes: [enBase("remise", false)] });
  await aller(page, "#/commande/cmd_colis1", 2000);
  const t = await texte(page);
  ok(/Le colis est bien arrivé/.test(t), "remis : « Le colis est bien arrivé » à confirmer");
  ok(/Le livreur a déclaré avoir remis le colis/.test(t), "et l'explication parle du livreur");
  sansErreur(erreurs);
  await ctx.close();
}

titre("8. (4.14.0) La distance par la route");
{
  const { page, ctx, erreurs, note } = await ouvrir({ route: true });
  await aller(page, "#/colis");
  await choisirLieu(page, "retrait", "Agla");
  await choisirLieu(page, "dest", "Akpakpa");
  ok(note.route.length === 1, "la route est demandée au serveur, une fois");
  const q = note.route[0] || {};
  ok(q.corps && q.corps.colis === true && q.corps.origine && q.corps.origine.latitude === 6.3654 &&
     q.corps.latitude === 6.3601 && q.corps.longitude === 2.4612, "pour un colis : du lieu de récupération au lieu de livraison");
  ok(/^Bearer .+\..+\..+/.test(q.jeton || ""), "au nom du compte connecté");
  ok(note.ordre.join(",") === "route,devis", "la route d'abord, le devis ensuite");
  ok(/13,2 km par la route, à moto/.test(await texte(page)), "l'écran dit « par la route »");
  await page.click('#cl-vehicules [data-vehicule="tricycle"]');
  await page.waitForTimeout(600);
  ok(note.route.length === 1 && note.devis.length === 2, "changer de véhicule ne redemande pas la route");
  sansErreur(erreurs);
  await ctx.close();
}
{
  const { page, ctx, erreurs, note } = await ouvrir({ route: "panne" });
  await aller(page, "#/colis");
  await choisirLieu(page, "retrait", "Agla");
  await choisirLieu(page, "dest", "Akpakpa");
  ok(note.route.length === 1 && note.devis.length === 1, "Google ne répond pas : le devis est demandé quand même");
  ok(/13,2 km \(estimée\)/.test(await texte(page)) && /1 400 FCFA/.test(await texte(page)), "et le prix s'affiche, estimé");
  sansErreur(erreurs);
  await ctx.close();
}

titre("7. Une base d'avant : rien ne casse");
{
  const { page, ctx, erreurs, note } = await ouvrir({ avant: true, commandes: [] });
  await aller(page, "#/colis");
  await choisirLieu(page, "retrait", "Agla");
  await choisirLieu(page, "dest", "Akpakpa");
  ok(/n'est pas encore en service/.test(await texte(page)), "le prix : « pas encore en service »");
  await aller(page, "#/mes-commandes", 1800);
  ok(note.lectures.some((s) => /genre_commande/.test(s)) && note.lectures.some((s) => !/genre_commande/.test(s)),
    "« Mes commandes » se relit sans les colonnes du colis");
  ok(!/introuvable|erreur/i.test(await texte(page)), "et s'affiche");
  sansErreur(erreurs);
  await ctx.close();
}

await nav.close();
console.log("\n" + (echecs ? echecs + " échec(s)." : "Tout passe."));
process.exit(echecs ? 1 : 0);
