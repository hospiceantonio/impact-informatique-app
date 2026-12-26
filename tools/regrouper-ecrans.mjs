/* =========================================================
   (4.18.0) Les programmes d'une application, en un seul fichier

   Ne touche QUE le site assemblé, jamais le dépôt : on continue de
   travailler sur des fichiers séparés. Les scripts du bas de la page
   sont mis bout à bout, DANS L'ORDRE DE LA PAGE, dans « js/bizzoo.js » ;
   index.html et la liste du service worker suivent.
   « config.js » reste à part : c'est un réglage, pas un programme.

   Usage :  node tools/regrouper-ecrans.mjs <dossier de l'application>
   ========================================================= */
import fs from "node:fs";
import path from "node:path";

const dossier = process.argv[2];
if (!dossier) { console.error("Usage : node tools/regrouper-ecrans.mjs <dossier>"); process.exit(2); }
const lire = (f) => fs.readFileSync(path.join(dossier, f), "utf8");
const SORTIE = "js/bizzoo.js";

let page = lire("index.html");
const corps = page.indexOf("<body");
const balises = [...page.slice(corps).matchAll(/<script src="([^"]+)"><\/script>\n?/g)];
const fichiers = balises.map((m) => m[1]).filter((f) => f !== "config.js");
if (fichiers.length < 10 || fichiers.some((f) => !/^js\/[\w/-]+\.js$/.test(f)) || fichiers.at(-1) !== "js/app.js") {
  console.error("REFUS : les scripts de index.html ne sont pas ceux qu'on attend."); process.exit(1);
}
fs.writeFileSync(path.join(dossier, SORTIE),
  fichiers.map((f) => "/* " + f + " */\n" + lire(f).replace(/\s*$/, "\n")).join(";\n"));

let bas = page.slice(corps);
for (const m of balises) bas = bas.replace(m[0], "");
bas = bas.replace("</body>", '<script src="config.js"></script>\n<script src="' + SORTIE + '"></script>\n</body>');
fs.writeFileSync(path.join(dossier, "index.html"), page.slice(0, corps) + bas);

let sw = lire("sw.js");
for (const f of fichiers) {
  const ligne = '  "./' + f + '",\n';
  if (sw.split(ligne).length !== 2) { console.error("REFUS : " + f + " absent de la liste de sw.js."); process.exit(1); }
  sw = sw.replace(ligne, "");
}
sw = sw.replace('  "./config.js",\n', '  "./config.js",\n  "./' + SORTIE + '",\n');
if (!sw.includes('"./' + SORTIE + '"')) { console.error("REFUS : sw.js n'a pas reçu " + SORTIE); process.exit(1); }
fs.writeFileSync(path.join(dossier, "sw.js"), sw);
for (const f of fichiers) fs.unlinkSync(path.join(dossier, f));
