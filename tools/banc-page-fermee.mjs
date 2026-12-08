/* =========================================================
   Banc : la page n'exécute que les programmes de BIZZOO (4.9.0)

   Ce qu'on prouve :
     1. les quatre pages (vitrine, boutique, administration, personnel)
        portent la règle, sans « unsafe-inline » ni « unsafe-eval » pour
        les programmes, et n'ont plus aucun programme écrit en leur sein
        ni aucun « onclick= » dans leurs fichiers ;
     2. elles s'ouvrent et se parcourent SANS qu'aucune règle ne soit
        enfreinte : rien de ce dont BIZZOO a besoin n'est bloqué ;
     3. un texte piégé qui parviendrait à s'afficher ne s'exécute pas :
        ni une balise « onerror », ni un programme écrit dans la page,
        ni un programme venu d'un site inconnu ;
     4. « Recharger » et « Réessayer » rechargent toujours la page ;
     5. l'adresse du site mène toujours à la boutique, « ?vitrine » à la
        présentation.

   La base est simulée : aucun appel ne sort.
     PLAYWRIGHT=<chemin>/playwright-core/index.js BANC_URL=… node tools/banc-page-fermee.mjs
   ========================================================= */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
let chromium;
try {
  chromium = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default.chromium;
} catch (_) {
  console.error("Playwright est introuvable.\n" +
    "  PLAYWRIGHT=<chemin>/playwright-core/index.js node tools/banc-page-fermee.mjs");
  process.exit(2);
}
const RACINE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXE = process.env.CHROMIUM || undefined;
const BASE = process.env.BANC_URL || "http://localhost:5180";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const titre = (t) => console.log("\n== " + t + " ==");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const lire = (f) => fs.readFileSync(path.join(RACINE, f), "utf8");

const PAGES = { vitrine: "index.html", client: "client/index.html", admin: "admin/index.html", personnel: "personnel/index.html" };

