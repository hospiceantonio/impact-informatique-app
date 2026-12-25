/* =========================================================
   Ce que lit le client quand son inscription est refusée (4.15.1)
   =========================================================
   Le 25 décembre 2026 : 640 inscriptions refusées par NOTRE limite de SMS,
   lues « Trop de tentatives » ; 260 mots de passe trop COURANTS, lus « trop
   court » ; crédit SMS épuisé, lu en anglais. Chaque refus dit sa cause.

     PLAYWRIGHT=… CHROMIUM=… BANC_URL=… node tools/banc-messages-inscription.mjs
   ========================================================= */
let chromium;
try { chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default.chromium; }
catch (_) { console.error("Playwright est introuvable."); process.exit(2); }
const BASE = process.env.BANC_URL || "http://localhost:5180";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const nav = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});

const COURANT = { code: 422, error_code: "weak_password", weak_password: { reasons: ["pwned"] },
  msg: "Password is known to be weak and easy to guess, please choose a different one." };
const CAS = [
  ["mot de passe trop courant", 422, COURANT, /trop courant/, /trop court\b/],
  ["la même chose sans le détail des raisons", 422, { ...COURANT, weak_password: undefined }, /trop courant/, /trop court\b/],
  ["mot de passe vraiment trop court", 422, { error_code: "weak_password", weak_password: { reasons: ["length"] },
    msg: "Password should be at least 8 characters." }, /trop court/, /courant/],
  ["notre limite de SMS par heure", 429, { error_code: "over_sms_send_rate_limit", msg: "SMS rate limit exceeded" },
    /un peu plus tard|limite de SMS/, /tentatives|une minute/],
  ["le même numéro redemande trop vite", 429, { error_code: "over_sms_send_rate_limit",
    msg: "For security purposes, you can only request this after 42 seconds." }, /une minute/, /plus tard/],
  ["le SMS n'a pas pu partir", 500, { error_code: "unexpected_failure",
    msg: "Unexpected status code returned from hook: 500" }, /n'a pas pu partir/, /hook|Unexpected|de chez nous/],
];

/* Le vrai formulaire d'inscription du client, puis la même porte de
   l'authentification dans les deux autres applications. */
for (const app of ["client", "admin", "personnel"]) {
  console.log("\n== " + app + " ==");
  const ctx = await nav.newContext({ viewport: { width: 390, height: 1400 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const erreurs = [];
  let rendu = [500, {}];
  page.on("pageerror", (e) => erreurs.push(e.message));
  await page.addInitScript(() => localStorage.setItem("impact-config",
    JSON.stringify({ url: "https://base-absente.invalid", cle: "k" })));
  await page.route("**/realtime/**", (r) => r.abort());
  await page.route("**/rest/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "[]" }));
  await page.route("**/auth/v1/**", (r) => r.fulfill({ status: rendu[0], contentType: "application/json",
    body: JSON.stringify(rendu[1]) }));
  await page.goto(BASE + "/" + app + "/index.html", { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  for (const [nom, statut, corps, attendu, jamais] of CAS) {
    rendu = [statut, corps];
    const dit = await page.evaluate(async (a) => {
      try {
        if (a === "client") await Compte.inscrireTelephone("0196000000", "un-mot-de-passe", "Awa");
        else await Supabase.connexion("a@exemple.bj", "un-mot-de-passe");
        return "";
      } catch (e) { return e.message; }
    }, app);
    ok((attendu.test(dit) || (app === "personnel" && /trop faible|attendez une minute/.test(dit)))
      && !jamais.test(dit), nom + " : « " + dit + " »");
  }
  if (app === "client") {
    /* (4.16.0) Un numéro mal tapé se dit AVANT de demander un code. */
    for (const [tel, bon] of [["0196000000", true], ["+229 01 96 00 00 00", true], ["96000000", false], ["01960000001", false], ["0296000000", false]]) {
      rendu = [200, { id: "u", phone: "x", identities: [{ id: "i" }] }];
      const dit = await page.evaluate((t) => Compte.inscrireTelephone(t, "un-mot-de-passe", "Awa").then(() => "", (e) => e.message), tel);
      ok(bon ? dit === "" : /dix chiffres/.test(dit), "numéro « " + tel + " » : " + (bon ? "accepté" : "« " + dit + " »"));
    }
  }
  ok(!erreurs.length, "aucune erreur JavaScript" + (erreurs[0] ? " : " + erreurs[0] : ""));
  await ctx.close();
}
console.log(echecs ? "\n" + echecs + " échec(s)" : "\nTout passe.");
await nav.close();
process.exit(echecs ? 1 : 0);
