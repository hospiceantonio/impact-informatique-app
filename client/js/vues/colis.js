/* =========================================================
   Livraison de colis (4.13.0)

   Le client n'achète rien : il fait PORTER un colis. Il dit où le
   récupérer (l'adresse, qui appeler sur place) et où le livrer
   (l'adresse, qui le reçoit). La base compte le prix de la course — le
   tarif au kilomètre des commandes, entre les deux lieux —, il le paie
   par Mobile Money, et un livreur de BIZZOO s'en charge.

   CET ÉCRAN NE CALCULE RIEN : le prix affiché est celui que la base
   rend (« devis_colis »), et celui qui se paie est celui qu'elle fige
   sur la demande (« creer_colis »). Une fois créée, la demande est une
   commande : son paiement, son suivi et son reçu sont ceux de toutes
   les commandes (« #/commande/<id> »).

   Il faut un compte : c'est son numéro qui permet de rappeler le
   client, et de lui rendre sa demande sur un autre téléphone.
   ========================================================= */
const VueColis = (() => {
  const e = (s) => Utils.echapper(s);

  /* Ce qui est saisi survit à un aller-retour (se connecter, revenir) :
     on ne repose pas deux épingles pour un écran quitté par erreur. */
  const vide = () => ({ point: null, adresse: "", adresseAuto: "", nom: "", tel: "" });
  let etat = { retrait: vide(), dest: vide(), description: "", vehicule: "moto" };
  let devis = null;         // ce que la base a rendu pour ces deux points
  let devisErreur = "";
  let tour = 0;             // le dernier prix demandé l'emporte
  const cartes = { retrait: null, dest: null };

  const LIEUX = {
    retrait: {
      titre: "Où récupérer le colis ?",
      vide: "Indiquez où le livreur récupère le colis.",
      carte: "Touchez la carte là où récupérer le colis",
      nom: "Qui remet le colis ?", nomAide: "Vous, ou la personne sur place",
      tel: "Son numéro",
      adresse: "Adresse et repère", adresseAide: "Ex. : Agla, maison verte après la pharmacie",
    },
    dest: {
      titre: "Où livrer le colis ?",
      vide: "Indiquez où le livreur livre le colis.",
      carte: "Touchez la carte là où livrer le colis",
      nom: "Qui reçoit le colis ?", nomAide: "Le nom du destinataire",
      tel: "Son numéro",
      adresse: "Adresse et repère", adresseAide: "Ex. : Akpakpa, portail bleu face à l'école",
    },
  };

  const fmt = (n) => e(Utils.fmtMontant(Number(n) || 0, "FCFA"));
  const km = (n) => String(n).replace(".", ",");

  function moi() {
    const m = (typeof Compte !== "undefined" && Compte.moi()) || {};
    return { nom: m.nom || "", tel: m.tel || "", indicatif: m.indicatif || "229" };
  }

  /* ---------- Un lieu : la recherche, la position, la carte, le contact ---------- */

  function htmlEtatLieu(cle) {
    const l = etat[cle];
    if (!l.point) {
      return '<div class="co-ou-etat co-ou-vide">' + UI.icone("alerte", "ic-sm") +
        "<span>" + e(LIEUX[cle].vide) + "</span></div>";
    }
    const nom = Lieu.connu(l.point);
    return '<div class="co-ou-etat co-ou-ok">' + UI.icone("check", "ic-sm") +
      "<span>Lieu choisi" + (nom ? " : <strong>" + e(nom) + "</strong>" : "") + "</span></div>";
  }

  function blocLieu(cle) {
    const t = LIEUX[cle];
    const l = etat[cle];
    return (
      '<div class="carte co-ou cl-lieu" id="cl-' + cle + '">' +
        '<div class="carte-titre">' + e(t.titre) + "</div>" +
        '<div id="cl-' + cle + '-etat">' + htmlEtatLieu(cle) + "</div>" +
        '<div class="btn-rangee">' +
          '<button type="button" class="btn btn-clair" id="cl-' + cle + '-position">' + UI.icone("lieu", "ic-sm") +
            "Utiliser ma position</button>" +
          '<button type="button" class="btn btn-clair" id="cl-' + cle + '-sur-carte">Choisir sur la carte</button>' +
        "</div>" +
        '<div id="cl-' + cle + '-chercher"></div>' +
        '<div class="co-carte" id="cl-' + cle + '-carte"' + (l.point ? "" : " hidden") + "></div>" +
        '<div class="champ" style="margin:12px 0 0"><label for="cl-' + cle + '-adresse">' + e(t.adresse) + "</label>" +
          '<input id="cl-' + cle + '-adresse" type="text" maxlength="300" autocomplete="off" placeholder="' +
            e(t.adresseAide) + '" value="' + e(l.adresse) + '"></div>' +
        '<div class="champ" style="margin:12px 0 0"><label for="cl-' + cle + '-nom">' + e(t.nom) + "</label>" +
          '<input id="cl-' + cle + '-nom" type="text" maxlength="120" autocomplete="off" placeholder="' +
            e(t.nomAide) + '" value="' + e(l.nom) + '"></div>' +
        '<div class="champ" style="margin:12px 0 0"><label for="cl-' + cle + '-tel">' + e(t.tel) + "</label>" +
          '<input id="cl-' + cle + '-tel" type="tel" inputmode="tel" maxlength="24" autocomplete="off" ' +
            'placeholder="01 97 00 00 00" value="' + e(l.tel) + '"></div>' +
      "</div>"
    );
  }

  function brancherLieu(vue, cle) {
    const l = etat[cle];
    const zone = UI.$("#cl-" + cle + "-carte", vue);
    const champAdresse = UI.$("#cl-" + cle + "-adresse", vue);

    /* L'adresse prend le nom du lieu tant que le client ne l'a pas écrite
       lui-même : il n'a qu'à y ajouter son repère. */
    const proposerAdresse = (nom) => {
      if (!nom || !champAdresse) return;
      if (l.adresse && l.adresse !== l.adresseAuto) return;
      l.adresse = nom;
      l.adresseAuto = nom;
      champAdresse.value = nom;
    };
    const maj = () => {
      const zoneEtat = UI.$("#cl-" + cle + "-etat", vue);
      if (zoneEtat) zoneEtat.innerHTML = htmlEtatLieu(cle);
    };
    const choisir = (p, recentrer) => {
      l.point = { latitude: Number(p.latitude), longitude: Number(p.longitude) };
      if (cartes[cle]) cartes[cle].placer(l.point, recentrer);
      maj();
      const ici = l.point;
      const connu = Lieu.connu(ici);
      if (connu) proposerAdresse(connu);
      else {
        Lieu.nommer(ici).then((nom) => {
          if (!vue.isConnected || l.point !== ici) return;
          maj();
          proposerAdresse(nom);
        });
      }
      demanderPrix(vue);
    };
    async function montrerCarte() {
      if (!zone) return;
      zone.hidden = false;
      if (cartes[cle]) return;
      const t = Paiement.tarifs();
      try {
        cartes[cle] = await Carte.monter(zone, {
          position: l.point,
          centre: t ? t.point : null,
          deplace: (p) => choisir(p, false),
        });
      } catch (_) {
        zone.innerHTML = '<p class="aide" style="padding:12px">La carte ne s\'affiche pas sans connexion. ' +
          "« Utiliser ma position » marche toujours.</p>";
      }
    }
    /* Une carte d'un écran précédent ne survit pas à son écran. */
    if (cartes[cle]) { cartes[cle].detruire(); cartes[cle] = null; }
    if (l.point) montrerCarte();

    Lieu.monterRecherche(UI.$("#cl-" + cle + "-chercher", vue), async (x) => {
      await montrerCarte();
      choisir({ latitude: x.latitude, longitude: x.longitude }, true);
    }, { id: "cl-" + cle + "-q" });

    const boutonPos = UI.$("#cl-" + cle + "-position", vue);
    if (boutonPos) {
      boutonPos.onclick = async () => {
        const libelle = boutonPos.innerHTML;
        boutonPos.disabled = true;
        boutonPos.innerHTML = '<span class="chargement-rond"></span>Localisation…';
        try {
          const p = await Compte.positionActuelle();
          await montrerCarte();
          choisir(p, true);
        } catch (err) {
          UI.toast(err.message || "Position introuvable", "err");
        }
        boutonPos.disabled = false;
        boutonPos.innerHTML = libelle;
      };
    }
    const boutonCarte = UI.$("#cl-" + cle + "-sur-carte", vue);
    if (boutonCarte) {
      boutonCarte.onclick = async () => {
        await montrerCarte();
        if (!l.point) UI.toast(LIEUX[cle].carte);
      };
    }
    if (champAdresse) champAdresse.addEventListener("input", () => { l.adresse = champAdresse.value; });
    const champNom = UI.$("#cl-" + cle + "-nom", vue);
    if (champNom) champNom.addEventListener("input", () => { l.nom = champNom.value; });
    const champTel = UI.$("#cl-" + cle + "-tel", vue);
    if (champTel) champTel.addEventListener("input", () => { l.tel = champTel.value; });
  }

  /* ---------- Le prix de la course : la base le dit ---------- */

  function htmlPrix() {
    if (!etat.retrait.point || !etat.dest.point) {
      return '<p class="aide" style="margin:0">Choisissez les deux lieux : le prix de la course s\'affiche ici, ' +
        "avant de payer.</p>";
    }
    if (devisErreur) {
      return '<div class="co-ou-etat co-ou-vide">' + UI.icone("alerte", "ic-sm") +
        "<span>" + e(devisErreur) + "</span></div>";
    }
    if (!devis) {
      return '<p class="aide" style="margin:0;display:flex;align-items:center;gap:8px">' +
        '<span class="chargement-rond"></span>Calcul du prix…</p>';
    }
    const auDela = Number(devis.km_factures) || 0;
    return (
      '<div class="cl-prix"><span>Prix de la course</span><strong id="cl-montant">' + fmt(devis.frais) + "</strong></div>" +
      '<p class="aide" style="margin:6px 0 0">' +
        e("Distance : " + km(devis.distance_km) + " km" + (devis.calcul === "route" ? " par la route" : " (estimée)") +
          ", " + (devis.vehicule === "tricycle" ? "en tricycle" : "à moto") + ". ") +
        e(auDela > 0
          ? "Forfait de " + Utils.fmtMontant(devis.forfait, "FCFA") + " jusqu'à " + devis.rayon_km + " km, puis " +
            auDela + " km à " + Utils.fmtMontant(devis.prix_km, "FCFA") + "."
          : "Forfait jusqu'à " + devis.rayon_km + " km.") +
      "</p>"
    );
  }

  function majPrix(vue) {
    const zone = UI.$("#cl-prix-zone", vue);
    if (zone) zone.innerHTML = htmlPrix();
    const bouton = UI.$("#cl-payer", vue);
    if (bouton) {
      bouton.innerHTML = devis && !devisErreur
        ? "Payer " + fmt(devis.frais) + " et demander un livreur"
        : "Payer et demander un livreur";
    }
  }

  async function demanderPrix(vue) {
    const a = etat.retrait.point, b = etat.dest.point;
    devis = null;
    devisErreur = "";
    const moiCeTour = ++tour;
    majPrix(vue);
    if (!a || !b) return;
    try {
      /* (4.14.0) La route d'abord : le serveur la mesure et l'écrit dans la
         base, et le devis qui suit la lit. S'il n'y arrive pas, le devis
         reste estimé — jamais bloqué. */
      await Paiement.routeColis(a, b);
      if (moiCeTour !== tour) return;
      const d = await Paiement.devisColis(a, b, etat.vehicule);
      if (moiCeTour !== tour) return;
      if (!d) devisErreur = "La livraison de colis n'est pas encore en service.";
      else devis = d;
    } catch (err) {
      if (moiCeTour !== tour) return;
      devisErreur = err.inconnue ? "La livraison de colis n'est pas encore en service."
        : (err.message || "Le prix n'a pas pu être calculé.");
    }
    if (vue.isConnected) majPrix(vue);
  }

  /* ---------- L'écran ---------- */

  function inviterAuCompte(vue) {
    vue.innerHTML =
      '<div class="carte">' +
        '<div class="carte-titre">Faire livrer un colis</div>' +
        "<p>Un livreur BIZZOO récupère votre colis à une adresse et le livre à une autre.</p>" +
        '<p class="aide">Il faut un compte BIZZOO : c\'est son numéro qui nous permet de vous joindre, ' +
          "et qui vous rend votre demande sur n'importe quel téléphone.</p>" +
        '<div class="btn-rangee">' +
          '<a class="btn" href="#/connexion">Se connecter</a>' +
          '<a class="btn btn-clair" href="#/inscription">Créer un compte</a>' +
        "</div>" +
      "</div>";
  }

  function pasEnService(vue) {
    vue.innerHTML =
      '<div class="carte">' +
        '<div class="carte-titre">Faire livrer un colis</div>' +
        '<div class="co-ou-etat co-ou-vide">' + UI.icone("alerte", "ic-sm") +
          "<span>La livraison de colis n'est pas encore en service. Revenez bientôt.</span></div>" +
        '<div class="btn-rangee" style="margin-top:12px"><a class="btn btn-clair" href="#/">Retour à l\'accueil</a></div>' +
      "</div>";
  }

  async function afficher(vue) {
    UI.entete({ titre: "Livraison de colis", retour: true });
    for (const cle of ["retrait", "dest"]) {
      if (cartes[cle]) { cartes[cle].detruire(); cartes[cle] = null; }
    }

    if (!Paiement.connu()) await Paiement.charger();
    if (typeof Compte === "undefined" || !Compte.connecte()) {
      inviterAuCompte(vue);
      return;
    }
    try { await Compte.charger(); } catch (_) { /* on fera sans la fiche */ }
    /* Un compte e-mail d'avant le SMS confirme son numéro une fois : c'est
       par lui que le livreur et BIZZOO rappellent. */
    let aConfirmer = false;
    try { aConfirmer = await Compte.numeroAConfirmer(); } catch (_) { /* on laisse passer */ }
    if (aConfirmer && typeof VueCompte !== "undefined" && VueCompte.confirmerNumero) {
      VueCompte.confirmerNumero(vue, { tel: (Compte.moi() || {}).tel || "", apres: () => afficher(vue) });
      return;
    }
    /* La course se paie par Mobile Money, avant le départ : sans paiement
       en ligne ni livraison au kilomètre, il n'y a pas de service. */
    if (!Paiement.disponible() || Paiement.fournisseur() !== "feexpay" || !Paiement.livraisonAuKm()) {
      pasEnService(vue);
      return;
    }

    const m = moi();
    /* Le plus souvent, c'est le client lui-même qui remet le colis. */
    if (!etat.retrait.nom) etat.retrait.nom = m.nom;
    if (!etat.retrait.tel) etat.retrait.tel = m.tel;

    vue.innerHTML =
      '<p class="cl-intro">Un livreur BIZZOO récupère votre colis et le livre. ' +
        "Vous payez la course par Mobile Money, et vous suivez le livreur jusqu'à l'arrivée.</p>" +
      blocLieu("retrait") +
      blocLieu("dest") +
      '<div class="carte">' +
        '<div class="carte-titre">Le colis</div>' +
        '<div class="champ" style="margin:0"><label for="cl-quoi">Qu\'y a-t-il à porter ? <small>(facultatif)</small></label>' +
          '<input id="cl-quoi" type="text" maxlength="300" autocomplete="off" ' +
            'placeholder="Ex. : un carton de vêtements, fragile" value="' + e(etat.description) + '"></div>' +
        '<div class="pay-methodes cl-vehicules" id="cl-vehicules" role="radiogroup" aria-label="Véhicule" style="margin-top:12px">' +
          [["moto", "Moto", "Un colis qui tient sur une moto"],
           ["tricycle", "Tricycle", "Un colis lourd ou encombrant"]].map(([cle, nom, sous]) =>
            '<button type="button" class="pay-methode' + (etat.vehicule === cle ? " active" : "") + '" role="radio" ' +
              'aria-checked="' + (etat.vehicule === cle) + '" data-vehicule="' + cle + '">' +
              '<span class="pay-tuile pay-tuile-' + (cle === "moto" ? "bleu" : "nuit") + '">' +
                UI.icone(cle === "moto" ? "boite" : "voiture") + "</span>" +
              '<span class="pay-mots"><strong>' + e(nom) + "</strong><small>" + e(sous) + "</small></span>" +
              '<span class="pay-radio" aria-hidden="true"></span>' +
            "</button>").join("") +
        "</div>" +
      "</div>" +
      '<div class="carte"><div class="carte-titre">Prix</div><div id="cl-prix-zone">' + htmlPrix() + "</div></div>" +
      '<div class="carte co-mm">' +
        '<div class="carte-titre carte-titre-bleu">Méthode de paiement</div>' +
        VuePanier.mobileMoney.html({ tel: m.tel }) +
      "</div>" +
      '<button type="button" class="btn" id="cl-payer">Payer et demander un livreur</button>' +
      '<p class="aide" style="text-align:center;margin:8px 0 0">Le livreur ne part qu\'une fois la course payée. ' +
        "Rien à payer à la livraison.</p>";

    brancherLieu(vue, "retrait");
    brancherLieu(vue, "dest");
    VuePanier.mobileMoney.brancher();

    const quoi = UI.$("#cl-quoi", vue);
    if (quoi) quoi.addEventListener("input", () => { etat.description = quoi.value; });
    for (const b of UI.$$("#cl-vehicules .pay-methode", vue)) {
      b.onclick = () => {
        etat.vehicule = b.dataset.vehicule === "tricycle" ? "tricycle" : "moto";
        for (const autre of UI.$$("#cl-vehicules .pay-methode", vue)) {
          const choisi = autre === b;
          autre.classList.toggle("active", choisi);
          autre.setAttribute("aria-checked", String(choisi));
        }
        demanderPrix(vue);
      };
    }
    const payer = UI.$("#cl-payer", vue);
    if (payer) payer.onclick = () => lancer(vue, payer);
    if (etat.retrait.point && etat.dest.point) demanderPrix(vue);
  }

  /* ---------- Créer la demande, puis la payer ---------- */

  function manque(vue) {
    const verifs = [
      ["retrait", "point", !etat.retrait.point, "Indiquez où récupérer le colis", "#cl-retrait"],
      ["retrait", "adresse", etat.retrait.adresse.trim().length < 3, "Écrivez l'adresse où récupérer le colis", "#cl-retrait-adresse"],
      ["retrait", "tel", !/\d{6}/.test(Utils.normaliserTel(etat.retrait.tel)), "Indiquez le numéro de la personne qui remet le colis", "#cl-retrait-tel"],
      ["dest", "point", !etat.dest.point, "Indiquez où livrer le colis", "#cl-dest"],
      ["dest", "adresse", etat.dest.adresse.trim().length < 3, "Écrivez l'adresse où livrer le colis", "#cl-dest-adresse"],
      ["dest", "nom", !etat.dest.nom.trim(), "Indiquez le nom de la personne qui reçoit le colis", "#cl-dest-nom"],
      ["dest", "tel", !/\d{6}/.test(Utils.normaliserTel(etat.dest.tel)), "Indiquez le numéro de la personne qui reçoit le colis", "#cl-dest-tel"],
    ];
    for (const [, , faux, message, cible] of verifs) {
      if (!faux) continue;
      UI.toast(message, "err");
      const el = UI.$(cible, vue);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        if (typeof el.focus === "function" && /^(INPUT|TEXTAREA)$/.test(el.tagName)) el.focus();
      }
      return true;
    }
    return false;
  }

  async function lancer(vue, bouton) {
    if (manque(vue)) return;
    if (devisErreur) { UI.toast(devisErreur, "err"); return; }
    const mm = VuePanier.mobileMoney.lire();
    if (!mm.reseau) { UI.toast("Choisissez votre opérateur Mobile Money", "err"); return; }
    if (!/\d{6}/.test(Utils.normaliserTel(mm.numero))) {
      UI.toast("Indiquez le numéro qui va payer", "err");
      const champ = UI.$("#co-mm-tel", vue);
      if (champ) champ.focus();
      return;
    }

    const libelle = bouton.innerHTML;
    bouton.disabled = true;
    bouton.innerHTML = '<span class="chargement-rond"></span>Préparation…';
    const rendre = () => { bouton.disabled = false; bouton.innerHTML = libelle; };

    /* La session a pu tomber pendant la saisie : la demande ne part pas
       sans compte. */
    if (!(await Compte.jeton()) || Compte.sessionPerdue()) {
      rendre();
      UI.toast("Votre session a expiré : reconnectez-vous pour faire livrer un colis.", "err");
      inviterAuCompte(vue);
      return;
    }

    const m = moi();
    const lieu = (l) => ({
      nom: l.nom.trim(), tel: Utils.normaliserTel(l.tel), indicatif: m.indicatif,
      adresse: l.adresse.trim(), latitude: l.point.latitude, longitude: l.point.longitude,
    });
    let commande;
    try {
      commande = await Paiement.creerColis(
        { nom: m.nom, tel: m.tel, indicatif: m.indicatif },
        lieu(etat.retrait), lieu(etat.dest), etat.description.trim(), etat.vehicule);
    } catch (err) {
      rendre();
      UI.toast(err.inconnue ? "La livraison de colis n'est pas encore en service."
        : (err.message || "La demande n'a pas pu être enregistrée"), "err");
      return;
    }

    /* La demande telle qu'elle a été créée : le reçu s'affiche même hors
       connexion. Le panier du client, lui, n'est pas touché. */
    Panier.memoriser({
      id: commande.id, numero: commande.numero, total: commande.total,
      devise: commande.devise, etat: commande.etat || "a_payer",
      acompte: commande.acompte, taux_acompte: commande.taux_acompte, reste: commande.reste,
      frais_livraison: Number(commande.frais_livraison) || 0,
      livraison: commande.livraison || null,
      genre_commande: "colis", colis_fiche: commande.colis_fiche || null,
      client: { nom: m.nom, tel: m.tel, indicatif: m.indicatif, adresse: etat.dest.adresse.trim(), note: "" },
      boutiques: commande.boutiques || [],
    });
    /* Créée, la saisie a servi : la prochaine demande repart de zéro. */
    etat = { retrait: vide(), dest: vide(), description: "", vehicule: "moto" };
    devis = null;

    bouton.innerHTML = '<span class="chargement-rond"></span>Paiement…';
    try {
      await Paiement.ouvrirFeexpay({ commande: commande.id, tel: m.tel, numero: mm.numero, reseau: mm.reseau });
      UI.toast("Validez la demande sur votre téléphone");
    } catch (err) {
      /* Un paiement abandonné n'est pas une demande perdue : elle attend,
         et le reçu propose de reprendre. */
      UI.toast(err.message || "Le paiement n'a pas abouti", "err");
    }
    location.replace("#/commande/" + commande.id);
  }

  return { afficher };
})();
