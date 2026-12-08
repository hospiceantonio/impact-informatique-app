/* =========================================================
   Banc : les alertes de sécurité dans BIZZOO Admin (4.9.0)

   Ce qu'on prouve :
     1. le superadministrateur : Statistiques → « Alertes de sécurité »
        mène à la liste ; chaque alerte dit quoi et quand, la plus
        récente en tête ; un texte piégé venu de la base s'affiche tel
        quel, sans s'exécuter ;
     2. sans alerte : « Aucune alerte » ;
     3. la base pas encore à jour : c'est dit, sans écran cassé ;
     4. l'administrateur d'une boutique n'y entre pas : rien n'est
        demandé à la base ;
     5. une alerte arrive dans les notifications, rangée sous
        « Sécurité », et mène à la liste ;
     6. connecté, d'écran en écran, la règle de la page n'est jamais
        enfreinte.

   La base est simulée : aucun appel ne sort.
     PLAYWRIGHT=<chemin>/playwright-core/index.js BANC_URL=… node tools/banc-alertes-securite.mjs
   ========================================================= */
let chromium;
try {
  chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default.chromium;
} catch (_) {
  console.error("Playwright est introuvable.\n" +
    "  PLAYWRIGHT=<chemin>/playwright-core/index.js node tools/banc-alertes-securite.mjs");
  process.exit(2);
}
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
const SUP = "11111111-1111-1111-1111-111111111111";
const CHEF = "c6c60000-0000-0000-0000-000000000001";
const PROFILS = {
  [SUP]: { id: SUP, email: "sup@bizzoo.bj", nom: "Sup", role: "superadministrateur", actif: true, boutique_id: null, peut_modifier_produits: true },
  [CHEF]: { id: CHEF, email: "chef@alpha.bj", nom: "Chef", role: "administrateur", actif: true, boutique_id: "bou_a", peut_modifier_produits: true },
};
const ALERTES = [
  { id: 3, cree_le: "2026-12-08T10:30:00Z", genre: "debit", titre: "Sécurité : limite de demandes atteinte",
    detail: "60 demandes « commande » en 10 min depuis une même connexion. Les suivantes sont refusées jusqu'à la fin de cette durée." },
  { id: 2, cree_le: "2026-12-07T08:00:00Z", genre: "code_faux", titre: "Sécurité : code de connexion raté cinq fois",
    detail: "Le mot de passe du compte modo@alpha.bj a été donné correctement, puis le code reçu par SMS a été raté cinq fois." },
  { id: 1, cree_le: "2026-12-01T12:00:00Z", genre: "superadmin", titre: "Sécurité : nouveau superadministrateur",
    detail: '<img src=x onerror="window.__piege = 1"> est maintenant superadministrateur.' },
];

async function ouvrirAdmin(moi, o = {}) {
  const ctx = await nav.newContext({ viewport: { width: 390, height: 2200 }, serviceWorkers: "block", timezoneId: "Africa/Porto-Novo" });
  const infractions = [];
  await ctx.exposeBinding("__infraction", (_, v) => infractions.push(v));
  const page = await ctx.newPage();
  const erreurs = [];
  const appels = [];
  page.on("pageerror", (e) => erreurs.push(e.message));
  await page.addInitScript((a) => {
    localStorage.setItem("impact-config", JSON.stringify({ url: "https://base-absente.invalid", cle: "c" }));
    localStorage.setItem("impact-session", JSON.stringify({
      access_token: a.t, refresh_token: "r", expire_a: Date.now() + 3600000, email: a.email }));
    document.addEventListener("securitypolicyviolation", (e) =>
      window.__infraction(e.violatedDirective + " ← " + (e.blockedURI || "en ligne")));
  }, { t: jeton(moi), email: PROFILS[moi].email });
  await page.route("**/auth/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/rest/v1/**", (route) => {
    const req = route.request();
    const c = new URL(req.url()).pathname.replace(/^.*\/rest\/v1\//, "");
    const d = (x) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(x) });
    if (c === "rpc/etat_connexion") return d({ equipe: true, sms_exige: false, session_confirmee: true, numero: true });
    if (c === "rpc/alertes_securite_recentes") {
      appels.push(1);
      if (o.absente) return route.fulfill({ status: 404, contentType: "application/json",
        body: JSON.stringify({ code: "PGRST202", message: "Could not find the function public.alertes_securite_recentes" }) });
      return d(o.alertes === undefined ? ALERTES : o.alertes);
    }
    if (c.startsWith("rpc/")) return d(null);
    if (c.startsWith("notifications")) return d(moi === SUP ? [{ id: 9, destinataire: SUP, type: "alerte_securite",
      titre: "Sécurité : limite de demandes atteinte", corps: "60 demandes « commande » en 10 min depuis une même connexion.",
      lien: "#/securite", commande_id: null, boutique_id: null, sonne: true, lue_le: null, cree_le: new Date().toISOString() }] : []);
    if (c.startsWith("profils")) return d([PROFILS[moi]]);
    if (c.startsWith("boutiques")) return d([{ id: "bou_a", nom: "Alpha", categorie_id: null, icone: "magasin", couleur: "#0B7C8C",
      devise: "FCFA", indicatif: "229", actif: true, ordre: 1 }]);
    if (c.startsWith("boutique")) return d([{ id: 1, nom: "BIZZOO", devise: "FCFA", indicatif: "229" }]);
    return d([]);
  });
  await page.goto(BASE + "/admin/index.html", { waitUntil: "domcontentloaded" });
  await pause(2200);
  const aller = async (h) => { await page.evaluate((x) => { location.hash = x; }, h); await pause(1300); };
  return { ctx, page, erreurs, appels, infractions, aller };
}
const texte = (page, sel) => page.evaluate((s) => (document.querySelector(s) || {}).innerText || "", sel).then(plat);

