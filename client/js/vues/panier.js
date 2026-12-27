/* =========================================================
   Panier, commande et reçu.

   Trois écrans qui se suivent :
     /panier            ce que le client a mis de côté ;
     /commande          ses coordonnées, puis le paiement ;
     /commande/<id>     le reçu, et ce qu'il en est.

   Le montant affiché ici sert à s'y retrouver. Celui qui
   engage est celui que la base renvoie au moment de créer la
   commande — elle relit le catalogue, ligne par ligne.
   ========================================================= */
const VuePanier = (() => {

  const CLE_COORDONNEES = "bizzoo-coordonnees";

  /* ---------- Faut-il un compte pour aller plus loin ? ----------

     L'enseigne décide, et sa décision vit en base. Ici on ne fait que
     la lire pour dessiner le bon écran : le VRAI refus est dans
     « creer_commande », qui ne laisse rien passer même si l'on
     l'appelait sans passer par nos écrans.

     Deux conditions, pas une : la règle est allumée ET le client n'est
     pas connecté. Connecté, il ne voit aucune différence. */
  function compteRequis() {
    if (typeof Compte === "undefined") return false;
    return Compte.compteExige() && !Compte.connecte();
  }

  /* ---------- Les coordonnées, retenues d'une fois sur l'autre ---------- */

  function coordonnees() {
    /* Le compte passe devant le téléphone. C'est tout l'intérêt d'en avoir
       un : on ne retape pas ses coordonnées sur un appareil neuf. Ce qui
       manque au compte est complété par ce que ce téléphone-ci avait
       gardé. */
    const moi = (typeof Compte !== "undefined" && Compte.moi()) || null;
    try {
      const c = JSON.parse(localStorage.getItem(CLE_COORDONNEES) || "{}");
      return {
        nom: (moi && moi.nom) || c.nom || "",
        tel: (moi && moi.tel) || c.tel || "",
        indicatif: (moi && moi.indicatif) || c.indicatif || Catalogue.boutique().indicatif || "229",
        adresse: (moi && moi.adresse) || c.adresse || "",
      };
    } catch (_) {
      return { nom: "", tel: "", indicatif: "229", adresse: "" };
    }
  }

  function garderCoordonnees(c) {
    try { localStorage.setItem(CLE_COORDONNEES, JSON.stringify(c)); } catch (_) { /* privée */ }
  }

  /* ---------- L'acompte et le reste ----------
     Le client paie en ligne l'ACOMPTE, et le reste à la livraison, à
     chaque boutique sa part. La base décide de tout : elle fige l'acompte
     sur la commande et partage le reste entre les boutiques. Ces écrans
     ne font que dire ce qu'elle a calculé.

     Une commande d'avant l'acompte n'en porte pas : elle se payait en
     entier, et il ne lui reste rien. */
  const acompteDe = (c) => (c && c.acompte != null
    ? Number(c.acompte) || 0 : Number(c && c.total) || 0);
  const resteDe = (c) => Math.max(0, Number(c && c.reste) || 0);

  /* ---------- Le récapitulatif envoyé sur WhatsApp ----------
     Une boutique n'a pas à lire ce qui a été commandé ailleurs :
     chacune reçoit ses lignes à elle, et le total qui la concerne. */

  function messageBoutique(groupe, client, numero) {
    const devise = Catalogue.deviseDe(groupe.lignes[0].produit);
    /* Le code d'abord : c'est par lui que la boutique retrouve l'article
       à coup sûr, quel que soit le nom qu'elle lui donne en rayon. */
    const repere = (p) => {
      const bouts = [];
      if (p.code) bouts.push("code " + p.code);
      if (p.reference) bouts.push("réf. " + p.reference);
      return bouts.length ? " (" + bouts.join(", ") + ")" : "";
    };
    const lignes = groupe.lignes.map((l) =>
      "  • " + l.produit.nom + repere(l.produit) +
      ((l.accompagnements || []).length
        ? " + " + l.accompagnements.map((a) => a.quantite + " " + a.nom).join(" + ") : "") +
      " × " + l.quantite + " — " + Utils.fmtMontant((l.prixUnitaire || l.produit.prix || 0) * l.quantite, devise));
    return "Bonjour " + ((groupe.boutique && groupe.boutique.nom) || "") + " 👋\n" +
      (numero ? "Commande " + numero + "\n" : "") +
      "Je souhaite commander :\n" + lignes.join("\n") +
      "\n\nTotal : " + Utils.fmtMontant(groupe.montant, devise) +
      /* Ce que la boutique encaissera à la porte : l'acompte est déjà
         chez BIZZOO. Sans cette ligne, elle réclamerait le total. */
      (groupe.aEncaisser > 0
        ? "\nAcompte payé en ligne. Reste à payer à la livraison : " +
          Utils.fmtMontant(groupe.aEncaisser, devise)
        : "") +
      (client && client.nom ? "\n\nNom : " + client.nom : "") +
      (client && client.adresse ? "\nAdresse : " + client.adresse : "");
  }

  function boutonsWhatsApp(groupes, client, numero) {
    const utiles = groupes.filter((g) => g.boutique && (g.boutique.whatsapp || g.boutique.tel));
    if (!utiles.length) return "";
    return utiles.map((g) =>
      '<a class="btn btn-wa" target="_blank" rel="noopener" href="' +
        Utils.echapper(Utils.lienWhatsApp(
          g.boutique.whatsapp || g.boutique.tel,
          messageBoutique(g, client, numero),
          g.boutique.indicatif)) + '">' +
        UI.icone("whatsapp") + "Prévenir " + Utils.echapper(g.boutique.nom) + "</a>").join("");
  }

  /* =====================================================
     Écran 1 — le panier
     ===================================================== */

  async function afficher(vue) {
    /* LE STOCK DU MOMENT, avant de rien dessiner. Une quantité devenue
       trop grande depuis l'ajout — une autre vente est passée — se
       ramène à ce qui reste, et on le dit. Un article épuisé reste
       affiché, mais empêche de commander : la base le refuserait. */
    Panier.ajusterAuStock();
    /* Ce qui a été ramené — ici ou ailleurs, à l'instant ou tout à
       l'heure — et que le client n'a pas encore touché. */
    const ramenees = Panier.ramenees();
    const ruptures = Panier.enRupture();
    const groupes = Panier.parBoutique();
    const devise = Panier.devise();
    const nombre = Panier.nombre();

    /* L'EN-TÊTE DE LA DA : « Mon panier (3) », et « Supprimer tout » en
       toutes lettres à droite. La croix d'avant se lisait « fermer » —
       et vidait le panier. */
    UI.entete({
      titre: Panier.vide() ? "Mon panier" : "Mon panier (" + nombre + ")",
      retour: true,
      actions: Panier.vide() ? "" :
        '<button type="button" class="lien-entete" id="pa-vider">Supprimer tout</button>',
    });

    if (Panier.vide()) {
      vue.innerHTML = UI.vide("sacoche", "Votre panier est vide",
        "Ouvrez un produit et appuyez sur « Ajouter au panier ».",
        '<a class="btn" href="#/">Parcourir les boutiques</a>' +
        (Panier.mesCommandes().length
          ? '<a class="btn btn-clair" href="#/mes-commandes" style="margin-top:10px">' +
            UI.icone("boite") + "Mes commandes</a>"
          : ""));
      return;
    }

    /* Une carte par boutique : chacune prépare et livre ce qui est à
       elle, et c'est ainsi que la commande lui parviendra. */
    let html = "";
    /* UNE BOUTIQUE FERMÉE EN CE MOMENT (3.59.0) : ses articles restent au
       panier, mais la commande attend sa réouverture — la base la
       refuserait, et personne ne la prendrait. */
    const fermees = groupes.filter((g) => g.boutique && !Catalogue.ouverteMaintenant(g.boutique));
    if (fermees.length) {
      html +=
        '<div class="carte pa-avertissement" id="pa-fermees">' + UI.icone("horloge", "ic-sm") +
          "<div>" + fermees.map((g) => {
            const quand = Catalogue.prochaineOuverture(g.boutique);
            return "<span><strong>" + Utils.echapper(g.boutique.nom) + "</strong><span> est fermée en ce moment</span>" +
              (quand ? "<span> — elle ouvre </span>" + UI.quand(quand) : "") + ".</span>";
          }).join(" ") +
          " <span>Vous pourrez commander à sa réouverture, ou retirer ses articles pour commander le reste.</span></div>" +
        "</div>";
    }
    /* (3.80.0) UN PRODUIT « NON DISPONIBLE » (son vendeur l'a mis en pause) :
       il reste au panier, la commande attend ou se passe sans lui. */
    const enPause = Panier.lignes().filter((l) => l.produit && l.produit.enPause);
    if (enPause.length) {
      html +=
        '<div class="carte pa-avertissement" id="pa-indisponibles">' + UI.icone("horloge", "ic-sm") +
          "<div><span>" + (enPause.length > 1 ? "Ces articles ne sont pas disponibles pour le moment :"
                                              : "Cet article n'est pas disponible pour le moment :") +
            "</span> <strong>" +
            enPause.map((l) => Utils.echapper(l.produit.nom)).join(", ") + "</strong>. " +
            "<span>Retirez-les pour commander le reste.</span></div>" +
        "</div>";
    }
    /* (3.78.0) UN VENDEUR FERMÉ, dans une boutique multivendeur : ses
       articles attendent sa réouverture, comme ceux d'une boutique fermée. */
    const chezFermes = Panier.lignes().filter((l) => l.produit && !Catalogue.vendeurOuvert(l.produit));
    if (chezFermes.length) {
      const vus = new Map();
      for (const l of chezFermes) {
        const v = Catalogue.pointDe(l.produit.id);
        if (v && !vus.has(v.id)) vus.set(v.id, v);
      }
      html +=
        '<div class="carte pa-avertissement" id="pa-vendeurs-fermes">' + UI.icone("horloge", "ic-sm") +
          "<div>" + [...vus.values()].map((v) => {
            const quand = Catalogue.prochaineOuverture({ ouvertures: v.ouvertures });
            return "<span><strong>" + Utils.echapper(v.nom) + "</strong><span> est fermé en ce moment</span>" +
              (quand ? "<span> — il ouvre </span>" + UI.quand(quand) : "") + ".</span>";
          }).join(" ") +
          " <span>Vous pourrez commander ses articles à sa réouverture, ou les retirer pour commander le reste.</span></div>" +
        "</div>";
    }
    if (ruptures.length || ramenees.length) {
      html +=
        '<div class="carte pa-avertissement" id="pa-stock">' + UI.icone("alerte", "ic-sm") +
          "<div>" +
            (ruptures.length
              ? "Plus disponible : " + ruptures.map((l) => "« " + Utils.echapper(l.produit.nom) + " »")
                  .join(", ") + ". Retirez-" + (ruptures.length > 1 ? "les" : "le") +
                " pour passer la commande. "
              : "") +
            ramenees.map((r) =>
              "« " + Utils.echapper(r.produit.nom) + " » : " + (Panier.limiteParClient(r.produit) ? "limité à " + r.apres + " par client" : "il n'en reste que " + r.apres) +
              ", la quantité est ramenée à " + r.apres + ".").join(" ") +
          "</div>" +
        "</div>";
    }
    for (const groupe of groupes) {
      html +=
        '<div class="carte pa-groupe">' +
          (groupes.length > 1
            ? '<div class="pa-groupe-titre">' + UI.icone("magasin", "ic-sm") +
                "<span>" + Utils.echapper((groupe.boutique && groupe.boutique.nom) || "Boutique") +
              "</span></div>"
            : "") +
          groupe.lignes.map(ligneHtml).join("") +
        "</div>";
    }

    if (Panier.monnaiesMelangees()) {
      html +=
        '<div class="carte pa-avertissement">' + UI.icone("alerte", "ic-sm") +
          "<div>Votre panier mélange plusieurs monnaies. Commandez boutique par " +
          "boutique : un seul versement ne peut pas les régler ensemble.</div>" +
        "</div>";
    }

    /* LE RÉCAPITULATIF DE LA DA : sous-total, livraison, total en bleu.
       LA LIVRAISON N'A PAS DE PRIX ICI, et on ne lui en invente pas : elle
       se convient avec chaque boutique. Écrire « 5 000 FCFA » comme la
       maquette, ce serait un chiffre que personne n'a fixé. */
    /* LES FRAIS DE LIVRAISON, fixés par BIZZOO, une fois par commande :
       ils s'ajoutent au total. Une base d'avant n'en a pas — la
       livraison se convient alors avec la boutique, comme avant. */
    /* (3.59.0) LES FRAIS ET L'ACOMPTE DE CHAQUE BOUTIQUE : l'aperçu les
       additionne, comme la base le fera. */
    /* (3.77.0) AU KILOMÈTRE, LE PANIER NE PARLE QUE DES ARTICLES : la
       livraison se compte à l'étape suivante, d'après le lieu choisi, et
       s'ajoute alors au total. Deux montants de livraison sur deux écrans
       — « dès … » ici, le vrai là-bas — faisaient douter du bon. */
    const ap = Paiement.apercu(0, { sansLivraison: true });
    const frais = ap.frais;
    const totalPanier = ap.total;
    html +=
      '<div class="carte pa-recap">' +
        '<div class="pa-recap-ligne"><span>Sous-total</span><span>' +
          Utils.echapper(Utils.fmtMontant(Panier.total(), devise)) + "</span></div>" +
        (ap.auKm
          ? ""
          : frais > 0
          ? '<div class="pa-recap-ligne pa-recap-frais"><span>Frais de livraison</span><span>' +
              Utils.echapper(Utils.fmtMontant(frais, devise)) + "</span></div>"
          : '<div class="pa-recap-ligne"><span>Livraison</span><span>À convenir avec la boutique</span></div>') +
        '<div class="pa-recap-ligne pa-recap-total"><span>' +
          "Total</span><strong>" +
          Utils.echapper(Utils.fmtMontant(totalPanier, devise)) + "</strong></div>" +
        /* L'ACOMPTE, DÈS LE PANIER : le client doit savoir ce qu'il paiera
           en commandant avant de taper ses coordonnées. C'est un aperçu ;
           la base fixera l'acompte en créant la commande. */
        recapAcompte(ap, devise) +
        /* Dire au revendeur que ce total est déjà le sien : sans cela,
           il attend une remise à la caisse qui ne viendra pas — elle est
           déjà dans le chiffre qu'il lit. */
        (Catalogue.auxPrixRevendeur()
          ? '<div class="fiche-revendeur" style="margin:10px 0 0">' +
            UI.icone("magasin", "ic-sm") + "Total à vos prix revendeur</div>"
          : "") +
        /* Le prévenir ICI, pas au bout du formulaire. Découvrir qu'il
           faut un compte après avoir tapé son nom, son numéro et son
           adresse, c'est le meilleur moyen de faire abandonner un
           panier plein. */
        (compteRequis()
          ? '<div class="pa-compte-requis">' + UI.icone("compte", "ic-sm") +
            "<div>Un compte BIZZOO est nécessaire pour commander. " +
            "L'étape suivante vous le proposera.</div></div>"
          : "") +
      "</div>";

    vue.innerHTML = html;

    /* « PASSER LA COMMANDE », ORANGE, EN BAS : l'action de la DA. */
    UI.barreAction(
      '<button type="button" class="btn btn-orange" id="pa-commander"' +
        (Panier.monnaiesMelangees() || ruptures.length || fermees.length || chezFermes.length || enPause.length
          ? " disabled" : "") +
        ">Passer la commande</button>");

    UI.$("#pa-vider").onclick = () => {
      /* VIDER SE CONFIRME : trois produits choisis un à un ne doivent pas
         disparaître d'un doigt posé au mauvais endroit. */
      if (!window.confirm("Vider le panier ? Les " + nombre + " article" +
          (nombre > 1 ? "s" : "") + " seront retirés.")) return;
      Panier.vider();
      UI.toast("Panier vidé", "ok");
      location.hash = "#/";
    };
    UI.$("#pa-commander").onclick = () => {
      Pixel.debutCommande(Panier.lignes(), Panier.total(), Panier.devise());
      location.hash = "#/commande";
    };

    /* LES RÉGLAGES DU PAIEMENT ARRIVENT APRÈS L'ÉCRAN au démarrage : un
       panier ouvert tout de suite se dessine sans eux. Le récapitulatif se
       redessine quand ils sont là, pour annoncer l'acompte avant que le
       client ne passe commande. */
    if (!Paiement.connu()) {
      Paiement.charger().then(() => {
        if (location.hash === "#/panier" &&
            (Paiement.disponible() || Paiement.fraisLivraison() > 0 || Paiement.livraisonAuKm())) afficher(vue);
      }).catch(() => { /* sans réglages : pas d'acompte à annoncer */ });
    }

    for (const bouton of UI.$$("[data-panier-action]", vue)) {
      bouton.onclick = () => {
        const id = bouton.dataset.produit;
        const action = bouton.dataset.panierAction;
        if (action === "retirer") Panier.retirer(id);
        if (action === "moins") Panier.regler(id, Panier.quantiteDe(id) - 1);
        if (action === "plus" && !Panier.regler(id, Panier.quantiteDe(id) + 1)) {
          /* Pas plus que le stock — ni que 99, pour un produit qu'on
             fait venir. */
          const max = Panier.plafond(Catalogue.produit(id.split("~")[0]));
          UI.toast(Panier.limiteParClient(Catalogue.produit(id.split("~")[0]))
            ? "Limité à " + max + " par client"
            : max >= Panier.MAX_QUANTITE
            ? Panier.MAX_QUANTITE + " articles au maximum pour un même produit"
            : max === 0 ? "Ce produit est en rupture : retirez-le pour commander"
            : "Plus que " + max + " en stock", "err");
          return;
        }
        afficher(vue);
      };
    }
  }

  /** « À payer à la commande » et « à la livraison », sous le total du
   *  panier — quand le paiement est en ligne et qu'un acompte s'applique. */
  function recapAcompte(ap, devise) {
    if (!Paiement.connu() || !Paiement.disponible()) return "";
    if (ap.acompte >= ap.total) return "";
    return (
      '<div class="pa-recap-ligne pa-recap-acompte"><span>À payer à la commande ' +
        "<small>" + Utils.echapper(motAcompte(ap)) +
          "</small></span><span>" +
        Utils.echapper(Utils.fmtMontant(ap.acompte, devise)) + "</span></div>" +
      '<div class="pa-recap-ligne"><span>À payer à la livraison</span><span>' +
        Utils.echapper(Utils.fmtMontant(ap.reste, devise)) + "</span></div>" +
      detailBoutiques(ap, devise)
    );
  }

  /**
   * (3.64.0) La ligne de la livraison au kilomètre : le véhicule, la
   * distance et les frais quand on sait où livrer ; sinon « à calculer ».
   */
  function ligneLivraisonKm(ap, devise, classe) {
    const fmt = (n) => Utils.echapper(Utils.fmtMontant(n, devise));
    const mot = ap.vehicule === "tricycle" ? "en tricycle" : "à moto";
    if (ap.devis) {
      /* (3.74.0) La tournée : l'ordre des boutiques, et le supplément de
         chacune, pour que le client voie d'où vient le montant. */
      const d = ap.devis;
      const tour = d.tournee && d.tournee.length > 1
        ? '<div class="pa-tournee">' + Utils.echapper(d.tournee.map((e) => e.nom || "Boutique").join(" → ") +
            " → vous") + "</div>" : "";
      const sup = d.supplements > 0
        ? '<div class="pa-tournee">dont ' + fmt(d.supplements) + " pour " + d.nbBoutiques +
            (d.nbBoutiques > 1 ? " boutiques" : " boutique") + "</div>" : "";
      return '<div class="' + classe + ' pa-km"><span>Livraison ' + mot +
        " <small>" + String(d.distanceKm).replace(".", ",") + " km</small>" + tour + sup + "</span><span>" +
        fmt(d.frais) + "</span></div>";
    }
    /* (3.77.0) Tant que le lieu n'est pas choisi, PAS DE MONTANT : un
       « dès … » ici, puis le vrai frais une fois le lieu posé, c'était deux
       chiffres pour une seule livraison. */
    return '<div class="' + classe + ' pa-km"><span>Livraison ' + mot +
      " <small>selon le lieu choisi</small></span><span>à calculer</span></div>";
  }

  /** « (moto, 13,4 km) » : le véhicule et la distance figés sur la commande. */
  function motLivraison(l) {
    if (!l || !l.vehicule) return "";
    const d = Number(l.distance_km);
    return " (" + (l.vehicule === "tricycle" ? "tricycle" : "moto") +
      (isFinite(d) && d > 0 ? ", " + String(d).replace(".", ",") + " km" : "") + ")";
  }

  /** « acompte de 30 % », ou « selon chaque boutique » quand elles diffèrent. */
  const motAcompte = (ap) => (ap.tauxUnique ? "acompte de " + ap.tauxUnique + " %" : "selon chaque boutique");

  /**
   * Le détail, boutique par boutique (3.59.0), dès qu'il y en a plusieurs :
   * chacune a ses frais et sa condition, et le client doit voir d'où vient
   * le montant qu'il paie.
   */
  function detailBoutiques(ap, devise) {
    if (!ap.parts || ap.parts.length < 2) return "";
    const fmt = (n) => Utils.echapper(Utils.fmtMontant(n, devise));
    return '<div class="pa-detail-boutiques" id="pa-detail-boutiques">' + ap.parts.map((p) =>
      '<div class="pa-recap-ligne pa-recap-boutique"><span>' + Utils.echapper((p.boutique && p.boutique.nom) || "Boutique") +
        "<small>" + (p.taux >= 100 ? "tout à la commande" : "acompte " + p.taux + " %") +
        (p.frais > 0 ? " · livraison " + fmt(p.frais) : "") + "</small></span><span>" +
        fmt(p.acompte) + (p.du > p.acompte ? " + " + fmt(p.du - p.acompte) + " à la livraison" : "") +
      "</span></div>").join("") + "</div>";
  }

  /* UNE LIGNE DE LA DA : la photo, le nom, le prix, le compteur gris,
     et la corbeille à droite. Le total de la ligne ne s'écrit que s'il
     diffère du prix — à un exemplaire, « 35 000 = 35 000 » ne disait
     rien. */
  function ligneHtml(l) {
    const p = l.produit;
    const devise = Catalogue.deviseDe(p);
    /* Ce que le stock dit de cette ligne : épuisée, ou au plus juste —
       le client comprend pourquoi le « + » ne monte plus. */
    const max = Panier.plafond(p);
    const noteStock = max === 0
      ? '<div class="pa-ligne-stock pa-ligne-rupture">' + UI.icone("alerte", "ic-sm") +
          "En rupture — retirez-le pour commander</div>"
      : max < Panier.MAX_QUANTITE && l.quantite >= max
        ? '<div class="pa-ligne-stock">' + UI.icone("alerte", "ic-sm") +
            (Panier.limiteParClient(p) ? "Limité à " + max + " par client"
              : max > 1 ? "Les " + max + " dernières pièces" : "La dernière pièce") + "</div>"
        : "";
    /* (3.79.0) Sa boutique (ou son vendeur) est fermée : la ligne reste,
       grisée, avec l'heure de réouverture. */
    const ferme = Catalogue.fermeture(p);
    return (
      '<div class="pa-ligne' + (ferme ? " p-ferme" : "") + '">' +
        '<a class="pa-ligne-img" href="#/produit/' + Utils.echapper(p.id) + '">' +
          UI.imageProduit(p, "pa-ligne-photo") + "</a>" +
        '<div class="pa-ligne-corps">' +
          '<a class="pa-ligne-nom" href="#/produit/' + Utils.echapper(p.id) + '">' +
            Utils.echapper(p.nom) + "</a>" +
          (ferme ? '<div class="pa-ligne-stock pa-ligne-ferme">' + UI.icone("horloge", "ic-sm") +
            UI.motFermeture(ferme) + "</div>" : "") +
          /* (3.80.0) Ses accompagnements : « + 2 Riz ». Le prix d'une portion les compte. */
          (l.accompagnements && l.accompagnements.length
            ? '<div class="pa-ligne-acc">' + l.accompagnements.map((a) =>
                "+ " + a.quantite + " " + Utils.echapper(a.nom)).join(" · ") + "</div>"
            : "") +
          '<div class="pa-ligne-prix">' + Utils.echapper(Utils.fmtMontant(l.prixUnitaire, devise)) +
            (l.quantite > 1
              ? ' <span class="pa-ligne-sous">× ' + l.quantite + " = " +
                Utils.echapper(Utils.fmtMontant(l.prixUnitaire * l.quantite, devise)) + "</span>"
              : "") +
          "</div>" +
          '<div class="pa-compteur pa-compteur-da">' +
            '<button type="button" data-panier-action="moins" data-produit="' +
              Utils.echapper(l.cle) + '" aria-label="Un de moins">−</button>' +
            "<span>" + l.quantite + "</span>" +
            '<button type="button" data-panier-action="plus" data-produit="' +
              Utils.echapper(l.cle) + '" aria-label="Un de plus">+</button>' +
          "</div>" +
          noteStock +
        "</div>" +
        '<button type="button" class="pa-corbeille" data-panier-action="retirer" data-produit="' +
          Utils.echapper(l.cle) + '" aria-label="Retirer ' + Utils.echapper(p.nom) + '">' +
          UI.icone("corbeille", "ic-sm") + "</button>" +
      "</div>"
    );
  }

  /* =====================================================
     Écran 2 bis — « il faut un compte »

     Ce n'est pas une porte close, c'est une porte à ouvrir : on
     dit pourquoi, on rassure sur le panier, et on donne les deux
     façons d'entrer — créer son compte, ou ouvrir celui qu'on a.
     Le SMS ouvert, les deux passent par le numéro et un code :
     ni adresse e-mail, ni mot de passe à retenir.

     Les deux mènent au même endroit : « revenirVers » pose le
     retour, et l'écran de commande revient de lui-même une fois
     le compte ouvert.
     ===================================================== */

  function inviterAuCompte(vue) {
    UI.entete({ titre: "Votre commande", retour: true });

    const devise = Panier.devise();

    vue.innerHTML =
      '<div class="carte">' +
        '<div class="carte-titre">' + UI.icone("compte") + "Un compte pour commander</div>" +
        '<p class="aide" style="margin:0 0 4px">BIZZOO demande désormais un compte ' +
          "avant de valider une commande. C'est lui qui vous permet de suivre " +
          "votre commande, de la retrouver depuis n'importe quel téléphone, de " +
          "donner votre avis et d'ouvrir une réclamation si quelque chose ne va pas.</p>" +
        '<p class="aide" style="margin:10px 0 0">Votre panier vous attend : ' +
          "<strong>" + Utils.echapper(Utils.fmtMontant(Panier.total(), devise)) +
          "</strong>. Rien n'en sera perdu.</p>" +
      "</div>" +

      '<div class="carte">' +
        '<a class="btn" href="#/inscription" data-vers-compte>' +
          UI.icone("compte") + "Créer mon compte</a>" +
        '<a class="btn btn-clair" href="#/connexion" data-vers-compte ' +
          'style="margin-top:10px">' + UI.icone("check") +
          "J'ai déjà un compte</a>" +
        '<p class="aide" data-sms style="margin:12px 0 0">Avec votre numéro et un ' +
          "code reçu par SMS : pas de mot de passe à retenir.</p>" +
      "</div>" +

      '<div class="carte">' +
        '<p class="aide" style="margin:0"><a href="#/panier">Revenir au panier</a> ' +
          "pour modifier ce que vous avez choisi.</p>" +
      "</div>";

    /* Quelle que soit la porte prise, on revient ici une fois entré. */
    for (const lien of UI.$$("[data-vers-compte]", vue)) {
      lien.addEventListener("click", () => VueCompte.revenirVers("#/commande"));
    }
    Compte.masquerSiSmsFerme(vue);
  }

  /* ---------- La session est tombée (3.63.0) ----------
     Voir « La session qui tombait en silence » (compte.js). Le client se
     croyait connecté ; le formulaire, prérempli des coordonnées du
     téléphone, laissait partir sa commande en visiteur — sans étapes,
     sans livreur, sans « J'ai bien reçu ». On le dit AVANT le formulaire,
     et c'est lui qui choisit : se reconnecter, ou commander sans compte
     en le sachant. Quand l'enseigne exige un compte, il n'y a pas de
     second choix. */
  function sessionExpiree(vue) {
    UI.entete({ titre: "Votre commande", retour: true });
    const devise = Panier.devise();
    const exige = Compte.compteExige();

    vue.innerHTML =
      '<div class="carte">' +
        '<div class="carte-titre">' + UI.icone("alerte") + "Votre session a expiré</div>" +
        '<p class="aide" style="margin:0 0 4px">Vous étiez connecté à votre compte BIZZOO, ' +
          "mais la connexion est tombée. Reconnectez-vous : votre commande sera rattachée à " +
          "votre compte, et vous pourrez la suivre jusqu'à la livraison et confirmer " +
          "l'avoir reçue.</p>" +
        '<p class="aide" style="margin:10px 0 0">Votre panier vous attend : ' +
          "<strong>" + Utils.echapper(Utils.fmtMontant(Panier.total(), devise)) +
          "</strong>. Rien n'en sera perdu.</p>" +
      "</div>" +

      '<div class="carte">' +
        '<a class="btn" href="#/connexion" data-vers-compte>' +
          UI.icone("compte") + "Se reconnecter</a>" +
        (exige ? "" :
          '<button type="button" class="btn btn-clair" id="co-sans-compte" ' +
            'style="margin-top:10px">Commander sans compte</button>' +
          '<p class="aide" style="margin:12px 0 0">Sans compte, vous ne pourrez ni suivre ' +
            "les étapes de la livraison ni confirmer la réception depuis l'application.</p>") +
      "</div>";

    for (const lien of UI.$$("[data-vers-compte]", vue)) {
      lien.addEventListener("click", () => VueCompte.revenirVers("#/commande"));
    }
    const sans = UI.$("#co-sans-compte", vue);
    if (sans) sans.addEventListener("click", () => { Compte.oublierPerte(); commander(vue); });
  }

  /* =====================================================
     Écran 2 — les coordonnées, puis le paiement
     ===================================================== */

  /* Le code promo appliqué, et ce qu'il retire. C'EST UN APERÇU : la
     base recalculera tout au moment de commander, et c'est son montant
     qui fait foi. On le garde ici seulement pour l'afficher.

     Il se vide dès qu'on quitte l'écran : un code appliqué sur un panier
     qu'on a ensuite modifié ne vaut plus rien. */
  let promo = { code: "", remise: 0 };

  async function commander(vue) {
    promo = { code: "", remise: 0 };
    /* LES RENVOIS VERS LE PANIER REMPLACENT L'ENTRÉE D'HISTORIQUE. Avec
       « location.hash = », revenir en arrière depuis le panier ramenait
       ici, qui renvoyait au panier, et ainsi de suite : après un achat
       (panier vidé), le bouton retour du téléphone tournait entre ces
       deux écrans sans jamais en sortir. */
    if (Panier.vide()) {
      location.replace("#/panier");
      return;
    }
    /* Un article épuisé depuis l'ajout, ou une quantité que le stock ne
       couvre plus : le panier le dit et le montre. Ouvrir le formulaire
       pour se faire refuser au bout serait le pire moment pour
       l'apprendre — et payer un total qui a changé sous ses yeux, sans
       qu'on le lui dise, ne vaut pas mieux. */
    const ramenees = Panier.ajusterAuStock();
    if (Panier.enRupture().length) {
      UI.toast("Un article de votre panier n'est plus disponible", "err");
      location.replace("#/panier");
      return;
    }
    if (ramenees.length) {
      UI.toast("Le stock a changé : vérifiez les quantités de votre panier", "err");
      location.replace("#/panier");
      return;
    }
    /* LE TAUX DE L'ACOMPTE SE RELIT ICI : le superadministrateur a pu le
       changer depuis l'ouverture de l'application, et le client doit voir
       ce qu'il paiera vraiment. Déjà connus, les réglages dessinent
       l'écran tout de suite et se relisent à côté (en bas). */
    const reglagesConnus = Paiement.connu();
    if (!reglagesConnus) await Paiement.charger();
    const tauxLu = Paiement.tauxAcompte();
    /* La règle avant de dessiner, comme la fiche : on ne veut pas d'un
       formulaire qui s'affiche puis se remplace sous les doigts.

       On la redemande dans deux cas seulement. Si on ne la connaît pas,
       évidemment. Et si elle dit « il faut un compte » — parce que
       c'est le seul cas où se tromper COÛTE : une règle éteinte depuis,
       gardée dans le téléphone, renverrait un client qu'on avait le
       droit de servir. L'inverse ne coûte rien : la base refusera, et
       son refus s'affiche.

       Et jamais pour un client CONNECTÉ : la règle ne le concerne pas,
       et lui imposer une attente au moment de payer serait absurde.

       Sans réponse, on garde la dernière règle connue. */
    if (typeof Compte !== "undefined" && !Compte.connecte()
        && (!Compte.reglesConnues() || Compte.compteExige())) {
      try { await Compte.chargerRegles(); } catch (_) { /* la dernière connue */ }
    }
    /* La fiche du compte avant de dessiner : sinon les champs s'affichent
       vides puis se remplissent sous les doigts du client. */
    if (typeof Compte !== "undefined" && Compte.connecte()) {
      try { await Compte.charger(); } catch (_) { /* on commandera sans */ }
      /* UN COMPTE E-MAIL D'AVANT LE SMS confirme son numéro avant de
         commander — une fois, puis la commande reprend d'elle-même. Le
         panier n'est pas touché. Voir « Le numéro d'abord » (compte.js). */
      let aConfirmer = false;
      try { aConfirmer = await Compte.numeroAConfirmer(); } catch (_) { /* on laisse passer */ }
      if (aConfirmer) {
        VueCompte.confirmerNumero(vue, {
          tel: (Compte.moi() || {}).tel || "",
          apres: () => commander(vue),
        });
        return;
      }
    }

    /* LA SESSION EST TOMBÉE SANS QU'ON L'AIT DEMANDÉ (3.63.0) : on le dit
       ici, avant le formulaire — voir « sessionExpiree ». */
    if (typeof Compte !== "undefined" && Compte.sessionPerdue()) {
      sessionExpiree(vue);
      return;
    }

    /* L'enseigne exige un compte, et ce client n'en a pas : on s'arrête
       là. Le panier n'est pas touché — il l'attendra au retour, et c'est
       bien tout ce qui compte à ce moment-là. */
    if (compteRequis()) {
      inviterAuCompte(vue);
      return;
    }

    /* (3.79.0) UNE BOUTIQUE (OU UN VENDEUR) A FERMÉ entre-temps : on le dit
       ici, clairement, plutôt que de laisser la base refuser au moment de
       payer. Le panier n'est pas touché. */
    if (avertirFermetures(vue)) return;

    const c = coordonnees();
    const devise = Panier.devise();
    const enLigne = Paiement.disponible();
    /* FeexPay ne s'ouvre pas dans une fenêtre à lui : c'est notre serveur
       qui lance la demande, et le client la valide sur son téléphone. Il
       faut donc lui demander ici l'opérateur et le numéro qui paie. */
    const parFeexpay = enLigne && Paiement.fournisseur() === "feexpay";

    /* « PAIEMENT », le titre de la DA : c'est l'écran où l'on paie. */
    UI.entete({ titre: enLigne ? "Paiement" : "Votre commande", retour: true });

    /* L'ADRESSE RÉSUMÉE, COMME SUR LA DA, quand on la connaît déjà : le
       nom, le numéro, l'adresse, et « Modifier ». Le formulaire est
       toujours là, replié — c'est lui que la commande lit. Un client
       qui revient n'a pas à retaper ce qu'il a donné la dernière fois. */
    /* (3.77.0) AU KILOMÈTRE, LE LIEU, C'EST L'ÉPINGLE — et elle seule. Plus
       d'adresse tapée ni d'adresse du compte à côté : deux lieux à l'écran
       (« Carrefour Itta » en haut, « Hêvié » sur la carte) faisaient douter
       de celui qui comptait. On garde le nom et le numéro. */
    const parLePoint = enLigne && Paiement.livraisonAuKm();
    const connu = !!(c.nom && c.tel && (parLePoint || c.adresse));

    vue.innerHTML =
      /* UNE LIGNE, PAS UNE CARTE : la DA ouvre l'écran sur la méthode de
         paiement. L'invitation reste, pour qui a un compte et veut
         retrouver ses coordonnées — elle ne passe simplement plus devant. */
      (typeof Compte !== "undefined" && !Compte.connecte()
        ? '<p class="co-invite">Vous avez un compte BIZZOO ? ' +
            '<a class="lien-texte" href="#/connexion" id="co-connexion">Se connecter</a></p>'
        : "") +

      /* LA MÉTHODE DE PAIEMENT D'ABORD, comme la DA — quand on paie en
         ligne. Sinon la commande part sur WhatsApp, et il n'y a rien à
         choisir. */
      (enLigne ? blocMethode(c, parFeexpay) : "") +

      '<div class="carte">' +
        '<div class="co-adresse-tete">' +
          '<div class="carte-titre" style="margin:0">' + (parLePoint ? "Vos coordonnées" : "Adresse de livraison") +
            "</div>" +
          (connu ? '<button type="button" class="lien-texte co-modifier" id="co-modifier">Modifier</button>' : "") +
        "</div>" +
        (connu
          ? '<div class="co-resume" id="co-resume">' +
              "<strong>" + Utils.echapper(c.nom) + "</strong>" +
              "<span>" + Utils.echapper(Compte.telAffichage(c.tel, c.indicatif)) + "</span>" +
              (parLePoint ? "" : "<span>" + Utils.echapper(c.adresse) + "</span>") +
            "</div>"
          : "") +
        '<div class="co-formulaire" id="co-formulaire"' + (connu ? " hidden" : "") + ">" +
          '<div class="champ"><label for="co-nom">Votre nom</label>' +
            '<input id="co-nom" type="text" autocomplete="name" placeholder="Nom et prénom" value="' +
              Utils.echapper(c.nom) + '"></div>' +
          '<div class="champ"><label for="co-tel">Téléphone</label>' +
            '<div class="champ-tel">' +
              '<input id="co-indicatif" type="tel" inputmode="numeric" aria-label="Indicatif" value="' +
                Utils.echapper(c.indicatif) + '">' +
              '<input id="co-tel" type="tel" inputmode="tel" autocomplete="tel" ' +
                'placeholder="97 00 00 00" value="' + Utils.echapper(c.tel) + '">' +
            "</div>" +
            '<p class="aide" style="margin:6px 0 0">C\'est à ce numéro que la boutique vous ' +
              "rappellera pour la livraison.</p></div>" +
          (parLePoint ? "" :
          '<div class="champ"><label for="co-adresse">Adresse de livraison</label>' +
            '<input id="co-adresse" type="text" autocomplete="street-address" ' +
              'placeholder="Quartier, repère… ou « je viens retirer »" value="' +
              Utils.echapper(c.adresse) + '"></div>') +
        "</div>" +
        '<div class="champ" style="margin:14px 0 0"><label for="co-note">Un mot pour la boutique ' +
          "<small>(facultatif)</small></label>" +
          '<textarea id="co-note" rows="2" placeholder="Précisions sur la couleur, la taille…"></textarea></div>' +
      "</div>" +

      /* (3.64.0) OÙ LIVRER, quand la livraison se compte au kilomètre :
         la position est obligatoire — sans elle, ni distance ni frais. */
      (enLigne && Paiement.livraisonAuKm() ? blocOuLivrer(devise) : "") +

      /* LE CODE PROMO N'A DE SENS QUE SI BIZZOO ENCAISSE. Quand le
         paiement en ligne est fermé, la commande part directement chez
         chaque boutique par WhatsApp : aucune commande n'est créée en
         base, BIZZOO ne touche rien, et il n'y a donc aucune marge sur
         laquelle prendre une remise.

         Montrer le champ quand même serait pire que de ne rien offrir :
         le client verrait 18 000 à l'écran puis enverrait un message
         disant 20 000. C'est exactement l'écart que tout ce travail
         cherche à rendre impossible.

         ET PAS POUR UN REVENDEUR : il achète déjà au prix BIZZOO, et la
         base refuserait le code. Lui montrer le champ, c'était l'inviter
         à taper un code pour se le voir refuser. */
      (enLigne && !Catalogue.auxPrixRevendeur()
        ? '<div class="carte" id="co-promo">' +
        '<div class="champ" style="margin:0">' +
          '<label for="co-code">Code promo <small>(si vous en avez un)</small></label>' +
          '<div class="co-code-ligne">' +
            '<input id="co-code" type="text" autocomplete="off" ' +
              'autocapitalize="characters" placeholder="Votre code">' +
            '<button type="button" class="btn btn-clair" id="co-code-appliquer">' +
              "Appliquer</button>" +
          "</div>" +
          '<div id="co-code-reponse"></div>' +
        "</div>" +
      "</div>"
        : "") +

      '<div class="carte pa-total">' +
        '<div id="co-lignes-total">' + htmlTotal(devise, enLigne) + "</div>" +
        (enLigne && !parFeexpay && Paiement.bacASable()
          ? '<div class="pa-essai">' + UI.icone("alerte", "ic-sm") +
            "<div><strong>Paiement en mode essai.</strong> Aucun argent ne sera prélevé, " +
            "et seuls les numéros de test sont acceptés (MTN 97000000, Moov 95000000).</div></div>"
          : "") +
        '<p class="aide" style="margin:10px 0 0">' +
          (enLigne
            ? (parFeexpay
                ? "Vous recevrez une demande de paiement sur le numéro choisi : validez-la " +
                  "avec votre code Mobile Money."
                : "Paiement Mobile Money ou carte, par KkiaPay.") +
              " Votre commande n'est transmise aux boutiques qu'une fois le paiement confirmé." +
              /* Ce qui se paie maintenant n'est que l'acompte : le dire
                 avant le bouton, pas après le versement. */
              (Paiement.apercu(promo.remise || 0).acompte < aRegler()
                ? " Vous ne payez maintenant que l'acompte ; le reste se paie à la " +
                  "livraison par MoMoPay — pas d'espèces : votre livreur vous montrera le code."
                : "")
            : "Le paiement en ligne n'est pas encore ouvert : votre commande part directement " +
              "à chaque boutique, qui vous rappellera pour le règlement et la livraison.") +
        "</p>" +
      "</div>" +
      '<div id="co-liens"></div>';

    /* L'ACTION DU BAS : payer, en BLEU — la DA ne met l'orange que sur ce
       qui ajoute au panier et sur le passage de commande. Le montant est
       dans le bouton : ce geste-là demande de l'argent, il le dit. */
    UI.barreAction(enLigne
      ? '<button type="button" class="btn" id="co-payer">' + libellePayer(devise) + "</button>"
      : '<button type="button" class="btn btn-wa" id="co-whatsapp">' + UI.icone("whatsapp") +
          "Envoyer sur WhatsApp</button>");

    const modifier = UI.$("#co-modifier");
    if (modifier) {
      modifier.onclick = () => {
        UI.$("#co-formulaire").hidden = false;
        const resume = UI.$("#co-resume");
        if (resume) resume.hidden = true;
        modifier.hidden = true;
        UI.$("#co-nom").focus();
      };
    }

    /* Un client qu'on envoie se connecter depuis son panier doit revenir
       à son panier, pas à l'accueil : il était en train d'acheter. */
    const lien = UI.$("#co-connexion");
    if (lien) lien.addEventListener("click", () => VueCompte.revenirVers("#/commande"));

    const lire = () => ({
      nom: UI.$("#co-nom").value.trim(),
      tel: UI.$("#co-tel").value.trim(),
      indicatif: UI.$("#co-indicatif").value.trim() || "229",
      /* (3.77.0) Au kilomètre, pas de champ : l'adresse sera le lieu de
         l'épingle (voir « adresseDeLEpingle »). */
      adresse: UI.$("#co-adresse") ? UI.$("#co-adresse").value.trim() : (c.adresse || ""),
      note: UI.$("#co-note").value.trim(),
    });

    /* Le numéro qui paie, et l'opérateur choisi. Ils ne sont là qu'avec
       FeexPay ; ailleurs on renvoie de quoi ne rien casser. */
    const lirePaiement = lireMobileMoney;

    if (parFeexpay) brancherMobileMoney();

    function verifier(client) {
      if (!/\d{6}/.test(Utils.normaliserTel(client.tel))) {
        UI.toast("Indiquez un numéro de téléphone pour vous joindre", "err");
        UI.$("#co-tel").focus();
        return false;
      }
      return true;
    }

    const boutonWa = UI.$("#co-whatsapp");
    if (boutonWa) {
      boutonWa.onclick = async () => {
        const client = lire();
        if (!verifier(client)) return;
        garderCoordonnees(client);
        /* (3.70.0) Une dernière vérification : si le paiement en ligne est
           ouvert, la commande se paie ici — pas par WhatsApp. */
        boutonWa.disabled = true;
        try { await Paiement.charger({ garder: true }); } catch (_) { /* on garde ce qu'on a */ }
        boutonWa.disabled = false;
        if (Paiement.disponible()) {
          UI.toast("Le paiement en ligne est ouvert : vous pouvez payer votre commande ici.", "ok");
          commander(vue);
          return;
        }
        const groupes = Panier.parBoutique();
        UI.$("#co-liens").innerHTML =
          '<div class="carte">' +
            '<div class="carte-titre">Envoyez votre commande</div>' +
            '<p class="aide" style="margin:0 0 12px">Une boutique, un message : chacune ne reçoit ' +
              "que ce qui la concerne.</p>" +
            '<div class="btn-rangee">' + boutonsWhatsApp(groupes, client, "") + "</div>" +
          "</div>";
        UI.$("#co-liens").scrollIntoView({ behavior: "smooth", block: "nearest" });
      };
    }

    const boutonPayer = UI.$("#co-payer");
    if (boutonPayer) {
      boutonPayer.onclick = () =>
        lancerPaiement(boutonPayer, lire, verifier, parFeexpay ? lirePaiement : null);
    }

    brancherCode(vue, devise, boutonPayer);
    if (enLigne && Paiement.livraisonAuKm()) brancherOuLivrer(vue, devise, boutonPayer);

    /* Les réglages déjà connus se relisent à côté : si le taux a changé
       entre-temps, le total et le bouton suivent. Une relecture qui échoue
       garde ce qui était connu. */
    /* (3.70.0) MÊME PAIEMENT « FERMÉ », on relit : il a pu s'ouvrir
       depuis l'ouverture de l'application (ou la lecture d'alors a pu
       échouer). Ouvert ou fermé entre-temps : l'écran se redessine. */
    if (reglagesConnus) {
      Paiement.charger({ garder: true }).then(() => {
        if (location.hash !== "#/commande") return;
        if (Paiement.disponible() !== enLigne) { commander(vue); return; }
        if (enLigne && Paiement.tauxAcompte() !== tauxLu) rafraichirTotal(vue, devise, boutonPayer);
      }).catch(() => { /* on garde ce qu'on a */ });
    }
  }

  /* (3.79.0) Les articles du panier qu'on ne peut pas commander en ce
     moment, regroupés par boutique ou vendeur fermé. */
  function fermeturesDuPanier() {
    const vus = new Map();
    for (const l of Panier.lignes()) {
      const f = l.produit && Catalogue.fermeture(l.produit);
      if (!f) continue;
      const cle = f.qui + ":" + f.nom;
      if (!vus.has(cle)) vus.set(cle, Object.assign({ articles: [] }, f));
      vus.get(cle).articles.push(l.produit.nom);
    }
    return [...vus.values()];
  }
  function avertirFermetures(vue) {
    const fermes = fermeturesDuPanier();
    if (!fermes.length) return false;
    UI.entete({ titre: "Votre commande", retour: true });
    vue.innerHTML =
      '<div class="carte pa-avertissement" id="co-fermees">' + UI.icone("horloge", "ic-sm") +
        "<div><strong>" + (fermes.length > 1 ? "Des articles ne se commandent pas en ce moment."
                                               : "Un article ne se commande pas en ce moment.") + "</strong>" +
          fermes.map((f) => f.qui === "produit"
            ? '<p style="margin:6px 0 0"><span>Pas disponible pour le moment : </span><span>« ' +
                Utils.echapper(f.nom) + " »</span>.</p>"
            : '<p style="margin:6px 0 0">' + (f.qui === "vendeur" ? "<span>Le vendeur </span>" : "<span>La boutique </span>") +
              "<strong>" + Utils.echapper(f.nom) + "</strong>" +
              (f.qui === "vendeur" ? "<span> est fermé</span>" : "<span> est fermée</span>") +
              (f.quand ? (f.qui === "vendeur" ? "<span> — il ouvre </span>" : "<span> — elle ouvre </span>") +
                UI.quand(f.quand) : "") +
              " : <span>" + f.articles.map((n) => "« " + Utils.echapper(n) + " »").join(", ") + "</span>.</p>").join("") +
          '<p style="margin:8px 0 0">Vos articles restent dans le panier. Commandez à la réouverture, ou retirez-les ' +
            "pour commander le reste maintenant.</p>" +
        "</div>" +
      "</div>" +
      '<a class="btn" href="#/panier">' + UI.icone("retour") + "Revenir au panier</a>";
    UI.retirerAction();
    return true;
  }

  /* -----------------------------------------------------
     Où livrer (3.64.0)
     -----------------------------------------------------
     « Utiliser ma position » pose l'épingle là où est le téléphone ; on
     la déplace sur la carte — ou l'on colle un lien de carte — pour
     être livré ailleurs. Les frais suivent, en aperçu : la base les
     recalcule et les fige en créant la commande. */
  let carteOu = null;
  /* (3.70.0) La distance par la route arrive après coup : l'écran se
     redessine. Un seul écouteur à la fois, celui de l'écran ouvert. */
  let ecouteRoute = null;

  function etatOuLivrer(devise) {
    const ap = Paiement.apercu(promo.remise || 0);
    if (!ap.devis) {
      return '<div class="co-ou-etat co-ou-vide">' + UI.icone("alerte", "ic-sm") +
        "<span>Indiquez où livrer : les frais de livraison se calculent selon la distance.</span></div>";
    }
    return '<div class="co-ou-etat co-ou-ok">' + UI.icone("check", "ic-sm") +
      "<span>Livraison " + (ap.vehicule === "tricycle" ? "en tricycle" : "à moto") + " · " +
      String(ap.devis.distanceKm).replace(".", ",") + " km" +
      (ap.devis.calcul === "route" ? " par la route" : "") + " · <strong>" +
      Utils.echapper(Utils.fmtMontant(ap.devis.frais, devise)) + "</strong></span></div>";
  }

  /* (3.76.0) Le repère du client (« portail bleu… »), gardé sur ce
     téléphone d'une commande à l'autre. */
  const CLE_REPERE = "bizzoo-repere";
  function repereGarde() {
    try { return localStorage.getItem(CLE_REPERE) || ""; } catch (_) { return ""; }
  }
  function garderRepere(v) {
    try { localStorage.setItem(CLE_REPERE, String(v || "").trim().slice(0, 120)); } catch (_) { /* privée */ }
  }

  function htmlLieuOu() {
    const d = Paiement.destination();
    if (!d) return "";
    const nom = Lieu.connu(d);
    return UI.icone("lieu", "ic-sm") + "<span>Livrer à : " +
      (nom ? "<strong>" + Utils.echapper(nom) + "</strong>"
           : '<span class="aide">l\'épingle posée sur la carte</span>') + "</span>";
  }

  /**
   * (3.76.0) L'adresse que la commande portera, au kilomètre : le lieu de
   * l'épingle et le repère — plus l'adresse du compte, qui pouvait dire
   * « Ita » quand l'épingle était à Womé. (3.77.0) Sans nom de lieu (hors
   * connexion) ni repère : le point lui-même, que le livreur ouvre sur la
   * carte — jamais une adresse tapée ailleurs.
   */
  function adresseDeLEpingle() {
    const d = Paiement.destination();
    if (!d) return "";
    const nom = Lieu.connu(d);
    const repere = String((UI.$("#co-repere") || {}).value || "").trim().slice(0, 120);
    const morceaux = [nom, repere].filter(Boolean);
    return morceaux.length ? morceaux.join(" — ")
      : "Point sur la carte (" + Number(d.latitude).toFixed(5) + ", " + Number(d.longitude).toFixed(5) + ")";
  }

  function blocOuLivrer(devise) {
    return (
      '<div class="carte co-ou" id="co-ou">' +
        '<div class="carte-titre">Où livrer ?</div>' +
        '<div id="co-ou-etat">' + etatOuLivrer(devise) + "</div>" +
        /* (3.76.0) Le nom du lieu de l'épingle : c'est l'adresse que la
           commande portera, et que le livreur lira sur son bon. */
        '<p class="co-ou-lieu" id="co-ou-lieu"' + (Paiement.destination() ? "" : " hidden") + ">" +
          htmlLieuOu() + "</p>" +
        '<div class="btn-rangee">' +
          '<button type="button" class="btn btn-clair" id="co-ma-position">' + UI.icone("lieu", "ic-sm") +
            "Utiliser ma position</button>" +
          '<button type="button" class="btn btn-clair" id="co-sur-carte">Choisir sur la carte</button>' +
        "</div>" +
        /* (3.76.0) Un lieu par son nom : « Tempé », et l'épingle y va. */
        '<div id="co-ou-chercher"></div>' +
        '<div class="co-carte" id="co-carte"' + (Paiement.destination() ? "" : " hidden") + "></div>" +
        '<p class="aide" style="margin:8px 0 0">Livré ailleurs ? Déplacez l\'épingle, touchez la carte, ' +
          "ou collez un lien de carte :</p>" +
        '<input id="co-ou-lien" type="text" inputmode="url" autocomplete="off" ' +
          'placeholder="Lien Google Maps ou coordonnées" style="margin-top:6px">' +
        '<div class="champ" style="margin:12px 0 0"><label for="co-repere">Un repère pour le livreur ' +
          "<small>(facultatif)</small></label>" +
          '<input id="co-repere" type="text" maxlength="120" autocomplete="off" ' +
            'placeholder="Ex. : portail bleu, après la pharmacie" value="' + Utils.echapper(repereGarde()) + '"></div>' +
        '<p class="aide" style="margin:6px 0 0">' + Utils.echapper(Paiement.phraseTarif(Paiement.vehiculePanier(), devise)) + "</p>" +
      "</div>"
    );
  }

  function brancherOuLivrer(vue, devise, boutonPayer) {
    const etat = UI.$("#co-ou-etat", vue);
    const zone = UI.$("#co-carte", vue);
    const ligneLieu = UI.$("#co-ou-lieu", vue);
    /* (3.76.0) Le nom du lieu suit l'épingle ; il arrive après coup. */
    const nommerOu = () => {
      if (!ligneLieu) return;
      const d = Paiement.destination();
      ligneLieu.hidden = !d;
      ligneLieu.innerHTML = htmlLieuOu();
      if (d && !Lieu.connu(d)) {
        Lieu.nommer(d).then(() => {
          const ici = Paiement.destination();
          if (ligneLieu.isConnected && ici && ici.latitude === d.latitude && ici.longitude === d.longitude) {
            ligneLieu.innerHTML = htmlLieuOu();
          }
        });
      }
    };
    const maj = () => {
      if (etat) etat.innerHTML = etatOuLivrer(devise);
      nommerOu();
      rafraichirTotal(vue, devise, boutonPayer);
    };
    if (ecouteRoute) document.removeEventListener("route:maj", ecouteRoute);
    ecouteRoute = () => { if (etat && etat.isConnected) maj(); };
    document.addEventListener("route:maj", ecouteRoute);
    const choisir = (d, recentrer) => {
      Paiement.choisirDestination(d);
      if (carteOu) carteOu.placer(d, recentrer);
      maj();
    };
    async function montrerCarte() {
      if (!zone) return;
      zone.hidden = false;
      if (carteOu) return;
      const t = Paiement.tarifs();
      try {
        carteOu = await Carte.monter(zone, {
          position: Paiement.destination(),
          centre: t ? t.point : null,
          deplace: (d) => choisir(d, false),
        });
      } catch (_) {
        zone.innerHTML = '<p class="aide" style="padding:12px">La carte ne s\'affiche pas sans connexion. ' +
          "« Utiliser ma position » marche toujours.</p>";
      }
    }
    /* Une carte d'un écran précédent ne survit pas à son écran. */
    if (carteOu) { carteOu.detruire(); carteOu = null; }
    if (Paiement.destination()) montrerCarte();
    nommerOu();

    /* (3.76.0) Chercher un lieu par son nom. */
    Lieu.monterRecherche(UI.$("#co-ou-chercher", vue), async (x) => {
      await montrerCarte();
      choisir({ latitude: x.latitude, longitude: x.longitude }, true);
    }, { id: "co-lieu-q" });
    const repere = UI.$("#co-repere", vue);
    if (repere) repere.addEventListener("change", () => garderRepere(repere.value));

    const boutonPos = UI.$("#co-ma-position", vue);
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
    const boutonCarte = UI.$("#co-sur-carte", vue);
    if (boutonCarte) {
      boutonCarte.onclick = async () => {
        await montrerCarte();
        if (!Paiement.destination()) UI.toast("Touchez la carte là où livrer");
      };
    }
    const lien = UI.$("#co-ou-lien", vue);
    if (lien) {
      lien.addEventListener("change", async () => {
        const p = Compte.positionDuLien(lien.value);
        if (!p || Math.abs(p.latitude) > 90 || Math.abs(p.longitude) > 180) {
          UI.toast("Ce lien ne contient pas de position", "err");
          return;
        }
        await montrerCarte();
        choisir(p, true);
        lien.value = "";
      });
    }
  }

  /* -----------------------------------------------------
     Le code promo
     -----------------------------------------------------
     L'application ne calcule RIEN : elle demande à la base, qui répond
     avec la fonction que la caisse appellera ensuite. C'est la même
     règle des deux côtés — sans quoi le client verrait un montant et en
     paierait un autre. */

  /** Ce que le client paiera, remise déduite. Aperçu : la base tranche. */
  /* Les frais de livraison s'ajoutent APRÈS la remise : un code promo
     ne les touche pas. */
  const aRegler = () => Paiement.apercu(promo.remise || 0).total;

  /**
   * Le récapitulatif du formulaire : le code et ce qu'il retire, puis le
   * total — et, quand un acompte s'applique, ce qui se paie MAINTENANT et
   * ce qui restera pour la livraison. L'acompte se prend sur le total
   * remise déduite, comme la base le fera.
   */
  function htmlTotal(devise, enLigne) {
    const fmt = (n) => Utils.echapper(Utils.fmtMontant(n, devise));
    const ap = Paiement.apercu(promo.remise || 0);
    const total = ap.total;
    const acompte = enLigne ? ap.acompte : total;
    const frais = ap.frais;
    return (promo.remise > 0 || frais > 0 || ap.auKm
        ? '<div class="pa-total-ligne"><span>Sous-total</span><span>' +
            fmt(Panier.total()) + "</span></div>"
        : "") +
      (promo.remise > 0
        ? '<div class="pa-total-ligne co-remise"><span>Code ' +
            Utils.echapper(promo.code) + "</span><span>− " + fmt(promo.remise) + "</span></div>"
        : "") +
      (ap.auKm
        ? ligneLivraisonKm(ap, devise, "pa-total-ligne co-frais")
        : frais > 0
        ? '<div class="pa-total-ligne co-frais"><span>Frais de livraison</span><span>' +
            fmt(frais) + "</span></div>"
        : "") +
      (acompte < total
        ? '<div class="pa-total-ligne"><span>Total de la commande</span><span>' +
            fmt(total) + "</span></div>" +
          '<div class="pa-total-ligne co-acompte"><span>À payer maintenant ' +
            "<small>" + Utils.echapper(motAcompte(ap)) + "</small></span><strong>" +
            fmt(acompte) + "</strong></div>" +
          '<div class="pa-total-ligne co-reste"><span>Reste à payer à la livraison</span><span>' +
            fmt(total - acompte) + "</span></div>" + detailBoutiques(ap, devise)
        : '<div class="pa-total-ligne"><span>Total à régler</span><strong>' +
            fmt(total) + "</strong></div>");
  }

  /** Le bouton dit ce qu'il demande : l'acompte, ou le total. */
  function libellePayer(devise) {
    const ap = Paiement.apercu(promo.remise || 0);
    const total = ap.total;
    const acompte = ap.acompte;
    return acompte < total
      ? "Payer l'acompte · " + Utils.echapper(Utils.fmtMontant(acompte, devise))
      : "Payer " + Utils.echapper(Utils.fmtMontant(total, devise));
  }

  /** Redessine le total et le bouton après un code appliqué ou retiré. */
  function rafraichirTotal(vue, devise, boutonPayer) {
    const bloc = UI.$("#co-lignes-total", vue);
    if (bloc) bloc.innerHTML = htmlTotal(devise, true);
    if (boutonPayer) boutonPayer.innerHTML = libellePayer(devise);
  }

  function brancherCode(vue, devise, boutonPayer) {
    const champ = UI.$("#co-code", vue);
    const bouton = UI.$("#co-code-appliquer", vue);
    const reponse = UI.$("#co-code-reponse", vue);
    if (!champ || !bouton || !reponse) return;

    const dire = (classe, texte) => {
      reponse.innerHTML = '<div class="' + classe + '">' + Utils.echapper(texte) + "</div>";
    };

    async function appliquer() {
      const saisi = champ.value.trim();
      if (!saisi) {
        /* Champ vidé : on retire la remise. Laisser l'ancienne en place
           afficherait un montant que la caisse ne retiendrait pas. */
        promo = { code: "", remise: 0 };
        reponse.innerHTML = "";
        rafraichirTotal(vue, devise, boutonPayer);
        return;
      }
      bouton.disabled = true;
      bouton.textContent = "…";
      try {
        const r = await Paiement.verifierCode(saisi, Panier.articles());
        if (r && r.ok) {
          promo = { code: saisi.toUpperCase(), remise: Number(r.remise) || 0 };
          dire("co-code-ok",
            "Code accepté : " + Utils.fmtMontant(promo.remise, devise) + " de moins.");
        } else {
          promo = { code: "", remise: 0 };
          dire("co-code-non", (r && r.raison) || "Ce code n'est pas valable.");
        }
      } catch (err) {
        /* La base injoignable n'est pas un code refusé : on le dit
           autrement, et on ne retire rien. */
        promo = { code: "", remise: 0 };
        dire("co-code-non", "Impossible de vérifier ce code pour l'instant.");
      }
      bouton.disabled = false;
      bouton.textContent = "Appliquer";
      rafraichirTotal(vue, devise, boutonPayer);
    }

    bouton.onclick = appliquer;
    champ.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); appliquer(); }
    });
    /* Modifier le code sans réappliquer ne doit pas laisser croire que
       l'ancienne remise tient encore. */
    champ.addEventListener("input", () => {
      if (promo.code && champ.value.trim().toUpperCase() !== promo.code) {
        promo = { code: "", remise: 0 };
        reponse.innerHTML = "";
        rafraichirTotal(vue, devise, boutonPayer);
      }
    });
  }

  /* =====================================================
     Mobile Money : l'opérateur et le numéro qui paie
     =====================================================
     Avec FeexPay il n'y a pas de fenêtre de paiement à ouvrir : la
     demande part vers un numéro, et c'est sur son téléphone que le
     client la valide. Il faut donc savoir chez qui l'envoyer. */
  /* LES VRAIS OPÉRATEURS DU BÉNIN. La maquette montre « Orange Money »,
     qui n'existe pas ici, et « Carte bancaire », que la demande FeexPay
     n'ouvre pas : on reprend son COMPOSANT — une liste de tuiles, un
     bouton radio à droite — avec ce que le client peut réellement
     choisir. Les couleurs des tuiles sont celles de la DA, pas celles
     des opérateurs : on n'emprunte pas leurs marques. */
  const OPERATEURS = [
    { cle: "MTN", nom: "MTN", teinte: "orange" },
    { cle: "MOOV", nom: "Moov", teinte: "bleu" },
    { cle: "CELTIIS", nom: "Celtiis", teinte: "nuit" },
  ];

  function ligneMethode(o, choisi, fixe) {
    return (
      '<button type="button" class="pay-methode' + (choisi ? " active" : "") + '" role="radio" ' +
        'aria-checked="' + choisi + '"' + (o.cle ? ' data-reseau="' + o.cle + '"' : "") +
        (fixe ? " disabled" : "") + ">" +
        '<span class="pay-tuile pay-tuile-' + o.teinte + '">' + UI.icone(o.icone || "telephone") + "</span>" +
        '<span class="pay-mots"><strong>' + Utils.echapper(o.nom) + "</strong>" +
          '<small>' + Utils.echapper(o.sous || "Mobile Money") + "</small></span>" +
        '<span class="pay-radio" aria-hidden="true"></span>' +
      "</button>"
    );
  }

  function blocMethode(c, parFeexpay) {
    if (!parFeexpay) {
      /* KkiaPay ouvre SA fenêtre, où le client choisit lui-même : il
         n'y a rien à choisir ici, et l'on n'en fait pas semblant. */
      return (
        '<div class="carte">' +
          '<div class="carte-titre carte-titre-bleu">Méthode de paiement</div>' +
          '<div class="pay-methodes" role="radiogroup">' +
            ligneMethode({ nom: "Mobile Money ou carte", sous: "Choisi dans la fenêtre KkiaPay",
              teinte: "orange" }, true, true) +
          "</div>" +
        "</div>"
      );
    }
    return (
      '<div class="carte co-mm">' +
        '<div class="carte-titre carte-titre-bleu">Méthode de paiement</div>' +
        choixMobileMoney(c) +
      "</div>"
    );
  }

  /** L'opérateur et le numéro qui paie : le formulaire de commande, et le
   *  reçu quand il faut réessayer. */
  function choixMobileMoney(c) {
    const suggere = Paiement.operateurDuNumero(c.tel);
    return (
      '<div class="pay-methodes" id="co-operateurs" role="radiogroup" aria-label="Opérateur">' +
        OPERATEURS.map((o) => ligneMethode(o, o.cle === suggere)).join("") +
      "</div>" +
      '<div class="champ" style="margin:14px 0 0"><label for="co-mm-tel">Numéro qui paie</label>' +
        '<input id="co-mm-tel" type="tel" inputmode="tel" placeholder="01 97 00 00 00" value="' +
          Utils.echapper(c.tel) + '">' +
        '<p class="aide co-mm-note" id="co-mm-note" hidden></p>' +
        '<p class="aide" style="margin:6px 0 0">Ce peut être un autre numéro que le vôtre — ' +
          "celui d'un proche qui règle pour vous.</p></div>"
    );
  }

  /** Ce que le client a choisi dans ce même bloc. */
  function lireMobileMoney() {
    const champ = UI.$("#co-mm-tel");
    const actif = UI.$("#co-operateurs .pay-methode.active");
    return {
      numero: champ ? champ.value.trim() : "",
      reseau: actif ? actif.dataset.reseau : "",
    };
  }

  /** L'opérateur suit le numéro : un numéro MTN tapé avec « Moov »
      choisi repasse sur MTN, et on le dit. (3.70.0) Choisir ensuite un
      autre opérateur reste possible — un numéro porté garde son préfixe —
      mais l'écran prévient. */
  function brancherMobileMoney() {
    const lignes = UI.$$("#co-operateurs .pay-methode");
    const champ = UI.$("#co-mm-tel");
    const note = UI.$("#co-mm-note");
    const dire = (texte) => {
      if (!note) return;
      note.textContent = texte;
      note.hidden = !texte;
    };
    const choisir = (ligne) => {
      for (const autre of lignes) {
        autre.classList.toggle("active", autre === ligne);
        autre.setAttribute("aria-checked", String(autre === ligne));
      }
    };
    const nom = (r) => Utils.NOM_OPERATEUR[r] || r;
    for (const ligne of lignes) {
      ligne.onclick = () => {
        choisir(ligne);
        const devine = champ ? Paiement.operateurDuNumero(champ.value) : "";
        dire(devine && devine !== ligne.dataset.reseau
          ? "Ce numéro est un numéro " + nom(devine) + ". Payez-vous vraiment avec " +
            nom(ligne.dataset.reseau) + " ?"
          : "");
        Pixel.infosPaiement(Panier.lignes(), aRegler(), Panier.devise(), ligne.dataset.reseau);
      };
    }
    if (!champ) return;
    champ.oninput = () => {
      const devine = Paiement.operateurDuNumero(champ.value);
      if (!devine) { dire(""); return; }   // pas encore complet, ou inconnu
      const actif = lignes.find((l) => l.classList.contains("active"));
      const ligne = lignes.find((l) => l.dataset.reseau === devine);
      if (!ligne) return;
      if (actif && actif !== ligne) {
        dire("Opérateur corrigé : ce numéro est un numéro " + nom(devine) + ".");
      } else {
        dire("");
      }
      choisir(ligne);
    };
  }

  /**
   * Créer la commande, ouvrir le paiement, puis ATTENDRE que la base
   * confirme. On n'annonce jamais soi-même un paiement : ce que dit le
   * téléphone n'engage personne, seule la notification de KkiaPay
   * compte.
   */
  async function lancerPaiement(bouton, lire, verifier, lirePaiement) {
    const client = lire();
    if (!verifier(client)) return;
    /* (3.79.0) Une boutique a pu fermer pendant que le client remplissait :
       on le lui dit avant de rien envoyer. */
    if (fermeturesDuPanier().length) {
      UI.toast("Une boutique vient de fermer : ses articles se commanderont à sa réouverture.", "err");
      commander(document.getElementById("vue"));
      return;
    }
    /* Connecté en ouvrant l'écran ? On s'en souvient : voir plus bas. */
    const avecCompte = typeof Compte !== "undefined" && Compte.connecte();

    /* Avec FeexPay, on vérifie AVANT de créer la commande : rien ne sert
       d'enregistrer un panier qu'on ne saura pas où faire payer. */
    let mm = null;
    if (lirePaiement) {
      mm = lirePaiement();
      if (!mm.reseau) {
        UI.toast("Choisissez votre opérateur Mobile Money", "err");
        return;
      }
      if (!/\d{6}/.test(Utils.normaliserTel(mm.numero))) {
        UI.toast("Indiquez le numéro qui va payer", "err");
        const champ = UI.$("#co-mm-tel");
        if (champ) champ.focus();
        return;
      }
    }

    /* (3.64.0) Au kilomètre, pas de commande sans savoir où livrer. */
    const ou = Paiement.livraisonAuKm() ? Paiement.destination() : null;
    if (Paiement.livraisonAuKm() && !ou) {
      UI.toast("Indiquez où livrer : touchez « Utiliser ma position »", "err");
      const bloc = UI.$("#co-ou");
      if (bloc) bloc.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    garderCoordonnees(client);
    /* (3.76.0) L'adresse de la commande est celle de l'épingle : le
       livreur va là où les frais ont été comptés. Le nom attendu au plus
       deux secondes ; sans lui, le repère ou l'adresse saisie. */
    if (ou) {
      garderRepere((UI.$("#co-repere") || {}).value || "");
      if (!Lieu.connu(ou)) {
        await Promise.race([Lieu.nommer(ou), new Promise((r) => setTimeout(r, 2000))]);
      }
      client.adresse = adresseDeLEpingle();
    }
    /* Le moyen de paiement est arrêté : celui qu'on a choisi, ou celui
       qu'on a gardé. Le module ne le dit qu'une fois par écran. */
    Pixel.infosPaiement(Panier.lignes(), aRegler(), Panier.devise(), mm ? mm.reseau : "kkiapay");

    const libelle = bouton.innerHTML;
    bouton.disabled = true;
    bouton.innerHTML = '<span class="chargement-rond"></span>Préparation…';

    /* (3.63.0) CONNECTÉ EN OUVRANT L'ÉCRAN, PLUS MAINTENANT : la session
       est tombée entre-temps — au moment de payer, ou en arrière-plan
       pendant que le client remplissait (le drapeau le dit). La commande
       ne part pas en visiteur à son insu : l'écran se redessine et le
       dit (« sessionExpiree »). */
    if (typeof Compte !== "undefined" &&
        ((avecCompte && !(await Compte.jeton())) || Compte.sessionPerdue())) {
      bouton.disabled = false;
      bouton.innerHTML = libelle;
      UI.toast("Votre session a expiré : reconnectez-vous avant de commander.", "err");
      commander(document.getElementById("vue"));
      return;
    }

    let commande;
    try {
      /* Le code part avec la commande. S'il ne vaut plus rien — expiré
         entre-temps, quota atteint — la base passe la commande SANS lui
         plutôt que de la refuser : le panier est bon, c'est le code qui
         ne l'est plus. Le récapitulatif dira ce qui a été retenu. */
      commande = await Paiement.creerCommande(client, Panier.articles(), promo.code, ou);
    } catch (err) {
      bouton.disabled = false;
      bouton.innerHTML = libelle;
      UI.toast(err.message || "La commande n'a pas pu être enregistrée", "err");
      /* LE STOCK A BOUGÉ depuis que ce téléphone a lu le catalogue : une
         autre vente est passée. On relit, et on retourne au panier, où
         les quantités se ramènent à ce qui reste — les coordonnées
         tapées sont déjà gardées. La relecture est SILENCIEUSE : sinon
         l'écran de commande se redessinait d'abord et ramenait le
         panier sans rien dire, puis « Catalogue mis à jour » recouvrait
         le refus — le client ne savait plus pourquoi il était là. */
      if (/en stock pour|n'est plus disponible|limité à \d+ par client/.test(err.message || "")) {
        try { await Catalogue.rafraichir({ silencieux: true }); } catch (_) { /* on garde ce qu'on a */ }
        location.hash = "#/panier";
      }
      return;
    }

    /* Le panier tel qu'il était : le reçu doit pouvoir s'afficher même
       si le catalogue change entre-temps. */
    Panier.memoriser({
      id: commande.id, numero: commande.numero, total: commande.total,
      devise: commande.devise, etat: commande.etat || "a_payer",
      /* L'acompte et le reste tels que la base les a fixés. Une base
         d'avant l'acompte n'en renvoie pas : la commande se paie alors en
         entier, et le reçu le dira. */
      acompte: commande.acompte, taux_acompte: commande.taux_acompte,
      reste: commande.reste,
      /* Les frais de livraison que la base a figés sur la commande. */
      frais_livraison: Number(commande.frais_livraison) || 0,
      /* (3.64.0) Le véhicule et la distance, quand elle se compte au km. */
      livraison: commande.livraison || null,
      client, boutiques: commande.boutiques || [],
    });

    bouton.innerHTML = '<span class="chargement-rond"></span>Paiement…';
    let transaction = "";
    try {
      if (mm) {
        /* FeexPay : notre serveur ouvre la demande. Ce qu'il nous rend
           n'est PAS une preuve de paiement — juste « c'est parti,
           regardez votre téléphone ». */
        await Paiement.ouvrirFeexpay({
          commande: commande.id, tel: client.tel,
          numero: mm.numero, reseau: mm.reseau,
        });
        UI.toast("Validez la demande sur votre téléphone");
      } else {
        const reponse = await Paiement.payer({
          /* L'ACOMPTE, tel que la base l'a fixé — jamais l'aperçu de
             l'écran. Un versement plus petit que ce que la base attend
             resterait « incomplet ». */
          montant: acompteDe(commande), commande: commande.id,
          nom: client.nom, tel: client.indicatif + client.tel,
        });
        transaction = reponse.transactionId || "";
      }
    } catch (err) {
      bouton.disabled = false;
      bouton.innerHTML = libelle;
      /* Un paiement abandonné n'est pas une commande perdue : elle
         attend, et le reçu propose de reprendre. */
      UI.toast(err.message || "Le paiement n'a pas abouti", "err");
      location.replace("#/commande/" + commande.id);
      return;
    }

    if (transaction) await Paiement.signalerTransaction(commande.id, transaction);
    Panier.majEtat(commande.id, "a_payer", { transaction });
    Panier.vider();
    /* Le reçu REMPLACE le formulaire dans l'historique : revenir en
       arrière depuis le reçu mène au panier, pas à un formulaire qui
       n'a plus rien à commander. */
    location.replace("#/commande/" + commande.id);
  }

  /* =====================================================
     Écran 3 — le reçu
     ===================================================== */

  /* Deux libellés par état, et ce n'est pas une coquetterie : sur le
     reçu, la phrase entière rassure — le client vient de payer et veut
     savoir où il en est. Dans la LISTE, elle déborde de sa colonne et
     passe à la ligne au milieu d'un mot. Le mot court y suffit : la
     phrase entière l'attend en ouvrant la commande. */
  const ETATS = {
    a_payer: { nom: "En attente de confirmation", court: "En attente", classe: "badge-commande" },
    payee: { nom: "Payée", court: "Payée", classe: "badge-disponible" },
    echouee: { nom: "Paiement non abouti", court: "Non abouti", classe: "badge-rupture" },
    annulee: { nom: "Annulée", court: "Annulée", classe: "badge-rupture" },
  };

  async function recu(vue, id) {
    /* Le téléphone d'abord : c'est instantané, et cela marche hors
       connexion. Un client qui rouvre le reçu qu'il vient de recevoir
       ne doit pas attendre un aller-retour réseau. */
    let commande = Panier.commande(id);
    UI.entete({ titre: "Commande", retour: true, sous: commande ? commande.numero : "" });

    /* Rien ici ? La commande a peut-être été passée depuis un AUTRE
       téléphone. C'est exactement ce que le compte doit rattraper : on
       va la demander à la base. Les règles de la base décident — un
       identifiant de commande qui n'est pas le sien ne rend rien. */
    if (!commande && typeof Compte !== "undefined" && Compte.connecte()) {
      vue.innerHTML = '<div class="chargement"><span class="chargement-rond"></span>' +
        "Lecture de la commande…</div>";
      try {
        commande = await Compte.commande(id);
      } catch (_) { /* hors connexion, ou commande d'un autre */ }
      if (commande) {
        UI.entete({ titre: "Commande", retour: true, sous: commande.numero });
      }
    }

    if (!commande) {
      vue.innerHTML = UI.vide("alerte", "Commande introuvable",
        typeof Compte !== "undefined" && Compte.connecte()
          ? "Elle n'appartient pas à ce compte, ou la connexion manque."
          : "Elle a peut-être été passée depuis un autre téléphone. " +
            "Connectez-vous pour retrouver vos commandes.",
        '<a class="btn btn-clair" href="#/">Retour à l\'accueil</a>');
      return;
    }

    /* LES RÉGLAGES D'ABORD, L'ÉCRAN ENSUITE. Tout ce qui suit dépend de
       l'agrégateur, et « Paiement.charger() » est lancé sans être attendu
       au démarrage : un client qui rouvre l'application directement sur
       son reçu — depuis un lien, ou après l'avoir fermée — arriverait ici
       avant la réponse. On retomberait alors sur l'agrégateur par défaut,
       donc sur le mauvais texte ET sur une attente jamais lancée : sa
       commande resterait « en attente de confirmation » pour toujours,
       alors que son versement, lui, est bien passé. */
    if (!Paiement.connu()) await Paiement.charger();

    /* Payée, c'est « Commande confirmée ! » qui titre l'écran, en grand :
       l'en-tête ne garde que le retour, comme sur la DA. */
    if (commande.etat === "payee") UI.entete({ titre: "", retour: true });
    dessinerRecu(vue, commande);
    brancherSuivi(vue, commande);

    /* (3.59.0) LA COPIE DU TÉLÉPHONE N'EST QU'UN PREMIER COUP D'ŒIL : on
       relit la commande en base, et si elle a bougé — une étape, un
       livreur, un paiement —, le reçu se redessine. C'est aussi ce que
       fait le suivi en direct quand la base prévient. */
    if (Panier.commande(id) && typeof Compte !== "undefined" && Compte.connecte()) {
      Compte.commande(id).then((fraiche) => {
        if (fraiche && Panier.remplacer(fraiche) && vue.isConnected &&
            location.hash === "#/commande/" + id) {
          window.dispatchEvent(new CustomEvent("bizzoo:commande", { detail: { id } }));
        }
      }).catch(() => { /* hors connexion : la copie suffit */ });
    } else if (Panier.commande(id) && commande.etat === "payee") {
      /* (3.63.0) Sans compte : les étapes arrivent par le numéro. */
      rafraichirSuiviInvite(vue, commande, id);
    }

    /* Le SAV, sous le reçu : c'est ici que le client est quand il
       constate un problème, et c'est cette commande-là qui prouve son
       achat. Le bloc ne s'ajoute qu'à une commande PAYÉE — avant, il
       n'y a rien à réclamer. */
    const sav = VueSAV.blocReçu(commande);
    if (sav) {
      vue.insertAdjacentHTML("beforeend", sav);
      VueSAV.remplirReçu(commande);
    }

    /* Quelques secondes passent entre le moment où le client valide et
       celui où l'encaissement est constaté : on patiente, on n'annonce
       pas. Avec KkiaPay, une transaction a été rendue au téléphone ;
       avec FeexPay il n'y en a aucune — c'est notre serveur qui ira
       demander, alors on attend dès que la commande est à payer.

       L'ATTENTE N'EST PAS ATTENDUE ICI. L'application dessine ses écrans
       un par un : tant que celui-ci n'avait pas rendu la main — une
       minute et demie de vérifications —, retour, « Mes commandes » ou
       l'accueil restaient sans effet, et le client se croyait enfermé
       dans le reçu. L'attente part donc à côté ; quitter l'écran
       l'arrête. */
    if (commande.etat === "a_payer") {
      if (commande.transaction || Paiement.fournisseur() === "feexpay") {
        suivrePaiement(vue, commande, id);
      } else {
        poserAttente(vue, commande, id, "arretee", {});
      }
      verifierRupture(vue, commande, id);
    }
  }

  /* (3.75.0) UNE COMMANDE EN ATTENTE DONT UN PRODUIT EST PARTI EN RUPTURE.
     La base dit lesquels ; on le montre au lieu d'un bouton « Payer » qui
     ne mènerait nulle part, et l'on propose de refaire le panier sans eux.
     Pendant une attente (le client a peut-être déjà validé), on ne touche
     pas à la carte : elle passera à la rupture si FeexPay répond « rien ». */
  async function verifierRupture(vue, commande, id) {
    if (typeof Paiement.manquants !== "function") return;
    const r = await Paiement.manquants(commande.id, commande.client && commande.client.tel);
    if (!r.manquants.length || location.hash !== "#/commande/" + id) return;
    commande._rupture = r;
    const carte = UI.$("#re-attente", vue);
    const etat = carte ? carte.dataset.etat : "";
    if (!carte || etat === "echec" || etat === "rien" || etat === "arretee") {
      poserAttente(vue, commande, id, "rupture", {});
    }
  }

  function carteRupture(commande) {
    const r = commande._rupture;
    const n = r.manquants.length;
    const liste = r.manquants.map((m) => "<li><strong>" + Utils.echapper(m.nom || "Un produit") + "</strong>" +
      (Number(m.reste) > 0 ? " — plus que " + Number(m.reste) + " en stock (" + Number(m.demande) + " commandé" +
        (Number(m.demande) > 1 ? "s" : "") + ")" : " — en rupture de stock") + "</li>").join("");
    const refaire = r.autres.length || r.manquants.some((m) => Number(m.reste) > 0);
    return '<div class="carte re-attente re-attente-echec re-rupture" id="re-attente" data-etat="rupture">' +
      '<div class="re-echec-tete">' + UI.icone("alerte", "ic-sm") + "<p><strong>Rupture de stock.</strong> " +
        (n > 1 ? "Ces produits ne sont plus disponibles" : "Ce produit n'est plus disponible") +
        " depuis votre commande : elle ne peut plus être payée. Rien n'a été débité.</p></div>" +
      '<ul class="re-rupture-liste">' + liste + "</ul>" +
      '<div class="btn-rangee re-attente-boutons">' +
        (refaire ? '<button type="button" class="btn" data-attente="refaire">Refaire mon panier sans ' +
          (n > 1 ? "ces produits" : "ce produit") + "</button>" : "") +
        '<button type="button" class="btn btn-clair" data-attente="fermer">Fermer</button>' +
      "</div>" +
      (Paiement.fournisseur() === "feexpay" ? boutonAnnuler() : "") +
      "</div>";
  }

  /** Le panier refait : les autres produits, et ce qui reste des manquants. */
  function refaireSansRupture(commande) {
    const r = commande._rupture;
    let n = 0;
    for (const a of r.autres) { Panier.ajouter(a.produit_id, Number(a.quantite) || 1); n++; }
    for (const m of r.manquants) {
      if (Number(m.reste) > 0 && m.produit_id) { Panier.ajouter(m.produit_id, Number(m.reste)); n++; }
    }
    UI.toast(n ? "Votre panier est prêt, sans les produits en rupture" : "Plus aucun produit de cette commande n'est disponible");
    location.hash = n ? "#/panier" : "#/";
  }

  /* -----------------------------------------------------
     L'attente du versement, et la main laissée au client
     -----------------------------------------------------
     Quatre états d'une même carte, sous l'en-tête du reçu :

       attente   le sablier, et « Arrêter l'attente » ;
       arretee   plus de sablier : ce qui se passera si le client a
                 été débité, « Vérifier à nouveau » et « Fermer » ;
       echec     FeexPay a répondu que le versement n'a pas abouti —
                 rien n'a été débité : on le dit, et l'on propose de
                 réessayer, ou de fermer ;
       rien      aucune demande n'est partie pour cette commande : on
                 propose de la régler.

     « Réessayer » n'apparaît qu'après un verdict de FeexPay — un refus
     ou l'absence de toute demande. Pendant une attente, une seconde
     demande ferait sonner le téléphone deux fois, et le client pourrait
     payer deux fois : c'est pour cela que le sablier répète « Ne payez
     pas une seconde fois ». */

  /** L'attente en cours (une seule à la fois) : la nouvelle arrête l'ancienne. */
  let attenteEnCours = null;

  function carteAttente(commande, etat, info) {
    /* (3.75.0) Un produit en rupture : plus de « Payer », on dit pourquoi. */
    if ((etat === "echec" || etat === "rien" || etat === "rupture" || etat === "arretee") &&
        commande._rupture && commande._rupture.manquants.length) {
      return carteRupture(commande);
    }
    const feexpay = Paiement.fournisseur() === "feexpay";
    if (etat === "attente") {
      return '<div class="carte pa-avertissement re-attente" id="re-attente" data-etat="attente">' +
        '<span class="chargement-rond"></span>' +
        '<div class="re-attente-corps"><p>' + (feexpay
          ? "Validez la demande sur votre téléphone, avec votre code Mobile Money. " +
            "Nous allons ensuite demander à FeexPay si le versement a abouti."
          : "Nous attendons la confirmation de KkiaPay. Cela prend quelques secondes.") +
          " Ne payez pas une seconde fois.</p>" +
          '<div class="re-attente-actions">' +
            '<button type="button" class="btn btn-clair" data-attente="arreter">' +
              UI.icone("fermer", "ic-sm") + "Arrêter l'attente</button>" +
          "</div>" +
        "</div></div>";
    }
    if (etat === "arretee") {
      const debut = info.motif === "tarde" ? "La confirmation tarde. "
        : info.motif === "arret" ? "Vous avez arrêté l'attente. "
        : "Le paiement n'est pas encore confirmé. ";
      return '<div class="carte pa-avertissement re-attente" id="re-attente" data-etat="arretee">' +
        UI.icone("horloge", "ic-sm") +
        '<div class="re-attente-corps"><p>' + debut +
          "Si vous avez validé la demande et que vous avez été débité, la boutique recevra " +
          "votre commande dès que " +
          (feexpay ? "FeexPay aura confirmé le versement" : "KkiaPay l'aura signalée") +
          " — vous n'avez rien à refaire. Gardez le numéro <strong>" +
          Utils.echapper(commande.numero) + "</strong>.</p>" +
          '<div class="re-attente-actions">' +
            '<button type="button" class="btn btn-clair" data-attente="verifier">' +
              UI.icone("actualiser", "ic-sm") + "Vérifier à nouveau</button>" +
            '<button type="button" class="btn btn-clair" data-attente="fermer">Fermer</button>' +
          "</div>" +
          (feexpay ? boutonAnnuler() : "") +
        "</div></div>";
    }
    /* « echec » et « rien » : FeexPay seulement. Le choix de l'opérateur
       et du numéro reprend celui du formulaire de commande. */
    const message = etat === "echec"
      ? Utils.echapper(info.erreur || "Le versement n'a pas abouti. Rien n'a été débité.")
      : "Aucune demande de paiement n'est en cours pour cette commande : rien n'est parti " +
        "sur votre téléphone. Vous pouvez la régler maintenant.";
    return '<div class="carte re-attente re-attente-echec" id="re-attente" data-etat="' + etat + '">' +
      '<div class="re-echec-tete">' + UI.icone("alerte", "ic-sm") + "<p>" + message + "</p></div>" +
      (feexpay ? choixMobileMoney(commande.client || {}) : "") +
      '<div class="btn-rangee re-attente-boutons">' +
        (feexpay
          ? '<button type="button" class="btn" data-attente="payer">' +
              (etat === "echec" ? "Réessayer le paiement" : "Payer maintenant") + "</button>"
          : "") +
        '<button type="button" class="btn btn-clair" data-attente="fermer">Fermer</button>' +
      "</div>" +
      (feexpay ? boutonAnnuler() : "") +
      "</div>";
  }

  /* (4.4.0) ANNULER UNE COMMANDE QU'ON N'A PAS PAYÉE. Un paiement refusé
     (solde insuffisant…) laissait la commande « En attente » pour
     toujours. Le bouton n'apparaît que là où rien n'est en cours chez
     l'opérateur (pas pendant le sablier) ; c'est le serveur qui tranche,
     après avoir demandé à FeexPay. */
  const boutonAnnuler = () =>
    '<button type="button" class="btn btn-danger-clair re-annuler" data-attente="annuler">' +
      UI.icone("fermer", "ic-sm") + "Annuler la commande</button>";

  /** Pose (ou remplace) la carte, et branche ses boutons. */
  function poserAttente(vue, commande, id, etat, info, controle) {
    const html = carteAttente(commande, etat, info || {});
    const ancienne = UI.$("#re-attente", vue);
    if (ancienne) {
      ancienne.outerHTML = html;
    } else {
      const entete = UI.$(".re-entete", vue);
      if (entete) entete.insertAdjacentHTML("afterend", html);
      else vue.insertAdjacentHTML("afterbegin", html);
    }
    const carte = UI.$("#re-attente", vue);
    if (!carte) return;
    if (etat === "echec" || etat === "rien") brancherMobileMoney();
    carte.addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-attente]");
      if (!b) return;
      const quoi = b.dataset.attente;
      if (quoi === "arreter") {
        if (controle) controle.arrete = true;
        poserAttente(vue, commande, id, "arretee", { motif: "arret" });
      } else if (quoi === "verifier") {
        suivrePaiement(vue, commande, id);
      } else if (quoi === "fermer") {
        carte.remove();
      } else if (quoi === "payer") {
        relancerPaiement(vue, commande, id, b);
      } else if (quoi === "annuler") {
        annulerImpayee(vue, commande, id, b);
      } else if (quoi === "refaire") {
        refaireSansRupture(commande);
      }
    });
  }

  /** Attendre la confirmation, sans jamais retenir le client sur l'écran. */
  async function suivrePaiement(vue, commande, id) {
    if (attenteEnCours) attenteEnCours.arrete = true;
    const controle = { arrete: false };
    attenteEnCours = controle;
    const ici = () => location.hash === "#/commande/" + id;
    /* Quitter le reçu arrête l'attente : elle n'a plus personne à
       prévenir, et elle continuait d'interroger FeexPay pour rien. */
    const quitter = () => { if (!ici()) controle.arrete = true; };
    window.addEventListener("hashchange", quitter);
    poserAttente(vue, commande, id, "attente", {}, controle);
    let etat = null;
    try {
      etat = await Paiement.attendreConfirmation(commande.id, commande.client.tel, 0, controle);
    } finally {
      window.removeEventListener("hashchange", quitter);
      if (attenteEnCours === controle) attenteEnCours = null;
    }
    /* Parti, ou arrêté à la main : la carte dit déjà ce qu'il faut. */
    if (controle.arrete || !ici()) return;
    if (etat && etat.echoue) {
      poserAttente(vue, commande, id, "echec", { erreur: etat.erreur });
      return;
    }
    if (etat && etat.rien) {
      poserAttente(vue, commande, id, "rien", {});
      return;
    }
    if (etat && (etat.etat !== commande.etat || etat.remarque)) {
      /* « majEtat » ne sait noter que ce que CE téléphone garde : une
         commande lue dans la base n'y figure pas, et il rend null. On
         met donc à jour l'objet qu'on a en main, et le téléphone en
         plus quand il la connaît. Sans cela, un reçu ouvert depuis un
         autre appareil se vidait à la confirmation du paiement. */
      commande.etat = etat.etat;
      commande.remarque = etat.remarque || "";
      /* Ce qui a été versé et ce qui reste, boutique par boutique : la
         base le sait maintenant pour de bon. */
      const plus = suiteDuVersement(commande, etat);
      Panier.majEtat(commande.id, etat.etat, { remarque: etat.remarque || "", ...plus });
      if (commande.etat === "payee") UI.entete({ titre: "", retour: true });
      dessinerRecu(vue, commande);
      /* Encore à payer — un versement incomplet : plus de sablier, la
         remarque de l'en-tête dit le reste. */
      if (commande.etat === "a_payer") poserAttente(vue, commande, id, "arretee", {});
      return;
    }
    poserAttente(vue, commande, id, "arretee", { motif: "tarde" });
  }

  /**
   * Reporte sur la commande ce que « suivre_commande » dit de l'argent :
   * l'acompte, le versé, le reste, et la part de chaque boutique. Rend ce
   * qu'il faut noter sur le téléphone. Une base d'avant l'acompte n'en dit
   * rien : la commande garde ce qu'elle avait.
   */
  function suiteDuVersement(commande, suivi) {
    if (!suivi) return {};
    const plus = {};
    /* (3.63.0) OÙ EN EST CHAQUE BOUTIQUE, pour une commande suivie par son
       numéro : l'étape et la confirmation, comme pour un compte. Sans
       compte, c'était le seul morceau du suivi qui manquait — les lignes
       de la commande ne se lisent qu'avec un compte. */
    const etats = suivi.etats || null;
    if (etats) {
      for (const b of commande.boutiques || []) {
        if (b && b.id in etats) {
          b.etat = (etats[b.id] && etats[b.id].etat) || "";
          b.confirme = !!(etats[b.id] && etats[b.id].confirme);
        }
      }
      plus.boutiques = commande.boutiques;
    }
    if (suivi.reste == null) return plus;
    commande.acompte = suivi.acompte;
    commande.verse = suivi.verse;
    commande.reste = suivi.reste;
    const restes = suivi.restes || {};
    for (const b of commande.boutiques || []) {
      if (b && b.id in restes) b.a_encaisser = restes[b.id];
    }
    return { ...plus, acompte: commande.acompte, verse: commande.verse, reste: commande.reste,
             boutiques: commande.boutiques };
  }

  /**
   * (3.63.0) Sans compte, le numéro suit aussi : les étapes de chaque
   * boutique arrivent par « suivre_commande », et le reçu se redessine
   * si elles ont bougé — comme la relecture d'un compte, plus haut.
   */
  async function rafraichirSuiviInvite(vue, commande, id) {
    let suivi;
    try {
      suivi = await Paiement.suivre(id, (commande.client && commande.client.tel) || "");
    } catch (_) {
      return;
    }
    if (!suivi || !suivi.etats) return;
    const photo = () => JSON.stringify((commande.boutiques || [])
      .map((b) => [b.etat || "", !!b.confirme, b.heures || null]));
    const avant = photo();
    const plus = suiteDuVersement(commande, suivi);
    /* (4.1.0) L'heure de chaque étape. Une base d'avant ne la connaît
       pas : le suivi reste alors sans heures, comme avant. */
    try {
      const heures = await Paiement.heuresSuivies(id, (commande.client && commande.client.tel) || "");
      if (heures && typeof heures === "object") {
        for (const b of commande.boutiques || []) if (b) b.heures = heures[b.id] || null;
        plus.boutiques = commande.boutiques;
      }
    } catch (_) { /* sans les heures */ }
    Panier.majEtat(id, suivi.etat || commande.etat, { remarque: suivi.remarque || "", ...plus });
    if (photo() !== avant && vue.isConnected && location.hash === "#/commande/" + id) {
      window.dispatchEvent(new CustomEvent("bizzoo:commande", { detail: { id } }));
    }
  }

  /** Une nouvelle demande, pour la même commande — après un refus seulement. */
  /** (4.4.0) Le client annule une commande non payée. */
  async function annulerImpayee(vue, commande, id, bouton) {
    if (!window.confirm("Annuler la commande " + (commande.numero || "") + " ?\n" +
        "Elle n'a pas été payée : elle disparaîtra de vos commandes.")) return;
    const libelle = bouton.innerHTML;
    bouton.disabled = true;
    bouton.innerHTML = '<span class="chargement-rond"></span>Annulation…';
    try {
      await Paiement.annulerCommande(commande.id, commande.client && commande.client.tel);
    } catch (err) {
      bouton.disabled = false;
      bouton.innerHTML = libelle;
      UI.toast(err.message || "La commande n'a pas pu être annulée", "err");
      /* Le serveur a trouvé un versement arrivé : le reçu se met à jour. */
      if (/paiement est arrivé/.test(err.message || "") && location.hash === "#/commande/" + id) {
        suivrePaiement(vue, commande, id);
      }
      return;
    }
    Panier.majEtat(commande.id, "annulee", {});
    UI.toast("Commande " + (commande.numero || "") + " annulée");
    location.replace("#/mes-commandes");
  }

  async function relancerPaiement(vue, commande, id, bouton) {
    const mm = lireMobileMoney();
    if (!mm.reseau) {
      UI.toast("Choisissez votre opérateur Mobile Money", "err");
      return;
    }
    if (!/\d{6}/.test(Utils.normaliserTel(mm.numero))) {
      UI.toast("Indiquez le numéro qui va payer", "err");
      const champ = UI.$("#co-mm-tel");
      if (champ) champ.focus();
      return;
    }
    const libelle = bouton.innerHTML;
    bouton.disabled = true;
    bouton.innerHTML = '<span class="chargement-rond"></span>Envoi de la demande…';
    try {
      await Paiement.ouvrirFeexpay({
        commande: commande.id, tel: commande.client.tel,
        numero: mm.numero, reseau: mm.reseau,
      });
    } catch (err) {
      bouton.disabled = false;
      bouton.innerHTML = libelle;
      UI.toast(err.message || "Le paiement n'a pas pu s'ouvrir", "err");
      /* (3.75.0) La fonction de paiement a trouvé un produit en rupture. */
      if (err.rupture) {
        const r = await Paiement.manquants(commande.id, commande.client && commande.client.tel);
        commande._rupture = r.manquants.length ? r : { manquants: err.manquants || [], autres: [] };
        if (commande._rupture.manquants.length) poserAttente(vue, commande, id, "rupture", {});
      }
      return;
    }
    if (location.hash !== "#/commande/" + id) return;
    UI.toast("Validez la demande sur votre téléphone");
    suivrePaiement(vue, commande, id);
  }

  /* -----------------------------------------------------
     Où en est ma commande
     -----------------------------------------------------
     Les cinq étapes que la boutique fait avancer, et — quand elle a
     déclaré avoir remis — le bouton par lequel le CLIENT le confirme.

     Ce bouton ne fait pas double emploi avec la déclaration de la
     boutique : ce sont deux paroles différentes. La boutique dit « j'ai
     remis » ; le client dit « j'ai reçu ». La base refuse à chacun de
     signer pour l'autre, et c'est tout l'intérêt — le jour d'un litige,
     il reste quelque chose à interroger. */
  /* (4.3.0) Les mots du client, comme les maquettes : « Commande
     confirmée » (le paiement est constaté) et « Livrée » — « remise » est
     le mot de la boutique. */
  const ETAPES = [
    { cle: "nouvelle", mot: "Commande confirmée" },
    { cle: "vue", mot: "Vue par la boutique" },
    { cle: "preparee", mot: "Préparée" },
    { cle: "en_livraison", mot: "En livraison" },
    { cle: "remise", mot: "Livrée" },
  ];

  /* (4.13.0) UN COLIS À FAIRE PORTER n'est ni vu ni préparé par une
     boutique : payé, il attend son livreur, qui le récupère puis le livre. */
  const ETAPES_COLIS = [
    { cle: "preparee", mot: "Course payée" },
    { cle: "en_livraison", mot: "Colis récupéré" },
    { cle: "remise", mot: "Livré" },
  ];
  const estColis = (commande) => !!commande && commande.genre_commande === "colis";

  /** « 09:36 » aujourd'hui, « 12 nov. 09:36 » un autre jour ; rien sans heure. */
  function heureEtape(quand) {
    const d = new Date(quand || "");
    if (!quand || isNaN(d.getTime())) return "";
    const h = d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    return d.toDateString() === new Date().toDateString()
      ? h
      : d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) + " " + h;
  }

  function blocSuivi(commande, g) {
    /* Une commande qui ne vient pas de la base n'a pas d'état de
       préparation : on ne montre rien plutôt que d'inventer une étape.
       Et avant le paiement, il n'y a rien à suivre. */
    if (commande.etat !== "payee" || !g.etat) return "";
    if (g.etat === "annulee") {
      return '<div class="re-suivi re-suivi-annule">' + UI.icone("fermer", "ic-sm") +
        "<span>" + (estColis(commande) ? "Cette course a été annulée."
          : "Cette boutique a annulé sa part de la commande.") + "</span></div>";
    }
    const colis = estColis(commande);
    const etapes = colis ? ETAPES_COLIS : ETAPES;
    const rang = Math.max(0, etapes.findIndex((e) => e.cle === g.etat));
    const remise = g.etat === "remise";
    const connecte = typeof Compte !== "undefined" && Compte.connecte();

    /* (4.1.0) LA FRISE DES MAQUETTES : les étapes de gauche à droite,
       reliées par un trait qui se remplit, l'étape en cours soulignée, et
       SOUS CHAQUE ÉTAPE FRANCHIE, L'HEURE où elle l'a été — telle que la
       base l'a notée. Une étape dont l'heure n'est pas connue n'en
       affiche pas : rien n'est inventé. */
    const heures = g.heures || {};
    return '<div class="re-suivi">' +
      '<ol class="re-frise">' +
      etapes.map((e, i) => {
        const h = i <= rang ? heureEtape(heures[e.cle]) : "";
        return '<li class="re-etape' + (i <= rang ? " faite" : "") + (i === rang ? " courante" : "") + '">' +
          '<span class="re-puce">' + (i <= rang ? UI.icone("check", "ic-sm") : "") + "</span>" +
          '<span class="re-etape-mot">' + Utils.echapper(e.mot) + "</span>" +
          (h ? '<span class="re-etape-heure">' + Utils.echapper(h) + "</span>" : "") +
        "</li>";
      }).join("") +
      "</ol>" +
      (remise && g.confirme
        ? '<div class="re-recu">' + UI.icone("check", "ic-sm") +
          "<span>" + (colis ? "Vous avez confirmé que le colis est bien arrivé."
            : "Vous avez confirmé avoir reçu cette commande.") + "</span></div>"
        /* (3.63.0) SANS COMPTE, PAS DE SIGNATURE : « J'ai bien reçu » est
           la parole du client, et la base ne l'accepte que d'un compte.
           On dit comment la donner plutôt que de montrer un bouton qui
           répondrait « connectez-vous ». */
        : remise && !connecte
          ? '<p class="aide" style="margin:8px 0 0">La boutique a déclaré vous avoir remis ' +
              "cette commande. Elle a été passée sans compte : entrez avec ce numéro, " +
              "retrouvez-la dans « Mes commandes » et confirmez-y la réception.</p>"
        : remise
          ? '<button type="button" class="btn btn-clair re-confirmer" ' +
              'data-boutique="' + Utils.echapper(g.boutique.id || "") + '">' +
              UI.icone("check") + (colis ? "Le colis est bien arrivé" : "J'ai bien reçu") + "</button>" +
            '<p class="aide" style="margin:8px 0 0">' + (colis
              ? "Le livreur a déclaré avoir remis le colis. Confirmez-le pour clore la course — et " +
                "n'hésitez pas à ouvrir une réclamation si ce n'est pas le cas.</p>"
              : "La boutique a déclaré vous avoir " +
              "remis cette commande. Confirmez-le pour clore de votre côté — et " +
              "n'hésitez pas à ouvrir une réclamation si ce n'est pas le cas.</p>")
          : "") +
    "</div>";
  }

  /** Brancher les boutons « J'ai bien reçu » du reçu. */
  function brancherSuivi(vue, commande) {
    for (const b of UI.$$(".re-confirmer", vue)) {
      b.onclick = async () => {
        b.disabled = true;
        try {
          await Compte.confirmerReception(commande.id, b.dataset.boutique);
          UI.toast("Merci, c'est noté.");
          /* On relit la commande plutôt que de cocher à l'écran : ce
             qui s'affiche doit venir de la base, comme le reste. */
          location.reload();
        } catch (err) {
          /* La base explique pourquoi — « rien à confirmer ici » quand
             la boutique n'a encore rien déclaré. On la cite. */
          UI.toast(err.message, "err");
          b.disabled = false;
        }
      };
    }
  }

  /* Les confettis de la DA : des points bleus et orange semés autour de
     la coche. Posés une fois, immobiles — une fête qui s'agite sur un
     reçu fatiguerait vite, et coûterait de la batterie pour rien. */
  function confettis() {
    const points = [
      [-58, -30, 8, "b"], [-40, -56, 5, "o"], [-8, -66, 6, "o"], [30, -58, 5, "b"],
      [56, -34, 9, "o"], [64, 4, 5, "b"], [52, 40, 6, "o"], [-62, 18, 6, "o"],
      [-50, 48, 9, "b"], [-14, 64, 5, "o"], [22, 62, 7, "b"],
    ];
    return '<span class="re-confettis" aria-hidden="true">' + points.map(([x, y, d, c]) =>
      '<i class="re-confetti-' + c + '" style="transform:translate(' + x + "px," + y + "px);width:" +
        d + "px;height:" + d + 'px"></i>').join("") + "</span>";
  }

  function dessinerRecu(vue, commande) {
    const etat = ETATS[commande.etat] || ETATS.a_payer;
    const payee = commande.etat === "payee";
    /* L'ACOMPTE ET LE RESTE. Payée par son acompte, la commande n'est pas
       soldée : « Payée » laisserait croire au client qu'il ne doit plus
       rien, et le livreur arriverait avec une somme à réclamer. */
    const acompte = acompteDe(commande);
    const reste = resteDe(commande);
    const avecAcompte = acompte < commande.total || reste > 0;
    const fmt = (n) => Utils.echapper(Utils.fmtMontant(n, commande.devise));
    const groupes = (commande.boutiques || []).map((b) => ({
      boutique: Catalogue.boutiques().find((x) => x.id === b.id) ||
        { id: b.id, nom: b.nom, whatsapp: b.whatsapp, indicatif: b.indicatif, tel: "" },
      montant: b.montant,
      /* Ce que CETTE boutique encaissera à la livraison. */
      aEncaisser: Math.max(0, Number(b.a_encaisser) || 0),
      /* Où en est CETTE boutique, et si le client a déjà confirmé. Les
         deux viennent de la base ; une commande qui ne vit que sur le
         téléphone n'en sait rien, et l'écran ne montre alors pas le
         suivi plutôt que d'inventer une étape. */
      etat: b.etat || "",
      confirme: !!b.confirme,
      /* (4.1.0) L'heure de chaque étape, quand la base l'a notée. */
      heures: b.heures || null,
      lignes: (b.lignes || []).map((l) => ({
        produit: { nom: l.nom, code: l.code || "", reference: l.reference, prix: l.prix },
        quantite: l.quantite,
      })),
    }));

    /* « COMMANDE CONFIRMÉE ! », L'ÉCRAN DE LA DA — mais seulement quand
       c'est VRAI. Tant que la base n'a pas constaté le versement, c'est
       « paiement en cours » : afficher la coche avant, ce serait annoncer
       une commande que les boutiques n'ont peut-être jamais reçue. */
    const connecte = typeof Compte !== "undefined" && Compte.connecte();
    /* (4.13.0) Un colis à faire porter : le reçu parle de la course, pas
       d'une boutique. */
    const colis = estColis(commande);
    const fiche = (colis && commande.colis_fiche) || {};
    const heros = payee && colis
      ? '<section class="re-heros" aria-live="polite">' +
          '<div class="re-heros-rond">' + confettis() + UI.icone("check") + "</div>" +
          "<h2>Course confirmée !</h2>" +
          "<p>Votre demande est proposée aux livreurs BIZZOO. Vous serez prévenu dès qu'un livreur " +
            "la prend, puis à chaque étape, jusqu'à la livraison.</p>" +
          '<a class="btn" href="#/mes-commandes">Voir mes commandes</a>' +
          '<a class="btn btn-clair" href="#/">Retour à l\'accueil</a>' +
        "</section>"
      : payee
      ? '<section class="re-heros" aria-live="polite">' +
          '<div class="re-heros-rond">' + confettis() + UI.icone("check") + "</div>" +
          "<h2>Commande confirmée !</h2>" +
          /* PAS D'E-MAIL : la maquette en promet un, BIZZOO n'en envoie
             pas. Ce que le client recevra vraiment, c'est une
             notification à chaque étape — s'il a un compte. */
          "<p>Merci pour votre commande. " + (connecte
            ? "Vous serez prévenu à chaque étape, jusqu'à la livraison."
            : "Gardez le numéro <strong>" + Utils.echapper(commande.numero) +
              "</strong> : c'est lui qui vous permet de la suivre.") +
            (reste > 0
              ? " Le reste, <strong>" + fmt(reste) + "</strong>, se paie à la livraison par MoMoPay " +
                "(pas d'espèces) : votre livreur vous montrera le code."
              : "") + "</p>" +
          '<a class="btn" href="#/mes-commandes">Voir mes commandes</a>' +
          '<a class="btn btn-clair" href="#/">Retour à l\'accueil</a>' +
        "</section>"
      : "";

    vue.innerHTML =
      heros +
      /* (4.16.0) Les notifications, proposées quand elles servent le plus. */
      (payee ? '<div id="re-notif"></div>' : "") +
      '<div class="carte re-entete">' +
        '<div class="re-numero">' + Utils.echapper(commande.numero) + "</div>" +
        '<span class="badge ' + etat.classe + '">' +
          Utils.echapper(payee && reste > 0 ? "Acompte payé" : etat.nom) + "</span>" +
        '<div class="re-montant">' +
          Utils.echapper(Utils.fmtMontant(commande.total, commande.devise)) + "</div>" +
        (Number(commande.frais_livraison) > 0
          ? '<div class="re-frais">' + (colis ? "Prix de la course" : "dont " + fmt(Number(commande.frais_livraison)) +
              " de frais de livraison") + motLivraison(commande.livraison) + "</div>"
          : "") +
        /* Ce qui se paie en ligne, puis à la porte. Avant le versement,
           l'acompte est « à payer » ; après, c'est ce que l'agrégateur a
           réellement reçu. */
        (avecAcompte
          ? '<div class="re-acompte">' +
              '<div class="re-acompte-ligne"><span>' +
                (payee ? "Acompte payé" : "Acompte à payer") +
                (Number(commande.taux_acompte) > 0 && Number(commande.taux_acompte) < 100
                  ? " <small>" + Number(commande.taux_acompte) + " %</small>" : "") +
                "</span><strong>" +
                fmt(payee && commande.verse != null ? commande.verse : acompte) + "</strong></div>" +
              '<div class="re-acompte-ligne re-acompte-reste"><span>Reste à payer à la livraison</span>' +
                "<strong>" + fmt(reste) + "</strong></div>" +
              /* Ce que le client a payé au livreur, quand la base le sait. */
              '<div class="re-solde" hidden></div>' +
            "</div>"
          : "") +
        (commande.remarque
          ? '<div class="pa-avertissement" style="margin-top:12px">' + UI.icone("alerte", "ic-sm") +
            "<div>" + Utils.echapper(commande.remarque) + "</div></div>"
          : "") +
      "</div>" +

      (payee
        ? '<div class="carte pa-confirme">' + UI.icone("check") +
            "<div><strong>" + (reste > 0 ? "Acompte reçu." : "Paiement confirmé.") + "</strong> " +
            (colis
              ? "Le livreur qui prend la course appelle la personne qui remet le colis, puis celle qui le reçoit. " +
                "Rien à payer à la livraison.</div></div>"
              : (groupes.length > 1
              ? "Les boutiques concernées ont reçu votre commande dans leur compte. " +
                "Elles vous rappellent au "
              : "La boutique a reçu votre commande dans son compte. Elle vous rappelle au ") +
            Utils.echapper(Compte.telAffichage(commande.client.tel, commande.client.indicatif)) +
            " pour la remise." +
            (reste > 0 ? " Le reste se paie à la livraison par MoMoPay, pas en espèces." : "") + "</div></div>")
        /* L'ATTENTE NE CONCERNE QU'UNE COMMANDE À PAYER. Le sablier
           tournait aussi sur une commande au paiement non abouti, ou
           annulée, où plus rien n'arrivera — et répétait « Ne payez pas
           une seconde fois » à qui n'avait rien payé. Le reçu pose la
           carte ; « suivrePaiement » la fait vivre. */
        : commande.etat === "a_payer" ? carteAttente(commande, "attente", {}) : "") +

      groupes.map((g) =>
        '<div class="carte pa-groupe">' +
          '<div class="pa-groupe-titre">' + UI.icone(colis ? "boite" : "magasin", "ic-sm") +
            "<span>" + Utils.echapper(colis ? "Livraison de colis" : (g.boutique.nom || "Boutique")) + "</span></div>" +
          (colis ? trajetColis(fiche, commande) : g.lignes.map((l) =>
            '<div class="re-ligne"><span>' + Utils.echapper(l.produit.nom) +
              ((l.accompagnements || []).length
                ? " " + Utils.echapper("+ " + l.accompagnements.map((a) => a.quantite + " " + a.nom).join(" + "))
                : "") +
              (l.produit.code
                ? ' <small class="re-code">code ' + Utils.echapper(l.produit.code) + "</small>"
                : "") +
              ' <small>× ' + l.quantite + "</small></span><strong>" +
              Utils.echapper(Utils.fmtMontant((l.prixUnitaire || l.produit.prix) * l.quantite, commande.devise)) +
            "</strong></div>").join("") +
          '<div class="pa-sous-total"><span>Sous-total</span><strong>' +
            Utils.echapper(Utils.fmtMontant(g.montant, commande.devise)) + "</strong></div>") +
          /* Plusieurs boutiques livrent chacune leur part : chacune
             encaisse la sienne, et le client doit savoir combien donner
             à qui. */
          (groupes.length > 1 && g.aEncaisser > 0
            ? '<div class="pa-sous-total re-a-livrer"><span>À payer à sa livraison</span><strong>' +
                fmt(g.aEncaisser) + "</strong></div>"
            : "") +
          blocSuivi(commande, g) +
          /* Le reste payé à cette boutique, rempli quand la base répond. */
          (payee && reste > 0
            ? '<div class="re-encaisse" data-encaisse-pour="' + Utils.echapper(g.boutique.id || "") +
                '" hidden></div>'
            : "") +
          /* La place du livreur, remplie quand la base répond. */
          (payee
            ? '<div class="re-livreur" data-livreur-pour="' + Utils.echapper(g.boutique.id || "") +
                '" hidden></div>'
            : "") +
        "</div>").join("") +

      (payee && !colis
        ? '<div class="carte">' +
            '<div class="carte-titre">Prévenir la boutique</div>' +
            '<p class="aide" style="margin:0 0 12px">Facultatif : elle a déjà votre commande. ' +
              "Un message WhatsApp accélère souvent la préparation.</p>" +
            '<div class="btn-rangee">' +
              boutonsWhatsApp(groupes, commande.client, commande.numero) + "</div>" +
          "</div>"
        : "") +

      /* Payée, les deux boutons sont déjà en tête, sous la coche. */
      (payee ? "" :
        '<div class="carte">' +
          '<div class="btn-rangee">' +
            '<a class="btn btn-clair" href="#/mes-commandes">' + UI.icone("boite") +
              "Mes commandes</a>" +
            '<a class="btn btn-clair" href="#/">' + (colis ? "Retour à l'accueil" : "Continuer mes achats") + "</a>" +
          "</div>" +
        "</div>");
    if (payee && typeof Visiteur !== "undefined") Visiteur.inviterRecu(UI.$("#re-notif", vue), commande);
    if (payee) remplirLivreurs(vue, commande);
    if (payee && reste > 0) remplirEncaissements(vue, commande);
  }

  /** (4.13.0) Le trajet d'un colis : où il se récupère, à qui il va. */
  function trajetColis(fiche, commande) {
    const point = (titre, x) => {
      if (!x) return "";
      const tel = x.tel ? Compte.telAffichage(x.tel, x.indicatif || "229") : "";
      return '<div class="re-colis-point"><small>' + Utils.echapper(titre) + "</small>" +
        "<strong>" + Utils.echapper(x.nom || "") + "</strong>" +
        "<span>" + Utils.echapper([x.adresse || "", tel].filter(Boolean).join(" — ")) + "</span></div>";
    };
    return '<div class="re-colis">' +
      point("Récupérer chez", fiche.retrait) +
      point("Livrer à", fiche.destinataire) +
      (fiche.description
        ? '<div class="re-colis-point"><small>Colis</small><span>' + Utils.echapper(fiche.description) + "</span></div>"
        : "") +
    "</div>";
  }

  /* -----------------------------------------------------
     Le reste payé à la livraison (3.59.0)
     -----------------------------------------------------
     Le livreur déclare ce qu'il a encaissé en remettant le colis. Le
     client le retrouve ici : combien, à qui, comment, quand — et
     « Commande soldée » quand tout est payé. S'il n'a pas payé ce que
     dit le livreur, « Ce n'est pas exact » prévient la boutique et
     BIZZOO. Une base d'avant ne dit rien : rien ne s'affiche. */
  async function remplirEncaissements(vue, commande) {
    let suivi;
    try {
      suivi = await Paiement.suivre(commande.id, (commande.client && commande.client.tel) || "");
    } catch (_) {
      return;
    }
    const encaissements = (suivi && suivi.encaissements) || {};
    const ids = Object.keys(encaissements);
    if (!ids.length || !vue.isConnected) return;
    const fmt = (n) => Utils.echapper(Utils.fmtMontant(Number(n) || 0, commande.devise));
    const MODES = { especes: "en espèces", mobile_money: "par MoMoPay" };

    for (const id of ids) {
      const e = encaissements[id] || {};
      const zone = UI.$$("[data-encaisse-pour]", vue).find((z) => z.dataset.encaissePour === id);
      if (!zone || !(Number(e.montant) > 0)) continue;
      zone.innerHTML =
        '<div class="re-encaisse-tete">' + UI.icone("check", "ic-sm") +
          "<div><small>Payé à la livraison</small><strong>" + fmt(e.montant) + "</strong>" +
          "<span>" + Utils.echapper([e.livreur ? "à " + e.livreur : "", MODES[e.mode] || "",
            e.encaisse_le ? "le " + Utils.fmtDateHeure(e.encaisse_le) : ""].filter(Boolean).join(", ")) +
          "</span></div></div>" +
        (e.conteste
          ? '<p class="aide re-encaisse-signale">Vous avez signalé un problème : la boutique et BIZZOO ' +
            "sont prévenus.</p>"
          : '<button type="button" class="btn-lien re-contester">Ce n\'est pas exact</button>' +
            '<div class="re-contester-zone" hidden>' +
              '<label class="aide" for="re-motif-' + Utils.echapper(id) + '">Qu\'est-ce qui ne va pas ?</label>' +
              '<textarea id="re-motif-' + Utils.echapper(id) + '" rows="2" maxlength="300" ' +
                'placeholder="Exemple : j\'ai payé 5 000 seulement"></textarea>' +
              '<button type="button" class="btn btn-clair re-contester-envoyer">Signaler</button>' +
            "</div>");
      zone.hidden = false;
      const ouvrir = UI.$(".re-contester", zone);
      if (ouvrir) {
        ouvrir.onclick = () => {
          UI.$(".re-contester-zone", zone).hidden = false;
          ouvrir.hidden = true;
        };
        const envoyer = UI.$(".re-contester-envoyer", zone);
        envoyer.onclick = async () => {
          envoyer.disabled = true;
          try {
            await Paiement.contester(commande.id, id, UI.$("textarea", zone).value,
              (commande.client && commande.client.tel) || "");
            UI.toast("C'est signalé : la boutique et BIZZOO sont prévenus.");
            remplirEncaissements(vue, commande);
          } catch (err) {
            UI.toast(err.message, "err");
            envoyer.disabled = false;
          }
        };
      }
    }

    /* L'en-tête : ce qui a été payé à la porte, et « soldée » quand il ne
       reste plus rien. */
    const paye = Number(suivi.paye_livraison) || 0;
    const reste = Math.max(0, Number(suivi.reste) || 0);
    const solde = UI.$(".re-solde", vue);
    if (solde && paye > 0) {
      solde.innerHTML = '<div class="re-acompte-ligne re-paye"><span>Payé à la livraison</span><strong>' +
        fmt(paye) + "</strong></div>" +
        (paye >= reste
          ? '<div class="re-soldee">' + UI.icone("check", "ic-sm") + "Commande soldée</div>"
          : '<div class="re-acompte-ligne"><span>Encore dû</span><strong>' + fmt(reste - paye) +
            "</strong></div>");
      solde.hidden = false;
      const ligneReste = UI.$(".re-acompte-reste", vue);
      /* (4.3.0) « re-reste-barre », et plus « re-barre » : ce nom était
         déjà celui de la barre de suivi de « Mes commandes », dont il
         barrait et pâlissait tous les mots. */
      if (ligneReste) ligneReste.classList.add("re-reste-barre");
      if (paye >= reste) {
        const badge = UI.$(".re-entete .badge", vue);
        if (badge) { badge.textContent = "Soldée"; badge.className = "badge badge-ok"; }
      }
    }
  }

  /* -----------------------------------------------------
     Qui vous livre
     -----------------------------------------------------
     Le livreur à qui la boutique a confié sa part : son nom, et de quoi
     l'appeler ou lui écrire sur WhatsApp. La base ne le dit qu'au client
     de la commande, une fois la course ACCEPTÉE par le livreur (« Reçu », 3.59.0),
     et jusqu'à ce qu'il confirme l'avoir reçue. Rien à montrer, ou une base qui ne connaît
     pas encore la question : la place reste vide, sans un mot. */
  async function remplirLivreurs(vue, commande) {
    let liste;
    try {
      liste = await Paiement.livreurs(commande.id, (commande.client && commande.client.tel) || "");
    } catch (_) {
      return;
    }
    /* (3.72.0) Une commande groupée n'a qu'un livreur : il se présente une
       fois, les autres boutiques renvoient à lui. */
    const vus = new Set();
    for (const l of Array.isArray(liste) ? liste : []) {
      const zone = UI.$$("[data-livreur-pour]", vue)
        .find((z) => z.dataset.livreurPour === String(l.boutique_id || ""));
      if (!zone) continue;
      const nom = String(l.nom || "").trim() || "Votre livreur";
      const tel = String(l.telephone || "").trim();
      const qui = nom + "|" + tel;
      if (vus.has(qui)) {
        zone.innerHTML = '<p class="aide re-livreur-meme" style="margin:0">' + UI.icone("compte", "ic-sm") +
          " Le même livreur, " + Utils.echapper(nom) + ", apporte toute la commande.</p>";
        zone.hidden = false;
        continue;
      }
      vus.add(qui);
      const indicatif = String(l.indicatif || "229");
      const appel = tel ? Utils.lienTel(tel, indicatif) : "";
      const message = "Bonjour " + nom + ", je suis le client de la commande " +
        (commande.numero || "") + ". ";
      const wa = tel ? Utils.lienWhatsApp(tel, message, indicatif) : "";
      zone.innerHTML =
        '<div class="re-livreur-tete">' + UI.icone("compte", "ic-sm") +
          "<div><small>Votre livreur</small><strong>" + Utils.echapper(nom) + "</strong>" +
          (tel ? "<span>" + Utils.echapper(Compte.telAffichage(tel, indicatif)) + "</span>" : "") +
          "</div></div>" +
        (appel || wa
          ? '<div class="btn-rangee re-livreur-actions">' +
              (appel ? '<a class="btn btn-clair" href="' + Utils.echapper(appel) + '">' +
                UI.icone("tel") + "Appeler</a>" : "") +
              (wa ? '<a class="btn btn-wa" href="' + Utils.echapper(wa) +
                '" target="_blank" rel="noopener">' + UI.icone("whatsapp") + "WhatsApp</a>" : "") +
            "</div>"
          : '<p class="aide" style="margin:8px 0 0">Son numéro n\'est pas encore enregistré : ' +
            "la boutique peut vous mettre en relation.</p>");
      zone.hidden = false;
    }
  }

  /* =====================================================
     Écran 4 — mes commandes
     ===================================================== */

  /** Une commande, en résumé, dans la liste. */
  function resumeHtml(c) {
    /* OÙ EN EST LE COLIS PASSE AVANT L'ÉTAT DU PAIEMENT. Une commande
       payée affichait « Payée » pour toujours : préparée, partie,
       remise — rien ne bougeait dans la liste, et le client rouvrait
       le reçu ou appelait la boutique pour savoir.

       Tant qu'elle n'est pas payée, il n'y a rien à suivre : c'est
       alors le paiement qui parle, comme avant. */
    const suivi = (typeof Compte !== "undefined" && Compte.statutLivraison)
      ? Compte.statutLivraison(c) : null;
    const etat = suivi
      ? { court: suivi.mot, nom: suivi.mot, classe: suivi.classe }
      /* Payée par son acompte, sans suivi de la base — une commande que
         ce téléphone garde : « Payée » laisserait croire qu'elle est
         soldée. */
      : c.etat === "payee" && resteDe(c) > 0
        ? { court: "Acompte payé", nom: "Acompte payé", classe: ETATS.payee.classe }
        : (ETATS[c.etat] || ETATS.a_payer);
    return '<a class="carte re-resume" href="#/commande/' + Utils.echapper(c.id) + '">' +
      '<div class="re-resume-ligne">' +
      "<div><div class=\"re-resume-numero\">" + Utils.echapper(c.numero) +
        /* Une commande que la base ne connaît pas encore : elle ne vit
           que sur ce téléphone. Le dire permet de comprendre ce qu'un
           numéro vérifié irait rechercher. */
        (c.depuisLaBase ? "" :
          ' <span class="badge badge-local">' + UI.icone("telephone", "ic-sm") +
          "Ce téléphone</span>") +
      "</div>" +
      '<div class="re-resume-date">' +
        Utils.echapper(Utils.fmtDateHeure(new Date(c.gardeeLe || Date.now()).toISOString())) +
      "</div></div>" +
      '<div style="text-align:right">' +
        "<div><strong>" + Utils.echapper(Utils.fmtMontant(c.total, c.devise)) + "</strong></div>" +
        /* Le reste à la livraison, tant qu'elle n'a pas eu lieu. */
        (c.etat === "payee" && resteDe(c) > 0 && !(suivi && suivi.niveau >= 4)
          ? '<div class="re-resume-reste">reste ' +
              Utils.echapper(Utils.fmtMontant(resteDe(c), c.devise)) + " à la livraison</div>"
          : "") +
        '<span class="badge ' + etat.classe + '">' +
          Utils.echapper(etat.court || etat.nom) + "</span>" +
      "</div></div>" +
      barreSuivi(suivi, c) +
    "</a>";
  }

  /* ---------- Confirmer la réception, depuis la liste ----------

     La boutique a déclaré « remis ». Il manque la parole du CLIENT, et
     elle ne se donnait qu'en ouvrant le reçu — un écran de plus pour
     un seul bouton, et beaucoup ne l'ouvraient jamais. Le bouton
     apparaît donc là où le client voit « Livré ».

     DEUX PAROLES, PAS UNE. La boutique dit « j'ai remis », le client
     dit « j'ai reçu ». La base refuse à chacun de signer pour l'autre,
     et c'est ce qui laisse quelque chose à interroger le jour d'un
     litige. Le bouton ne double donc pas la déclaration de la
     boutique : il en ajoute une autre.

     UNE COMMANDE PEUT TRAVERSER PLUSIEURS BOUTIQUES. Le statut ne dit
     « Livré » que lorsque TOUTES ont remis : confirmer ici vaut donc
     pour toutes celles qui attendent encore, et c'est bien ce que le
     client veut dire — « j'ai tout reçu ». */
  function boutonRecu(c) {
    /* (3.63.0) Sans compte, la base n'accepte pas la confirmation : le
       reçu explique comment la donner (voir « blocSuivi »). */
    if (!(typeof Compte !== "undefined" && Compte.connecte())) return "";
    const aConfirmer = (c.boutiques || [])
      .filter((g) => g && g.etat === "remise" && !g.confirme);
    if (!aConfirmer.length) return "";
    return (
      '<button type="button" class="btn btn-clair re-recu-btn" data-recu="' +
        Utils.echapper(c.id) + '">' + UI.icone("check", "ic-sm") +
        "J'ai bien reçu" +
        (aConfirmer.length > 1
          ? " (" + aConfirmer.length + " boutiques)" : "") +
      "</button>"
    );
  }

  /**
   * Brancher les boutons de la liste.
   *
   * LA CARTE EST UN LIEN, et le bouton vit dedans : sans
   * « preventDefault », le toucher ouvrirait la commande et la
   * confirmation se perdrait en route. C'est la même leçon que le cœur
   * des favoris.
   */
  function brancherRecus(vue, liste) {
    for (const b of UI.$$("[data-recu]", vue)) {
      b.addEventListener("click", async (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const c = liste.find((x) => x.id === b.dataset.recu);
        if (!c) return;
        const boutiques = (c.boutiques || [])
          .filter((g) => g && g.etat === "remise" && !g.confirme);
        b.disabled = true;
        try {
          /* Une boutique après l'autre : la base signe par boutique, et
             une commande partagée en compte plusieurs. */
          for (const g of boutiques) {
            await Compte.confirmerReception(c.id, g.id);
          }
          UI.toast("Merci, c'est noté.");
          /* On relit plutôt que de cocher à l'écran : ce qui s'affiche
             doit venir de la base, comme le reste. */
          mesCommandes(vue);
        } catch (err) {
          /* La base explique pourquoi — « rien à confirmer ici » quand
             la boutique n'a encore rien déclaré. On la cite. */
          UI.toast(err.message || "Impossible pour l'instant.", "err");
          b.disabled = false;
        }
      });
    }
  }

  /* ---------- La barre de suivi, sous la commande ----------

     QUATRE PALIERS, remplis jusqu'où en est le colis. La pastille
     nomme l'étape ; la barre dit le chemin parcouru et celui qui
     reste — c'est ce qu'on veut savoir d'un coup d'œil dans une liste,
     sans ouvrir le reçu.

     Rien avant le paiement : il n'y a alors aucun chemin à montrer, et
     une barre vide sous une commande impayée se lirait comme une
     panne.

     ELLE PARLE AUSSI À QUI NE LA VOIT PAS. Une barre est une image :
     seule, elle ne dit rien à un lecteur d'écran. D'où le « role » et
     le texte qui l'accompagne — et c'est aussi ce qui la rend lisible
     quand les couleurs passent mal au soleil. */
  /* (4.3.0) L'HEURE SOUS CHAQUE PALIER FRANCHI, comme dans le reçu : pour
     qu'on sache, depuis la liste, quand la commande a été préparée et
     quand elle est partie. L'heure d'un palier est celle où la DERNIÈRE
     boutique l'a franchi — la barre suit la moins avancée. Une heure que
     la base n'a pas : rien. */
  const CLES_PALIERS = ["nouvelle", "preparee", "en_livraison", "remise"];
  function heurePalier(c, i) {
    const cle = CLES_PALIERS[i];
    const bs = ((c && c.boutiques) || []).filter((b) => b && b.etat && b.etat !== "annulee");
    if (!cle || !bs.length) return "";
    let plusTard = 0;
    for (const b of bs) {
      const t = Date.parse((b.heures && b.heures[cle]) || "");
      if (!t) return "";
      plusTard = Math.max(plusTard, t);
    }
    return heureEtape(new Date(plusTard).toISOString());
  }

  function barreSuivi(suivi, c) {
    if (!suivi) return "";
    const paliers = Compte.paliersLivraison();
    const ou = suivi.niveau || 1;
    return (
      '<div class="re-barre" role="img" aria-label="' +
        Utils.echapper((suivi.confirme ? "Reçu confirmé" : suivi.mot) +
          " — étape " + ou + " sur " + paliers.length) + '">' +
        '<div class="re-barre-piste">' +
          paliers.map((p, i) =>
            '<span class="re-barre-pas' + (i < ou ? " fait" : "") +
              (i === ou - 1 ? " ici" : "") + '"></span>').join("") +
        "</div>" +
        '<div class="re-barre-mots" aria-hidden="true">' +
          paliers.map((p, i) => {
            const h = i < ou ? heurePalier(c, i) : "";
            return '<span class="' + (i < ou ? "fait" : "") +
              (i === ou - 1 ? " ici" : "") + '">' +
              Utils.echapper(p.court) +
              (h ? '<small class="re-barre-heure">' + Utils.echapper(h) + "</small>" : "") + "</span>";
          }).join("") +
        "</div>" +
        boutonRecu(c || {}) +
      "</div>"
    );
  }

  /**
   * Mes commandes.
   *
   * DEUX SOURCES, ET IL FAUT LES DEUX. La base porte l'historique du
   * COMPTE : il suit le client d'un téléphone à l'autre, et c'est tout
   * l'intérêt d'avoir un compte. Le téléphone, lui, garde ce qu'il a vu
   * passer — y compris les commandes faites sans compte, que la base
   * n'attribue à personne tant que le numéro n'est pas vérifié.
   *
   * On montre donc les deux, la base d'abord. Et hors connexion, on
   * garde ce qu'on a : un écran vide ferait croire à un historique
   * perdu.
   */
  let rattachementTente = false;   // (3.63.0) une fois par ouverture

  async function mesCommandes(vue) {
    UI.entete({ titre: "Mes commandes", retour: true });

    const local = Panier.mesCommandes();
    const connecte = typeof Compte !== "undefined" && Compte.connecte();

    if (connecte) {
      vue.innerHTML = '<div class="chargement"><span class="chargement-rond"></span>' +
        "Lecture de vos commandes…</div>";
    }

    let base = [];
    let injoignable = false;
    if (connecte) {
      try {
        base = await Compte.mesCommandes();
      } catch (_) {
        injoignable = true;
      }
    }

    /* La base gagne sur le téléphone : son état est le vrai. Une
       commande payée il y a une heure peut être marquée « en attente »
       dans une copie locale qui n'a pas été rouverte depuis. */
    const vues = new Set(base.map((c) => c.id));
    const orphelines = local.filter((c) => !vues.has(c.id));

    /* (3.63.0) DES COMMANDES PASSÉES D'ICI SANS COMPTE, ET UN NUMÉRO DÉJÀ
       VÉRIFIÉ : on les rattache sans rien demander — c'est exactement ce
       que « Retrouver mes commandes d'avant » fait à la main, et le
       client n'a aucune raison de le savoir. Une fois par ouverture, et
       seulement s'il y a quelque chose à rattacher : la base ne répond
       qu'aux commandes passées avec ce numéro-là. */
    if (connecte && !injoignable && orphelines.length && !rattachementTente) {
      rattachementTente = true;
      let moi = Compte.moi();
      if (!moi) { try { moi = await Compte.charger(); } catch (_) { moi = null; } }
      if (moi && moi.tel_verifie) {
        let combien = 0;
        try { combien = await Compte.rattacherMesCommandes(); } catch (_) { combien = 0; }
        if (combien > 0) {
          UI.toast(combien + " commande" + (combien > 1 ? "s" : "") + " rattachée" +
            (combien > 1 ? "s" : "") + " à votre compte.");
          return mesCommandes(vue);
        }
      }
    }

    /* (4.4.0) Une commande annulée SANS AVOIR ÉTÉ PAYÉE quitte la liste :
       le client l'a annulée lui-même, il n'y a rien à suivre. Une
       commande payée puis annulée par l'enseigne, elle, reste : il y a
       de l'argent à suivre. */
    const aSuivre = (c) => !(c.etat === "annulee" && !(Number(c.verse) > 0));
    const liste = base.concat(orphelines).filter(aSuivre)
      .sort((a, b) => (b.gardeeLe || 0) - (a.gardeeLe || 0));

    if (!liste.length) {
      vue.innerHTML = UI.vide("boite", "Aucune commande",
        connecte
          ? "Vos commandes s'afficheront ici, sur tous vos téléphones."
          : "Les commandes passées depuis ce téléphone s'afficheront ici.",
        '<a class="btn" href="#/">Parcourir les boutiques</a>') +
        invitation(connecte, local);
      return;
    }

    vue.innerHTML =
      (injoignable
        ? '<div class="note-hors-ligne">' + UI.icone("wifi", "ic-sm") +
          "Hors connexion : voici ce que garde ce téléphone. Vos autres commandes " +
          "reviendront dès que la connexion revient.</div>"
        : "") +
      liste.map(resumeHtml).join("") +
      invitation(connecte, orphelines);

    brancherRecus(vue, liste);
    Compte.masquerSiSmsFerme(vue);
  }

  /**
   * L'invitation qui va avec la situation du client, et rien d'autre.
   *
   * Sans compte : en créer un. Avec un compte mais un numéro non
   * vérifié, et des commandes qui ne vivent que sur ce téléphone : les
   * rattacher. Et quand il n'y a rien à proposer, on ne propose rien —
   * une invitation qui revient sans raison devient du décor.
   */
  function invitation(connecte, orphelines) {
    if (!connecte) {
      return '<div class="carte">' +
        '<div class="carte-titre">' + UI.icone("compte", "ic-sm") +
          " Retrouvez-les partout</div>" +
        '<p class="aide" style="margin:0 0 10px">Sans compte, cet historique vit sur ce ' +
          "téléphone seulement : changez d'appareil, et il disparaît.</p>" +
        '<a class="btn btn-clair" href="#/connexion">' + UI.icone("compte") +
          "Créer mon compte</a>" +
      "</div>";
    }
    if (!orphelines.length) return "";
    const moi = Compte.moi();
    if (moi && moi.tel_verifie) return "";
    /* « data-sms » : tant que le SMS n'est pas ouvert, la vérification
       n'aboutirait pas — la carte se retire plutôt que d'y envoyer. */
    return '<div class="carte" data-sms>' +
      '<div class="carte-titre">' + UI.icone("telephone", "ic-sm") +
        " " + orphelines.length + " commande" + (orphelines.length > 1 ? "s" : "") +
        " sur ce téléphone seulement</div>" +
      '<p class="aide" style="margin:0 0 10px">Vérifiez votre numéro : les commandes ' +
        "passées avec lui rejoindront votre compte, et vous les retrouverez sur " +
        "n'importe quel téléphone.</p>" +
      '<a class="btn btn-clair" href="#/compte">' + UI.icone("telephone") +
        "Vérifier mon numéro</a>" +
    "</div>";
  }

  return {
    afficher, commander, recu, mesCommandes,
    /* (4.13.0) L'opérateur et le numéro qui paie, pour l'écran « Livraison
       de colis » : le même bloc, la même lecture. */
    mobileMoney: { html: choixMobileMoney, lire: lireMobileMoney, brancher: brancherMobileMoney },
  };
})();
