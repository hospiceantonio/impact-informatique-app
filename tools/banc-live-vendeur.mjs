/* =========================================================
   Banc : « Je suis en live » — le vendeur d'une boutique à vendeurs
   multiples annonce son live TikTok (4.12.0)

   Ce qu'on prouve :
     1. son espace « Mes ventes » a une carte « Live TikTok » : sans
        compte TikTok, « Je suis en live » est éteint et l'écran dit
        d'ajouter le compte ;
     2. il ajoute son compte : la base le reçoit ; un refus de la base
        (ce n'est pas TikTok) s'affiche, et la feuille reste ouverte ;
     3. « Je suis en live » : confirmation qui nomme SA BOUTIQUE, puis
        l'annonce part par la fonction « annoncer-live », au nom du
        vendeur ; l'écran passe à « est en live » ;
     4. « Arrêter le live » : la base le sait ;
     5. un autre vendeur de la boutique est déjà en live : pas de
        bouton, c'est dit ; trois lives déjà annoncés : c'est dit ;
     6. il vend dans deux boutiques : un bouton par boutique, et celle
        qu'il touche est celle annoncée ;
     7. BIZZOO règle le compte TikTok d'un vendeur dans la feuille de
        son lieu (à la création, ou après) ;
     8. une base d'avant : l'espace s'ouvre sans la carte.

   La base et la fonction sont simulées : aucun appel ne sort.
     PLAYWRIGHT=<chemin>/playwright-core/index.js BANC_URL=… node tools/banc-live-vendeur.mjs
   ========================================================= */
