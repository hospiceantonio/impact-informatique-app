#!/usr/bin/env bash
# =========================================================
# Éprouve la mise à jour des écrans de l'application Android
# depuis le site (4.10.0), SANS téléphone et SANS le site.
#
# La logique (android/…/Ecrans.java) n'utilise rien d'Android :
# elle est compilée telle quelle et tourne ici, face à un faux
# site monté sur cet ordinateur. Aucun appel ne sort.
#
# Usage :  tools/eprouver-ecrans.sh
# Sortie 0 : tout tient. Sortie 1 : le message dit ce qui a cédé.
# =========================================================
set -euo pipefail
RACINE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
rouge() { printf '\033[31m%s\033[0m\n' "$*"; }
command -v javac >/dev/null 2>&1 || { rouge "Java (javac) introuvable."; exit 2; }
command -v node >/dev/null 2>&1 || { rouge "Node.js introuvable."; exit 2; }

SORTIE="$(mktemp -d)"
mkdir -p "$SORTIE/classes"
trap 'rm -rf "$SORTIE"' EXIT
# Les vraies listes, telles que l'application les embarquera.
(cd "$RACINE" && node android/preparer-assets.js >/dev/null)
javac -nowarn -encoding UTF-8 -d "$SORTIE/classes" \
  "$RACINE/android/app/src/main/java/com/impactinformatique/apps/Ecrans.java" \
  "$RACINE/android/essais/com/impactinformatique/apps/EssaiEcrans.java" 2>&1 | grep -v "^Picked up\|^Note:" || true
JAVA_TOOL_OPTIONS= java -Dstdout.encoding=UTF-8 -Dfile.encoding=UTF-8 -cp "$SORTIE/classes" \
  com.impactinformatique.apps.EssaiEcrans \
  "$RACINE/android/app/src/client/assets/www" "$RACINE/android/app/src/admin/assets/www"

# Le site et l'application doivent publier LA MÊME liste : c'est ce qui
# fait qu'une application à jour ne télécharge rien.
echo
echo "== 10. Le site publie la même liste que l'application =="
(cd "$RACINE" && bash tools/assembler-site.sh "$SORTIE/site" >/dev/null)
echecs=0
for app in client admin; do
  if cmp -s "$SORTIE/site/$app/maj.txt" "$RACINE/android/app/src/$app/assets/www/maj.txt"; then
    echo "  ok     $app : la liste du site est celle de l'application"
  else
    echo "  ÉCHEC  $app : la liste du site diffère de celle de l'application"; echecs=1
  fi
  if grep -q "AndroidPont.ecransVivants" "$RACINE/$app/js/app.js"; then
    echo "  ok     $app : la page fait signe à l'application quand elle démarre"
  else
    echo "  ÉCHEC  $app : la page ne fait pas signe (ecransVivants)"; echecs=1
  fi
done
[ ! -e "$RACINE/client/maj.txt" ] && [ ! -e "$RACINE/admin/maj.txt" ] \
  && echo "  ok     la liste ne s'écrit pas dans le dépôt" \
  || { echo "  ÉCHEC  un maj.txt traîne dans client/ ou admin/"; echecs=1; }
exit $echecs
