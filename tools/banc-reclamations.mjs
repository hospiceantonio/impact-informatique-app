/* =========================================================
   Les réclamations remontent quand le client réécrit (4.20.0)
   =========================================================
   Côté boutique, à l'écran : le client qui a réécrit passe en tête de
   « Sans réponse » et se lit « Le client a répondu » ; TOUS les fils se
   lisent, même au-delà du quarantième ; l'accueil le compte ; la
   réponse part.

     PLAYWRIGHT=<chemin>/playwright-core/index.js BANC_URL=… node tools/banc-reclamations.mjs
   ========================================================= */
const H = (h) => new Date(Date.now() - h * 3600000).toISOString();
const rec = (id, etat, cree, repondu, maj) => ({ id, etat, sujet: "non_recu", commande_id: "c_" + id,
  boutique_id: "bou_tech", client_id: "u", cree_le: H(cree), repondu_le: repondu ? H(repondu) : null, maj_le: H(maj) });
const msg = (r, role, texte, h) => ({ id: r + role + h, reclamation_id: r, auteur_role: role,
  auteur_nom: role === "client" ? "Awa" : "BIZZOO", texte, cree_le: H(h) });
/* Cinquante récentes déjà traitées, et derrière elles l'ancienne rouverte. */
const RECLAMATIONS = [rec("neuve", "ouverte", 1, 0, 1),
  ...Array.from({ length: 50 }, (_, i) => rec("t" + i, "repondue", 2 + i / 10, 1, 1)),
  rec("relance", "ouverte", 30, 10, 2)];
const MESSAGES = [msg("neuve", "client", "Première plainte", 1),
  ...Array.from({ length: 50 }, (_, i) => msg("t" + i, "client", "Plainte numéro " + i + ".", 2)),
  msg("relance", "client", "Où est mon ticket", 30), msg("relance", "enseigne", "Vous êtes remboursé", 10),
  msg("relance", "client", "Je n'ai rien reçu <b>du tout</b>", 2)];
const envois = [];

let chromium;
try {
  chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js"))
    .default.chromium;
} catch (_) {
  console.error("Playwright est introuvable.\n" +
    "  PLAYWRIGHT=<chemin>/playwright-core/index.js node tools/banc-reclamations.mjs");
  process.exit(2);
}
const EXE = process.env.CHROMIUM || undefined;
const BASE = process.env.BANC_URL || "http://localhost:5180";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const titre = (t) => console.log("\n== " + t + " ==");
const nav = await chromium.launch(EXE ? { executablePath: EXE } : {});

const BOU = [
  { id: "bou_tech", nom: "IMPACT", secteur: "Informatique", categorie_id: "cat_h",
    icone: "portable", couleur: "#2550B7", devise: "FCFA", indicatif: "229",
    actif: true, ordre: 1 },
  { id: "bou_mode", nom: "CREATIS", secteur: "Mode", categorie_id: "cat_m",
    icone: "sac", couleur: "#E11", devise: "FCFA", indicatif: "229",
    actif: true, ordre: 2 },
];

/* Une fiche de compte, telle que la table « profils » la rend. Les
   interrupteurs ont les défauts du schéma : commandes et catalogue
   allumés, boutiques et chiffres éteints. */
const fiche = (id, role, boutique, reste) => ({
  id, email: id.slice(0, 4) + "@bizzoo.bj", nom: "", tel: "", role, actif: true,
  peut_modifier_produits: true, boutique_id: boutique,
  peut_commandes: true, peut_boutiques: false, peut_finances: false, ...(reste || {}),
});

const ADMIN_BIZZOO = "aaaa0000-0000-0000-0000-000000000001";
const MODO_BIZZOO = "bbbb0000-0000-0000-0000-000000000002";
const LIVREUR_BIZZOO = "cccc0000-0000-0000-0000-000000000003";
const ORPHELIN = "dddd0000-0000-0000-0000-000000000004";
const MODO_IMPACT = "eeee0000-0000-0000-0000-000000000005";
const SUPER = "ffff0000-0000-0000-0000-000000000006";

let lectures = [];

/**
 * Ouvre l'application admin au nom d'un compte. « profil » est SA
 * fiche : la base ne rend à un compte d'enseigne que la sienne
 * (« profils lecture »), la doublure fait de même.
 */