let chromium;
try {
  chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default.chromium;
} catch (_) {
  console.error("Playwright est introuvable.\n" +
    "  PLAYWRIGHT=<chemin>/playwright-core/index.js node tools/banc-live-vendeur.mjs");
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

const SUPER = "11111111-1111-1111-1111-111111111111";
const V1 = "c7c7c7c7-0000-0000-0000-000000000001";
const ESPACE = {
  vendeur: { id: V1, nom: "Afi", tel: "0197700001" },
  solde: { ventes: 18000, gagne: 13640, a_venir: 8000, reverse: 10000, en_attente: 0, disponible: 3640,
    devise: "FCFA", reception: { tel: "0197700001", reseau: "MTN", titulaire: "Afi", maj_le: "2026-10-20T10:00:00Z" } },
  produits: [{ id: "prod_a", nom: "Pagne wax", code: "100401", boutique: "Marché Afi", prix: 10000, taux: 80,
    part: 8000, stock: 4, sur_commande: false, vendus: 1, en_cours: 1, ventes: 10000, gagne: 8000 }],
  lignes: [], versements: [],
};
const bou = (id, nom, plus) => ({ id, nom, en_live: false, a_moi: false, debut: null, restant: 3, ...plus });

async function ouvrir({ role = "vendeur", moi = V1, tiktok = "", boutiques = [bou("bou_afi", "Marché Afi")],
                        baseDAvant = false, hash = "#/ventes" } = {}) {
  const ctx = await nav.newContext({ viewport: { width: 390, height: 1900 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const erreurs = [];
  page.on("pageerror", (e) => erreurs.push(e.message));
  await page.addInitScript((m) => {
    localStorage.setItem("impact-config", JSON.stringify({ url: "https://base-absente.invalid", cle: "c" }));
    const b64 = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o))))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    localStorage.setItem("impact-session", JSON.stringify({
      access_token: b64({ alg: "HS256" }) + "." + b64({ sub: m }) + ".s",
      refresh_token: "r", expire_a: Date.now() + 3600000, email: "x@bizzoo.bj" }));
  }, moi);
  /* L'état que la base tiendrait. */
  const etat = { tiktok, boutiques: boutiques.map((b) => ({ ...b })) };
  const appels = [];
  const fonctions = [];
  const absente = (route, fn) => route.fulfill({ status: 404, contentType: "application/json",
    body: JSON.stringify({ code: "PGRST202", message: "Could not find the function public." + fn }) });
  await page.route("**/auth/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/functions/v1/annoncer-live", (route) => {
    const req = route.request();
    let corps = null;
    try { corps = req.postDataJSON(); } catch (_) { corps = null; }
    fonctions.push({ corps, jeton: req.headers().authorization || "" });
    const b = etat.boutiques.find((x) => x.id === corps.boutique) || etat.boutiques[0];
    b.en_live = true; b.a_moi = true; b.debut = new Date().toISOString(); b.restant -= 1;
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, deja: false, push: true,
      live: { id: 7, boutique: b.id, nom: b.nom, lien: "https://www.tiktok.com/@afi.pagnes" },
      message: "Live annoncé : la notification part vers tous les téléphones." }) });
  });
  await page.route("**/rest/v1/**", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const c = url.pathname.replace(/^.*\/rest\/v1\//, "");
    const d = (x, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(x) });
    let corps = null;
    try { corps = JSON.parse(req.postData() || "null"); } catch (_) { corps = null; }
    if (c.startsWith("rpc/")) {
      const fn = c.slice(4);
      appels.push({ fn, corps });
      if (fn === "etat_connexion") return d({ equipe: true, sms_exige: false, session_confirmee: true, numero: true });
      if (fn === "espace_vendeur") return d(ESPACE);
      if (["mon_live_vendeur", "tiktok_vendeur", "regler_tiktok_vendeur", "arreter_live_vendeur"].includes(fn) && baseDAvant) return absente(route, fn);
      if (fn === "mon_live_vendeur") return d({ tiktok: etat.tiktok,
        lien: etat.tiktok ? "https://www.tiktok.com/" + etat.tiktok : "", boutiques: etat.boutiques });
      if (fn === "tiktok_vendeur") return d(etat.tiktok);
      if (fn === "regler_tiktok_vendeur") {
        const t = String(corps.tiktok || "").trim();
        if (/pirate|^http:/.test(t)) return d({ code: "P0001",
          message: "Ce n'est pas un compte TikTok : écrivez « @moncompte », ou collez l'adresse de votre page TikTok." }, 400);
        etat.tiktok = t && !t.startsWith("@") && !t.startsWith("http") ? "@" + t : t;
        return d(etat.tiktok);
      }
      if (fn === "arreter_live_vendeur") {
        for (const b of etat.boutiques) if (b.a_moi) { b.en_live = false; b.a_moi = false; }
        return d(1);
      }
      if (fn === "lieu_vendeur") return d({ vendeur_id: V1, nom: "Pagnes Afi", tel: "0197700001", indicatif: "229",
        adresse: "Dantokpa", latitude: 6.37, longitude: 2.43, ouvertures: null });
      if (fn === "enregistrer_lieu_vendeur") return d({ vendeur_id: V1, nom: "Pagnes Afi", latitude: 6.37, longitude: 2.43 });
      return d(null);
    }
    if (c.startsWith("profils")) return d([{ id: moi, email: "x@bizzoo.bj", role, actif: true, nom: "Moi",
      peut_modifier_produits: true, boutique_id: null }]);
    if (c.startsWith("boutique") && !c.startsWith("boutiques")) return d([{ id: 1, nom: "BIZZOO", devise: "FCFA", indicatif: "229" }]);
    return d([]);
  });
  await page.goto(BASE + "/admin/index.html", { waitUntil: "domcontentloaded" });
  await pause(1600);
  await page.evaluate((h) => { location.hash = h; }, hash);
  await pause(1600);
  const texte = (sel) => page.evaluate((s) => (document.querySelector(s) || {}).innerText || "", sel).then(plat);
  const toasts = () => page.evaluate(() => [...document.querySelectorAll("#toasts .toast")].map((t) => t.textContent).join(" | ")).then(plat);
  return { ctx, page, erreurs, appels, fonctions, etat, texte, toasts };
}
const sansErreur = (o) => ok(!o.erreurs.length, "aucune erreur JavaScript" + (o.erreurs.length ? " : " + o.erreurs[0] : ""));

