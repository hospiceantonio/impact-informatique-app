/* =========================================================
   Alertes de sécurité (4.9.0) — ce qui sort de l'ordinaire.

   La base note et signale au superadministrateur :
     · une limite de demandes atteinte (un programme qui martèle
       les commandes, les codes de réduction, le suivi…) ;
     · un code de connexion raté cinq fois (quelqu'un a le mot de
       passe d'un compte de l'équipe, pas son téléphone) ;
     · un nouveau superadministrateur.

   Chaque alerte arrive aussi en notification. Ici, on les relit
   toutes. Aucune adresse de connexion n'est gardée ni affichée
   (alertes_securite_recentes, réservée au superadministrateur).
   ========================================================= */
const VueSecurite = (() => {
  const e = (s) => Utils.echapper(s);
  const GENRES = {
    debit:      { nom: "Trop de demandes", icone: "alerte" },
    code_faux:  { nom: "Code de connexion", icone: "bouclier" },
    superadmin: { nom: "Compte", icone: "equipe" },
  };
  const genre = (g) => GENRES[g] || { nom: "Autre", icone: "alerte" };
  const quand = (d) => new Date(d).toLocaleString("fr-FR",
    { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

  function htmlUne(a) {
    const g = genre(a.genre);
    return (
      '<div class="notif notif-lue" data-alerte="' + e(String(a.id)) + '">' +
        '<span class="notif-rond">' + UI.icone(g.icone, "ic-sm") + "</span>" +
        '<span class="notif-corps">' +
          '<span class="notif-titre">' + e(String(a.titre || g.nom).replace(/^Sécurité : /, "")) + "</span>" +
          (a.detail ? '<span class="notif-texte">' + e(a.detail) + "</span>" : "") +
          '<span class="notif-quand">' + e(quand(a.cree_le)) + "</span>" +
        "</span>" +
      "</div>");
  }

  async function afficher(vue) {
    UI.entete({ titre: "Alertes de sécurité", sous: "Ce qui sort de l'ordinaire", retour: true });
    if (!Supabase.estSuper()) {
      vue.innerHTML = UI.vide("bouclier", "Réservé au superadministrateur",
        "Seul le superadministrateur lit les alertes de sécurité.");
      return;
    }
    vue.innerHTML =
      '<div class="carte"><p class="aide" style="margin:0">La base vous prévient quand un programme envoie ' +
        "trop de demandes, quand un code de connexion est raté cinq fois, ou quand un compte devient " +
        "superadministrateur. Aucune adresse de connexion n'est gardée.</p></div>" +
      '<div id="se-corps"><div class="chargement"><span class="chargement-rond"></span>Lecture des alertes…</div></div>';
    const corps = UI.$("#se-corps", vue);
    let liste;
    try {
      liste = await Store.alertesSecurite();
    } catch (err) {
      corps.innerHTML = '<div class="carte"><p class="aide" style="margin:0">' + e(err.message) +
        " — la base est-elle à jour (supabase/securite-visiteurs.sql) ?</p></div>";
      return;
    }
    if (!corps.isConnected) return;
    if (!liste.length) {
      corps.innerHTML = UI.vide("bouclier", "Aucune alerte", "Rien d'inhabituel n'a été relevé.");
      return;
    }
    corps.innerHTML = '<div class="carte" id="se-liste" style="padding:0">' + liste.map(htmlUne).join("") + "</div>";
  }

  return { afficher };
})();
