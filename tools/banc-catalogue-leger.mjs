/* =========================================================
   Le catalogue ne se reprend que s'il a changé (4.18.0)
   =========================================================
   Sur le SITE ASSEMBLÉ (les programmes en un seul fichier), avec une
   base imitée qui compte ce qu'on lui demande :
     1. première visite : tous les produits, au-delà de mille ;
     2. rien ne change : une question légère, aucune table relue ;
     3. un produit change, un autre disparaît : seul celui-là est relu ;
     4. une boutique change : elle, et pas les produits ;
     5. réouverture : la copie gardée, sans rien reprendre ;
     6. une base débordée (500) : on ne lui redemande pas tout ;
     7. une base d'avant (404) : tout, comme avant ;
     8. les boutiques manquaient : on les redemande.
     PLAYWRIGHT=… CHROMIUM=… node tools/banc-catalogue-leger.mjs
   ========================================================= */
import { execFileSync } from "node:child_process";
import fs from "node:fs"; import http from "node:http"; import os from "node:os"; import path from "node:path";
import { fileURLToPath } from "node:url";
const { chromium } = (await import(process.env.PLAYWRIGHT || "playwright-core/index.js")).default;
const RACINE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bizzoo-leger-")), "site");
execFileSync("bash", [path.join(RACINE, "tools/assembler-site.sh"), SITE], { cwd: RACINE });
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; console.log((v ? "  ok     " : "  ÉCHEC  ") + q); };
const titre = (t) => console.log("\n== " + t + " ==");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json" };
const serveur = http.createServer((q, r) => {
  let f = path.join(SITE, decodeURIComponent(q.url.split("?")[0])); if (f.endsWith("/")) f += "index.html";
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream" }); r.end(fs.readFileSync(f));
});
await new Promise((o) => serveur.listen(0, "127.0.0.1", o));
const BASE = "http://127.0.0.1:" + serveur.address().port + "/client/";

/* La base imitée : mille lignes par réponse, comme la vraie. */
let n = 1000, mode = "ok", boutiquesEnPanne = false, demandes = [];
const ligne = (o) => Object.assign(o, { v: ++n });
const produits = Array.from({ length: 1112 }, (_, i) => ligne({ id: "p" + String(i).padStart(4, "0"), nom: "Produit " + i,
  boutique_id: "b1", categorie_id: "c1", prix: 1000 + i, stock: 5, disponible: true, images: [],
  modifie_le: new Date(1.79e12 - i * 60000).toISOString(), cree_le: "2026-01-01T00:00:00Z" }));
const boutiques = [ligne({ id: "b1", nom: "Boutique Une", actif: true, ordre: 1, categorie_id: "c1" })];
const compter = (t) => t.length + ":" + t.reduce((a, l) => a + l.v, 0);
const nav = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const contexte = await nav.newContext({ viewport: { width: 390, height: 800 } });
await contexte.route((u) => u.hostname !== "127.0.0.1", async (route) => {
  const u = new URL(route.request().url());
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  const d = (x, s = 200) => route.fulfill({ status: s, headers: cors, contentType: "application/json", body: JSON.stringify(x) });
  if (route.request().method() === "OPTIONS") return d({});
  const t = u.pathname.replace("/rest/v1/", "");
  if (!u.pathname.startsWith("/rest/v1/")) return route.abort();
  demandes.push(t + (u.searchParams.get("id") ? "?" + u.searchParams.get("id") : "") + (u.searchParams.get("offset") ? "+" + u.searchParams.get("offset") : ""));
  if (mode === "panne") return d({ message: "débordée" }, 500);
  if (t === "rpc/etat_catalogue") {
    if (mode === "ancienne") return d({ code: "PGRST202" }, 404);
    const e = { enseigne: "1", categories: "1", slides: "0", points: "1", boutiques: compter(boutiques), produits: compter(produits) };
    if (JSON.parse(route.request().postData()).avec_produits) e.empreintes = Object.fromEntries(produits.map((p) => [p.id, String(p.v)]));
    return d(e);
  }
  if (t === "produits") {
    let l = [...produits].sort((a, b) => (a.modifie_le < b.modifie_le ? 1 : -1));
    const ids = /^in\.\((.*)\)$/.exec(u.searchParams.get("id") || "");
    if (ids) l = l.filter((p) => ids[1].split(",").includes(p.id));
    const o = Number(u.searchParams.get("offset") || 0);
    return d(l.slice(o, o + Math.min(1000, Number(u.searchParams.get("limit") || 1000))));
  }
  if (t === "boutiques") return boutiquesEnPanne ? d({}, 500) : d(boutiques);
  if (t === "categories") return d([{ id: "c1", nom: "Rayon", ordre: 1, sous_categories: [] }]);
  if (t === "boutique") return d([{ id: 1, nom: "BIZZOO", devise: "FCFA" }]);
  return d([]);
});
const page = await contexte.newPage();
const erreurs = []; page.on("pageerror", (e) => erreurs.push(e.message));
const TABLES = /^(produits|boutiques|boutique|categories|slides|rpc\/points_retrait)/;
const lues = () => demandes.filter((x) => TABLES.test(x));
const ouvrir = async () => { demandes = []; await page.goto(BASE); await page.waitForFunction(() => typeof Catalogue !== "undefined" && Catalogue.pret(), null, { timeout: 15000 }); await page.waitForTimeout(1500); };
const verifier = async () => { demandes = []; const r = await page.evaluate(() => Catalogue.rafraichir()); await page.waitForTimeout(150); return r; };
const nombre = () => page.evaluate(() => Catalogue.produitsDeLEnseigne ? JSON.parse(localStorage.getItem("impact-catalogue")).produits.length : 0);