titre("1. Sans compte TikTok : on ne peut pas annoncer");
{
  const o = await ouvrir();
  const carte = await o.texte("#vd-live");
  ok(/Live TikTok/.test(carte) && /Ajoutez votre compte TikTok/.test(carte), "la carte « Live TikTok » demande d'ajouter le compte");
  ok(await o.page.evaluate(() => { const b = document.querySelector("[data-live-demarrer]"); return !!b && b.disabled; }),
    "« Je suis en live » est là, mais éteint");
  ok(await o.page.evaluate(() => {
    const live = document.getElementById("vd-live"), solde = document.getElementById("vd-solde");
    return live && solde && live.getBoundingClientRect().top < solde.getBoundingClientRect().top; }), "elle est en tête de son espace");

  titre("2. Il ajoute son compte TikTok");
  await o.page.click("#vd-live-regler");
  await o.page.fill("#vt-tiktok", "https://site-pirate.com/x");
  await o.page.click("#vt-enregistrer");
  await pause(500);
  ok(/Ce n'est pas un compte TikTok/.test(await o.texte("#vt-erreur")) && await o.page.evaluate(() => !!document.getElementById("vt-tiktok").offsetParent),
    "une adresse qui n'est pas TikTok : le refus de la base s'affiche, la feuille reste ouverte");
  await o.page.fill("#vt-tiktok", "afi.pagnes");
  await o.page.click("#vt-enregistrer");
  await pause(900);
  const regle = o.appels.filter((a) => a.fn === "regler_tiktok_vendeur").pop();
  ok(regle && regle.corps.cible === null && regle.corps.tiktok === "afi.pagnes", "la base reçoit son compte (pour lui-même)");
  ok((await o.texte("#vd-live-tiktok")) === "@afi.pagnes" && await o.page.evaluate(() => !document.querySelector("[data-live-demarrer]").disabled),
    "l'écran montre « @afi.pagnes », et « Je suis en live » s'allume");

  titre("3. « Je suis en live »");
  await o.page.click("[data-live-demarrer]");
  await pause(400);
  const question = plat(await o.page.evaluate(() => document.body.innerText));
  ok(/Annoncer votre live \?/.test(question) && /« Marché Afi est en live sur TikTok »/.test(question),
    "la confirmation dit ce que tous les clients vont recevoir : le nom de SA BOUTIQUE");
  ok(!o.fonctions.length, "rien n'est parti avant qu'il confirme");
  await o.page.getByRole("button", { name: "Prévenir les clients" }).click();
  await pause(1100);
  ok(o.fonctions.length === 1 && o.fonctions[0].corps.vendeur === true && o.fonctions[0].corps.boutique === "bou_afi"
    && /^Bearer .+\..+\..+/.test(o.fonctions[0].jeton), "l'annonce part par « annoncer-live », au nom du vendeur, pour sa boutique");
  ok(/Live annoncé/.test(await o.toasts()), "il est prévenu que la notification est partie");
  const enLive = await o.texte("#vd-live");
  ok(/Marché Afi est en live depuis/.test(enLive) && !!(await o.page.$("[data-live-arreter]")) && !(await o.page.$("[data-live-demarrer]")),
    "l'écran passe à « Marché Afi est en live », avec « Arrêter le live »");

  titre("4. Il arrête son live");
  await o.page.click("[data-live-arreter]");
  await pause(900);
  ok(o.appels.some((a) => a.fn === "arreter_live_vendeur") && !!(await o.page.$("[data-live-demarrer]")),
    "la base le sait, et « Je suis en live » revient");
  ok(/Encore 2 annonces possibles aujourd'hui/.test(await o.texte("#vd-live")), "l'écran compte ce qu'il reste : 2 annonces");
  sansErreur(o);
  await o.ctx.close();
}

titre("5. Un seul live à la fois, trois par jour — pour la boutique");
{
  const o = await ouvrir({ tiktok: "@afi.pagnes", boutiques: [bou("bou_afi", "Marché Afi", { en_live: true, a_moi: false, debut: new Date().toISOString(), restant: 2 })] });
  const t = await o.texte("#vd-live");
  ok(/Un live de Marché Afi est déjà annoncé en ce moment/.test(t) && /un seul à la fois par boutique/.test(t)
    && !(await o.page.$("[data-live-demarrer]")) && !(await o.page.$("[data-live-arreter]")),
    "un autre vendeur est en live : ni « Je suis en live », ni « Arrêter » — c'est dit");
  await o.ctx.close();
  const p = await ouvrir({ tiktok: "@afi.pagnes", boutiques: [bou("bou_afi", "Marché Afi", { restant: 0 })] });
  ok(/Trois lives de Marché Afi ont déjà été annoncés en 24 heures/.test(await p.texte("#vd-live")) && !(await p.page.$("[data-live-demarrer]")),
    "trois lives déjà annoncés : c'est dit, sans bouton");
  await p.ctx.close();
  const q = await ouvrir({ tiktok: "@afi.pagnes", boutiques: [] });
  ok(/dès que vous aurez un produit dans une boutique à vendeurs multiples/.test(await q.texte("#vd-live")),
    "aucun produit dans une boutique à vendeurs multiples : c'est dit");
  sansErreur(q);
  await q.ctx.close();
}

titre("6. Il vend dans deux boutiques");
{
  const o = await ouvrir({ tiktok: "@afi.pagnes", boutiques: [bou("bou_afi", "Marché Afi"), bou("bou_boni", "Marché Boni")] });
  ok((await o.page.$$("[data-live-demarrer]")).length === 2 && /Marché Afi/.test(await o.texte("#vd-live")) && /Marché Boni/.test(await o.texte("#vd-live")),
    "un bouton par boutique, chacune nommée");
  await o.page.click('[data-live-demarrer="bou_boni"]');
  await pause(300);
  await o.page.getByRole("button", { name: "Prévenir les clients" }).click();
  await pause(1000);
  ok(o.fonctions.length === 1 && o.fonctions[0].corps.boutique === "bou_boni", "celle qu'il touche est celle annoncée");
  ok((await o.page.$$("[data-live-arreter]")).length === 1 && (await o.page.$$("[data-live-demarrer]")).length === 1,
    "l'une est en live, l'autre reste à annoncer");
  sansErreur(o);
  await o.ctx.close();
}

titre("7. BIZZOO règle le compte TikTok d'un vendeur, dans la feuille de son lieu");
{
  const o = await ouvrir({ role: "superadministrateur", moi: SUPER, tiktok: "@ancien", hash: "#/" });
  await o.page.evaluate((id) => VueVendeurs.feuilleLieu(id, "Afi"), V1);
  await pause(1500);
  ok(await o.page.evaluate(() => (document.getElementById("vl-tiktok") || {}).value) === "@ancien",
    "le champ « Son compte TikTok » montre le compte actuel");
  ok(o.appels.some((a) => a.fn === "tiktok_vendeur" && a.corps.cible === V1), "lu pour CE vendeur");
  await o.page.fill("#vl-tiktok", "@afi.nouveau");
  await o.page.click("#vl-enregistrer");
  await pause(1200);
  const r = o.appels.filter((a) => a.fn === "regler_tiktok_vendeur").pop();
  ok(o.appels.some((a) => a.fn === "enregistrer_lieu_vendeur") && r && r.corps.cible === V1 && r.corps.tiktok === "@afi.nouveau",
    "en enregistrant le lieu, le compte TikTok part aussi, pour ce vendeur");
  sansErreur(o);
  await o.ctx.close();
  const p = await ouvrir({ role: "superadministrateur", moi: SUPER, tiktok: "@ancien", hash: "#/" });
  await p.page.evaluate((id) => VueVendeurs.feuilleLieu(id, "Afi"), V1);
  await pause(1500);
  await p.page.click("#vl-enregistrer");
  await pause(1000);
  ok(p.appels.some((a) => a.fn === "enregistrer_lieu_vendeur") && !p.appels.some((a) => a.fn === "regler_tiktok_vendeur"),
    "compte inchangé : rien n'est réécrit");
  await p.ctx.close();
}

titre("8. Une base d'avant");
{
  const o = await ouvrir({ baseDAvant: true });
  ok(await o.page.evaluate(() => { const z = document.getElementById("vd-live"); return !!z && z.hidden; }) && /disponible/i.test(await o.texte("#vd-solde")),
    "l'espace du vendeur s'ouvre, sans la carte du live");
  sansErreur(o);
  await o.ctx.close();
}

await nav.close();
console.log(echecs ? "\n" + echecs + " ÉCHEC(S)" : "\nTout est bon.");
process.exit(echecs ? 1 : 0);
