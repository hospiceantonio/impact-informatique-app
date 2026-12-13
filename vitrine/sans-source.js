/* (4.8.0) CTRL + U ET LE CLIC DROIT sont coupés, à la demande de
   l'enseigne. Ce n'est pas une sécurité — le code d'une page reste
   lisible par d'autres chemins, et rien de secret n'y figure : la base
   décide de ce que chacun voit. Le clic droit reste dans les champs de
   saisie (coller une adresse, un numéro). Pas dans l'application
   installée, où l'appui long sert à autre chose.
   (4.9.0) Dans un fichier : la page n'exécute plus aucun programme
   écrit en son sein. */
(function () {
  if (location.hostname === "appassets.androidx.dev" || window.BizzooIOS) return;
  var champ = function (e) {
    var t = e.target;
    return !!(t && t.closest && t.closest("input, textarea, select, [contenteditable]"));
  };
  document.addEventListener("contextmenu", function (e) { if (!champ(e)) e.preventDefault(); });
  document.addEventListener("keydown", function (e) {
    if ((e.ctrlKey || e.metaKey) && (e.key === "u" || e.key === "U")) e.preventDefault();
  });
})();
