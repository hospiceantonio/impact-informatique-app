/* =========================================================
   Banc — le remboursement groupé dans BIZZOO Personnel (4.18.3)

   L'essai d'abord, un seul client ; puis tous, un par un ; l'arrêt sur un
   envoi incertain et sur trois refus d'affilée ; ce qu'on tranche à la
   main ; et rien de tout cela pour un compte qui n'est pas
   superadministrateur. La base et la fonction sont simulées.
   ========================================================= */
const { chromium } = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default;
const BASE = (process.env.BANC_URL || "http://127.0.0.1:5191") + "/personnel/";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const titre = (t) => console.log("\n== " + t + " ==");

const lot = () => [["e1", 3600], ["e2", 3500], ["e3", 9600], ["e4", 4100], ["e5", 5000], ["e6", 7000]].map(([id, montant], i) => ({
  id, commande: "cmd_" + id, numero: "BZ-00" + (100 + i), client: "Client " + i, montant, reseau: "mtn",
  telephone: "019700000" + i, reference: "", message: "", conclu_le: null, statut: "a_envoyer" }));

async function ouvrir({ superadmin = true, lignes = lot(), reponse = () => "paye", largeur = 1280 } = {}) {
  const envois = [], rpcs = [], erreurs = [];
  const REPONSES = {
    etat_connexion: { equipe: false },
    rh_tableau_de_bord: { moi: { id: "e1", prenoms: "Awa", nom: "Essai", administration: true, profil: "Administrateur", super: superadmin } },
    rh_compteurs_solde: {}, rh_mes_menus: [], rh_suivi_alertes_nb: 0, rh_paie_a_jour: 0, rh_reversements_acces: false,
    rh_controles_compteurs: { acces: "admin" }, rh_argent_compteurs: { onglets: { remboursements: "admin" } },
    rh_remboursements_liste: { periode: {}, montants: true, seuils: { remboursement_j: 7 }, totaux: {}, lignes: [], boutiques: [] },
  };
  const navigateur = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, args: ["--no-sandbox"] });
  const page = await navigateur.newPage({ viewport: { width: largeur, height: 1000 }, serviceWorkers: "block" });
  page.on("pageerror", (e) => erreurs.push(e.message));
  await page.addInitScript(() => localStorage.setItem("bizzoo-personnel-session", JSON.stringify({ access_token: "jeton",
    refresh_token: "r", email: "awa@essai.bj", expire_a: Date.now() + 3600 * 1000 })));
  await page.route(/supabase\.co\//, async (route) => {
    const u = new URL(route.request().url());
    let corps = {};
    try { corps = JSON.parse(route.request().postData() || "{}"); } catch (_) { /* vide */ }
    let valeur = [];
    const nom = (u.pathname.match(/\/rpc\/([a-z_0-9]+)/) || [])[1];
    if (u.pathname.endsWith("/functions/v1/rembourser-lot") && route.request().method() === "POST") {
      envois.push(corps);
      const l = lignes.find((x) => x.id === corps.envoi);
      if (l) { l.statut = reponse(l); l.reference = l.statut === "paye" ? "REF" + l.id : ""; }
      valeur = l ? { statut: l.statut, message: "Phrase de FeexPay" } : { ok: true, vus: 0 };
    } else if (nom) {
      rpcs.push({ nom, corps });
      valeur = nom === "remb_lots_liste" ? [{ id: 1, nom: "Tickets", cree_le: "2026-12-26T14:00:00Z", lignes }]
        : nom in REPONSES ? REPONSES[nom] : null;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(valeur) });
  });
  await page.goto(BASE + "#/controles/remboursements");
  await page.waitForTimeout(2500);
  return { navigateur, page, envois: envois, rpcs, erreurs, lignes };
}
const valider = async (page) => { await page.waitForSelector("dialog button[type=submit]"); await page.click("dialog button[type=submit]"); await page.waitForTimeout(900); };