titre("1. Le superadministrateur relit les alertes");
{
  const o = await ouvrirAdmin(SUP);
  await o.aller("#/statistiques");
  ok(!!(await o.page.$('a#st-securite[href="#/securite"]')), "Statistiques : une carte mène aux alertes de sécurité");
  await o.page.click("#st-securite");
  await pause(1300);
  const lignes = await o.page.evaluate(() => [...document.querySelectorAll("#se-liste [data-alerte]")].map((x) => x.innerText));
  ok(lignes.length === 3, "trois alertes (" + lignes.length + ")");
  ok(/^Limite de demandes atteinte/i.test(plat(lignes[0])) && /60 demandes « commande » en 10 min/.test(plat(lignes[0])),
    "la plus récente en tête : quoi, combien, en combien de temps");
  ok(/8 décembre 2026/.test(plat(lignes[0])) && /11:30/.test(plat(lignes[0])), "… et quand, à l'heure du Bénin (" + plat(lignes[0]).slice(-28) + ")");
  ok(/Code de connexion raté cinq fois/i.test(plat(lignes[1])) && /modo@alpha\.bj/.test(plat(lignes[1])), "le code raté cinq fois nomme le compte visé");
  ok(/<img src=x onerror/.test(lignes[2]) && !(await o.page.evaluate(() => window.__piege)),
    "un texte piégé venu de la base s'affiche tel quel, sans s'exécuter");
  ok(!/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/.test(lignes.join(" ")), "aucune adresse de connexion affichée");

  titre("5. L'alerte arrive dans les notifications");
  await o.aller("#/notifications");
  const notif = await o.page.evaluate(() => { const a = document.querySelector('a.notif[data-notif="9"]'); return a ? { href: a.getAttribute("href"), t: a.innerText } : null; });
  ok(!!notif && notif.href === "#/securite" && /limite de demandes atteinte/i.test(notif.t), "la notification mène à la liste des alertes");
  ok(/Sécurité/.test(await texte(o.page, "#vue")), "elle est rangée sous « Sécurité »");

  titre("6. Connecté, d'écran en écran, rien n'est bloqué");
  for (const h of ["#/", "#/produits", "#/commandes", "#/comptes", "#/reglages", "#/visiteurs", "#/livraisons", "#/securite"]) await o.aller(h);
  ok(o.infractions.length === 0, "la règle de la page n'est jamais enfreinte" + (o.infractions.length ? " — " + [...new Set(o.infractions)].join(" ; ") : ""));
  ok(!o.erreurs.length, "aucune erreur JavaScript" + (o.erreurs.length ? " : " + o.erreurs[0] : ""));
  await o.ctx.close();
}

titre("2. Sans alerte");
{
  const o = await ouvrirAdmin(SUP, { alertes: [] });
  await o.aller("#/securite");
  ok(/Aucune alerte/.test(await texte(o.page, "#se-corps")), "« Aucune alerte »");
  await o.ctx.close();
}

titre("3. La base pas encore à jour");
{
  const o = await ouvrirAdmin(SUP, { absente: true });
  await o.aller("#/securite");
  ok(/securite-visiteurs\.sql/.test(await texte(o.page, "#se-corps")), "c'est dit, avec le fichier à passer");
  ok(!o.erreurs.length, "sans erreur JavaScript" + (o.erreurs.length ? " : " + o.erreurs[0] : ""));
  await o.ctx.close();
}

titre("4. L'administrateur d'une boutique n'y entre pas");
{
  const o = await ouvrirAdmin(CHEF);
  await o.aller("#/securite");
  ok(!(await o.page.$("#se-liste")) && !o.appels.length, "rien n'est demandé à la base");
  await o.aller("#/statistiques");
  ok(!(await o.page.$("#st-securite")), "… et la carte ne lui est pas montrée");
  await o.ctx.close();
}

await nav.close();
console.log(echecs ? "\n" + echecs + " ÉCHEC(S)" : "\nTout est bon.");
process.exit(echecs ? 1 : 0);
