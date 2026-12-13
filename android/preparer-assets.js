/* =========================================================
   Copie les applications web dans les assets Android :
     ../client -> app/src/client/assets/www
     ../admin  -> app/src/admin/assets/www
   À lancer avant chaque build :  node preparer-assets.js
   ========================================================= */
const fs = require("fs");
const path = require("path");

const RACINE = __dirname;

/* (4.3.1) LES ANCIENS NOMS DES ICÔNES restent sur le site, avec le
   nouveau logo, pour les adresses déjà parties (voir tools/make-icons.js).
   Dans un APK, ils ne servent à rien : l'application ne lit que les noms
   neufs. On ne les embarque pas.
   (4.10.0) La règle est dans liste-ecrans.js, qui dresse aussi la liste
   des écrans (« maj.txt ») : l'application et le site listent ainsi
   exactement les mêmes fichiers. */
const { ecrireListe, horsApplication } = require("./liste-ecrans.js");

for (const app of ["client", "admin"]) {
  const source = path.join(RACINE, "..", app);
  const cible = path.join(RACINE, "app", "src", app, "assets", "www");
  fs.rmSync(cible, { recursive: true, force: true });
  fs.mkdirSync(cible, { recursive: true });
  fs.cpSync(source, cible, {
    recursive: true,
    filter: (chemin) => !horsApplication(chemin) && path.basename(chemin) !== "maj.txt",
  });
  /* (4.10.0) Ce que l'application embarque, fichier par fichier : elle
     ne téléchargera du site que ce qui a changé depuis. */
  ecrireListe(cible);
  const nombre = fs.readdirSync(cible).length;
  console.log(app + " -> " + path.relative(RACINE, cible) + " (" + nombre + " entrées)");
}
