/* =========================================================
   Fiche produit — photos, prix, description, commande
   WhatsApp et produits similaires.
   ========================================================= */
const VueProduit = (() => {

  /* À partir de combien de pièces on dit « Plus que N en stock ». */
  const STOCK_BAS = 5;

  /** « dans 2 j 4 h », « dans 3 h 12 min », « dans 40 min ». */
  function dansCombien(ms) {
    const reste = Math.max(0, ms - Date.now());
    const minutes = Math.round(reste / 60000);
    if (minutes < 60) return "dans " + Math.max(1, minutes) + " min";
    const heures = Math.floor(minutes / 60);
    if (heures < 24) return "dans " + heures + " h" + (minutes % 60 ? " " + (minutes % 60) + " min" : "");
    const jours = Math.floor(heures / 24);
    return "dans " + jours + " j" + (heures % 24 ? " " + (heures % 24) + " h" : "");
  }


  /** "IMP-0002-imprimante-epson-l3250-1.jpg" */
  function nomPhoto(p, rang) {
    const debut = p.reference ? Utils.versNomFichier(p.reference) + "-" : "";
    return debut + Utils.versNomFichier(p.nom) + "-" + rang + ".jpg";
  }

  function carrousel(p) {
    const images = p.images.map(Catalogue.urlImage);
    if (!images.length) {
      return '<div class="fiche-img img-absente">' + UI.marque(120) + "</div>";
    }
    if (images.length === 1) {
      return '<div class="fiche-img"><img src="' + Utils.echapper(images[0]) +
        '" alt="' + Utils.echapper(p.nom) + '" data-rang="1" data-visionneuse="' +
        Utils.echapper(images[0]) + '"></div>';
    }
    return (
      '<div class="fiche-carrousel" id="fiche-carrousel">' +
        images.map((src, i) =>
          '<div class="fiche-img"><img src="' + Utils.echapper(src) + '" alt="' +
            Utils.echapper(p.nom) + " — photo " + (i + 1) + '" data-rang="' + (i + 1) +
            '" data-visionneuse="' + Utils.echapper(src) + '"' +
            (i > 0 ? ' loading="lazy"' : "") + "></div>"
        ).join("") +
      "</div>" +
      '<div class="slider-points fiche-points">' +
        images.map((_, i) => '<button type="button" data-slide="' + i + '"' +
          (i === 0 ? ' class="actif"' : "") + ' aria-label="Photo ' + (i + 1) + '"></button>').join("") +
      "</div>"
    );
  }

  function activerCarrousel() {
    const piste = UI.$("#fiche-carrousel");
    if (!piste) return;
    const points = UI.$$(".fiche-points [data-slide]");
    const maj = () => {
      const index = Math.round(piste.scrollLeft / piste.clientWidth);
      points.forEach((pt, i) => pt.classList.toggle("actif", i === index));
    };
    piste.addEventListener("scroll", Utils.tempo(maj, 80), { passive: true });
    for (const pt of points) {
      pt.onclick = () => piste.scrollTo({ left: Number(pt.dataset.slide) * piste.clientWidth, behavior: "smooth" });
    }
  }

  /**
   * Le compteur et le bouton « Ajouter au panier », dans la barre du
   * bas. La fiche n'est pas redessinée après l'ajout : le client vient
   * de la lire, la lui remettre sous les yeux lui ferait perdre sa place.
   */
  /* (3.80.0) LES ACCOMPAGNEMENTS choisis sur cette fiche : { riz: 2 }. */
  let choixAcc = {};
  const supplementChoisi = (p) => (p.accompagnements || [])
    .reduce((s, a) => s + a.prix * (choixAcc[a.id] || 0), 0);

  /** Le bloc « Accompagnements » : − / + par portion, et le prix qui suit. */
  function htmlAccompagnements(p) {
    const offre = p.accompagnements || [];
    if (!offre.length) return "";
    const devise = Catalogue.deviseDe(p);
    return '<div class="carte fiche-acc" id="p-acc">' +
      '<div class="carte-titre">Accompagnements</div>' +
      offre.map((a) =>
        '<div class="fiche-acc-ligne" data-acc="' + Utils.echapper(a.id) + '">' +
          '<div class="fiche-acc-mots"><span class="fiche-acc-nom" translate="no">' + Utils.echapper(a.nom) + "</span>" +
            '<span class="fiche-acc-prix">' + (a.prix ? "+ " + Utils.echapper(Utils.fmtMontant(a.prix, devise)) : "Offert") +
            (a.max > 1 ? " · " + a.max + " au plus" : "") + "</span></div>" +
          '<div class="pa-compteur fiche-acc-compteur">' +
            '<button type="button" data-acc-moins aria-label="Une portion de moins">−</button>' +
            '<span data-acc-qte>0</span>' +
            '<button type="button" data-acc-plus aria-label="Une portion de plus">+</button>' +
          "</div>" +
        "</div>").join("") +
      '<div class="fiche-acc-total" id="p-acc-total" aria-live="polite"></div>' +
    "</div>";
  }
  function brancherAccompagnements(vue, p) {
    const zone = UI.$("#p-acc", vue);
    if (!zone) return;
    const devise = Catalogue.deviseDe(p);
    const prixBase = Catalogue.prixVu(p).prix;
    const total = UI.$("#p-acc-total", zone);
    const dire = () => {
      const sup = supplementChoisi(p);
      total.innerHTML = sup
        ? "<span>Prix : </span>" + Utils.echapper(Utils.fmtMontant(prixBase, devise)) + " + " +
            Utils.echapper(Utils.fmtMontant(sup, devise)) + " = <strong>" +
            Utils.echapper(Utils.fmtMontant(prixBase + sup, devise)) + "</strong>"
        : "<span>Prix : </span><strong>" + Utils.echapper(Utils.fmtMontant(prixBase, devise)) + "</strong>";
    };
    for (const ligne of UI.$$(".fiche-acc-ligne", zone)) {
      const a = (p.accompagnements || []).find((x) => x.id === ligne.dataset.acc);
      if (!a) continue;
      const qte = UI.$("[data-acc-qte]", ligne);
      const poser = (n) => {
        choixAcc[a.id] = Math.max(0, Math.min(a.max, n));
        if (!choixAcc[a.id]) delete choixAcc[a.id];
        qte.textContent = String(choixAcc[a.id] || 0);
        ligne.classList.toggle("choisi", !!choixAcc[a.id]);
        dire();
      };
      UI.$("[data-acc-moins]", ligne).onclick = () => poser((choixAcc[a.id] || 0) - 1);
      UI.$("[data-acc-plus]", ligne).onclick = () => {
        if ((choixAcc[a.id] || 0) >= a.max) {
          UI.toast(a.max + " " + a.nom + " au plus", "err");
          return;
        }
        poser((choixAcc[a.id] || 0) + 1);
      };
      poser(choixAcc[a.id] || 0);
    }
    dire();
  }

  function brancherPanier(barre, p) {
    const affichage = UI.$("#p-quantite", barre);
    if (!affichage) return;
    let quantite = 1;
    const poser = () => { affichage.textContent = String(quantite); };

    /* PAS PLUS QUE CE QUI RESTE, en comptant ce qui est déjà dans le
       panier : la base refuserait la commande au moment de payer. Un
       produit « sur commande » ou qui arrive n'a pas cette limite. */
    const plafond = Panier.plafond(p);
    const reste = () => Math.max(0, plafond - Panier.quantiteDe(p.id));
    const direLeStock = () => {
      const dedans = Panier.quantiteDe(p.id);
      if (Panier.limiteParClient(p)) {
        UI.toast("Limité à " + plafond + " par client", "err");
        return;
      }
      UI.toast(dedans >= plafond
        ? "Vous avez déjà les " + plafond + " pièce" + (plafond > 1 ? "s" : "") +
          " en stock dans votre panier"
        : "Plus que " + plafond + " en stock" +
          (dedans ? " — vous en avez déjà " + dedans + " dans votre panier" : ""), "err");
    };

    UI.$("#p-moins", barre).onclick = () => { quantite = Math.max(1, quantite - 1); poser(); };
    UI.$("#p-plus", barre).onclick = () => {
      if (quantite + 1 > reste()) {
        direLeStock();
        return;
      }
      quantite = Math.min(Panier.MAX_QUANTITE, quantite + 1);
      poser();
    };

    UI.$("#p-ajouter", barre).onclick = () => {
      const r = Panier.ajouter(p.id, quantite, choixAcc);
      if (r.plein) {
        UI.toast("Votre panier est plein (" + Panier.MAX_ARTICLES + " produits différents)", "err");
        return;
      }
      if (!r.ajoute) {
        direLeStock();
        quantite = 1;
        poser();
        return;
      }
      /* Ce qui est vraiment entré, pas ce qui était demandé. */
      Pixel.ajoutPanier(p, r.ajoute, Catalogue.deviseDe(p));
      if (typeof Audience !== "undefined") Audience.panier();
      UI.toast(r.ajoute < quantite
        ? "Il n'en restait que " + r.ajoute + " de plus : " + r.ajoute +
          (r.ajoute > 1 ? " ajoutés" : " ajouté") + " au panier"
        : r.ajoute > 1
          ? r.ajoute + " articles ajoutés au panier"
          : "Ajouté au panier", r.ajoute < quantite ? "err" : "ok");
      quantite = 1;
      poser();
      const dedans = UI.$("#p-deja");
      if (dedans) dedans.hidden = false;
      const combien = UI.$("#p-deja-combien");
      if (combien) {
        const n = Panier.quantiteDe(p.id);
        combien.textContent = n + (n > 1 ? " articles" : " article");
      }
    };
  }

  /**
   * LES SPÉCIFICATIONS DE LA DA, tirées de la description. Une boutique
   * écrit « Processeur : Intel Core i5 » ligne après ligne — c'est déjà
   * un tableau, il suffit de le poser comme tel. Il en faut au moins
   * deux : une seule ligne « Couleur : noir » au milieu d'un paragraphe
   * n'est pas une fiche technique.
   *
   * Ce qui n'a pas la forme « clé : valeur » reste du texte, sous
   * « Description » : rien de ce que la boutique a écrit ne se perd.
   */
  function lireSpecifications(description) {
    const lignes = String(description || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const specs = [];
    const reste = [];
    for (const l of lignes) {
      const m = /^[-•*\s]*([^:]{2,32}?)\s*:\s*(.+)$/.exec(l);
      if (m && !/https?$/i.test(m[1])) specs.push({ cle: m[1].trim(), valeur: m[2].trim() });
      else reste.push(l);
    }
    if (specs.length < 2) return { specs: [], texte: String(description || "") };
    return { specs, texte: reste.join("\n") };
  }

  /* ---------- (3.73.0) Balayer d'un produit à l'autre du rayon ----------
     Sur la fiche, un geste vers la gauche ouvre le produit suivant du même
     rayon, vers la droite le précédent — dans l'ordre de l'écran du rayon.
     Les flèches de la petite barre sous la photo font la même chose (et
     disent où l'on en est : « 3 / 12 »).

     La fiche suivante REMPLACE la précédente dans l'historique : « Retour »
     ramène à la liste d'où l'on venait, pas à travers tous les produits
     balayés. Un geste commencé sur les photos (qui défilent déjà de côté),
     sur une rangée de produits, un champ ou une vidéo n'est pas un
     balayage ; ni un geste parti du bord de l'écran (le retour d'Android). */
  let balayage = null;        // { marqueur, rayon, rang } de la fiche affichée
  let entree = "";            // d'où arrive la fiche suivante : "droite" | "gauche"
  let ecoute = false;

  function ouvrirVoisin(sens) {
    if (!balayage || !balayage.marqueur.isConnected) return;
    const cible = balayage.rayon[balayage.rang + sens];
    if (!cible) {
      UI.toast(sens > 0 ? "C'est le dernier produit de ce rayon" : "C'est le premier produit de ce rayon");
      return;
    }
    entree = sens > 0 ? "droite" : "gauche";
    location.replace("#/produit/" + encodeURIComponent(cible.id));
  }

  function ecouterBalayage() {
    if (ecoute) return;
    ecoute = true;
    let depart = null;
    document.addEventListener("touchstart", (ev) => {
      depart = null;
      if (!balayage || !balayage.marqueur.isConnected || ev.touches.length !== 1) return;
      const t = ev.touches[0];
      const bord = 24;
      if (t.clientX < bord || t.clientX > window.innerWidth - bord) return;
      const cible = ev.target instanceof Element ? ev.target : null;
      if (!cible || !cible.closest("#vue") ||
          cible.closest("#fiche-carrousel, .p-rangee, input, textarea, select, video, .visionneuse")) return;
      depart = { x: t.clientX, y: t.clientY, le: Date.now() };
    }, { passive: true });
    document.addEventListener("touchend", (ev) => {
      if (!depart || !ev.changedTouches.length) return;
      const t = ev.changedTouches[0];
      const dx = t.clientX - depart.x;
      const dy = t.clientY - depart.y;
      const duree = Date.now() - depart.le;
      depart = null;
      const visionneuse = document.getElementById("visionneuse");
      if (visionneuse && !visionneuse.hidden) return;
      if (Math.abs(dx) < 60 || Math.abs(dx) < 2 * Math.abs(dy) || duree > 800) return;
      ouvrirVoisin(dx < 0 ? 1 : -1);
    }, { passive: true });
    document.addEventListener("touchcancel", () => { depart = null; }, { passive: true });
  }

  /** La petite barre sous la photo : ‹  3 / 12 · Le rayon  › */
  function barreRayon(p, rayon, rang) {
    if (rayon.length < 2) return "";
    const sc = p.sousCategorieId ? Catalogue.sousCategorie(p.categorieId, p.sousCategorieId) : null;
    const cat = Catalogue.categorie(p.categorieId);
    const nom = (sc && sc.nom) || (cat && cat.nom) || "ce rayon";
    return '<div class="fiche-rayon" id="fiche-rayon">' +
      '<button type="button" class="btn-ic fiche-rayon-fleche" id="p-precedent" aria-label="Produit précédent du rayon"' +
        (rang === 0 ? " disabled" : "") + ">" + UI.icone("chevron", "ic-sm ic-gauche") + "</button>" +
      '<div class="fiche-rayon-texte"><b id="p-rang">' + (rang + 1) + " / " + rayon.length + "</b> · " +
        Utils.echapper(nom) + '<span class="fiche-rayon-aide">Balayez pour voir les autres produits du rayon</span></div>' +
      '<button type="button" class="btn-ic fiche-rayon-fleche" id="p-suivant" aria-label="Produit suivant du rayon"' +
        (rang === rayon.length - 1 ? " disabled" : "") + ">" + UI.icone("chevron", "ic-sm") + "</button>" +
    "</div>";
  }

  async function afficher(vue, id) {
    choixAcc = {};
    const sens = entree;
    entree = "";
    balayage = null;
    const p = Catalogue.produit(id);
    if (!p) {
      UI.entete({ titre: "Produit", retour: true });
      vue.innerHTML = UI.vide("alerte", "Produit introuvable",
        "Il a peut-être été retiré du catalogue.",
        '<a class="btn btn-clair" href="#/">Retour à l\'accueil</a>');
      return;
    }

    const boutique = Catalogue.boutique();
    const vu = Catalogue.prixVu(p);
    const remise = Utils.remisePourcent(vu.ancienPrix, vu.prix);
    const similaires = Catalogue.similaires(p, 4);
    Pixel.produitVu(p, Catalogue.deviseDe(p));
    if (typeof Audience !== "undefined") Audience.produitVu(p.id);
    if (typeof Visiteur !== "undefined") Visiteur.vu(p.id);

    /* L'EN-TÊTE DE LA DA : le retour à gauche, le cœur et le panier à
       droite, et pas de titre — le nom du produit est en grand juste
       sous la photo. Le cœur est en haut, loin de la photo : posé
       dessus, il se touchait par accident en la faisant défiler. */
    UI.entete({ titre: "", retour: true,
      actions: UI.boutonPartager("p-partager") + UI.coeur(p.id, "coeur-entete") });
    const partage = document.getElementById("p-partager");
    if (partage) {
      partage.onclick = () => UI.partager({
        /* (3.59.0) Le PRIX PUBLIC, toujours : celui qui ouvre le lien le
           verra, et un revendeur ne partage pas son propre tarif. */
        titre: p.nom, texte: p.nom + " — " +
          Utils.fmtMontant(p.prixRevendeur ? p.prixPublic : p.prix, Catalogue.deviseDe(p)) + " sur BIZZOO",
        lien: Utils.lienPartage("produit", p.id),
      });
    }

    /* Message WhatsApp : référence, prix et description complète du produit. */
    const description = (p.description || "").split(/\n+/)
      .map((l) => l.trim()).filter(Boolean).map((l) => "  - " + l).join("\n");
    const fiche =
      "• Produit : " + p.nom +
      /* Le code d'abord : c'est le seul repère que la boutique et le
         client désignent de la même façon, quoi qu'il arrive au reste. */
      (p.code ? "\n• Code : " + p.code : "") +
      (p.reference ? "\n• Référence : " + p.reference : "") +
      "\n• Prix affiché : " + Utils.fmtMontant(vu.prix, boutique.devise) +
      (description ? "\n• Description :\n" + description : "");
    const etat = Catalogue.statut(p);
    const messageWa = etat === "disponible"
      ? "Bonjour " + boutique.nom + " 👋\nJe suis intéressé(e) par ce produit :\n" + fiche +
        "\n\nEst-il toujours disponible ?"
      : etat === "rupture"
        ? "Bonjour " + boutique.nom + " 👋\nCe produit est affiché « En rupture » :\n" + fiche +
          "\n\nQuand sera-t-il de nouveau disponible ?"
        : "Bonjour " + boutique.nom + " 👋\nCe produit est affiché « Sur commande » :\n" + fiche +
          "\n\nSous combien de temps pouvez-vous me l'avoir ?";

    let html = "";

    html += carrousel(p);

    const rayon = Catalogue.rayonDuProduit(p);
    const rang = rayon.findIndex((x) => x.id === p.id);
    html += barreRayon(p, rayon, rang);

    const lu = lireSpecifications(p.description);
    const dejaDedans = Panier.quantiteDe(p.id);

    /* DANS L'ORDRE DE LA DA : le nom, le prix en bleu et sa remise en
       pastille orange, l'étoile et les avis. Ce qui suit — l'état du
       stock, la vente flash, le code — ne figure pas sur la maquette,
       mais le client en a besoin : il vient après, plus discret. */
    html +=
      '<div class="fiche-infos">' +
        '<h2 class="fiche-nom" translate="no">' + Utils.echapper(p.nom) + "</h2>" +
        '<div class="fiche-prix-ligne">' +
          UI.prixHtml(p, { grand: true }) +
          (remise !== null ? '<span class="badge badge-promo">-' + remise + "&nbsp;%</span>" : "") +
        "</div>" +
        /* Un prix barré ressemble à une promotion, et une promotion
           s'arrête. Ici il faut dire ce que c'est : le prix de ce
           compte-ci, qui ne s'arrêtera pas dimanche soir. */
        (vu.revendeur
          ? '<div class="fiche-revendeur">' + UI.icone("magasin", "ic-sm") +
            "Votre prix revendeur</div>"
          : "") +
        /* La note mène au bloc des avis, plus bas. */
        (p.nbAvis ? '<a class="fiche-note" href="#av-bloc">' + UI.noteCourte(p) + "</a>" : "") +
        '<div class="fiche-badges">' +
          '<span class="badge ' + Catalogue.STATUTS[etat].classe + '">' +
            (etat === "disponible" ? UI.icone("check", "ic-sm") : "") +
            Catalogue.STATUTS[etat].nom + "</span>" +
          (Catalogue.enVenteFlash(p)
            ? '<span class="badge badge-flash">' + UI.icone("energie", "ic-sm") + "Vente flash</span>"
            : "") +
          (p.enAvant ? '<span class="badge badge-avant">' + UI.icone("etoile", "ic-sm") + "Sélection</span>" : "") +
          (p.code ? '<span class="fiche-code">Code ' + Utils.echapper(p.code) + "</span>" : "") +
          (p.reference ? '<span class="fiche-ref">Réf. ' + Utils.echapper(p.reference) + "</span>" : "") +
        "</div>" +
        (Catalogue.enVenteFlash(p)
          ? '<div class="flash-echeance">' + UI.icone("horloge", "ic-sm") +
            " Vente flash — se termine " + Utils.echapper(dansCombien(p.flashFin)) + "</div>"
          : "") +
        /* (3.64.0) Le véhicule qui le livre, et ce que coûte la livraison :
           un réfrigérateur part en tricycle, et le client doit le savoir
           avant de l'ajouter. */
        '<div class="fiche-livraison" id="fiche-livraison" hidden></div>' +
        /* Le réassort annoncé : le client sait quand revenir. */
        (etat === "approvisionnement"
          ? '<div class="appro-echeance">' + UI.icone("horloge", "ic-sm") +
            " En cours d'approvisionnement — arrive " +
            Utils.echapper(Utils.delaiEnMots(Catalogue.joursAppro(p))) + "</div>"
          : "") +
        /* Les dernières pièces : le client sait pourquoi le « + »
           s'arrête — et qu'il vaut mieux ne pas trop attendre. Au-delà,
           le nombre exact ne regarde que la boutique. */
        (etat === "disponible" && p.stock <= STOCK_BAS
          ? '<div class="stock-bas" id="p-stock-bas">' + UI.icone("alerte", "ic-sm") +
            " Plus que " + p.stock + " en stock</div>"
          : "") +
        /* (4.19.0) Une vente limitée se dit avant le panier. */
        (p.maxClient > 0
          ? '<div class="stock-bas" id="p-limite">' + UI.icone("compte", "ic-sm") +
            " Limité à " + p.maxClient + " par client</div>"
          : "") +
        /* Déjà dans le panier : on le dit, pour qu'il ne l'ajoute pas
           deux fois par mégarde. Le bloc est posé caché et se montre
           après un ajout, sans redessiner la fiche. */
        '<a class="p-panier-dedans" id="p-deja" href="#/panier"' + (dejaDedans ? "" : " hidden") + ">" +
          UI.icone("check", "ic-sm") + "<span>Déjà dans votre panier — <b id=\"p-deja-combien\">" +
          dejaDedans + (dejaDedans > 1 ? " articles" : " article") + "</b></span>" +
          UI.icone("chevron", "ic-sm") + "</a>" +
      "</div>";

    /* (4.15.0) Épuisé, ou en route : « Me prévenir », sans compte. */
    if (etat === "rupture" || etat === "approvisionnement") html += '<div class="carte" id="p-prevenir" hidden></div>';

    /* (3.80.0) « 1 Poulet + 2 Riz » : le client choisit, le prix suit. */
    html += htmlAccompagnements(p);

    if (lu.specs.length) {
      html +=
        '<div class="carte">' +
          '<div class="carte-titre">Spécifications</div>' +
          '<dl class="fiche-specs" translate="no">' + lu.specs.map((s) =>
            "<dt>" + Utils.echapper(s.cle) + "</dt><dd>" + Utils.echapper(s.valeur) + "</dd>").join("") +
          "</dl>" +
        "</div>";
    }

    if (p.video) {
      html +=
        '<div class="carte">' +
          '<div class="carte-titre">' + UI.icone("video", "ic-sm") + " Vidéo de présentation</div>" +
          '<video class="fiche-video" src="' + Utils.echapper(p.video) + '" controls preload="metadata" ' +
            'playsinline' + (Catalogue.imagePrincipale(p)
              ? ' poster="' + Utils.echapper(Catalogue.imagePrincipale(p)) + '"' : "") + "></video>" +
        "</div>";
    }

    if (lu.texte.trim()) {
      html +=
        '<div class="carte">' +
          '<div class="carte-titre">Description</div>' +
          '<div class="fiche-description" translate="no">' + Utils.paragraphes(lu.texte) + "</div>" +
        "</div>";
    }

    if (boutique.whatsapp || boutique.tel) {
      html +=
        '<div class="carte">' +
          '<div class="carte-titre">' + (etat === "disponible" ? "Commander" : "Passer commande") + "</div>" +
          '<div class="btn-rangee">' +
            (boutique.whatsapp
              ? '<a class="btn btn-wa" target="_blank" rel="noopener" href="' +
                  Utils.echapper(Utils.lienWhatsApp(boutique.whatsapp, messageWa, boutique.indicatif)) + '">' +
                  UI.icone("whatsapp") +
                  (etat === "disponible" ? "Commander sur WhatsApp" : "Demander le délai") + "</a>"
              : "") +
            (boutique.tel
              ? '<a class="btn btn-clair" href="' + Utils.echapper(Utils.lienTel(boutique.tel, boutique.indicatif)) + '">' +
                  UI.icone("tel") + "Appeler la boutique</a>"
              : "") +
          "</div>" +
          '<div class="aide" style="margin-top:10px">Retrait en boutique ou livraison à discuter au moment de la commande.</div>' +
        "</div>";
    }

    if (p.images.length) {
      html +=
        '<div class="carte">' +
          '<div class="carte-titre">Photos du produit</div>' +
          '<p class="aide" style="margin:0 0 12px">Gardez-les sur votre téléphone ou partagez-les : ' +
            "elles s'enregistrent dans vos Téléchargements.</p>" +
          '<button type="button" class="btn btn-clair" id="p-telecharger-photos">' +
            UI.icone("telecharger") +
            (p.images.length > 1 ? "Enregistrer les " + p.images.length + " photos" : "Enregistrer la photo") +
          "</button>" +
        "</div>";
    }

    /* Les avis avant les produits voisins : on décide d'acheter CET
       article-là, pas un autre. Le bloc se pose vide et se remplit
       après — la fiche ne doit pas attendre le réseau pour s'afficher. */
    html += VueAvis.bloc("Avis sur ce produit");

    html += '<div class="carte"><button type="button" class="btn-mini" ' +
      'id="p-signaler-fiche">Signaler cette fiche</button>' +
      '<div id="p-formulaire-signalement"></div></div>';

    if (similaires.length) {
      html += UI.titreSection("Dans le même rayon");
      html += UI.rangeeProduits(similaires);
    }

    vue.innerHTML = html;
    if (typeof Visiteur !== "undefined") Visiteur.monterProduit(UI.$("#p-prevenir", vue), p.id);
    brancherAccompagnements(vue, p);

    /* Le rayon : le geste et les flèches. La fiche arrivée par un geste
       glisse depuis le côté d'où on l'a tirée. */
    const marqueur = UI.$("#fiche-rayon", vue);
    if (marqueur) {
      balayage = { marqueur, rayon, rang };
      ecouterBalayage();
      UI.$("#p-precedent", vue).onclick = () => ouvrirVoisin(-1);
      UI.$("#p-suivant", vue).onclick = () => ouvrirVoisin(1);
    }
    if (sens) {
      vue.classList.remove("fiche-entre-droite", "fiche-entre-gauche");
      void vue.offsetWidth;
      vue.classList.add("fiche-entre-" + sens);
      vue.addEventListener("animationend", () =>
        vue.classList.remove("fiche-entre-droite", "fiche-entre-gauche"), { once: true });
    }

    /* (3.64.0) Le tarif de la livraison : les réglages du paiement
       arrivent parfois après l'écran, au démarrage — il se pose alors
       dès qu'ils sont là. */
    const remplirLivraison = () => {
      const zone = document.getElementById("fiche-livraison");
      if (!zone || typeof Paiement === "undefined" || !Paiement.livraisonAuKm()) return;
      zone.innerHTML = UI.icone("lieu", "ic-sm") +
        Utils.echapper(Paiement.phraseTarif(p.vehicule, Catalogue.deviseDe(p)));
      zone.hidden = false;
    };
    if (typeof Paiement !== "undefined") {
      if (Paiement.connu()) remplirLivraison();
      else document.addEventListener("paiement:charge", remplirLivraison, { once: true });
    }
    activerCarrousel();

    const signalerFiche = UI.$("#p-signaler-fiche", vue);
    const zoneSignalement = UI.$("#p-formulaire-signalement", vue);
    signalerFiche.onclick = () => {
      if (typeof Compte === "undefined" || !Compte.connecte()) {
        VueCompte.revenirVers(location.hash);
        location.hash = "#/connexion";
        UI.toast("Connectez-vous pour signaler une fiche.", "alerte");
        return;
      }
      zoneSignalement.innerHTML =
        '<form class="av-signalement" id="p-signalement">' +
          '<label>Pourquoi signaler cette fiche ?' +
            '<select name="motif" required>' +
              '<option value="">Choisir un motif</option>' +
              '<option value="trompeur">Information trompeuse ou dangereuse</option>' +
              '<option value="contrefacon">Contrefaçon ou droit d’auteur</option>' +
              '<option value="haine">Haine ou discrimination</option>' +
              '<option value="sexuel">Contenu sexuel</option>' +
              '<option value="donnees_personnelles">Données personnelles exposées</option>' +
              '<option value="spam">Spam ou publicité</option>' +
              '<option value="autre">Autre contenu répréhensible</option>' +
            '</select></label>' +
          '<label>Précisions (facultatives)<textarea name="details" rows="2" maxlength="500"></textarea></label>' +
          '<div class="btn-rangee av-actions">' +
            '<button type="submit" class="btn-mini">Envoyer à la modération</button>' +
            '<button type="button" class="btn-mini" id="p-annuler-signalement">Annuler</button>' +
          '</div>' +
        '</form>';
      const form = UI.$("#p-signalement", zoneSignalement);
      UI.$("#p-annuler-signalement", form).onclick = () => { zoneSignalement.innerHTML = ""; };
      form.onsubmit = async (event) => {
        event.preventDefault();
        const motif = form.elements.motif.value;
        if (!motif) return UI.toast("Choisissez un motif.", "alerte");
        const bouton = form.querySelector('button[type="submit"]');
        bouton.disabled = true;
        try {
          await Compte.rpc("signaler_produit", {
            produit_cible: p.id, motif_signalement: motif,
            precisions: form.elements.details.value.slice(0, 500),
          });
          signalerFiche.hidden = true;
          zoneSignalement.innerHTML = '<p class="av-moderation">Signalement reçu par BIZZOO.</p>';
        } catch (err) {
          UI.toast(err.message || "Signalement impossible", "alerte");
          bouton.disabled = false;
        }
      };
    };

    /* « AJOUTER AU PANIER », ORANGE, EN BAS — comme la DA. Le compteur
       l'accompagne : on choisit la quantité là où l'on ajoute.
       Un produit en rupture n'a pas de barre : la boutique ne pourrait
       pas le remettre, et la base refuserait la commande au moment de
       payer. Le bouton WhatsApp, plus haut, reste là pour demander le
       délai. */
    /* BOUTIQUE FERMÉE (3.59.0) : pas de panier. Le lien a pu être
       partagé la veille ; on dit quand elle rouvre, plutôt que de laisser
       partir une commande que personne ne prendrait. */
    /* (3.79.0) FERMÉE (boutique, ou vendeur d'une boutique multivendeur) :
       le produit reste visible — grisé —, le bouton de commande est là
       mais éteint, avec l'heure de réouverture. À l'ouverture, l'écran se
       redessine de lui-même et le produit redevient commandable. */
    const ferme = Catalogue.fermeture(p);
    const photos = UI.$(".fiche-carrousel, .fiche-img", vue);
    if (photos) photos.classList.toggle("fiche-ferme", !!ferme);
    if (ferme) {
      UI.barreAction('<div class="pa-ferme-barre" id="p-fermee">' +
        '<p class="pa-ferme">' + UI.icone("horloge", "ic-sm") + "<span>" +
          (ferme.qui === "produit"
            ? "<span>Ce produit n'est pas disponible pour le moment</span>"
            : ferme.qui === "vendeur"
            ? "<span>Vendeur « </span><strong>" + Utils.echapper(ferme.nom) + "</strong><span> » fermé en ce moment</span>"
            : "<span>Boutique fermée en ce moment</span>") +
          (ferme.quand ? "<span>" + (ferme.qui === "vendeur" ? " — il ouvre " : " — elle ouvre ") + "</span>" +
            UI.quand(ferme.quand) : "") +
          ".</span></p>" +
        '<button type="button" class="btn btn-ferme" disabled>' + UI.motFermeture(ferme) + "</button>" +
        "</div>");
    } else if (etat !== "rupture") {
      const barre = UI.barreAction(
        '<div class="pa-compteur pa-compteur-da">' +
          '<button type="button" id="p-moins" aria-label="Un de moins">−</button>' +
          '<span id="p-quantite">1</span>' +
          '<button type="button" id="p-plus" aria-label="Un de plus">+</button>' +
        "</div>" +
        '<button type="button" class="btn btn-orange" id="p-ajouter">Ajouter au panier</button>');
      brancherPanier(barre, p);
    }

    /* Un avis déposé change la note du produit : on redemande le
       catalogue, et la fiche se redessine avec ses nouvelles étoiles. */
    VueAvis.remplir({ produit: p.id }, async () => {
      await Catalogue.rafraichir();
    });

    /* Toute la série est ouverte d'un coup : le client fait défiler. */
    const serie = p.images.map(Catalogue.urlImage)
      .map((src, i) => ({ src, nom: nomPhoto(p, i + 1) }));
    for (const img of UI.$$("[data-visionneuse]", vue)) {
      img.addEventListener("click", () =>
        UI.ouvrirVisionneuse(serie, (Number(img.dataset.rang) || 1) - 1));
    }

    const btnPhotos = UI.$("#p-telecharger-photos");
    if (btnPhotos) {
      btnPhotos.onclick = async () => {
        const images = p.images.map(Catalogue.urlImage);
        btnPhotos.disabled = true;
        const libelle = btnPhotos.innerHTML;
        let reussies = 0;
        for (let i = 0; i < images.length; i++) {
          btnPhotos.innerHTML = UI.icone("telecharger") +
            (images.length > 1 ? "Enregistrement… (" + (i + 1) + "/" + images.length + ")" : "Enregistrement…");
          try {
            await Utils.telechargerImage(images[i], nomPhoto(p, i + 1));
            reussies++;
          } catch (err) {
            UI.toast(err.message || "Téléchargement impossible", "err");
            break;
          }
        }
        btnPhotos.innerHTML = libelle;
        btnPhotos.disabled = false;
        if (reussies) {
          UI.toast(reussies > 1
            ? reussies + " photos enregistrées dans Téléchargements"
            : "Photo enregistrée dans Téléchargements", "ok");
        }
      };
    }
  }

  return { afficher };
})();
