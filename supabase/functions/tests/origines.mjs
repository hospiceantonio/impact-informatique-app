/* =========================================================
   BIZZOO — le banc des origines (4.9.0)

   CE QU'ON DÉFEND ICI.
     1. Les pages de BIZZOO passent, et reçoivent LEUR origine — plus
        jamais « * » : le site, l'application Android, l'iPhone, la
        copie de secours, l'ordinateur du développeur.
     2. Une page d'ailleurs est refusée (403) AVANT que la fonction ne
        travaille — y compris une adresse qui ressemble à la nôtre.
     3. Sans origine (la base, FeexPay, une tâche) : la fonction
        travaille comme avant, et ne rend aucune origine.
     4. Le secret ORIGINES_ADMISES ajoute une adresse, en https seulement.
     5. Les neuf fonctions appelées par un navigateur sont enveloppées,
        et aucune ne sert plus « * ».

   Usage :  tools/eprouver-origines.sh
   ========================================================= */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dire = console.log.bind(console);
const rouge = (s) => "\x1b[31m" + s + "\x1b[0m";
const vert = (s) => "\x1b[32m" + s + "\x1b[0m";
let echecs = 0;
const ok = (v, q) => { if (!v) echecs++; dire((v ? vert("  ok     ") : rouge("  ÉCHEC  ")) + q); };
const titre = (t) => dire("\n== " + t + " ==");

const SECRETS = {};
globalThis.Deno = { env: { get: (n) => SECRETS[n] } };
const { origineAdmise, sousOrigine } = await import("../_partage/origines.ts");

let appels = 0;
const fonction = sousOrigine(async (requete) => {
  appels++;
  if (requete.method === "OPTIONS") return new Response("ok", { headers: { "Access-Control-Allow-Headers": "authorization, apikey" } });
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } });
});
const appeler = (origine, methode = "POST") =>
  fonction(new Request("https://base.essai/functions/v1/essai", { method: methode, headers: origine === undefined ? {} : { Origin: origine } }));

titre("1. Les pages de BIZZOO passent, avec leur propre origine");
for (const o of ["https://www.bizzoomarket.com", "https://bizzoomarket.com", "https://appassets.androidx.dev",
  "https://hospiceantonio.github.io", "null", "http://localhost:5180", "http://127.0.0.1:8000"]) {
  appels = 0;
  const r = await appeler(o);
  ok(r.status === 200 && appels === 1 && r.headers.get("access-control-allow-origin") === o, o + " : la fonction répond, et rend cette origine");
  const p = await appeler(o, "OPTIONS");
  ok(p.status === 200 && p.headers.get("access-control-allow-origin") === o && !!p.headers.get("access-control-allow-headers"),
    o + " : le contrôle préalable du navigateur passe");
  ok(/Origin/.test(r.headers.get("vary") || ""), o + " : la réponse dit qu'elle dépend de l'origine");
}

titre("2. Une page d'ailleurs est refusée avant tout travail");
for (const o of ["https://site-pirate.com", "https://www.bizzoomarket.com.pirate.net", "https://bizzoomarket.com.evil.io",
  "http://www.bizzoomarket.com", "https://evil.github.io", "http://localhost.pirate.net", "http://127.0.0.1.pirate.net:80", "file://", "*"]) {
  appels = 0;
  const r = await appeler(o);
  ok(r.status === 403 && appels === 0 && !r.headers.get("access-control-allow-origin"), o + " : refusée, la fonction n'a pas travaillé");
  const p = await appeler(o, "OPTIONS");
  ok(p.status === 403 && !p.headers.get("access-control-allow-origin"), o + " : son contrôle préalable aussi");
}

titre("3. Sans origine : comme avant, et aucune origine rendue");
appels = 0;
{
  const r = await appeler(undefined);
  ok(r.status === 200 && appels === 1, "la base, FeexPay, une tâche programmée : la fonction travaille");
  ok(!r.headers.get("access-control-allow-origin"), "… et le « * » d'autrefois n'est plus rendu");
  ok((await r.json()).ok === true, "… la réponse est intacte");
}

titre("4. Le secret ORIGINES_ADMISES");
ok(origineAdmise("https://boutique.exemple.bj") === null, "une adresse inconnue : non");
SECRETS.ORIGINES_ADMISES = "https://boutique.exemple.bj/ , http://pas-en-clair.bj, n'importe quoi";
ok(origineAdmise("https://boutique.exemple.bj") === "https://boutique.exemple.bj", "ajoutée par le secret : oui");
ok(origineAdmise("http://pas-en-clair.bj") === null, "une adresse sans https n'est jamais ajoutée");
ok(origineAdmise("https://site-pirate.com") === null, "les autres restent refusées");
delete SECRETS.ORIGINES_ADMISES;

titre("5. Les neuf fonctions sont enveloppées");
const ici = path.dirname(fileURLToPath(import.meta.url));
const dossiers = fs.readdirSync(path.join(ici, "..")).filter((d) => fs.existsSync(path.join(ici, "..", d, "index.ts")));
const avecCors = dossiers.filter((d) => /Access-Control-Allow/.test(fs.readFileSync(path.join(ici, "..", d, "index.ts"), "utf8")));
ok(avecCors.length === 9, "neuf fonctions parlent à un navigateur (" + avecCors.join(", ") + ")");
for (const d of avecCors) {
  const code = fs.readFileSync(path.join(ici, "..", d, "index.ts"), "utf8");
  ok(/Deno\.serve\(sousOrigine\(/.test(code) && /from "\.\.\/_partage\/origines\.ts"/.test(code), d + " : enveloppée");
  ok(!/Allow-Origin"\s*:\s*"\*"/.test(code), d + " : ne sert plus « * »");
}

dire(echecs ? rouge("\n" + echecs + " porte(s) ont cédé.") : vert("\nLes origines tiennent."));
process.exit(echecs ? 1 : 0);