titre("1. L'essai, puis tous les autres");
{
  const t = await ouvrir();
  ok(await t.page.locator("[data-lot=tous]").count() === 0, "avant l'essai : pas de bouton « tous »");
  ok((await t.page.locator("[data-lot=essai]").innerText()).replace(/\s/g, " ").includes("3 500"), "l'essai : le plus petit montant");
  await t.page.click("[data-lot=essai]");
  ok(t.envois.length === 0, "rien ne part avant la confirmation");
  await valider(t.page);
  ok(t.envois.length === 1 && t.envois[0].envoi === "e2" && !("montant" in t.envois[0]), "un seul envoi, sans montant dans la demande");
  const b = t.page.locator("[data-lot=tous]");
  ok(/5 clients/.test(await b.innerText()) && (await b.innerText()).replace(/\s/g, " ").includes("29 300"), "puis « tous » : 5 clients, 29 300 F");
  await b.click(); await valider(t.page); await t.page.waitForTimeout(800);
  ok(t.envois.length === 6 && new Set(t.envois.map((e) => e.envoi)).size === 6, "les cinq autres, chacun une fois");
  ok(/6 \/ 6/.test(await t.page.innerText("[data-remboursement]")), "6 / 6 remboursés");
  ok(await t.page.locator("[data-lot]").count() === 0, "plus rien à envoyer : plus de bouton");
  ok(!t.erreurs.length, "aucune erreur JavaScript " + (t.erreurs[0] || ""));
  if (process.env.IMAGES) await t.page.screenshot({ path: process.env.IMAGES + "/remb.png" });
  await t.navigateur.close();
}
titre("2. L'essai en attente ferme la suite");
{
  const t = await ouvrir({ reponse: () => "envoye" });
  await t.page.click("[data-lot=essai]"); await valider(t.page);
  ok(await t.page.locator("[data-lot]").count() === 0 && /attend la confirmation/.test(await t.page.innerText("[data-remboursement]")), "ni essai ni « tous » tant que FeexPay n'a pas confirmé");
  await t.page.getByRole("button", { name: "Vérifier chez FeexPay" }).click(); await t.page.waitForTimeout(500);
  ok(t.envois.at(-1).action === "verifier_tout", "« Vérifier » demande à FeexPay");
  await t.navigateur.close();
}
titre("3. On s'arrête : un doute, ou trois refus");
{
  const l = lot(); l[0].statut = "paye";
  let t = await ouvrir({ lignes: l, reponse: (x) => x.id === "e3" ? "incertain" : "paye" });
  await t.page.click("[data-lot=tous]"); await valider(t.page); await t.page.waitForTimeout(500);
  ok(t.envois.length === 2, "un incertain : la suite ne part pas (" + t.envois.length + ")");
  await t.page.getByRole("button", { name: "Rien n'est parti" }).click();
  await t.page.fill("dialog input[name=constat]", "absent du tableau"); await valider(t.page);
  const r = t.rpcs.find((x) => x.nom === "remb_trancher");
  ok(r && r.corps.envoi === "e3" && r.corps.rendu === false, "on tranche ce client-là");
  await t.navigateur.close();
  const m = lot(); m[0].statut = "paye";
  t = await ouvrir({ lignes: m, reponse: () => "echoue" });
  await t.page.click("[data-lot=tous]"); await valider(t.page); await t.page.waitForTimeout(500);
  ok(t.envois.length === 3, "trois refus d'affilée : on s'arrête (" + t.envois.length + ")");
  await t.navigateur.close();
}
titre("4. Un autre compte, et le téléphone");
{
  let t = await ouvrir({ superadmin: false });
  ok(await t.page.locator("[data-remboursement]").count() === 0 && !t.rpcs.some((x) => x.nom === "remb_lots_liste"), "pas superadministrateur : rien");
  ok(/Aucun client à rembourser/.test(await t.page.innerText("body")), "l'écran d'avant, lui, reste");
  await t.navigateur.close();
  t = await ouvrir({ largeur: 390 });
  ok(await t.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "au téléphone, rien ne déborde");
  await t.page.click("summary"); 
  if (process.env.IMAGES) await t.page.screenshot({ path: process.env.IMAGES + "/remb-tel.png" });
  await t.navigateur.close();
}
console.log(echecs ? "\n" + echecs + " échec(s)" : "\nTout tient ✔");
process.exit(echecs ? 1 : 0);
