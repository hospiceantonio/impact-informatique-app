/* =========================================================
   Banc : les campagnes dans BIZZOO Admin (4.17.0)

   Ce qu'on prouve :
     1. le superadministrateur lit qui il peut joindre, ses campagnes, ce
        que donnent les notifications, et les recherches vaines ; un texte
        piégé s'affiche tel quel ;
     2. composer : le nombre de personnes AVANT d'envoyer, un second
        toucher pour partir, et la base reçoit ce qui est écrit ;
     3. arrêter demande confirmation ; un refus de la base se dit ;
     4. personne à joindre, base d'avant : dit, sans écran cassé ;
     5. l'administrateur d'une boutique n'y entre pas.

   La base est simulée : aucun appel ne sort.
     PLAYWRIGHT=… CHROMIUM=… BANC_URL=… node tools/banc-campagnes.mjs
   ========================================================= */
let chromium;
try { chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default.chromium; }
catch (_) { console.error("Playwright est introuvable."); process.exit(2); }
const BASE = process.env.BANC_URL || "http://localhost:5180";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const titre = (t) => console.log("\n== " + t + " ==");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const plat = (s) => String(s || "").replace(/\s+/g, " ").trim();
const nav = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jeton = (sub) => b64({ alg: "HS256" }) + "." + b64({ sub }) + ".s";
const SUP = "11111111-1111-1111-1111-111111111111", CHEF = "c6c60000-0000-0000-0000-000000000001";
const PROFILS = {
  [SUP]: { id: SUP, email: "sup@bizzoo.bj", nom: "Sup", role: "superadministrateur", actif: true, boutique_id: null, peut_modifier_produits: true },
  [CHEF]: { id: CHEF, email: "chef@alpha.bj", nom: "Chef", role: "administrateur", actif: true, boutique_id: "bou_a", peut_modifier_produits: true },
};
const CAMPAGNES = [
  { id: 8, titre: "Rentrée", corps: '<img src=x onerror="window.__piege = 1">', cible: "categorie", categorie: "Cartables", ouvre: "accueil", ouvre_id: "",
    debut_le: "2026-12-20T09:00:00Z", fin_le: "2026-12-23T09:00:00Z", etat: "en_cours", envoyees: 200, ouvertes: 50, ventes: 3, montant: 45000 },
  { id: 7, titre: "Noël", corps: "Fini", cible: "tous", categorie: "", ouvre: "promos", ouvre_id: "",
    debut_le: "2026-12-10T09:00:00Z", fin_le: "2026-12-13T09:00:00Z", etat: "finie", envoyees: 1, ouvertes: 0, ventes: 0, montant: 0 },
];
const RESULTATS = { appareils: 300, offres: 240, rappels: 120,
  genres: [{ genre: "campagne", envoyees: 201, ouvertes: 50, ventes: 3, montant: 45000 }, { genre: "panier", envoyees: 10, ouvertes: 5, ventes: 1, montant: 8000 }],
  recherches: [{ mots: "groupe electrogene", fois: 14, dernier: "2026-12-24" }, { mots: "<b>piege</b>", fois: 2, dernier: "2026-12-20" }] };
const produit = (id, nom, stock, plus = {}) => ({ id, boutique_id: "bou_a", nom, prix: 5000, stock, categorie_id: "c1", images: [], ...plus });