titre("1. Première visite");
await ouvrir();
ok(await page.locator('script[src]').count() <= 4, "moins de cinq fichiers de programme");
ok(await nombre() === 1112, "les 1 112 produits sont là, pas 1 000 (" + await nombre() + ")");
ok(await page.evaluate(() => !!Catalogue.produit("p1111")), "le plus ancien aussi");
titre("2. Rien ne change");
ok(await verifier() === false && lues().length === 0, "aucune table relue (" + demandes.join(" ") + ")");
titre("3. Un produit change, un autre disparaît");
Object.assign(produits[5], { prix: 77, modifie_le: new Date(1.8e12).toISOString() }); ligne(produits[5]);
produits.splice(8, 1);
ok(await verifier() === true, "le changement est vu");
ok(lues().join() === "produits?in.(p0005)", "seul ce produit est relu (" + lues().join(" ") + ")");
ok(await page.evaluate(() => Catalogue.produit("p0005").prix === 77 && !Catalogue.produit("p0008")) && await nombre() === 1111, "nouveau prix affiché, produit supprimé parti");
ok(await verifier() === false && lues().length === 0, "et plus rien ensuite");
produits[3].masque = true; ligne(produits[3]);
await verifier();
ok(await page.evaluate(() => !Catalogue.produit("p0003")), "un produit masqué disparaît");
titre("4. Une boutique change");
boutiques[0].nom = "Boutique Neuve"; ligne(boutiques[0]);
ok(await verifier() === true && !lues().some((x) => /^produits/.test(x)) && lues().includes("boutiques"), "elle est relue, pas les produits (" + lues().join(" ") + ")");
ok(await page.evaluate(() => Catalogue.boutiques()[0].nom === "Boutique Neuve"), "son nouveau nom est là");
titre("5. Réouverture");
await ouvrir();
ok(lues().length === 0 && await nombre() === 1110, "la copie gardée suffit (" + lues().join(" ") + ")");
titre("6. Une base débordée");
mode = "panne"; ok(await verifier() === false && lues().length === 0, "on ne lui redemande pas tout");
ok(await page.evaluate(() => Catalogue.pret()), "le catalogue reste affiché"); mode = "ok";
titre("7. Une base d'avant");
mode = "ancienne"; await verifier(); ok(lues().some((x) => x === "produits") && await nombre() === 1110, "tout, comme avant"); mode = "ok";
titre("8. Les boutiques n'ont pas répondu");
await page.evaluate(() => localStorage.clear()); boutiquesEnPanne = true; await ouvrir(); boutiquesEnPanne = false;
await verifier();
ok(await page.evaluate(() => Catalogue.boutiques().length === 1), "elles sont redemandées au passage suivant");
ok(!erreurs.length, "aucune erreur dans la page " + erreurs.slice(0, 2).join(" | "));
await nav.close(); serveur.close(); fs.rmSync(path.dirname(SITE), { recursive: true, force: true });
console.log(echecs ? "\n" + echecs + " échec(s)" : "\nTout tient ✔"); process.exit(echecs ? 1 : 0);