titre("1. La règle est écrite, et les pages n'ont plus de programme en leur sein");
for (const [nom, f] of Object.entries(PAGES)) {
  const html = lire(f);
  const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/);
  ok(!!m, nom + " : la règle est dans la page");
  const regle = m ? m[1] : "";
  const programmes = (regle.match(/script-src ([^;]+)/) || [])[1] || "";
  ok(/^'self'( https:\/\/[a-z0-9.-]+)*$/.test(programmes), nom + " : les programmes viennent de BIZZOO et de sites nommés (" + programmes + ")");
  ok(!/unsafe-eval/.test(regle) && !/unsafe-inline/.test(programmes), nom + " : ni programme en ligne, ni « eval »");
  ok(/object-src 'none'/.test(regle) && /base-uri 'self'/.test(regle), nom + " : pas de greffon, pas d'adresse de base détournée");
  ok(html.indexOf("Content-Security-Policy") < html.indexOf("<script"), nom + " : la règle précède le premier programme");
  ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(html), nom + " : aucun programme écrit dans la page");
  ok(!/\son[a-z]+\s*=\s*["']/i.test(html.replace(/<!--[\s\S]*?-->/g, "")), nom + " : aucun « on…= » dans la page");
}
const parcourir = (d) => fs.readdirSync(path.join(RACINE, d), { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? (e.name === "vendor" ? [] : parcourir(d + "/" + e.name)) : (e.name.endsWith(".js") ? [d + "/" + e.name] : []));
const fautifs = ["client/js", "admin/js", "personnel/js", "vitrine"].flatMap(parcourir)
  .filter((f) => /<[a-z][^>]*\son(click|load|error|change|input|submit|focus|blur|mouse[a-z]+|key[a-z]+)\s*=\s*\\?["']/i.test(lire(f)));
ok(fautifs.length === 0, "aucun « on…= » écrit dans une balise par les programmes" + (fautifs.length ? " (" + fautifs.join(", ") + ")" : ""));

const nav = await chromium.launch(EXE ? { executablePath: EXE } : {});

/** Une page avec la base simulée ; `infractions` reçoit toute règle enfreinte. */
async function ouvrir(chemin) {
  const ctx = await nav.newContext({ viewport: { width: 390, height: 900 }, serviceWorkers: "block" });
  const infractions = [];
  await ctx.exposeBinding("__infraction", (_, v) => infractions.push(v));
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    localStorage.setItem("impact-config", JSON.stringify({ url: "https://base-absente.invalid", cle: "k" }));
    document.addEventListener("securitypolicyviolation", (e) =>
      window.__infraction(e.violatedDirective + " ← " + (e.blockedURI || "en ligne")));
  });
  await page.route("**/auth/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/functions/v1/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  await page.route("**/rest/v1/**", (r) => {
    const c = new URL(r.request().url()).pathname.replace(/^.*\/rest\/v1\//, "");
    const d = (x) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(x) });
    if (c.startsWith("boutique") && !c.startsWith("boutiques")) return d([{ id: 1, nom: "BIZZOO", devise: "FCFA", indicatif: "229" }]);
    if (c.startsWith("boutiques")) return d([{ id: "b1", nom: "Chez Essai", actif: true, ordre: 1 }]);
    if (c.startsWith("categories")) return d([{ id: "c1", nom: "Mode", ordre: 1, actif: true }]);
    if (c.startsWith("produits")) return d([{ id: "p1", nom: "Robe d'essai", prix: 5000, actif: true, boutique_id: "b1", categorie_id: "c1", photos: [], stock: 3 }]);
    if (c.startsWith("rpc/")) return d(null);
    return d([]);
  });
  await page.route("https://mechant.invalid/**", (r) =>
    r.fulfill({ status: 200, contentType: "application/javascript", body: "window.__piegeVenuDAilleurs = 1;" }));
  await page.goto(BASE + chemin, { waitUntil: "load" });
  await pause(900);
  return { ctx, page, infractions };
}

/** Trois pièges, comme un texte malveillant qui se serait affiché. */
async function pieger(page) {
  await page.evaluate(() => {
    const boite = document.createElement("div");
    boite.innerHTML = '<img src="data:image/png;base64,AAAA" onerror="window.__piegeOnerror = 1">' +
      '<button id="piege-bouton" onclick="window.__piegeOnclick = 1">x</button>';
    document.body.appendChild(boite);
    const enLigne = document.createElement("script");
    enLigne.textContent = "window.__piegeEnLigne = 1;";
    document.body.appendChild(enLigne);
    const ailleurs = document.createElement("script");
    ailleurs.src = "https://mechant.invalid/vol.js";
    document.body.appendChild(ailleurs);
    document.getElementById("piege-bouton").click();
  });
  await pause(500);
  return page.evaluate(() => ({ onerror: window.__piegeOnerror, onclick: window.__piegeOnclick,
    enLigne: window.__piegeEnLigne, ailleurs: window.__piegeVenuDAilleurs }));
}

titre("2. Les pages s'ouvrent sans enfreindre la règle");
const essais = [
  ["vitrine", "/index.html?vitrine", []],
  ["client", "/client/index.html", ["#/categories", "#/produit/p1", "#/panier", "#/compte", "#/recherche", "#/"]],
  ["admin", "/admin/index.html", []],
  ["personnel", "/personnel/index.html", []],
];
const ouvertes = {};
for (const [nom, chemin, ecrans] of essais) {
  const o = await ouvrir(chemin);
  for (const e of ecrans) { await o.page.evaluate((h) => { location.hash = h; }, e); await pause(450); }
  ok(o.infractions.length === 0, nom + " : rien de bloqué" + (o.infractions.length ? " — " + [...new Set(o.infractions)].join(" ; ") : ""));
  ok(await o.page.evaluate(() => document.body.innerText.trim().length > 20), nom + " : la page s'affiche");
  ouvertes[nom] = o;
}

titre("3. Un texte piégé ne s'exécute pas");
for (const nom of Object.keys(ouvertes)) {
  const o = ouvertes[nom];
  o.infractions.length = 0;
  const p = await pieger(o.page);
  ok(!p.onerror && !p.onclick, nom + " : une balise piégée (« onerror », « onclick ») reste inerte");
  ok(!p.enLigne, nom + " : un programme écrit dans la page ne s'exécute pas");
  ok(!p.ailleurs, nom + " : un programme venu d'un site inconnu n'est pas chargé");
  ok(o.infractions.length >= 3, nom + " : chaque piège est refusé par la règle (" + o.infractions.length + " refus)");
}

titre("4. « Recharger » recharge toujours");
for (const nom of ["client", "admin"]) {
  const o = ouvertes[nom];
  await o.page.evaluate(() => {
    window.__avantRechargement = 1;
    document.body.insertAdjacentHTML("beforeend", '<button type="button" id="essai-recharger" data-recharger>Réessayer</button>');
  });
  await Promise.all([o.page.waitForEvent("load", { timeout: 8000 }).catch(() => null),
    o.page.evaluate(() => document.getElementById("essai-recharger").click())]);
  await pause(400);
  ok(await o.page.evaluate(() => !window.__avantRechargement), nom + " : le bouton recharge la page");
}
for (const f of ["client/js/app.js", "admin/js/app.js"]) {
  ok(/data-recharger/.test(lire(f)) && !/onclick="location\.reload/.test(lire(f)), f + " : les boutons portent la marque");
}

titre("5. L'adresse du site mène à la boutique");
{
  const o = await ouvrir("/index.html");
  await pause(600);
  ok(/\/client\/(index\.html)?([?#].*)?$/.test(o.page.url()), "sans « ?vitrine », on arrive dans la boutique (" + o.page.url().replace(BASE, "") + ")");
  ok(o.infractions.length === 0, "… sans rien de bloqué" + (o.infractions.length ? " — " + o.infractions.join(" ; ") : ""));
  await o.ctx.close();
  ok(/vitrine/.test(ouvertes.vitrine.page.url()), "« ?vitrine » reste sur la présentation");
}
for (const o of Object.values(ouvertes)) await o.ctx.close();
await nav.close();
console.log(echecs ? "\n" + echecs + " ÉCHEC(S)" : "\nTout est bon.");
process.exit(echecs ? 1 : 0);
