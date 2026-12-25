/* =========================================================
   App — routeur par ancre (#/...), démarrage, connexion,
   service worker.
   ========================================================= */
(() => {

  const ROUTES = [
    { motif: /^\/$/, vue: (v) => VueAccueil.afficher(v), onglet: "/" },
    { motif: /^\/produits$/, vue: (v) => VueProduits.liste(v), onglet: "/produits" },
    /* Le stock de la boutique, sur un seul écran. Toute l'équipe le lit ;
       seul un compte qui modifie les produits y change un chiffre — la
       base le refuse aux autres, l'écran ne fait que ne pas le proposer.
       « ?filtre=rupture » arrive des notifications et de l'accueil. */
    { motif: /^\/stock$/, vue: (v, m, p) => VueProduits.stock(v, p), onglet: "/produits" },
    { motif: /^\/produit\/nouveau$/, vue: (v) => VueProduits.formulaire(v) },
    { motif: /^\/produit\/([^/]+)\/modifier$/, vue: (v, m) => VueProduits.formulaire(v, m[1]) },
    { motif: /^\/produit\/([^/]+)$/, vue: (v, m) => VueProduits.detail(v, m[1]) },
    { motif: /^\/categories$/, vue: (v) => VueCategories.afficher(v), onglet: "/categories" },
    /* Les commandes des clients. Toute l'équipe y a accès : préparer une
       commande fait partie du travail quotidien de la boutique. La base
       ne montre à chacun que les lignes de sa boutique. */
    { motif: /^\/commandes$/, vue: (v) => VueCommandes.afficher(v), commandes: true },
    /* (3.68.0) Une commande prise sur WhatsApp, saisie par l'équipe. */
    { motif: /^\/faire-livrer$/, vue: (v) => VueFaireLivrer.afficher(v), faireLivrer: true },
    /* LA MÊME LISTE, OUVERTE SUR UNE COMMANDE. C'est là que mène une
       notification : « la commande BZ-000123 est payée » doit poser le
       doigt sur BZ-000123, et non sur une liste de quarante où il
       faudrait la chercher. Une commande introuvable — déjà archivée,
       ou d'une boutique qui n'est pas la sienne — retombe sur la liste
       entière plutôt que sur un écran vide. */
    { motif: /^\/commandes\/([^/]+)$/, vue: (v, m) => VueCommandes.afficher(v, m[1]),
      commandes: true },
    /* (3.73.0) « #/commande/<id> » est l'adresse du reçu dans l'appli
       client ; une notification qui la porterait ici mène à la commande. */
    { motif: /^\/commande\/([^/]+)$/, vue: (v, m) => { location.replace("#/commandes/" + m[1]); },
      commandes: true },
    /* Les notifications. Ouvertes à tous les rangs, LIVREUR COMPRIS :
       c'est lui qui attend le plus une nouvelle course, et lui qui a le
       moins de raisons de rouvrir un écran toutes les cinq minutes. */
    { motif: /^\/notifications$/, vue: (v) => VueNotifications.afficher(v),
      tous: true },
    /* Le compte d'enseigne y entre aussi : c'est là qu'il choisit la
       boutique sur laquelle il travaille. Créer, ranger ou supprimer
       une boutique reste au superadministrateur — l'écran le lui garde. */
    { motif: /^\/boutiques$/, vue: (v) => VueBoutiques.afficher(v), super: true, enseigne: true },
    { motif: /^\/slider$/, vue: (v) => VueSlider.afficher(v), admin: true },
    { motif: /^\/validations$/, vue: (v) => VueValidations.afficher(v), super: true },
    /* Valider un revendeur, c'est lui ouvrir le prix BIZZOO dans TOUTES
       les boutiques : la décision appartient à l'enseigne seule. */
    /* « adminBizzoo » : l'administrateur de BIZZOO y entre aussi (3.59.0). */
    /* (3.59.0) L'administrateur d'une boutique y entre aussi, pour CRÉER un
       revendeur ; la validation reste à BIZZOO, l'écran ne la lui montre pas. */
    { motif: /^\/revendeurs$/, vue: (v) => VueRevendeurs.afficher(v), admin: true, horsEnseigne: true,
      adminBizzoo: true },
    /* Les fiches clients : l'enseigne seule. Une boutique voit déjà le
       nom et le numéro sur SES commandes ; lui ouvrir le fichier entier,
       ce serait lui remettre celui de toutes les autres. La base rend
       zéro ligne à qui n'y a pas droit — ceci n'est que la politesse. */
    { motif: /^\/clients$/, vue: (v) => VueClients.afficher(v), super: true },
    /* Le journal des versements : l'enseigne seule. C'est l'argent de
       BIZZOO qui transite, pas celui d'une boutique — laquelle voit ses
       ventes encaissées dans « Ce que vend votre boutique ». */
    { motif: /^\/versements$/, vue: (v) => VueVersements.afficher(v), super: true },
    /* La caisse des livreurs (3.59.0) : la base ne rend que ce que le
       compte tient ; l'écran le dit à qui n'en tient aucune. */
    { motif: /^\/caisse$/, vue: (v) => VueCaisse.afficher(v) },
    /* Le solde de la boutique, et les reversements (3.59.0) : la base ne
       rend que ce que le compte tient. */
    { motif: /^\/solde$/, vue: (v) => VueSoldes.afficher(v) },
    { motif: /^\/reversements$/, vue: (v) => VueSoldes.reversements(v), super: true },
    /* (3.73.0) Une demande précise (« boutique-12 », « livreur-7 »…) : la
       notification « Reversement demandé » y mène. */
    { motif: /^\/reversements\/([a-z]+-\d+)$/, vue: async (v, m) => {
      await VueSoldes.reversements(v);
      viser('[data-cle="' + m[1] + '"]', "#/reversements", "Cette demande n'est plus dans la liste.");
    }, super: true },
    /* Les codes promo : l'enseigne seule. Une remise sort de SA marge —
       on ne laisse pas quelqu'un d'autre l'engager. */
    { motif: /^\/codes$/, vue: (v) => VueCodes.afficher(v), super: true },
    /* L'écran du livreur, et le SEUL qu'il ait. « livreur: true » ne
       l'ouvre pas à lui : il le lui RÉSERVE — un administrateur n'a
       rien à faire ici, il confie les courses depuis les commandes. */
    { motif: /^\/livraisons$/, vue: (v) => VueLivraisons.afficher(v),
      livreur: true, onglet: "/livraisons" },
    /* (3.73.0) Une course précise : la notification « Nouvelle course » y
       mène — la carte de CETTE course, sous les yeux. */
    { motif: /^\/livraisons\/([^/]+)$/, vue: async (v, m) => {
      await VueLivraisons.afficher(v);
      viser('.lv-course[data-commande="' + CSS.escape(m[1]) + '"]', "#/livraisons",
        "Cette course n'est plus à prendre : un autre livreur l'a prise, ou elle a été annulée.");
    }, livreur: true, onglet: "/livraisons" },
    /* (3.64.0) Ses gains : sa part des frais de livraison, ses reversements. */
    { motif: /^\/gains$/, vue: (v) => VueSoldes.gains(v), livreur: true, onglet: "/livraisons" },
    /* (3.70.0) L'écran du vendeur, et le seul qu'il ait — comme le livreur ;
       et, pour le superadministrateur, celui de tous les vendeurs. */
    { motif: /^\/ventes$/, vue: (v) => VueVendeurs.espace(v), vendeur: true },
    { motif: /^\/vendeurs$/, vue: (v) => VueVendeurs.liste(v), super: true },
    /* (3.73.0) Un vendeur précis : son espace s'ouvre (la notification de
       son numéro de réception y mène). */
    { motif: /^\/vendeurs\/([^/]+)$/, vue: (v, m) => VueVendeurs.liste(v, m[1]), super: true },
    { motif: /^\/client\/([^/]+)$/, vue: (v, m) => VueClients.fiche(v, m[1]), super: true },
    /* Les avis : toute l'équipe les lit et y répond pour SA boutique —
       la base ne montre à chacun que les siens. Masquer reste à
       l'enseigne, et le bouton ne s'affiche que pour elle. */
    { motif: /^\/avis$/, vue: (v) => VueAvis.afficher(v) },
    /* Le SAV : toute l'équipe répond pour SA boutique — la base ne
       montre à chacun que ce qui la concerne. Trancher un recours
       reste à l'enseigne, et le bouton ne s'affiche que pour elle. */
    { motif: /^\/sav$/, vue: (v) => VueSAV.afficher(v) },
    /* Les chiffres : toute l'équipe y entre, mais pas sur le même écran.
       L'enseigne voit les marges et les bénéfices de toutes les
       boutiques ; une boutique ne voit que ce qu'elle a vendu et ce qui
       lui revient. Ce sont deux fonctions différentes en base, et c'est
       la base qui refuse la première aux boutiques. */
    /* « horsEnseigne » : trois écrans où la base ne rend RIEN à un compte
       d'enseigne. Les chiffres de l'enseigne sont au superadministrateur
       seul, ceux d'une boutique à SES comptes — « statistiques_boutique() »
       part de la boutique du compte, et il n'en a pas. Le journal et les
       comptes ne lui montrent que des lignes de boutique, ou la sienne.
       Lui ouvrir ces écrans, c'était lui montrer des pages vides qu'il
       aurait prises pour une panne. */
    { motif: /^\/statistiques$/, vue: (v) => VueStatistiques.afficher(v), horsEnseigne: true },
    /* (4.6.0) Les visiteurs de la boutique : des totaux, au superadministrateur. */
    { motif: /^\/visiteurs$/, vue: (v) => VueVisiteurs.afficher(v), super: true },
    /* (4.9.0) Les alertes de sécurité : au superadministrateur. */
    { motif: /^\/campagnes$/, vue: (v) => VueCampagnes.afficher(v), super: true },
    { motif: /^\/securite$/, vue: (v) => VueSecurite.afficher(v), super: true },
    { motif: /^\/historique$/, vue: (v) => VueHistorique.afficher(v), admin: true,
      horsEnseigne: true },
    /* (3.63.0) L'administrateur de BIZZOO y crée des modérateurs, que le
       superadministrateur valide. */
    { motif: /^\/comptes$/, vue: (v) => VueComptes.afficher(v), admin: true, horsEnseigne: true,
      adminBizzoo: true },
    /* (3.73.0) Un compte précis : « Compte à valider », « Compte validé »
       y mènent — sa fiche s'ouvre. */
    { motif: /^\/comptes\/([^/]+)$/, vue: (v, m) => VueComptes.afficher(v, m[1]), admin: true, horsEnseigne: true,
      adminBizzoo: true },
    /* Les livreurs, à part de l'équipe : leur bouton, leur liste. */
    { motif: /^\/livreurs$/, vue: (v) => VueComptes.livreurs(v), admin: true, horsEnseigne: true,
      adminBizzoo: true },
    /* (3.73.0) Un livreur précis : sa fiche s'ouvre, avec son numéro de
       réception (la notification de ce numéro y mène). */
    { motif: /^\/livreurs\/([^/]+)$/, vue: (v, m) => VueComptes.livreurs(v, m[1]), admin: true, horsEnseigne: true,
      adminBizzoo: true },
    { motif: /^\/compte$/, vue: (v) => VueComptes.monCompte(v), onglet: "/compte" },
    { motif: /^\/reglages$/, vue: (v, m, p) => VueReglages.afficher(v, p), onglet: "/reglages", admin: true },
  ];

  /* ---------- Ce que le compte a le droit de voir ----------
     Le modérateur s'occupe des produits et des catégories ; les
     réglages, les comptes et l'historique restent à l'administrateur.
     Le tri se fait aussi dans la base (règles RLS) : masquer un écran
     n'est ici qu'une politesse, pas la serrure. */

  /** Le compte connecté porte-t-il la marchandise, et rien d'autre ? */
  const estLivreur = () => Supabase.role() === "livreur";
  /** (3.70.0) Le compte connecté vend ses produits, et ne fait rien d'autre. */
  const estVendeur = () => Supabase.role() === "vendeur";

  function adapterAuRole() {
    const admin = Supabase.estAdmin();
    for (const el of document.querySelectorAll("[data-acces]")) {
      el.style.display = (el.dataset.acces === "administrateur") === admin ? "" : "none";
    }
  }


  /* ---------- Mémoire de la position de lecture ----------
     Après avoir ouvert un produit, le gérant revient à sa place
     exacte dans la liste, pas en haut de l'écran. */

  const positions = new Map();
  let indexCourant = -1;
  let compteurHistorique = 0;
  let ecranQuitte = null;

  const hauteurActuelle = () =>
    window.scrollY || document.documentElement.scrollTop || 0;

  function restaurerHauteur(hauteur) {
    if (!hauteur) return;
    let essais = 0;
    const appliquer = () => {
      window.scrollTo(0, hauteur);
      essais++;
      if (essais < 10 && Math.abs(hauteurActuelle() - hauteur) > 2) {
        requestAnimationFrame(appliquer);
      }
    };
    requestAnimationFrame(appliquer);
    setTimeout(appliquer, 150);
    setTimeout(appliquer, 500);
  }

  function lireHash() {
    const brut = location.hash.replace(/^#/, "") || "/";
    const [chemin, requete] = brut.split("?");
    const params = {};
    if (requete) {
      for (const morceau of requete.split("&")) {
        const [cle, valeur] = morceau.split("=");
        if (cle) params[decodeURIComponent(cle)] = decodeURIComponent(valeur || "");
      }
    }
    return { chemin: chemin || "/", params };
  }

  /* Les écrans se dessinent l'un après l'autre. Sans cette file, deux
     navigations rapprochées — un renvoi automatique suivi d'un appui, par
     exemple — se chevauchent, et la plus lente écrase la plus récente. */
  let file = Promise.resolve();
  /* Pour quel compte la position est-elle déjà validée ? Demandé une fois
     par compte : un autre livreur qui se connecte est redemandé. */
  let positionValideePour = "";
  /* (3.73.0) Le choix FR/EN se dit à la base, une fois par page. */
  let langueSuivie = false;

  function naviguer() {
    file = file.then(dessinerEcran).catch((err) => { console.error(err); });
    return file;
  }

  /* (3.73.0) UNE NOTIFICATION MÈNE À UN ÉLÉMENT D'UNE LISTE — une course,
     une demande de reversement. Une fois l'écran dessiné (et remis en
     haut), on l'amène sous les yeux et on le marque un instant ; puis
     l'adresse redevient celle de la liste, pour que l'écran se rafraîchisse
     comme d'habitude sans y revenir sans cesse. */
  function viser(selecteur, adresseListe, absent) {
    setTimeout(() => {
      const el = document.querySelector(selecteur);
      if (el) {
        el.scrollIntoView({ block: "center" });
        el.classList.add("vise");
        setTimeout(() => el.classList.remove("vise"), 3000);
      } else if (absent) {
        UI.toast(absent, "err");
      }
      try { history.replaceState(history.state, "", adresseListe); } catch (_) { /* sans importance */ }
    }, 80);
  }

  /* ---------- Le suivi des commandes en direct (3.59.0) ----------
     Une commande qu'on voit vient de bouger — étape, livreur, paiement :
     l'écran qui la montre se relit tout seul, à la même hauteur. Jamais
     sous les doigts : une feuille ouverte, une boîte de dialogue ou une
     saisie en cours, et l'on attend qu'elles se ferment. */
  const ECRANS_SUIVIS = [/^#\/commandes/, /^#\/livraisons$/, /^#\/caisse$/, /^#\/?$/];
  let suiviMinuterie = null;
  function ecranOccupe() {
    const feuille = document.getElementById("feuille");
    const actif = document.activeElement;
    /* « Visible » se juge à l'écran : une fenêtre peut rester dans la
       page, cachée par son parent. */
    const fenetreOuverte = [...document.querySelectorAll("[role=dialog], .dialogue")]
      .some((el) => el.getClientRects().length > 0);
    return (feuille && !feuille.hidden) || fenetreOuverte ||
      (actif && /^(INPUT|TEXTAREA|SELECT)$/.test(actif.tagName));
  }
  function rafraichirSuivi() {
    if (!ECRANS_SUIVIS.some((r) => r.test(location.hash || "#/"))) return;
    if (ecranOccupe()) { suiviMinuterie = setTimeout(rafraichirSuivi, 2000); return; }
    const hauteur = window.scrollY || 0;
    naviguer().then(() => { if (hauteur) window.scrollTo(0, hauteur); });
  }
  window.addEventListener("bizzoo:commande", () => {
    clearTimeout(suiviMinuterie);
    suiviMinuterie = setTimeout(rafraichirSuivi, 600);
  });

  async function dessinerEcran() {
    const { chemin, params } = lireHash();
    const vue = document.getElementById("vue");
    const ecran = location.hash || "#/";

    if (ecranQuitte && ecranQuitte !== ecran) {
      positions.set(ecranQuitte, hauteurActuelle());
    }

    let retourEnArriere = false;
    const etat = history.state;
    if (etat && typeof etat.rang === "number") {
      retourEnArriere = etat.rang < indexCourant;
      indexCourant = etat.rang;
    } else {
      indexCourant = ++compteurHistorique;
      try { history.replaceState({ rang: indexCourant }, ""); } catch (_) { /* sans importance */ }
    }
    ecranQuitte = ecran;
    UI.fermerFeuille();
    UI.fermerVisionneuse();

    const route = ROUTES.find((r) => r.motif.test(chemin));
    if (!route) {
      location.hash = estLivreur() ? "#/livraisons" : estVendeur() ? "#/ventes" : "#/";
      return;
    }
    /* (3.70.0) Le vendeur ne va que chez lui : ses ventes, son compte, ses
       notifications. La base lui refuse déjà le reste. */
    if (estVendeur() && !route.vendeur && !route.tous && chemin !== "/compte") {
      location.hash = "#/ventes";
      return;
    }
    if (route.vendeur && !estVendeur()) {
      location.hash = Supabase.estSuper() ? "#/vendeurs" : "#/";
      return;
    }

    /* ---------- Le livreur ne va que chez lui ----------
       Il porte la marchandise ; le catalogue, les commandes et les
       chiffres ne sont pas son travail, et la base les lui refuse déjà.
       Le renvoyer ici évite qu'il tombe sur des écrans vides et croie à
       une panne. Son compte reste accessible : il doit pouvoir changer
       son mot de passe.

       Et l'inverse : cet écran est le SIEN. Un administrateur qui
       l'ouvrirait n'y verrait rien — « mes_livraisons() » ne rend
       quelque chose qu'à un livreur — et confie ses courses depuis les
       commandes. */
    /* « tous » veut dire TOUS LES RANGS, livreur compris — et il se
       distingue de « livreur », qui RÉSERVE l'écran au livreur. Les
       notifications sont le premier écran qui appartienne à tout le
       monde : marquer « livreur: true » les aurait fermées à la
       boutique, ce qui est exactement l'inverse. */
    /* ---------- Le livreur valide d'abord son compte ----------
       Sa position (localisation du téléphone) et son adresse, avant
       tout le reste. Son compte reste ouvert : il doit pouvoir se
       déconnecter. Une base d'avant ne connaît pas la question
       (« undefined ») : on ne bloque personne. */
    if (estLivreur() && chemin !== "/compte" && positionValideePour !== Supabase.identifiant()) {
      const p = await Store.maPosition();
      if (p === null) {
        document.getElementById("tabbar").style.display = "none";
        VueComptes.validerPosition(vue, () => {
          positionValideePour = Supabase.identifiant();
          naviguer();
        });
        return;
      }
      positionValideePour = Supabase.identifiant();
    }

    if (estLivreur() && !route.livreur && !route.tous && chemin !== "/compte") {
      location.hash = "#/livraisons";
      return;
    }
    if (route.livreur && !estLivreur()) {
      UI.toast("Cet écran est celui des livreurs.", "err");
      location.hash = "#/";
      return;
    }
    /* L'administrateur de BIZZOO passe là où la route le nomme : les
       livreurs et les revendeurs (3.59.0). */
    const parAdminBizzoo = route.adminBizzoo && Supabase.estAdminBizzoo();
    if (route.super && !Supabase.estSuper() && !parAdminBizzoo &&
        !(route.enseigne && Supabase.estCompteEnseigne())) {
      UI.toast("Cet écran est réservé au super administrateur.", "err");
      location.hash = "#/";
      return;
    }
    if (route.horsEnseigne && Supabase.estCompteEnseigne() && !parAdminBizzoo) {
      UI.toast("Cet écran ne concerne pas les comptes de BIZZOO.", "err");
      location.hash = "#/";
      return;
    }
    /* Pour un compte d'enseigne, « administrateur » se lit sur son
       interrupteur, pas sur son rang : le dire, sinon « réservé à
       l'administrateur » répondrait à un administrateur de BIZZOO. */
    if (route.admin && !Supabase.estAdmin() && !parAdminBizzoo) {
      UI.toast(Supabase.estCompteEnseigne()
        ? "Il faut l'interrupteur « Les boutiques » pour ouvrir cet écran."
        : "Cet écran est réservé à l'administrateur.", "err");
      location.hash = "#/";
      return;
    }
    if (route.faireLivrer && !Supabase.peutFaireLivrer()) {
      UI.toast("« Faire livrer » est un droit que le superadministrateur accorde.", "err");
      location.hash = "#/";
      return;
    }
    if (route.commandes && !Supabase.peutVoirCommandes()) {
      UI.toast("Il faut l'interrupteur « Les commandes » pour ouvrir cet écran.", "err");
      location.hash = "#/";
      return;
    }

    /* LA BARRE DU BAS N'EST PAS LA SIENNE. Elle mène à l'accueil, aux
       produits et aux catégories — trois écrans dont le livreur serait
       renvoyé aussitôt. La lui laisser, c'est lui offrir des boutons qui
       le repoussent : il n'a qu'un écran, et son compte est dans
       l'en-tête. */
    document.getElementById("tabbar").style.display = estLivreur() || estVendeur() ? "none" : "";
    /* Le « + » de la barre crée un produit : sans l'habilitation, il ne
       mènerait qu'à un refus (3.59.0). */
    const plus = document.querySelector("#tabbar .tab-cta");
    if (plus) plus.style.visibility = Supabase.peutModifierProduits() ? "" : "hidden";

    for (const lien of document.querySelectorAll("#tabbar [data-tab]")) {
      lien.classList.toggle("actif", lien.dataset.tab === (route.onglet || ""));
    }

    try {
      await route.vue(vue, chemin.match(route.motif), params);
    } catch (err) {
      console.error(err);
      if (err && err.deconnecte) {
        VueConnexion.connexion(vue, () => naviguer());
        return;
      }
      vue.innerHTML =
        '<div class="carte"><div class="carte-titre">Un problème est survenu</div>' +
        '<p style="margin:0 0 12px;font-size:13.5px;color:var(--encre-douce)">' +
        Utils.echapper(err && err.message ? err.message : "Erreur inattendue.") + "</p>" +
        '<button type="button" class="btn btn-clair" data-recharger>Recharger l\'application</button></div>';
    }
    vue.scrollTop = 0;
    const memorisee = retourEnArriere ? positions.get(ecran) : 0;
    if (memorisee) restaurerHauteur(memorisee);
    else window.scrollTo(0, 0);
  }

  /* ---------- Interactions globales ---------- */

  document.addEventListener("click", (ev) => {
    const nav = ev.target.closest("[data-nav]");
    if (nav) {
      location.hash = nav.dataset.nav;
      return;
    }
    const action = ev.target.closest("[data-action]");
    if (!action) return;
    if (action.dataset.action === "retour") {
      if (history.length > 1) history.back();
      else location.hash = "#/";
    }
    if (action.dataset.action === "fermer-feuille") UI.fermerFeuille();
    if (action.dataset.action === "fermer-visionneuse") UI.fermerVisionneuse();
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      UI.fermerVisionneuse();
      UI.fermerFeuille();
    }
  });

  /* ---------- Démarrage ---------- */

  let ecouteurNavigation = false;

  async function ouvrirApplication() {
    const vue = document.getElementById("vue");
    vue.innerHTML = '<div class="chargement"><span class="chargement-rond"></span>Ouverture du catalogue…</div>';

    /* ---------- Le code SMS de l'équipe ----------
       Quand l'enseigne l'exige, la base ne reconnaît aucun droit à cette
       session tant que le code reçu par SMS n'a pas été rendu. On le
       demande AVANT de charger quoi que ce soit : sinon l'application
       s'ouvrirait sur des écrans vides, sans dire pourquoi. Une base
       d'avant ce code répond « rien » (null), et l'on passe. */
    let etat = null;
    try {
      etat = await Supabase.etatConnexion();
    } catch (err) {
      if (err && err.deconnecte) {
        VueConnexion.connexion(vue, ouvrirApplication);
        return;
      }
      /* Réseau coupé : « Store.init() » dira ce qu'il en est. */
    }
    /* (3.59.0) Seul le superadministrateur rend un code — et pas sur un
       appareil auquel il a fait confiance ce mois-ci. */
    if (etat && etat.equipe && etat.sms_exige && !etat.session_confirmee &&
        !(await Supabase.reconnaitreAppareil())) {
      VueConnexion.codeSms(vue, etat, ouvrirApplication);
      return;
    }

    /* (3.70.0) La liste des préfixes des opérateurs, à jour (sans
       attendre). APRÈS le code SMS : rien n'est lu avant lui. */
    const cfg = Supabase.configuration();
    if (cfg) Utils.actualiserPrefixes(cfg.url, cfg.cle);

    try {
      await Store.init();
    } catch (err) {
      if (err && err.nonConfigure) {
        VueConnexion.configuration(vue);
        return;
      }
      if (err && err.deconnecte) {   // session périmée : on redemande le mot de passe
        VueConnexion.connexion(vue, ouvrirApplication);
        return;
      }
      vue.innerHTML =
        '<div class="carte"><div class="carte-titre">Base injoignable</div>' +
        '<p style="margin:0 0 12px;font-size:13.5px;color:var(--encre-douce)">' +
        Utils.echapper(err.message || "Impossible d'ouvrir la base en ligne.") + "</p>" +
        '<button type="button" class="btn" data-recharger>Réessayer</button></div>';
      return;
    }
    adapterAuRole();
    if (!Supabase.compteActif()) {
      compteEnAttente(vue);
      return;
    }

    /* ---------- Les notifications ----------
       On démarre APRÈS « Store.init() » : il faut le profil chargé pour
       savoir qui l'on est, et le jeton valable pour que le temps réel
       accepte la connexion. Une base pas encore mise à jour n'a pas la
       table — le module le supporte en silence, et l'application marche
       sans pastille plutôt que de s'arrêter. */
    if (typeof Notifs !== "undefined") {
      Notifs.surChangement(() =>
        document.dispatchEvent(new CustomEvent("notifs:maj")));
      Notifs.demarrer();
    }
    /* (3.65.0) Ce téléphone sonne pour ce compte, application fermée. */
    if (typeof Push !== "undefined") Push.declarer();
    /* (3.80.0) Dans le navigateur : s'il est abonné, il sonne pour CE compte. */
    if (typeof PushWeb !== "undefined") PushWeb.rafraichir({ application: "admin", rpc: Supabase.rpc });
    /* (3.73.0) La base retient la langue du compte : ses notifications
       partent dans cette langue. Une base d'avant : rien de grave. */
    if (window.Langue) {
      Supabase.rpc("regler_langue", { langue: Langue.courante() }).catch(() => {});
      if (!langueSuivie) {
        langueSuivie = true;
        Langue.surChoix((l) => { Supabase.rpc("regler_langue", { langue: l }).catch(() => {}); });
      }
    }
    /* Un compte de boutique dont la boutique n'existe pas n'a de prise sur
       rien : mieux vaut un écran qui l'explique qu'une application à
       moitié morte — ou pire, des produits créés hors de toute boutique.

       CETTE PORTE NE REGARDE QUE LES COMPTES DE BOUTIQUE. Elle date
       d'avant les comptes d'enseigne, et « aucune boutique » voulait
       alors dire « rien à gérer » ; depuis, cela veut aussi dire « toutes
       les boutiques ». Elle arrêtait donc l'administrateur de BIZZOO
       — il ouvre désormais une boutique au démarrage, comme le
       superadministrateur — et le livreur de BIZZOO, qui n'en ouvre
       aucune : son seul écran est celui de ses courses. */
    /* (3.70.0) Le vendeur non plus : il n'appartient à aucune boutique, son
       seul écran est celui de ses ventes. */
    if (!Supabase.estSuper() && !estLivreur() && !estVendeur() &&
        Store.listerBoutiques().length && !Store.boutiqueCourante()) {
      compteSansBoutique(vue);
      return;
    }
    /* Une seule fois pour toute la vie de la page. On repasse ici à
       chaque reconnexion : sans ce garde-fou, l'écouteur s'ajoutait à
       lui-même, et chaque écran finissait par se dessiner deux fois, puis
       trois — doublant les lectures de la base, et effaçant sous les
       doigts ce qu'on était en train de saisir. */
    if (!ecouteurNavigation) {
      window.addEventListener("hashchange", naviguer);
      ecouteurNavigation = true;
    }
    naviguer();
  }

  /** Compte de boutique actif, mais sa boutique n'existe pas (ou plus).
      L'ancien second conseil — « exécuter le dernier fichier SQL pour
      monter en super administrateur » — est retiré : un administrateur
      sans boutique est désormais un compte de BIZZOO, qui entre, et le
      rattrapage des bases d'avant ne promeut plus personne dès qu'un
      superadministrateur existe. Le conseil menait à une impasse. */
  function compteSansBoutique(vue) {
    document.getElementById("tabbar").style.display = "none";
    UI.entete({ titre: "Boutique à confier" });
    vue.innerHTML =
      '<div class="carte"><div class="carte-titre">Ce compte n\'a pas encore de boutique</div>' +
      '<p class="aide" style="margin:0 0 14px">Votre compte <strong>' +
        Utils.echapper(Supabase.utilisateur() || "") + "</strong> est bien actif, mais la " +
        "boutique qui lui était confiée n'existe plus : il n'a donc rien à gérer pour " +
        "l'instant.</p>" +
      '<p class="aide" style="margin:0 0 14px">Un <strong>super administrateur</strong> ' +
        "doit lui confier une boutique (Comptes → crayon → Boutique confiée), ou choisir " +
        "« BIZZOO — toutes les boutiques » pour en faire un compte de BIZZOO.</p>" +
      '<div class="btn-rangee">' +
        '<button type="button" class="btn" data-recharger>Réessayer</button>' +
        '<button type="button" class="btn btn-clair" id="attente-deconnexion">Se déconnecter</button>' +
      "</div></div>";
    UI.$("#attente-deconnexion").onclick = async () => {
      await Supabase.deconnexion();
      location.reload();
    };
  }

  /** Compte créé mais pas encore activé par l'administrateur. */
  function compteEnAttente(vue) {
    document.getElementById("tabbar").style.display = "none";
    UI.entete({ titre: "Compte en attente" });
    vue.innerHTML =
      '<div class="carte"><div class="carte-titre">Ce compte n\'est pas encore activé</div>' +
      '<p class="aide" style="margin:0 0 14px">Votre compte <strong>' +
        Utils.echapper(Supabase.utilisateur() || "") + "</strong> existe, mais l'administrateur " +
        "de la boutique doit encore lui donner ses droits. Demandez-lui de l'activer " +
        "dans Comptes.</p>" +
      '<button type="button" class="btn btn-clair" id="attente-deconnexion">Se déconnecter</button></div>';
    UI.$("#attente-deconnexion").onclick = async () => {
      await Supabase.deconnexion();
      location.reload();
    };
  }

  function demarrer() {
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    const vue = document.getElementById("vue");

    if (!Supabase.estConfigure()) {
      VueConnexion.configuration(vue);
    } else if (!Supabase.sessionPresente()) {
      VueConnexion.connexion(vue, ouvrirApplication);
    } else {
      ouvrirApplication();
    }

    /* Le service worker sert les fichiers depuis son cache AVANT le
       réseau : c'est ce qui rend l'application utilisable hors connexion.
       Sur une adresse locale c'est un piège — on modifie un fichier, on
       recharge, et l'ancien réapparaît. On ne l'installe donc pas, et on
       retire celui qu'une visite précédente aurait laissé : sinon il
       continuerait de servir ses vieux fichiers sans qu'on comprenne. */
    const enLocal = ["localhost", "127.0.0.1", "::1"]
      .includes(location.hostname.replace(/^\[|\]$/g, ""));
    if ("serviceWorker" in navigator && !location.hostname.endsWith("appassets.androidx.dev")) {
      if (enLocal) {
        navigator.serviceWorker.getRegistrations()
          .then((liste) => liste.forEach((sw) => sw.unregister()))
          .catch(() => { /* rien à retirer */ });
      } else {
        navigator.serviceWorker.register("sw.js").catch(() => { /* hors ligne au premier chargement */ });
      }
    }
  }

  /* (4.10.0) L'application Android ou iPhone reçoit ses écrans du site, sans
     réinstallation. Ce signe lui dit que ceux-ci démarrent : sans lui
     trois ouvertures de suite, elle revient aux écrans qu'elle embarque. */
  try {
    if (window.AndroidPont && typeof AndroidPont.ecransVivants === "function") AndroidPont.ecransVivants();
    else if (window.BizzooIOS && typeof BizzooIOS.ecransVivants === "function") BizzooIOS.ecransVivants();
  } catch (_) { /* une application plus ancienne : rien à lui dire */ }

  demarrer();
})();

/* (4.9.0) « Recharger », « Réessayer » : la page n'accepte plus de
   programme écrit dans une balise. Le bouton porte une marque, et c'est
   ici qu'on l'écoute. */
document.addEventListener("click", (e) => {
  if (e.target && e.target.closest && e.target.closest("[data-recharger]")) location.reload();
});