async function ouvrir(profil, avant) {
  lectures = [];
  const ctx = await nav.newContext({ viewport: { width: 390, height: 1900 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("  ERREUR JS :", e.message));
  await page.addInitScript((a) => {
    localStorage.setItem("impact-config", JSON.stringify({
      url: "https://base-absente.invalid", cle: "cle-de-banc" }));
    if (a.memorisee) localStorage.setItem("impact-admin-boutique", a.memorisee);
    const b64 = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o))))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    localStorage.setItem("impact-session", JSON.stringify({
      access_token: b64({ alg: "HS256" }) + "." + b64({ sub: a.moi }) + ".s",
      refresh_token: "r", expire_a: Date.now() + 3600000, email: a.email }));
  }, { moi: profil.id, email: profil.email, memorisee: (avant || {}).memorisee || "" });

  await page.route("**/auth/v1/**", (route) => route.fulfill({
    status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/rest/v1/**", (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const c = u.pathname.replace(/^.*\/rest\/v1\//, "");
    if (req.method() === "GET") lectures.push(c + u.search);
    const d = (x) => route.fulfill({ status: 200, contentType: "application/json",
      body: JSON.stringify(x) });
    /* Le livreur a validé sa position (3.58.0). */
    if (c.startsWith("positions_livreurs")) return d([{ profil_id: "x", latitude: 6.37,
      longitude: 2.39, adresse: "Cotonou", enregistre_le: "2026-10-16T08:00:00Z" }]);
    if (c === "rpc/repondre_reclamation") { envois.push(JSON.parse(req.postData())); return d("enseigne"); }
    if (c.startsWith("reclamation_messages")) {
      const ids = decodeURIComponent(u.searchParams.get("reclamation_id") || "");
      return d(MESSAGES.filter((m) => ids.includes(m.reclamation_id + ",") || ids.includes(m.reclamation_id + ")")));
    }
    if (c.startsWith("reclamations")) return d(RECLAMATIONS);
    if (c.startsWith("rpc/")) return d(c === "rpc/mes_livraisons" ? [] : null);
    if (req.method() !== "GET") return route.fulfill({ status: 204, body: "" });
    if (c.startsWith("profils")) return d([profil]);
    if (c.startsWith("notifications")) return d([]);
    if (c.startsWith("commandes")) return d([]);
    if (c.startsWith("boutiques")) return d(BOU);
    if (c.startsWith("produits")) return d([]);
    if (c.startsWith("categories")) return d([]);
    if (c.startsWith("boutique")) return d([{ id: 1, nom: "BIZZOO", devise: "FCFA",
      indicatif: "229" }]);
    return d([]);
  });
  await page.goto(BASE + "/admin/index.html", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2400);
  return { page, ctx };
}

titre("L'accueil");
const { page, ctx } = await ouvrir(fiche(SUPER, "superadministrateur", null));
const accueil = await page.evaluate(() => document.querySelector("#vue").innerText);
ok(/2 réclamations sans réponse/.test(accueil), "l'accueil compte la réclamation rouverte");

titre("L'écran Réclamations");
await page.evaluate(() => { location.hash = "#/sav"; });
await page.waitForTimeout(1500);
const cartes = await page.evaluate(() => [...document.querySelectorAll("[data-sav]")]
  .map((c) => ({ id: c.dataset.sav, badge: c.querySelector(".badge").textContent, fil: c.querySelector(".sav-fil").innerText })));
ok(cartes.length === 52, "les 52 réclamations sont là (" + cartes.length + ")");
ok(cartes[0].id === "relance", "celui qui a réécrit passe en tête (" + cartes[0].id + ")");
ok(cartes[0].badge === "Le client a répondu", "et l'étiquette le dit (" + cartes[0].badge + ")");
ok(cartes[1].id === "neuve" && cartes[1].badge === "À répondre", "la nouvelle reste « À répondre »");
ok(cartes[0].fil.includes("Je n'ai rien reçu <b>du tout</b>"), "son message se lit, en texte");
ok(cartes[0].fil.indexOf("Où est") < cartes[0].fil.indexOf("remboursé"), "dans l'ordre");
ok(cartes.every((c) => c.fil.trim()), "aucun fil vide, même après le quarantième");
ok(cartes.find((c) => c.id === "t1").fil.includes("numéro 1."), "et chacun a le sien");
const lus = lectures.filter((l) => l.startsWith("reclamation_messages")).length;
ok(lus === 3, "trois lectures suffisent (" + lus + ")");
if (process.env.PHOTO) await page.screenshot({ path: process.env.PHOTO, clip: { x: 0, y: 0, width: 390, height: 900 } });

titre("Répondre");
await page.click('[data-repondre="relance"]');
await page.waitForTimeout(500);
await page.locator("textarea:visible").first().fill("Nous vérifions le transfert.");
await page.locator("button:visible", { hasText: "Envoyer" }).last().click();
await page.waitForTimeout(1000);
ok(envois.length === 1 && envois[0].cible === "relance", "la réponse part, à la bonne réclamation");
await ctx.close();
await nav.close();
console.log(echecs ? "\n" + echecs + " échec(s)" : "\nTout tient : 0 échec");
process.exit(echecs ? 1 : 0);