async function ouvrir(moi, o = {}) {
  const ctx = await nav.newContext({ viewport: { width: 390, height: 1800 }, serviceWorkers: "block", timezoneId: "Africa/Porto-Novo" });
  const page = await ctx.newPage();
  const x = { ctx, page, erreurs: [], appels: [], infractions: [] };
  await ctx.exposeBinding("__infraction", (_, v) => x.infractions.push(v));
  page.on("pageerror", (e) => x.erreurs.push(e.message));
  await page.addInitScript((a) => {
    localStorage.setItem("impact-config", JSON.stringify({ url: "https://base-absente.invalid", cle: "c" }));
    localStorage.setItem("impact-session", JSON.stringify({ access_token: a.t, refresh_token: "r", expire_a: Date.now() + 3600000, email: a.email }));
    document.addEventListener("securitypolicyviolation", (e) => window.__infraction(e.violatedDirective));
  }, { t: jeton(moi), email: PROFILS[moi].email });
  await page.route("**/auth/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/rest/v1/**", (route) => {
    const req = route.request();
    const c = new URL(req.url()).pathname.replace(/^.*\/rest\/v1\//, "");
    const d = (v, s = 200) => route.fulfill({ status: s, contentType: "application/json", body: JSON.stringify(v) });
    if (c === "rpc/etat_connexion") return d({ equipe: true, sms_exige: false, session_confirmee: true, numero: true });
    const nom = c.replace("rpc/", "");
    if (["campagnes_liste", "resultats_push", "apercu_campagne", "creer_campagne", "arreter_campagne"].includes(nom)) {
      const corps = req.postDataJSON() || {};
      x.appels.push({ nom, corps });
      if (o.absente) return d({ code: "PGRST202", message: "Could not find the function" }, 404);
      if (nom === "campagnes_liste") return d(o.vide ? [] : CAMPAGNES);
      if (nom === "resultats_push") return d(o.vide ? { offres: 0, rappels: 0, genres: [], recherches: [] } : RESULTATS);
      if (nom === "apercu_campagne") return d({ offres: 240, vises: o.vide ? 0 : corps.la_cible === "categorie" ? 1 : 240 });
      if (nom === "creer_campagne") return o.refus ? d({ code: "P0001", message: "Trois campagnes à la fois au plus." }, 400) : d(9);
      return d(true);
    }
    if (c.startsWith("rpc/")) return d(null);
    if (c.startsWith("profils")) return d([PROFILS[moi]]);
    if (c.startsWith("boutiques")) return d([{ id: "bou_a", nom: "Alpha", devise: "FCFA", indicatif: "229", actif: true, ordre: 1 }]);
    if (c.startsWith("boutique")) return d([{ id: 1, nom: "BIZZOO", devise: "FCFA", indicatif: "229" }]);
    if (c.startsWith("categories")) return d([{ id: "c1", nom: "Cartables", ordre: 1 }, { id: "c2", nom: "Claviers", ordre: 2 }]);
    if (c.startsWith("produits")) return d([produit("p1", "Zèbre en peluche", 5), produit("p2", "Ardoise", 3), produit("p3", "Épuisé", 0), produit("p4", "Caché", 5, { masque: true })]);
    return d([]);
  });
  await page.goto(BASE + "/admin/index.html", { waitUntil: "domcontentloaded" });
  await pause(1800);
  x.aller = async (h) => { await page.evaluate((u) => { location.hash = u; }, h); await pause(1100); };
  x.texte = (s) => page.evaluate((q) => { const z = document.querySelector(q); return z && !z.hidden ? z.innerText : ""; }, s).then(plat);
  x.toucher = async (s) => { await page.click(s); await pause(500); };
  x.des = (n) => x.appels.filter((a) => a.nom === n);
  return x;
}

titre("1. Ce que ça donne");
{
  const o = await ouvrir(SUP);
  await o.aller("#/statistiques");
  await o.toucher("#st-campagnes"); await pause(900);
  ok(/240 acceptent les offres 120 acceptent les rappels/i.test(await o.texte("#ca-gens")), "qui on peut joindre");
  const l = await o.texte("#ca-liste");
  ok(/Rentrée En cours/.test(l) && /Ceux qui ont regardé : Cartables/.test(l), "la campagne en cours, et à qui");
  ok(/200 envoyées · 50 ouvertes \(25 %\) · 3 ventes \(45 000 FCFA\)/.test(l), "envoyées, ouvertes, ventes et montant");
  ok(/<img src=x/.test(l) && !(await o.page.evaluate(() => window.__piege)), "un texte piégé s'affiche tel quel");
  ok((await o.page.$$("[data-arreter]")).length === 1, "seule une campagne vivante s'arrête");
  ok(/Panier oublié 10 envoyées · 5 ouvertes \(50 %\) · 1 vente \(8 000 FCFA\)/.test(await o.texte("#ca-genres")), "chaque sorte de notification");
  ok(/groupe electrogene 14 fois/.test(await o.texte("#ca-recherches")) && /<b>piege/.test(await o.texte("#ca-recherches")), "cherché, mais introuvable");
  await o.toucher('[data-jours="90"]');
  ok(o.des("resultats_push").pop().corps.les_jours === 90, "la période se change");

  titre("2. Composer");
  await o.toucher("#ca-nouvelle"); await pause(500);
  ok(/240 personnes la recevront/.test(await o.texte("#ca-combien")), "combien de personnes, avant d'envoyer");
  await o.toucher("#ca-envoyer");
  ok(!o.des("creer_campagne").length, "sans titre : rien ne part");
  await o.page.fill("#ca-titre", "  Cartables  -20 % "); await o.page.fill("#ca-corps", "Jusqu'à dimanche");
  ok(await o.texte("#ca-vu-titre") === "Cartables -20 %" && /144 caractères/.test(await o.texte("#ca-reste")), "l'aperçu, et ce qu'il reste à écrire");
  await o.page.selectOption("#ca-cible", "c1"); await pause(400);
  ok(/1 personne la recevra/.test(await o.texte("#ca-combien")), "un rayon : ceux qui l'ont regardé");
  await o.page.selectOption("#ca-ouvre", "categorie");
  ok(await o.page.inputValue("#ca-id") === "c1", "ouvrir un rayon : le même, d'office");
  await o.page.selectOption("#ca-ouvre", "produit");
  ok((await o.page.$$eval("#ca-id option", (l) => l.map((x) => x.textContent))).join() === "Ardoise,Zèbre en peluche", "les produits qu'on peut acheter, dans l'ordre");
  await o.page.selectOption("#ca-id", "p1");
  if (process.env.BANC_IMAGE) await o.page.screenshot({ path: process.env.BANC_IMAGE });
  await o.toucher("#ca-envoyer");
  ok(!o.des("creer_campagne").length && /Confirmer : 1 personne/.test(await o.texte("#ca-envoyer")), "un second toucher est demandé");
  await o.page.fill("#ca-corps", "Jusqu'à lundi");
  await o.toucher("#ca-envoyer");
  ok(!o.des("creer_campagne").length, "le texte a changé : on redemande");
  await o.toucher("#ca-envoyer"); await pause(500);
  ok(JSON.stringify(o.des("creer_campagne").map((a) => a.corps)) === JSON.stringify([{ le_titre: "Cartables -20 %", le_corps: "Jusqu'à lundi",
    la_cible: "categorie", la_categorie: "c1", il_ouvre: "produit", quel_id: "p1", quand: null }]), "la base reçoit ce qui est écrit, une fois");
  ok(!(await o.page.$("#ca-envoyer")), "la feuille se ferme");

  titre("3. Arrêter");
  await o.toucher("[data-arreter]");
  ok(!o.des("arreter_campagne").length, "une confirmation d'abord");
  await o.toucher("[data-role=ok]"); await pause(400);
  ok(o.des("arreter_campagne").length === 1 && o.des("arreter_campagne")[0].corps.laquelle === 8, "arrêtée");
  ok(!o.infractions.length && !o.erreurs.length, "aucune erreur" + (o.erreurs[0] ? " : " + o.erreurs[0] : ""));
  await o.ctx.close();
}
{
  const o = await ouvrir(SUP, { refus: true });
  await o.aller("#/campagnes");
  await o.toucher("#ca-nouvelle"); await pause(500);
  await o.page.fill("#ca-titre", "Titre"); await o.page.fill("#ca-corps", "Message");
  await o.page.fill("#ca-quand", "2026-12-28T09:30");
  await o.toucher("#ca-envoyer"); await o.toucher("#ca-envoyer");
  ok(o.des("creer_campagne")[0].corps.quand === "2026-12-28T08:30:00.000Z", "l'heure du Bénin est comprise");
  ok(/Trois campagnes à la fois/.test(await o.texte("body")) && !!(await o.page.$("#ca-envoyer")), "un refus se dit, et rien n'est perdu");
  await o.ctx.close();
}

titre("4. Personne à joindre, base d'avant");
{
  const o = await ouvrir(SUP, { vide: true });
  await o.aller("#/campagnes");
  ok(/Personne n'a encore accepté/.test(await o.texte("#ca-gens")) && /Aucune campagne/.test(await o.texte("#ca-liste")), "personne : c'est dit");
  await o.toucher("#ca-nouvelle"); await pause(500);
  ok(/Personne à prévenir/.test(await o.texte("#ca-combien")), "… et encore avant d'envoyer");
  await o.ctx.close();
  const p = await ouvrir(SUP, { absente: true });
  await p.aller("#/campagnes");
  ok(/campagnes-visiteurs\.sql/.test(await p.texte("#ca-gens")) && !(await p.page.isVisible("#ca-nouvelle")), "base d'avant : c'est dit, et on ne compose pas");
  ok(!p.erreurs.length, "sans erreur JavaScript");
  await p.ctx.close();
}

titre("5. L'administrateur d'une boutique");
{
  const o = await ouvrir(CHEF);
  await o.aller("#/campagnes");
  ok(!o.appels.length && !(await o.page.$("#ca-nouvelle")), "il n'y entre pas, et rien n'est demandé à la base");
  await o.aller("#/statistiques");
  ok(!(await o.page.$("#st-campagnes")), "la carte ne lui est pas montrée");
  await o.ctx.close();
}
await nav.close();
console.log(echecs ? "\n" + echecs + " ÉCHEC(S)" : "\nTout est bon.");
process.exit(echecs ? 1 : 0);
