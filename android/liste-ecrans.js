/* =========================================================
   (4.10.0) La liste des écrans, « maj.txt »

   L'application Android va voir cette liste sur le site
   (https://www.bizzoomarket.com/client/maj.txt, …/admin/maj.txt) : si
   elle annonce une version plus récente que la sienne, l'application
   télécharge les fichiers qui ont changé et s'en sert à l'ouverture
   suivante — sans réinstallation (Ecrans.java).

       version 143                    le numéro de la livraison (versionCode)
       coquille 143                   la plus ancienne application capable
                                      de faire tourner ces écrans
       <sha-256> <taille> <chemin>    un fichier

   La MÊME liste est posée dans l'application (preparer-assets.js) et sur
   le site (tools/assembler-site.sh) : l'application sait ainsi ce
   qu'elle a déjà, et ne télécharge que la différence.

   « coquille » se lit dans android/coquille-min.txt. À RELEVER au numéro
   de la livraison chaque fois que les écrans ont besoin d'une nouveauté
   de l'application elle-même (un nouveau pont « AndroidPont », une
   permission) : les applications plus anciennes garderont leurs écrans
   au lieu de recevoir des écrans qu'elles ne savent pas servir.

   Usage :  node android/liste-ecrans.js <dossier des écrans>
   ========================================================= */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ICI = __dirname;

/* Ce que l'application n'embarque pas (voir preparer-assets.js) : ces
   fichiers restent sur le site, hors de la liste. */
const ANCIENNES_ICONES = /(^|[\\/])icons[\\/](icon-192|icon-512|icon-maskable-512|apple-touch-icon|logo-bizzoo|icone-market-192|icone-market-512|icone-market-maskable-512|apple-touch-icon-market|logo-bizzoo-market)\.png$/;
const horsApplication = (chemin) => /serve\.ps1$/.test(chemin) || ANCIENNES_ICONES.test(chemin);

function versionLivraison() {
  const gradle = fs.readFileSync(path.join(ICI, "app", "build.gradle"), "utf8");
  const m = gradle.match(/versionCode\s+(\d+)/);
  if (!m) throw new Error("versionCode introuvable dans android/app/build.gradle");
  return Number(m[1]);
}
function coquilleMini() {
  const n = Number(fs.readFileSync(path.join(ICI, "coquille-min.txt"), "utf8").split("\n")
    .map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))[0]);
  if (!Number.isInteger(n) || n <= 0) throw new Error("android/coquille-min.txt : un numéro est attendu");
  return n;
}

function fichiersDe(dossier, sous = "") {
  return fs.readdirSync(path.join(dossier, sous), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .flatMap((e) => {
      const rel = sous ? sous + "/" + e.name : e.name;
      if (e.isDirectory()) return fichiersDe(dossier, rel);
      return rel === "maj.txt" || horsApplication(rel) ? [] : [rel];
    });
}

/** Écrit <dossier>/maj.txt et rend le nombre de fichiers listés. */
function ecrireListe(dossier) {
  const version = versionLivraison();
  const coquille = coquilleMini();
  if (coquille > version) throw new Error("coquille-min.txt (" + coquille + ") dépasse la version (" + version + ")");
  const lignes = ["version " + version, "coquille " + coquille];
  const fichiers = fichiersDe(dossier);
  for (const rel of fichiers) {
    /* Les mêmes règles que l'application : un chemin qu'elle refuserait
       rendrait toute la liste inutilisable — autant le dire ici. */
    if (!/^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/.test(rel) || rel.includes("..") || rel.length > 200) {
      throw new Error("Nom de fichier que l'application refuserait : " + rel);
    }
    const octets = fs.readFileSync(path.join(dossier, rel));
    lignes.push(crypto.createHash("sha256").update(octets).digest("hex") + " " + octets.length + " " + rel);
  }
  if (!fichiers.includes("index.html")) throw new Error(dossier + " : pas d'index.html");
  fs.writeFileSync(path.join(dossier, "maj.txt"), lignes.join("\n") + "\n");
  return fichiers.length;
}

module.exports = { ecrireListe, horsApplication };

if (require.main === module) {
  const dossier = process.argv[2];
  if (!dossier) { console.error("Usage : node android/liste-ecrans.js <dossier des écrans>"); process.exit(2); }
  console.log(dossier + "/maj.txt : " + ecrireListe(dossier) + " fichiers, version " + versionLivraison() + ", coquille " + coquilleMini());
}
