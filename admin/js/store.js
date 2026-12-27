/* =========================================================
   Store — logique métier au-dessus de la base Supabase.

   Catégorie : { id, nom, ordre, sousCategories: [{ id, nom, ordre }] }
   Produit   : { id, nom, description, prix, ancienPrix,
                 categorieId, sousCategorieId, stock, surCommande,
                 enAvant, ordreAvant, images: [chemins],
                 vignette (URL), creeLe, modifieLe }

   Tout est enregistré directement en ligne : l'application
   client des visiteurs voit les modifications immédiatement.
   ========================================================= */
const Store = (() => {

  const MAX_SLIDES = 8;     // images libres du slider de l'application client
  const MAX_EN_AVANT = 5;   // produits qui défilent à la suite des images
  const MAX_PHOTOS = 4;
  const MAX_VIDEO_MO = 40;  // au-delà, l'envoi devient trop long au téléphone
  /* LE SEUIL QUI AVERTIT SANS REFUSER. Quarante mégaoctets passent
     techniquement ; ce sont vos CLIENTS qui les paient. Une publicité
     de 30 Mo regardée cent fois, c'est trois gigaoctets pris sur les
     forfaits de gens qui n'ont rien demandé.

     Huit mégaoctets tiennent une quinzaine de secondes en 1280×800 —
     assez pour une annonce. Au-delà, l'application le dit et laisse
     décider : c'est un avertissement, pas une serrure, parce qu'une
     vidéo lourde peut avoir une raison que le code ne connaît pas. */
  const ALERTE_VIDEO_MO = 8;

  /* ---------- Ce qui demande l'accord de l'enseigne ----------
     Ce qui représente la boutique auprès des clients : son nom, son
     logo, sa description, son adresse et ses contacts. L'administrateur
     remplit son écran comme avant ; au lieu d'être écrit, le changement
     part en demande, et l'enseigne tranche.

     Le reste lui appartient : slogan, secteur, icône, couleur, horaires,
     devise, marge, photos, vidéo, réseaux — et tout son catalogue.

     Cette liste double celle de la base (« champs_sous_validation ») ;
     c'est la base qui tranche, mais l'écran doit savoir quoi annoncer
     plutôt que de laisser tomber une erreur. */
  const CHAMPS_A_VALIDER = {
    nomBoutique: "nom",          logo: "logo",
    description: "description",  adresse: "adresse",
    latitude: "latitude",        longitude: "longitude",
    tel: "tel",                  whatsapp: "whatsapp",
    indicatif: "indicatif",      telephones: "telephones",
    adresses: "adresses",
  };
  const NOM_DU_CHAMP = {
    nomBoutique: "Nom", logo: "Logo", description: "Description",
    adresse: "Adresse", latitude: "Position", longitude: "Position",
    tel: "Téléphone", whatsapp: "WhatsApp", indicatif: "Indicatif",
    telephones: "Autres numéros", adresses: "Autres adresses",
  };

  /* Les seules tables qu'une annulation peut réécrire. « profils » n'y
     est pas et n'y sera jamais : c'est par elle que passerait une prise
     de pouvoir (voir annulerAction). */
  const TABLES_ANNULABLES = [
    "produits", "produits_prive", "categories", "sous_categories",
    "slides", "boutiques", "boutique",
    /* « profils » est acceptée, mais la base n’en laisse écrire une
       que par un superadministrateur : un modérateur ne peut donc pas
       s’en servir pour tendre un piège à celui qui clique. */
    "profils",
  ];

  const BOUTIQUE_DEFAUT = {
    nomBoutique: "BIZZOO",
    slogan: "Nous sommes imbattables en prix",
    description: "",
    tel: "",
    whatsapp: "69842516",
    indicatif: "229",
    devise: "FCFA",
    adresse: "",
    horaires: "",
    siteWeb: "",
    facebook: "",
    instagram: "",
    tiktok: "",
    youtube: "",
    snapchat: "",
    latitude: null,
    longitude: null,
    photos: [],      // chemins des photos de la boutique
    video: "",       // vidéo de présentation (facultative)
    telephones: [],  // autres numéros : { libelle, numero, whatsapp }
    adresses: [],    // autres adresses : { libelle, texte, latitude, longitude }
    tauxMarge: 20,   // marge appliquée par défaut au prix grossiste
    /* Ce que paie un revendeur validé. « bizzoo » : prix BIZZOO + N %.
       « public » : prix public − N %. Le taux se raffine ensuite produit
       par produit ; le mode, lui, vaut pour toute la boutique. */
    revendeurMode: "bizzoo",
    tauxRevendeur: 10,
  };

  const TAUX_MAX = 1000;   // au-delà, c'est une faute de frappe

  const MAX_PHOTOS_BOUTIQUE = 6;
  const MAX_TELEPHONES = 8;    // en plus du numéro principal
  const MAX_ADRESSES = 8;      // en plus de l'adresse principale

  let reglages = { ...BOUTIQUE_DEFAUT };
  /* L'enseigne : ses coordonnées à elle, distinctes de celles des boutiques. */
  let enseigne = { ...BOUTIQUE_DEFAUT, nomBoutique: "BIZZOO", slogan: "Toutes vos boutiques" };

  /* Faux tant que la table des prix d'achat n'existe pas : le catalogue
     fonctionne alors comme avant, prix public seul. */
  let prixAchatEnBase = true;

  /* ---------- Correspondance base <-> application ---------- */

  const versMs = (iso) => {
    const t = Date.parse(iso || "");
    return isNaN(t) ? Date.now() : t;
  };

  /**
   * Le stock d'un produit. Sur une base d'avant la gestion de stock, la
   * colonne n'existe pas : l'ancien « disponible » vaut alors 1 ou 0.
   */
  function stockDepuisLigne(l) {
    if (l.stock === null || l.stock === undefined) return l.disponible === false ? 0 : 1;
    return Math.max(0, Math.round(Number(l.stock) || 0));
  }

  /** Nombre saisi au clavier : « 12 », « 12 » ou vide. */
  const lireStock = (valeur) => Math.max(0, Math.round(Utils.lireNombre(valeur) || 0));

  /* ---------- Marge : du prix grossiste au prix public ----------
     La boutique achète à un prix grossiste, y ajoute une marge en
     pourcentage, et c'est le résultat — le prix public — que voient les
     clients. Le taux de la boutique s'applique partout, sauf sur les
     produits qui portent le leur. */

  /** Un taux saisi au clavier : « 20 », « 20,5 » ou vide (= celui de la boutique). */
  function lireTaux(valeur) {
    if (valeur === "" || valeur === null || valeur === undefined) return null;
    const n = Number(String(valeur).replace(",", ".").replace(/[^\d.-]/g, ""));
    if (!isFinite(n) || n < 0 || n > TAUX_MAX) return null;
    return Math.round(n * 100) / 100;
  }

  /** Le taux qui s'applique vraiment à un produit. */
  const tauxApplique = (taux) => (taux === null || taux === undefined ? reglages.tauxMarge : taux);

  /** Prix public = prix grossiste + marge, arrondi au franc SUPÉRIEUR :
      la marge réglée est toujours tenue (2 273 + 10 % = 2 500,3 → 2 501,
      et non 2 500, qui ne laissait que 9,99 %). Calcul en centièmes
      entiers : 2 000 × 1,1 ne doit pas devenir 2 201 par la virgule. */
  function prixPublic(prixGrossiste, taux) {
    const achat = Math.max(0, Math.round(Number(prixGrossiste) || 0));
    if (!achat) return 0;
    const centiemes = Math.round(Math.max(0, Number(tauxApplique(taux)) || 0) * 100);
    return Math.ceil(achat * (10000 + centiemes) / 10000);
  }

  /**
   * Ce que paiera un revendeur validé.
   *
   * C'EST UN APERÇU, PAS LA RÈGLE. La règle vit dans la base —
   * « prix_revendeur() » — et c'est elle qui facture. Ceci n'existe que
   * pour montrer le résultat pendant la saisie, sans aller-retour avec
   * le serveur. Les deux doivent donner le même chiffre : si vous
   * touchez à l'une, touchez à l'autre.
   *
   *   'bizzoo'  prix BIZZOO + N %, arrondi aux 5 francs SUPÉRIEURS pour
   *             que la marge ne soit jamais rabotée ;
   *   'public'  prix public − N %, arrondi aux 5 francs INFÉRIEURS pour
   *             que la remise annoncée soit tenue.
   *
   * Puis deux bornes : jamais sous le prix BIZZOO, jamais au-dessus du
   * prix public — et c'est le plafond qui l'emporte quand les deux se
   * contredisent, sur une fin de série soldée sous son prix BIZZOO.
   */
  function prixRevendeur(prixVente, prixGrossiste, taux, mode) {
    const vente = Math.max(0, Math.round(Number(prixVente) || 0));
    const achat = Math.max(0, Math.round(Number(prixGrossiste) || 0));
    /* Sans prix BIZZOO, il n'y a rien à calculer : le prix public. */
    if (!achat) return vente;
    const t = Math.max(0, Math.min(100, Number(taux) || 0));
    const brut = mode === "public" ? vente * (1 - t / 100) : achat * (1 + t / 100);
    const arrondi = mode === "public"
      ? Math.floor(brut / 5) * 5
      : Math.ceil(brut / 5) * 5;
    return Math.min(vente, Math.max(arrondi, achat));
  }

  /** Le chemin inverse : quel taux mène de ce prix grossiste à ce prix public ? */
  function tauxDepuisPrix(prixGrossiste, prix) {
    const achat = Math.max(0, Math.round(Number(prixGrossiste) || 0));
    const vente = Math.max(0, Math.round(Number(prix) || 0));
    if (!achat) return null;
    return Math.round(((vente - achat) / achat) * 10000) / 100;
  }

  /* Les quatre états possibles d'un produit, et ce qu'en voit le client. */
  const STATUTS = {
    disponible: { nom: "Disponible", teinte: "vert" },
    rupture: { nom: "En rupture", teinte: "rouge" },
    commande: { nom: "Sur commande", teinte: "bleu" },
    approvisionnement: { nom: "En approvisionnement", teinte: "or" },
  };

  /* « Bientôt épuisé » : il en reste, mais pas de quoi tenir longtemps.
     L'écran Stock et l'accueil les signalent avant la rupture — c'est
     le moment de commander chez le fournisseur, pas après. */
  const STOCK_BAS = 3;

  /* Les actions du journal qui portent SUR LE STOCK. Défaire l'une
     d'elles remet le chiffre d'avant ; défaire toute autre retouche du
     produit laisse le stock tel que les ventes l'ont laissé. */
  const ACTIONS_DE_STOCK = ["stock", "retour_stock", "rupture", "sur_commande", "appro"];

  /**
   * Le stock a bougé depuis qu'on l'a affiché : une vente payée, une
   * annulation, ou quelqu'un d'autre de l'équipe. On le dit, avec le
   * chiffre du moment — l'écran s'en sert pour se remettre à jour.
   */
  function stockAChange(maintenant) {
    const err = new Error("Le stock a changé pendant que vous le modifiiez (une vente payée, " +
      "une annulation ou un autre membre de l'équipe) : il est maintenant de " + maintenant +
      ". Vérifiez votre chiffre, puis enregistrez de nouveau.");
    err.stockActuel = maintenant;
    return err;
  }

  /**
   * Une écriture gardée par le stock n'a touché aucune ligne : soit le
   * stock a bougé entre la lecture et l'écriture, soit la base a refusé.
   * On relit pour dire laquelle des deux — les confondre enverrait le
   * gérant sur une fausse piste.
   */
  async function pourquoiRienNaBouge(id, vu) {
    const maintenant = await lireProduit(id).catch(() => null);
    if (!maintenant) return new Error("Produit introuvable : il a peut-être été supprimé.");
    if (maintenant.stock !== vu) return stockAChange(maintenant.stock);
    return new Error("Écriture refusée par la base : votre compte n'a pas le droit " +
      "de modifier ce produit.");
  }

  /** Le stock d'un produit sur commande ou en réassort ne se compte pas. */
  const modeDispo = (p) => (p.surCommande ? "commande" : enAppro(p) ? "appro" : "stock");

  /* Réassort en route : la date d'arrivée est posée et pas encore
     passée. Le décompte se fait tout seul — au lendemain de la date,
     le produit repasse « En rupture » sans que personne n'y touche. */
  const APPRO_MIN = 1;
  const APPRO_MAX = 8;
  const joursAppro = (p) => (p ? Utils.joursAvant(p.approLe) : null);

  /**
   * Le délai choisi (1 à 8 jours) devient une date d'arrivée. Une date
   * plutôt qu'un nombre de jours : sans cela il faudrait décrémenter
   * chaque produit chaque nuit, et le compte serait faux dès qu'une
   * journée passe sans que l'application s'ouvre.
   */
  function dateApproDans(jours) {
    const n = Math.round(Number(jours) || 0);
    if (n < APPRO_MIN || n > APPRO_MAX) {
      throw new Error("Le délai d'approvisionnement va de " + APPRO_MIN +
        " à " + APPRO_MAX + " jours.");
    }
    return Utils.dateDansXJours(n);
  }
  const enAppro = (p) => {
    const jours = joursAppro(p);
    return jours !== null && jours >= 0;
  };

  /**
   * « disponible » quand il reste des pièces, « rupture » quand il n'en
   * reste plus, « commande » pour un produit vendu sans stock, et
   * « approvisionnement » quand un réassort est annoncé.
   */
  function statut(p) {
    if (!p) return "rupture";
    if (p.surCommande) return "commande";
    if (enAppro(p)) return "approvisionnement";
    return p.stock > 0 ? "disponible" : "rupture";
  }

  /** En vente flash : une date de fin posée, et pas encore passée. */
  const enVenteFlash = (p) => !!(p && p.flashFin && p.flashFin > Date.now());

  /**
   * Place le produit en vente flash jusqu'à `fin` (Date ou ms), ou l'en
   * retire (`fin` à null). La disparition à l'échéance est automatique :
   * le client ignore toute date passée.
   */
  async function majVenteFlash(id, fin) {
    const produit = await lireProduit(id);
    const avant = await ligneBrute("produits", id);
    if (!produit) throw new Error("Produit introuvable.");
    const quand = fin ? new Date(fin) : null;
    if (quand && (isNaN(quand.getTime()) || quand.getTime() <= Date.now())) {
      throw new Error("Choisissez une date de fin à venir.");
    }
    const lignes = await Supabase.requete("PATCH",
      "produits?id=eq." + encodeURIComponent(id),
      { flash_fin: quand ? quand.toISOString() : null, modifie_le: new Date().toISOString() });
    journaliser("produit", "modification",
      quand
        ? "Vente flash : " + produit.nom + " jusqu'au " + Utils.fmtDateHeure(quand.getTime())
        : "Vente flash retirée : " + produit.nom,
      produit.reference || produit.nom,
      aAnnuler("produits", [avant], [id]));
    return produitDepuisLigne((lignes || [])[0] || {});
  }

  /**
   * Le prix d'achat vient d'une table à part, jamais lisible avec la clé
   * publique. PostgREST le rend soit en objet, soit en tableau selon la
   * requête ; absent, le produit n'a simplement pas de prix grossiste.
   */
  function priveDepuisLigne(l) {
    const p = Array.isArray(l.produits_prive) ? l.produits_prive[0] : l.produits_prive;
    if (!p) return { prixGrossiste: 0, tauxMarge: null, tauxRevendeur: null, vendeurId: "", tauxVendeur: null };
    return {
      prixGrossiste: Math.max(0, Math.round(Number(p.prix_grossiste) || 0)),
      /* (3.70.0) Dans une boutique à vendeurs multiples : son vendeur, et
         sa part en % du prix de vente (le prix BIZZOO en est le montant). */
      vendeurId: p.vendeur_id || "",
      tauxVendeur: p.taux_vendeur === null || p.taux_vendeur === undefined ? null : Number(p.taux_vendeur),
      tauxMarge: p.taux_marge === null || p.taux_marge === undefined ? null : Number(p.taux_marge),
      /* À null, c'est le taux de la boutique qui s'applique — la même
         règle que « tauxMarge » juste au-dessus. */
      tauxRevendeur: p.taux_revendeur === null || p.taux_revendeur === undefined
        ? null : Number(p.taux_revendeur),
    };
  }

  /* (3.64.0) La base connaît-elle le véhicule des produits ? Appris à la
     première fiche lue. */
  let baseVehicule = false;
  const connaitVehicule = () => baseVehicule;
  /* (3.80.0) Les accompagnements d'un produit : une base d'avant n'a pas la colonne. */
  let baseAccompagnements = false;
  const connaitAccompagnements = () => baseAccompagnements;
  const accompagnementsDe = (a) => (Array.isArray(a) ? a : []).map((x) => ({
    id: String(x.id || ""), nom: String(x.nom || ""), prix: Math.max(0, Math.round(Number(x.prix) || 0)),
    max: Math.max(1, Math.min(20, Math.round(Number(x.max) || 1))),
  })).filter((x) => x.id && x.nom);

  function produitDepuisLigne(l) {
    if (l && l.vehicule !== undefined) baseVehicule = true;
    if (l && l.accompagnements !== undefined) baseAccompagnements = true;
    const images = Array.isArray(l.images) ? l.images : [];
    const stock = stockDepuisLigne(l);
    const prive = priveDepuisLigne(l);
    return {
      id: l.id,
      nom: l.nom,
      /* (3.68.0) La boutique du produit : « Faire livrer » mélange les
         boutiques, et doit dire de laquelle vient chaque article. */
      boutiqueId: l.boutique_id || "",
      /* Le code vient de la base et n'y retourne jamais : « ligneDepuisProduit »
         ne l'envoie pas. Même transmis, la base l'ignorerait. */
      code: l.code || "",
      reference: l.reference || "",
      description: l.description || "",
      prix: Number(l.prix) || 0,
      prixGrossiste: prive.prixGrossiste,
      tauxMarge: prive.tauxMarge,
      tauxRevendeur: prive.tauxRevendeur,
      vendeurId: prive.vendeurId,
      tauxVendeur: prive.tauxVendeur,
      ancienPrix: l.ancien_prix === null || l.ancien_prix === undefined ? null : Number(l.ancien_prix),
      categorieId: l.categorie_id || "",
      sousCategorieId: l.sous_categorie_id || "",
      stock,
      surCommande: !!l.sur_commande,
      /* (3.64.0) Le véhicule qui le livre. Une base d'avant n'a pas la
         colonne : undefined, et le formulaire ne le propose pas. */
      vehicule: l.vehicule === undefined ? undefined : (l.vehicule === "tricycle" ? "tricycle" : "moto"),
      /* (3.80.0) « 1 Poulet + 2 Riz » : ce qui peut l'accompagner. */
      accompagnements: l.accompagnements === undefined ? undefined : accompagnementsDe(l.accompagnements),
      approLe: l.appro_le || "",
      flashFin: l.flash_fin ? Date.parse(l.flash_fin) || null : null,
      /* (4.19.0) La limite par client, et l'arrêt après une survente. Une
         base d'avant n'a pas les colonnes : undefined, rien ne s'affiche. */
      maxClient: l.max_client === undefined ? undefined : (Number(l.max_client) || 0),
      surventeLe: l.survente_le || "",
      enAvant: !!l.en_avant,
      ordreAvant: l.ordre_avant || 0,
      /* Masqué aux clients (3.59.0), par qui, depuis quand. */
      masque: l.masque === true,
      masquePar: l.masque_par || "",
      masqueLe: l.masque_le || "",
      images,
      video: l.video || "",
      videoUrl: l.video ? Supabase.urlImage(l.video) : "",
      vignette: images.length ? Supabase.urlImage(images[0]) : null,
      creeLe: versMs(l.cree_le),
      modifieLe: versMs(l.modifie_le),
    };
  }

  function ligneDepuisProduit(p) {
    return {
      id: p.id,
      nom: p.nom,
      reference: p.reference,
      description: p.description,
      prix: p.prix,
      ancien_prix: p.ancienPrix,
      /* LA CATÉGORIE N'EST PAS ENVOYÉE : le déclencheur la déduit du
         rayon, et écrase ce qu'on lui souffle. L'envoyer laisserait
         croire que l'application décide du classement. */
      sous_categorie_id: p.sousCategorieId || null,
      stock: p.surCommande ? 0 : p.stock,
      sur_commande: !!p.surCommande,
      appro_le: p.approLe || null,
      disponible: !!p.surCommande || p.stock > 0,
      en_avant: p.enAvant,
      ordre_avant: p.ordreAvant,
      images: p.images,
      video: p.video || "",
      /* Seulement si la base le connaît : sinon l'écriture serait refusée. */
      ...(p.vehicule ? { vehicule: p.vehicule === "tricycle" ? "tricycle" : "moto" } : {}),
      ...(Array.isArray(p.accompagnements) ? { accompagnements: accompagnementsDe(p.accompagnements) } : {}),
      modifie_le: new Date().toISOString(),
    };
  }

  /* Une coordonnée saisie à la main : « 6,3654 » vaut « 6.3654 ». */
  function coordonnee(valeur, borne) {
    if (valeur === "" || valeur === null || valeur === undefined) return null;
    const n = Number(String(valeur).replace(",", "."));
    return isFinite(n) && n >= -borne && n <= borne ? n : null;
  }

  /**
   * Les autres numéros de la boutique. Un numéro sans chiffres ne sert à
   * personne : il disparaît. Le libellé est ce que lit le client
   * (« Atelier », « Service après-vente »…).
   */
  function telephonesDepuisListe(liste) {
    return (Array.isArray(liste) ? liste : [])
      .map((t) => ({
        libelle: String((t && t.libelle) || "").trim().slice(0, 40),
        numero: String((t && t.numero) || "").trim().slice(0, 30),
        whatsapp: !!(t && t.whatsapp),
      }))
      .filter((t) => /\d/.test(t.numero))
      .slice(0, MAX_TELEPHONES);
  }

  /** Les autres adresses, chacune avec sa position facultative. */
  function adressesDepuisListe(liste) {
    return (Array.isArray(liste) ? liste : [])
      .map((a) => ({
        libelle: String((a && a.libelle) || "").trim().slice(0, 40),
        texte: String((a && a.texte) || "").trim().slice(0, 200),
        latitude: coordonnee(a && a.latitude, 90),
        longitude: coordonnee(a && a.longitude, 180),
      }))
      .filter((a) => a.texte)
      .slice(0, MAX_ADRESSES);
  }

  function boutiqueDepuisLigne(l) {
    return {
      id: l.id || "",
      secteur: l.secteur || "",
      /* Le SECTEUR STRUCTUREL : la catégorie de BIZZOO où se range la
         boutique. « secteur » juste au-dessus n'est que le texte affiché
         sous son nom ; c'est celui-ci qui décide ce qu'elle peut
         classer. Une base pas encore mise à jour n'a pas la colonne :
         la boutique se retrouve sans secteur, ce qui est exact. */
      categorieId: l.categorie_id || "",
      icone: l.icone || "magasin",
      couleur: l.couleur || "#007F7C",
      logo: l.logo || "",
      logoUrl: l.logo ? Supabase.urlImage(l.logo) : "",
      actif: l.actif !== false,
      /* Les jours et heures d'ouverture (3.59.0) ; null : pas encore posés. */
      ouvertures: l.ouvertures && typeof l.ouvertures === "object" ? l.ouvertures : null,
      /* Ses conditions de paiement et ses frais (3.59.0). */
      /* « undefined » sur une base d'avant : rien n'est alors renvoyé à
         la base, qui ne connaît pas ces colonnes. */
      modePaiement: l.mode_paiement === undefined ? undefined : (l.mode_paiement === "total" ? "total" : "acompte"),
      tauxAcompte: l.taux_acompte == null ? undefined : Number(l.taux_acompte),
      fraisLivraison: l.frais_livraison == null ? undefined : Number(l.frais_livraison),
      ordre: l.ordre || 0,
      nomBoutique: l.nom || BOUTIQUE_DEFAUT.nomBoutique,
      slogan: l.slogan || BOUTIQUE_DEFAUT.slogan,
      description: l.description || "",
      tel: l.tel || "",
      whatsapp: l.whatsapp || "",
      indicatif: l.indicatif || "229",
      devise: l.devise || "FCFA",
      adresse: l.adresse || "",
      horaires: l.horaires || "",
      siteWeb: l.site_web || "",
      facebook: l.facebook || "",
      instagram: l.instagram || "",
      tiktok: l.tiktok || "",
      youtube: l.youtube || "",
      snapchat: l.snapchat || "",
      latitude: l.latitude === null || l.latitude === undefined ? null : Number(l.latitude),
      longitude: l.longitude === null || l.longitude === undefined ? null : Number(l.longitude),
      photos: Array.isArray(l.photos) ? l.photos : [],
      /* Colonnes absentes d'une base pas encore mise à jour : liste vide. */
      telephones: telephonesDepuisListe(l.telephones),
      adresses: adressesDepuisListe(l.adresses),
      video: l.video || "",
      tauxMarge: l.taux_marge === null || l.taux_marge === undefined
        ? BOUTIQUE_DEFAUT.tauxMarge : Number(l.taux_marge),
      /* Colonnes absentes d'une base pas encore mise à jour : on retombe
         sur les valeurs de départ, qui sont celles que la base pose. */
      revendeurMode: l.revendeur_mode === "public" ? "public" : BOUTIQUE_DEFAUT.revendeurMode,
      tauxRevendeur: l.taux_revendeur === null || l.taux_revendeur === undefined
        ? BOUTIQUE_DEFAUT.tauxRevendeur : Number(l.taux_revendeur),
      /* (3.70.0) Vendeur unique, ou vendeurs multiples — et la part la plus
         haute qu'un vendeur puisse recevoir. Absents d'une base d'avant :
         vendeur unique, comme toutes les boutiques jusque-là. */
      vendeurs: l.vendeurs === "multiples" ? "multiples" : "unique",
      partVendeurMax: l.part_vendeur_max === null || l.part_vendeur_max === undefined
        ? 80 : Number(l.part_vendeur_max),
      connaitVendeurs: l.vendeurs !== undefined,
    };
  }

  /* =====================================================
     Les boutiques

     L'application couvre plusieurs secteurs : une boutique par
     secteur, chacune avec son catalogue, ses rayons et son slider.
     L'administrateur passe de l'une à l'autre ; le modérateur reste
     dans la sienne, sans même savoir que les autres existent.
     ===================================================== */

  const CLE_BOUTIQUE = "impact-admin-boutique";

  let boutiques = [];        // toutes les boutiques, dans l'ordre
  let boutiqueId = "";       // celle sur laquelle on travaille

  /* (3.70.0) La base connaît-elle les boutiques à vendeurs multiples ?
     Appris à la lecture des boutiques. */
  let baseVendeurs = false;
  const connaitVendeurs = () => baseVendeurs;

  async function chargerBoutiques() {
    const lignes = await Supabase.requete("GET", "boutiques?select=*&order=ordre.asc,cree_le.asc");
    boutiques = (lignes || []).map(boutiqueDepuisLigne);
    baseVendeurs = boutiques.some((b) => b.connaitVendeurs);
    return boutiques;
  }

  const listerBoutiques = () => boutiques.map((b) => ({ ...b }));
  const boutiqueCourante = () => boutiques.find((b) => b.id === boutiqueId) || null;
  const lireBoutique = (id) => boutiques.find((b) => b.id === id) || null;

  /**
   * Choisit la boutique sur laquelle on travaille. Un compte de boutique
   * ne peut pas en sortir : la base le lui refuserait de toute façon. Le
   * compte d'enseigne, lui, passe de l'une à l'autre — la base lui
   * répond oui partout (« peut_agir_sur() »), dans la limite de ses
   * interrupteurs.
   */
  function choisirBoutique(id) {
    const cible = lireBoutique(id);
    if (!cible) throw new Error("Cette boutique n'existe plus.");
    if (!Supabase.peutChangerDeBoutique() && cible.id !== Supabase.boutiqueDuCompte()) {
      throw new Error("Votre compte ne gère que la boutique « " +
        ((lireBoutique(Supabase.boutiqueDuCompte()) || {}).nomBoutique || "qui lui est confiée") + " ».");
    }
    boutiqueId = cible.id;
    reglages = { ...cible };
    try { localStorage.setItem(CLE_BOUTIQUE, boutiqueId); } catch (_) { /* navigation privée */ }
    return reglages;
  }

  /** La boutique retenue au démarrage : celle du compte, ou la dernière ouverte. */
  function boutiqueDeDepart() {
    const duCompte = Supabase.boutiqueDuCompte();
    if (duCompte && lireBoutique(duCompte)) return duCompte;
    /* Sans boutique attribuée, seuls le superadministrateur et le compte
       d'enseigne circulent. Le compte d'enseigne était oublié ici : il
       démarrait sans boutique, et l'application l'arrêtait sur
       « Boutique à confier » — un administrateur de BIZZOO ne pouvait
       tout simplement pas entrer. */
    if (!Supabase.peutChangerDeBoutique() && Supabase.rolesActifs()) return "";
    let memorisee = "";
    try { memorisee = localStorage.getItem(CLE_BOUTIQUE) || ""; } catch (_) { /* sans importance */ }
    if (memorisee && lireBoutique(memorisee)) return memorisee;
    return (boutiques[0] || {}).id || "";
  }

  function ligneDepuisBoutique(b) {
    return {
      nom: b.nomBoutique,
      secteur: b.secteur || "",
      slogan: b.slogan || "",
      description: b.description || "",
      icone: b.icone || "magasin",
      couleur: b.couleur || "#007F7C",
      logo: b.logo || "",
      actif: b.actif !== false,
      ordre: b.ordre || 0,
      ...(b.ouvertures !== undefined ? { ouvertures: b.ouvertures || null } : {}),
      ...(b.modePaiement ? { mode_paiement: b.modePaiement === "total" ? "total" : "acompte" } : {}),
      ...(b.tauxAcompte != null ? { taux_acompte: b.tauxAcompte } : {}),
      ...(b.fraisLivraison != null ? { frais_livraison: b.fraisLivraison } : {}),
      tel: b.tel || "",
      whatsapp: b.whatsapp || "",
      indicatif: b.indicatif || "229",
      devise: b.devise || "FCFA",
      adresse: b.adresse || "",
      horaires: b.horaires || "",
      site_web: b.siteWeb || "",
      facebook: b.facebook || "",
      instagram: b.instagram || "",
      tiktok: b.tiktok || "",
      youtube: b.youtube || "",
      snapchat: b.snapchat || "",
      latitude: b.latitude === undefined ? null : b.latitude,
      longitude: b.longitude === undefined ? null : b.longitude,
      photos: b.photos || [],
      telephones: b.telephones || [],
      adresses: b.adresses || [],
      video: b.video || "",
      /* À LA CRÉATION, c'est ici que le secteur se pose : la boutique
         n'en a pas encore, et le verrou laisse passer le premier. Pour
         en CHANGER, il faut « changerSecteur() » — le verrou refuse
         l'écriture directe, qui laisserait les produits rangés sous un
         rayon que le nouveau secteur n'a pas. Renvoyer la valeur déjà
         en base ne change rien, donc ne lève pas. */
      categorie_id: b.categorieId || null,
      taux_marge: b.tauxMarge === undefined ? 20 : b.tauxMarge,
      revendeur_mode: b.revendeurMode === "public" ? "public" : "bizzoo",
      taux_revendeur: b.tauxRevendeur === undefined
        ? BOUTIQUE_DEFAUT.tauxRevendeur : b.tauxRevendeur,
      /* (3.70.0) Seulement si la base les connaît : une base d'avant
         refuserait la ligne entière pour deux colonnes qu'elle n'a pas. */
      ...(baseVendeurs ? {
        vendeurs: b.vendeurs === "multiples" ? "multiples" : "unique",
        part_vendeur_max: Number(b.partVendeurMax) || 80,
      } : {}),
      maj_le: new Date().toISOString(),
    };
  }

  /** Crée une boutique ou modifie son identité. Réservé à l'administrateur. */
  async function sauverBoutique(donnees) {
    const nom = (donnees.nomBoutique || "").trim();
    if (!nom) throw new Error("Le nom de la boutique est obligatoire.");
    const existante = donnees.id ? lireBoutique(donnees.id) : null;

    /* Logo : une image neuve part au stockage, sinon on garde l'ancienne. */
    let logo = existante ? existante.logo : "";
    if (donnees.logo && donnees.logo.dataUrl) {
      logo = "boutiques/" + Utils.uid("bou") + ".jpg";
      await Supabase.televerserImage(logo, donnees.logo.dataUrl);
    } else if (donnees.logo === null) {
      logo = "";
    }

    /* La marge de BIZZOO sur cette boutique. Un champ vide garde celle
       d'avant ; à la création, faute de mieux, celle par défaut. */
    const marge = lireTaux(donnees.tauxMarge);
    const tauxMarge = marge === null
      ? (existante ? existante.tauxMarge : BOUTIQUE_DEFAUT.tauxMarge)
      : marge;

    /* La marge sur les ventes aux revendeurs, de la même façon : un
       champ vide garde celle d'avant, et non zéro — sans quoi une
       modification de l'adresse remettrait la boutique à vendre au prix
       BIZZOO nu, sans que personne ne le demande. */
    const margeRev = lireTaux(donnees.tauxRevendeur);
    const tauxRevendeur = margeRev === null
      ? (existante ? existante.tauxRevendeur : BOUTIQUE_DEFAUT.tauxRevendeur)
      : margeRev;
    const revendeurMode = donnees.revendeurMode === "public" ? "public"
      : donnees.revendeurMode === "bizzoo" ? "bizzoo"
      : (existante ? existante.revendeurMode : BOUTIQUE_DEFAUT.revendeurMode);

    const boutique = {
      ...(existante || { ...BOUTIQUE_DEFAUT, actif: true }),
      ...donnees,
      logo,
      tauxMarge,
      tauxRevendeur,
      revendeurMode,
      nomBoutique: nom,
      id: existante ? existante.id : Utils.uid("bou"),
      ordre: existante ? existante.ordre
        : boutiques.reduce((m, b) => Math.max(m, b.ordre || 0), 0) + 1,
    };

    const ligne = ligneDepuisBoutique(boutique);
    const avant = existante ? await ligneBrute("boutiques", boutique.id) : null;
    if (existante) {
      await Supabase.requete("PATCH", "boutiques?id=eq." + encodeURIComponent(boutique.id), ligne);
      journaliser("boutique", "modification", "Boutique modifiée : " + nom, nom,
        aAnnuler("boutiques", [avant], [boutique.id]));
    } else {
      await Supabase.requete("POST", "boutiques", { id: boutique.id, ...ligne,
        cree_le: new Date().toISOString() });
      journaliser("boutique", "ajout", "Nouvelle boutique : " + nom, nom,
        aAnnuler("boutiques", [], [boutique.id]));
    }

    await chargerBoutiques();
    if (boutiqueId === boutique.id) reglages = { ...(lireBoutique(boutiqueId) || reglages) };
    return lireBoutique(boutique.id);
  }

  /** Ouvre ou ferme une boutique : fermée, elle disparaît de l'app client. */
  async function basculerBoutique(id) {
    const b = lireBoutique(id);
    if (!b) throw new Error("Cette boutique n'existe plus.");
    const actif = !b.actif;
    const avant = await ligneBrute("boutiques", id);
    await Supabase.requete("PATCH", "boutiques?id=eq." + encodeURIComponent(id),
      { actif, maj_le: new Date().toISOString() });
    journaliser("boutique", actif ? "activation" : "desactivation",
      (actif ? "Boutique ouverte : " : "Boutique fermée : ") + b.nomBoutique, b.nomBoutique,
      aAnnuler("boutiques", [avant], [id]), id);
    await chargerBoutiques();
    if (boutiqueId === id) reglages = { ...(lireBoutique(id) || reglages) };
    return lireBoutique(id);
  }

  /** Monte ou descend une boutique dans l'ordre d'affichage du client. */
  async function deplacerBoutique(id, sens) {
    const liste = boutiques.slice().sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
    const i = liste.findIndex((b) => b.id === id);
    const j = i + (sens === "haut" ? -1 : 1);
    if (i < 0 || j < 0 || j >= liste.length) return listerBoutiques();
    const tmp = liste[i]; liste[i] = liste[j]; liste[j] = tmp;
    for (let k = 0; k < liste.length; k++) {
      if (liste[k].ordre !== k + 1) {
        await Supabase.requete("PATCH", "boutiques?id=eq." + encodeURIComponent(liste[k].id),
          { ordre: k + 1 });
      }
    }
    return chargerBoutiques();
  }

  /**
   * Supprime une boutique : son catalogue, ses rayons et son slider
   * partent avec elle (la base s'en charge en cascade).
   */
  async function supprimerBoutique(id) {
    const b = lireBoutique(id);
    if (!b) throw new Error("Cette boutique n'existe plus.");
    if (boutiques.length <= 1) {
      throw new Error("C'est la dernière boutique : l'application doit en garder au moins une.");
    }
    await Supabase.requete("DELETE", "boutiques?id=eq." + encodeURIComponent(id));
    journaliser("boutique", "suppression", "Boutique supprimée : " + b.nomBoutique,
      b.nomBoutique, undefined, null);
    await chargerBoutiques();
    if (boutiqueId === id) choisirBoutique((boutiques[0] || {}).id);
    return listerBoutiques();
  }

  /* ---------- Démarrage ---------- */

  async function init() {
    if (!Supabase.estConfigure()) {
      const err = new Error("Configuration requise");
      err.nonConfigure = true;
      throw err;
    }
    await Supabase.chargerProfil();   // le rôle du compte : ce qu'il a le droit de faire

    /* L'enseigne d'abord : c'est elle qui accueille les clients, avant
       même qu'ils aient choisi une boutique. */
    const lignes = await Supabase.requete("GET", "boutique?select=*&id=eq.1");
    if (lignes && lignes.length) enseigne = boutiqueDepuisLigne(lignes[0]);

    try {
      await chargerBoutiques();
    } catch (err) {
      /* Base pas encore mise à jour : on retombe sur la boutique unique. */
      if (!/boutiques|does not exist|mise à jour de la base/i.test(err.message || "")) throw err;
      boutiques = [];
    }
    if (boutiques.length) {
      const depart = boutiqueDeDepart();
      if (depart) {
        boutiqueId = depart;
        reglages = { ...lireBoutique(depart) };
      }
      return;
    }
    /* Sans table des boutiques, l'ancienne ligne unique fait les deux. */
    reglages = { ...enseigne };
  }

  /* =====================================================
     L'enseigne

     BIZZOO n'est pas une boutique : c'est ce qui les réunit.
     Elle a donc ses propres coordonnées — nom, slogan, WhatsApp,
     adresse, réseaux… — que le client voit à l'accueil, avant
     d'entrer dans une boutique.
     ===================================================== */

  const lireEnseigne = () => ({ ...enseigne });

  async function majEnseigne(maj, libelleJournal) {
    const propre = { ...maj };
    if (maj.telephones !== undefined) propre.telephones = telephonesDepuisListe(maj.telephones);
    if (maj.adresses !== undefined) propre.adresses = adressesDepuisListe(maj.adresses);
    const avant = await ligneBrute("boutique", 1);
    enseigne = { ...enseigne, ...propre };
    const e = enseigne;
    await Supabase.requete("PATCH", "boutique?id=eq.1", {
      nom: e.nomBoutique,
      slogan: e.slogan,
      description: e.description,
      tel: e.tel,
      whatsapp: e.whatsapp,
      indicatif: e.indicatif,
      devise: e.devise,
      adresse: e.adresse,
      horaires: e.horaires,
      site_web: e.siteWeb || "",
      facebook: e.facebook,
      instagram: e.instagram,
      tiktok: e.tiktok,
      youtube: e.youtube,
      snapchat: e.snapchat,
      latitude: e.latitude,
      longitude: e.longitude,
      photos: e.photos || [],
      telephones: e.telephones || [],
      adresses: e.adresses || [],
      video: e.video || "",
      maj_le: new Date().toISOString(),
    });
    if (libelleJournal) {
      journaliser("boutique", "modification", libelleJournal, e.nomBoutique,
        aAnnuler("boutique", [avant], [1]), null);
    }
    return lireEnseigne();
  }

  /* ---------- Comptes de l'équipe (réservé à l'administrateur) ---------- */

  /* Trois rangs, du plus large au plus étroit. Chacun dit ce qu'il
     couvre, pour que le choix se fasse sans deviner. */
  const ROLES = {
    superadministrateur: {
      nom: "Super administrateur",
      aide: "Toute l'enseigne : les boutiques, les réglages BIZZOO et tous les comptes.",
      surToutesLesBoutiques: true,
    },
    administrateur: {
      nom: "Administrateur",
      aide: "Tout sur sa boutique : produits, rayons, slider, réglages et ses modérateurs.",
    },
    moderateur: {
      nom: "Modérateur",
      aide: "Les produits et les rayons de sa boutique, rien d'autre.",
    },
    /* LE LIVREUR N'EST PAS « L'ÉQUIPE » au sens de la base : il porte la
       marchandise, il ne tient rien. Ni catalogue, ni commandes, ni
       chiffres — et aucun montant nulle part. La base le lui refuse ;
       cette description n'est là que pour que celui qui nomme sache ce
       qu'il accorde. */
    livreur: {
      nom: "Livreur",
      aide: "Les courses qu'on lui confie, et rien d'autre : ce qu'il porte, " +
            "à qui et où. Aucun prix ne lui est montré.",
    },
    /* (3.70.0) Celui qui vend ses produits dans une boutique à vendeurs
       multiples. Il consulte ses produits, ses ventes et son solde, et
       demande ses versements — il ne modifie rien. */
    vendeur: {
      nom: "Vendeur",
      aide: "Ses produits dans une boutique à vendeurs multiples : il voit ses ventes, ce qui lui " +
            "revient et ses versements. Il ne modifie ni produit ni commande, et ne voit aucun client.",
    },
  };

  /** Les rôles qu'un compte a le droit de distribuer. */
  function rolesAttribuables() {
    if (Supabase.estSuper()) {
      /* (3.70.0) Le vendeur, seulement si la base le connaît. */
      return ["superadministrateur", "administrateur", "moderateur", "livreur"]
        .concat(baseVendeurs ? ["vendeur"] : []);
    }
    /* UN COMPTE DE BIZZOO NE NOMME PERSONNE, quel que soit son rang. Ce
       n'est pas une politesse d'écran : les règles de « profils »
       exigent une boutique non nulle, et il n'en a pas — la base
       refuserait. Lui proposer le bouton, c'était promettre un geste
       qui échoue. */
    /* SAUF L'ADMINISTRATEUR DE BIZZOO : le livreur (3.59.0), et le
       modérateur (3.63.0) — que le superadministrateur validera. */
    /* (3.81.0) Et le vendeur : le superadministrateur règle ensuite son
       lieu et ses produits (il en est prévenu). */
    if (Supabase.estAdminBizzoo()) return ["moderateur", "livreur"].concat(baseVendeurs ? ["vendeur"] : []);
    if (Supabase.estCompteEnseigne()) return [];
    /* Un administrateur nomme chez lui : des modérateurs et des livreurs. */
    return Supabase.estAdmin() ? ["moderateur", "livreur"] : [];
  }

  /* ---------- Les livraisons ----------
     Deux côtés qui ne se ressemblent pas : la BOUTIQUE confie une
     course, le LIVREUR la porte. Chacun passe par sa fonction, et la
     base décide — un livreur ne lit pas la table des commandes. */

  /** Les livreurs que cette boutique peut choisir. */
  async function listerLivreurs() {
    const lignes = await Supabase.rpcLecture("livreurs_boutique", {});
    return (lignes || []).map((l) => ({
      id: l.id, email: l.email || "",
      /* Le nom s'il y en a un, l'adresse sinon : un livreur sans nom
         doit rester choisissable, pas devenir un bouton vide. */
      nom: l.nom || "", tel: l.tel || "",
      affichage: l.nom || l.email || "Livreur",
      actif: l.actif !== false,
      /* CELUI-LÀ N'EST PAS DE LA MAISON : il porte pour toute
         l'enseigne. On le dit à l'écran — confier le nom, le numéro et
         l'adresse d'un client à quelqu'un d'extérieur à la boutique se
         fait les yeux ouverts, pas par un bouton qui ressemble aux
         autres. Une base pas encore à jour ne rend pas la colonne : on
         lit alors « faux », et rien n'est annoncé à tort. */
      bizzoo: l.bizzoo === true,
    }));
  }

  /** Confier la part d'une commande à un livreur — ou la reprendre. */
  async function confierLivraison(commande, boutique, livreur) {
    const combien = await Supabase.rpc("assigner_livreur", {
      commande, boutique, livreur: livreur || null });
    journaliser("commande", "modification",
      livreur ? "Livraison confiée" : "Livraison reprise",
      commande, undefined, boutique);
    return Number(combien) || 0;
  }

  /** Ce que le livreur connecté a à porter, et — seul montant qui en
   *  sorte — ce qu'il doit encaisser à la livraison. */
  async function mesLivraisons() {
    const lignes = await Supabase.rpcLecture("mes_livraisons", {});
    return (lignes || []).map((l) => ({
      commandeId: l.commande_id,
      numero: l.numero || "",
      boutiqueId: l.boutique_id || "",
      nomBoutique: l.nom_boutique || "",
      client: {
        nom: l.client_nom || "", tel: l.client_tel || "",
        indicatif: l.client_indicatif || "229",
        adresse: l.client_adresse || "", note: l.note || "",
      },
      etat: l.etat || "preparee",
      articles: Array.isArray(l.articles) ? l.articles : [],
      payeLe: l.paye_le || "",
      /* La part du reste qui revient à SA boutique : ce qu'il réclame
         au client. Zéro quand tout a été payé en ligne. */
      aEncaisser: Math.max(0, Number(l.a_encaisser) || 0),
      /* LA FICHE DE LA COURSE — la même que l'alerte : où récupérer,
         où livrer, les frais, le déjà-payé. Une base d'avant 3.59.0 ne
         la rend pas : l'écran retombe alors sur l'ancien affichage. */
      fiche: l.fiche && typeof l.fiche === "object" ? l.fiche : null,
      /* « Reçu » touché : vide tant que le livreur n'a pas accepté. Une
         base sans la colonne compte la course comme acceptée, pour ne
         pas montrer un bouton qu'elle ne sait pas traiter. */
      recuLe: "recu_le" in l ? l.recu_le || "" : "ancienne",
    }));
  }

  /** Les demandes ouvertes que ce livreur peut prendre : envoyées à
      tous dès le paiement, le premier qui touche « Commande reçue » la
      prend. Une base d'avant ne connaît pas la question : aucune. */
  async function coursesProposees() {
    let lignes;
    try {
      lignes = await Supabase.rpcLecture("courses_proposees", {});
    } catch (_) {
      return [];
    }
    return (lignes || []).filter((l) => l && l.fiche).map((l) => ({
      commandeId: l.commande_id,
      numero: l.numero || "",
      payeLe: l.paye_le || "",
      fiche: l.fiche,
    }));
  }

  /** « Commande reçue » sur une demande : toute la commande est à lui —
      toutes ses boutiques en livraison groupée. Le second arrive trop
      tard, et la base le lui dit. */
  async function prendreCourse(commande) {
    const combien = await Supabase.rpc("prendre_course", { commande });
    return Number(combien) || 0;
  }

  /** « Commande reçue » sur une course que la boutique lui a confiée :
      la base prévient le client (nom et numéro du livreur) et la
      boutique. */
  async function accepterCourse(commande, boutique) {
    const combien = await Supabase.rpc("accepter_course", { commande, boutique });
    return Number(combien) || 0;
  }

  /** « Je l'ai remise », avec ce qu'il a encaissé (3.59.0) : le montant,
      espèces ou Mobile Money, et un motif quand ce n'est pas ce qui était
      dû. Remettre et déclarer se font d'un seul geste, dans la base. */
  async function remettreCourse(commande, boutique, montant, mode, motif) {
    return Supabase.rpc("remettre_course", {
      commande, boutique, montant: Math.max(0, Math.round(Number(montant) || 0)),
      mode: mode || "aucun", motif: motif || "" });
  }

  /** (3.72.0) Une commande groupée se remet EN ENTIER : toutes ses
      boutiques d'un coup, et le client paie le reste en une fois. */
  async function remettreCommande(commande, montant, mode, motif) {
    return Supabase.rpc("remettre_commande", {
      commande, montant: Math.max(0, Math.round(Number(montant) || 0)),
      mode: mode || "aucun", motif: motif || "" });
  }

  /** (3.70.0) Le livreur se dit disponible pour les courses, ou non. */
  /** (4.11.0) L'état du téléphone de chaque livreur visible, par identifiant
      ({ etat, declare_le }). null : base d'avant. */
  async function telephonesLivreurs() {
    try {
      const lignes = await Supabase.requete("GET",
        "telephones_livreurs?select=profil_id,etat,declare_le", undefined, { avecSession: true });
      const parId = {};
      for (const l of lignes || []) parId[l.profil_id] = l;
      return parId;
    } catch (_) {
      return null;
    }
  }
  /** (4.11.0) Le livreur déclare ce que son téléphone permet. Sans bruit :
      une base d'avant, ou le réseau, ne doivent rien empêcher. */
  async function declarerEtatTelephone(etat) {
    try { return (await Supabase.rpc("declarer_etat_telephone", { etat })) === true; } catch (_) { return false; }
  }

  async function reglerDisponibilite(dispo) {
    const r = await Supabase.rpc("regler_disponibilite", { dispo: !!dispo });
    const p = Supabase.compte();
    if (p) p.disponible = r !== false;
    return r !== false;
  }

  /** Ce que le livreur a encaissé et pas encore rendu. Une base d'avant :
      rien à montrer. */
  async function maCaisse() {
    try {
      return (await Supabase.rpcLecture("ma_caisse", {})) || null;
    } catch (_) {
      return null;
    }
  }

  /** La caisse des livreurs : ce qui a été encaissé à la livraison sur
      les boutiques que l'on tient — rendu ou pas —, et les remises faites
      sans déclaration. */
  /* ---------- Le solde de la boutique, et ses reversements (3.59.0) ---------- */
  async function soldeBoutique(boutique) {
    const s = await Supabase.rpc("solde_boutique", { cible: boutique });
    const r = s && s.reception;
    return {
      gagne: Number(s.gagne) || 0, aVenir: Number(s.a_venir) || 0,
      dejaEncaisse: Number(s.deja_encaisse) || 0, reverse: Number(s.reverse) || 0,
      enAttente: Number(s.en_attente) || 0, disponible: Number(s.disponible) || 0,
      devise: s.devise || "FCFA",
      reception: r ? { tel: r.tel || "", reseau: r.reseau || "", titulaire: r.titulaire || "",
                       majLe: r.maj_le || "", majPar: r.maj_par || "" } : null,
    };
  }
  async function reglerReception(boutique, tel, reseau, titulaire) {
    const r = await Supabase.rpc("regler_reception", { cible: boutique, tel: tel || "", reseau: reseau || "",
      titulaire: titulaire || "" });
    journaliser("boutique", "modification", "Numéro de réception réglé : " + (r && r.reseau) + " " + (r && r.tel),
      boutique, undefined, boutique);
    return r;
  }
  async function demanderReversement(boutique, montant) {
    const id = await Supabase.rpc("demander_reversement", { cible: boutique, montant: Math.round(Number(montant) || 0) });
    journaliser("boutique", "ajout", "Reversement demandé : " + montant, boutique, undefined, boutique);
    return id;
  }
  /* (3.81.0) Un reversement, c'est des commandes entières — ou tout le
     solde. « genre » : boutique, livreur ou vendeur ; « cible » : la
     boutique (rien pour un livreur ou un vendeur, qui demande pour lui). */
  async function commandesAReverser(genre, cible) {
    const lignes = await Supabase.rpcLecture("commandes_a_reverser", { genre, cible: cible || null });
    return (lignes || []).map((l) => ({ id: l.commande_id, numero: l.numero || l.commande_id,
      payeLe: l.paye_le || "", part: n0(l.part), reste: n0(l.reste) }));
  }
  async function demanderReversementCommandes(genre, commandes, cible) {
    const id = await Supabase.rpcLecture("demander_reversement_commandes",
      { genre, commandes: commandes || [], cible: cible || null });
    if (genre === "boutique") {
      journaliser("boutique", "ajout", "Reversement demandé : commandes " + (commandes || []).join(", "),
        cible, undefined, cible);
    }
    return id;
  }
  /** Les commandes d'une demande, pour qui la tranche. */
  async function operationsReversement(genre, id) {
    const o = await Supabase.rpcLecture("reversement_operations", { genre, cible: id });
    return {
      nonRattache: n0(o && o.non_rattache),
      commandes: ((o && o.commandes) || []).map((c) => ({
        id: c.commande_id, numero: c.numero || c.commande_id, payeLe: c.paye_le || "", client: c.client || "",
        total: n0(c.total), part: n0(c.part), couvert: n0(c.couvert), paiement: c.paiement || "",
        transaction: c.transaction || "", confirmePar: c.confirme_par || "", origine: c.origine || "",
        alertes: Array.isArray(c.alertes) ? c.alertes : [] })),
    };
  }
  async function reversements(boutique) {
    const lignes = await Supabase.rpcLecture("reversements_liste", { cible: boutique || null });
    return (lignes || []).map((l) => ({
      id: l.id, boutiqueId: l.boutique_id, nomBoutique: l.nom_boutique || "", montant: Number(l.montant) || 0,
      tel: l.tel || "", reseau: l.reseau || "", titulaire: l.titulaire || "", etat: l.etat,
      demandePar: l.demande_par || "", demandeLe: l.demande_le || "", decidePar: l.decide_par || "",
      decideLe: l.decide_le || "", reference: l.reference || "", motif: l.motif || "", devise: l.devise || "FCFA",
    }));
  }
  async function deciderReversement(id, accord, reference, motif) {
    const r = await Supabase.rpc("decider_reversement", { cible: id, accord: !!accord,
      reference: reference || "", motif: motif || "" });
    journaliser("boutique", "modification", (accord ? "Reversement envoyé, réf. " + reference : "Reversement refusé"),
      String(id));
    return r;
  }

  /* ---------- Le solde des livreurs (3.64.0) ----------
     80 % des frais de chaque commande qu'il a remise ; reversés comme
     aux boutiques. La base calcule et décide ; ces fonctions ne font
     que relayer. */
  async function soldeLivreur(livreur) {
    const s = await Supabase.rpc("solde_livreur", livreur ? { cible: livreur } : {});
    const r = s && s.reception;
    return {
      gagne: Number(s.gagne) || 0, aVenir: Number(s.a_venir) || 0, reverse: Number(s.reverse) || 0,
      enAttente: Number(s.en_attente) || 0, disponible: Number(s.disponible) || 0,
      taux: Number(s.taux) || 0, devise: s.devise || "FCFA",
      reception: r ? { tel: r.tel || "", reseau: r.reseau || "", titulaire: r.titulaire || "",
                       majLe: r.maj_le || "" } : null,
      courses: (s.courses || []).map((c) => ({
        commandeId: c.commande_id, numero: c.numero || "", frais: Number(c.frais) || 0,
        taux: Number(c.taux) || 0, montant: Number(c.montant) || 0, crediteLe: c.credite_le || "",
        vehicule: c.vehicule || "", distanceKm: c.distance_km == null ? null : Number(c.distance_km),
      })),
    };
  }
  const reglerReceptionLivreur = (tel, reseau, titulaire) =>
    Supabase.rpc("regler_reception_livreur", { tel: tel || "", reseau: reseau || "", titulaire: titulaire || "" });
  const demanderReversementLivreur = (montant) =>
    Supabase.rpc("demander_reversement_livreur", { montant: Math.round(Number(montant) || 0) });
  async function reversementsLivreurs() {
    const lignes = await Supabase.rpcLecture("reversements_livreurs_liste", {});
    /* (3.72.0) Le nom du compte MoMo noté par l'équipe, pour le comparer
       à celui que MoMo affiche avant d'envoyer. Le livreur ne le lit pas
       (sa fiche lui reste fermée) : seul le superadministrateur en a besoin. */
    const momo = {};
    const ids = [...new Set((lignes || []).map((l) => l.livreur_id).filter(Boolean))];
    if (ids.length && Supabase.estSuper()) {
      try {
        const fiches = await Supabase.requete("GET", "profils?select=id,momo_nom&id=in.(" +
          ids.map(encodeURIComponent).join(",") + ")", undefined, { avecSession: true });
        for (const f of fiches || []) momo[f.id] = String(f.momo_nom || "");
      } catch (_) { /* une base d'avant : pas de nom à comparer */ }
    }
    return (lignes || []).map((l) => ({
      momoNom: momo[l.livreur_id] || "",
      id: l.id, livreurId: l.livreur_id, nomBoutique: l.nom_livreur || "Livreur", montant: Number(l.montant) || 0,
      tel: l.tel || "", reseau: l.reseau || "", titulaire: l.titulaire || "", etat: l.etat,
      demandePar: "", demandeLe: l.demande_le || "", decidePar: l.decide_par || "",
      decideLe: l.decide_le || "", reference: l.reference || "", motif: l.motif || "", devise: "FCFA",
      livreur: true,
    }));
  }
  async function deciderReversementLivreur(id, accord, reference, motif) {
    const r = await Supabase.rpc("decider_reversement_livreur", { cible: id, accord: !!accord,
      reference: reference || "", motif: motif || "" });
    journaliser("compte", "modification",
      (accord ? "Gains d'un livreur envoyés, réf. " + reference : "Reversement d'un livreur refusé"), String(id));
    return r;
  }

  /* ---------- (3.70.0) Les vendeurs ----------
     Un vendeur propose ses produits dans une boutique à vendeurs
     multiples. Sa part se calcule et se fige en base, ligne par ligne ;
     ces fonctions ne font que relayer. */
  const n0 = (v) => Number(v) || 0;
  async function listerVendeurs() {
    try {
      const l = await Supabase.rpcLecture("vendeurs_liste", {});
      return (Array.isArray(l) ? l : []).map((v) => ({ id: v.id, nom: v.nom || "Vendeur", tel: v.tel || "" }));
    } catch (_) {
      return [];   // base d'avant
    }
  }
  /* (3.78.0) Le lieu d'un vendeur : son commerce, son numéro, son adresse
     écrite, sa position, ses horaires. Le superadministrateur l'écrit. */
  const lieuDepuis = (l) => ({
    nom: (l && l.nom) || "", tel: (l && l.tel) || "", indicatif: (l && l.indicatif) || "229",
    adresse: (l && l.adresse) || "",
    latitude: l && typeof l.latitude === "number" ? l.latitude : null,
    longitude: l && typeof l.longitude === "number" ? l.longitude : null,
    ouvertures: l && l.ouvertures && typeof l.ouvertures === "object" ? l.ouvertures : null,
    connu: !!(l && l.connu),
  });
  async function lieuVendeur(id) {
    return lieuDepuis(await Supabase.rpcLecture("lieu_vendeur", { cible: id }));
  }
  async function enregistrerLieuVendeur(id, lieu) {
    const r = await Supabase.rpc("enregistrer_lieu_vendeur", { cible: id, lieu: {
      nom: lieu.nom || "", tel: lieu.tel || "", indicatif: lieu.indicatif || "229", adresse: lieu.adresse || "",
      latitude: lieu.latitude, longitude: lieu.longitude, ouvertures: lieu.ouvertures || null } });
    journaliser("vendeur", "lieu", "Lieu du vendeur « " + (lieu.nom || "") + " » enregistré", id);
    return lieuDepuis(r);
  }
  /** (4.16.1) Chez quel vendeur se récupère chaque produit : la règle de la
      base (« points_retrait »), la même que pour les frais. Nul : illisible. */
  async function vendeurDuProduit() {
    try {
      const l = await Supabase.rpcLecture("points_retrait", {});
      const m = new Map();
      for (const v of Array.isArray(l) ? l : []) for (const p of v.produits || []) m.set(p, { id: v.id, nom: v.nom || "Vendeur" });
      return m;
    } catch (_) {
      return null;
    }
  }
  /** Le lieu de chaque vendeur, par identifiant (une base d'avant : rien). */
  async function lieuxVendeurs() {
    try {
      const l = await Supabase.rpcLecture("lieux_vendeurs", {});
      const m = new Map();
      for (const x of Array.isArray(l) ? l : []) {
        m.set(x.vendeur_id, { position: typeof x.latitude === "number", horaires: !!x.horaires,
          adresse: x.adresse || "", nom: x.nom || "", tel: x.tel || "" });
      }
      return m;
    } catch (_) {
      return null;
    }
  }
  function soldeDepuis(s) {
    const r = s && s.reception;
    return {
      ventes: n0(s.ventes), gagne: n0(s.gagne), aVenir: n0(s.a_venir), reverse: n0(s.reverse),
      enAttente: n0(s.en_attente), disponible: n0(s.disponible), devise: s.devise || "FCFA",
      reception: r ? { tel: r.tel || "", reseau: r.reseau || "", titulaire: r.titulaire || "",
                       majLe: r.maj_le || "" } : null,
    };
  }
  async function espaceVendeur(vendeur) {
    const e = await Supabase.rpcLecture("espace_vendeur", vendeur ? { cible: vendeur } : {});
    return {
      vendeur: e.vendeur ? { id: e.vendeur.id, nom: e.vendeur.nom || "", tel: e.vendeur.tel || "" } : null,
      solde: soldeDepuis(e.solde || {}),
      produits: (e.produits || []).map((p) => ({
        id: p.id, nom: p.nom || "", code: p.code || "", boutique: p.boutique || "", prix: n0(p.prix),
        taux: p.taux == null ? null : Number(p.taux), part: n0(p.part), stock: n0(p.stock),
        surCommande: !!p.sur_commande, vendus: n0(p.vendus), enCours: n0(p.en_cours),
        ventes: n0(p.ventes), gagne: n0(p.gagne),
        /* (3.80.0) Sa photo, et « Non disponible » posé par le vendeur. */
        image: p.image ? (/^https?:/.test(p.image) ? p.image : Supabase.urlImage(p.image)) : "",
        enPause: p.en_pause === true,
      })),
      lignes: (e.lignes || []).map((l) => ({
        le: l.le || "", numero: l.numero || "", produit: l.produit || "", quantite: n0(l.quantite),
        prix: n0(l.prix), taux: l.taux == null ? null : Number(l.taux), part: n0(l.part),
        statut: l.statut || "en_attente",
      })),
      versements: (e.versements || []).map((v) => ({
        id: v.id, montant: n0(v.montant), etat: v.etat, tel: v.tel || "", reseau: v.reseau || "",
        demandeLe: v.demande_le || "", decideLe: v.decide_le || "", reference: v.reference || "",
        motif: v.motif || "",
      })),
    };
  }
  /** (3.80.0) « Disponible » / « Non disponible » : le vendeur, sur SES produits. */
  const produitDisponible = (produit, dispo) =>
    Supabase.rpc("vendeur_produit_disponible", { produit, dispo: !!dispo });
  /** (3.80.0) Son nom affiché — le sien, et rien d'autre. */
  const modifierMonNom = (nom) => Supabase.rpc("modifier_mon_nom", { nom: String(nom || "") });
  const reglerReceptionVendeur = (tel, reseau, titulaire) =>
    Supabase.rpc("regler_reception_vendeur", { tel: tel || "", reseau: reseau || "", titulaire: titulaire || "" });
  const demanderReversementVendeur = (montant) =>
    Supabase.rpc("demander_reversement_vendeur", { montant: Math.round(Number(montant) || 0) });
  async function reversementsVendeurs() {
    let lignes;
    try {
      lignes = await Supabase.rpcLecture("reversements_vendeurs_liste", {});
    } catch (_) {
      return [];   // base d'avant
    }
    return (lignes || []).map((l) => ({
      id: l.id, vendeurId: l.vendeur_id, nomBoutique: l.nom_vendeur || "Vendeur", montant: n0(l.montant),
      tel: l.tel || "", reseau: l.reseau || "", titulaire: l.titulaire || "", etat: l.etat,
      demandePar: "", demandeLe: l.demande_le || "", decidePar: l.decide_par || "",
      decideLe: l.decide_le || "", reference: l.reference || "", motif: l.motif || "", devise: "FCFA",
      vendeur: true,
    }));
  }
  async function deciderReversementVendeur(id, accord, reference, motif) {
    const r = await Supabase.rpc("decider_reversement_vendeur", { cible: id, accord: !!accord,
      reference: reference || "", motif: motif || "" });
    journaliser("compte", "modification",
      (accord ? "Gains d'un vendeur envoyés, réf. " + reference : "Versement d'un vendeur refusé"), String(id));
    return r;
  }
  async function ventesVendeurs() {
    const l = await Supabase.rpcLecture("ventes_vendeurs", {});
    return (Array.isArray(l) ? l : []).map((v) => ({
      id: v.id, nom: v.nom || "Vendeur", tel: v.tel || "", actif: v.actif !== false, produits: n0(v.produits),
      ventes: n0(v.ventes), part: n0(v.part), commission: n0(v.commission), aVenir: n0(v.a_venir),
      reverse: n0(v.reverse), enAttente: n0(v.en_attente), disponible: n0(v.disponible),
    }));
  }
  /** (4.8.0) La clé des cartes Google : publique par nature (le navigateur
      la joint à chaque image de carte). "" : aucune ; null : base d'avant. */
  async function lireCleCartes() {
    try {
      const l = await Supabase.requete("GET", "cartes_reglage?select=cle_tuiles&id=eq.1", undefined, { avecSession: true });
      return String(((l || [])[0] || {}).cle_tuiles || "");
    } catch (_) {
      return null;
    }
  }
  async function reglerCleCartes(cle) {
    const c = String(cle || "").trim();
    await Supabase.rpc("regler_cle_cartes", { cle: c });
    journaliser("reglages", "modification", c ? "Clé des cartes Google réglée" : "Clé des cartes Google retirée", "cartes");
    if (typeof FondCarte !== "undefined") FondCarte.oublier();
    return c;
  }
  /** (4.6.0) Les visiteurs de la boutique : des totaux, jamais une personne. */
  async function statistiquesVisiteurs({ depuis, jusqu }) {
    return (await Supabase.rpcLecture("statistiques_visiteurs", { depuis: depuis || null, jusqu: jusqu || null })) || {};
  }
  /** (4.9.0) Les alertes de sécurité, au superadministrateur. */
  async function alertesSecurite() {
    const l = await Supabase.rpcLecture("alertes_securite_recentes", {});
    return Array.isArray(l) ? l : [];
  }
  /** (4.17.0) Les campagnes et ce que donnent les notifications : des nombres, jamais qui. */
  async function campagnes() {
    const l = await Supabase.rpcLecture("campagnes_liste", {});
    return Array.isArray(l) ? l : [];
  }
  async function resultatsNotifications(jours) {
    return (await Supabase.rpcLecture("resultats_push", { les_jours: jours })) || {};
  }
  async function apercuCampagne(categorieId) {
    return (await Supabase.rpcLecture("apercu_campagne",
      { la_cible: categorieId ? "categorie" : "tous", la_categorie: categorieId || null })) || {};
  }
  async function creerCampagne(c) {
    const id = await Supabase.rpc("creer_campagne", { le_titre: c.titre, le_corps: c.corps,
      la_cible: c.categorieId ? "categorie" : "tous", la_categorie: c.categorieId || null,
      il_ouvre: c.ouvre, quel_id: c.ouvreId || "", quand: c.quand || null });
    journaliser("reglages", "ajout", "Campagne de notifications : " + c.titre, String(id));
    return id;
  }
  async function arreterCampagne(id) {
    const oui = await Supabase.rpc("arreter_campagne", { laquelle: Number(id) });
    if (!oui) throw new Error("Cette campagne est déjà terminée.");
    journaliser("reglages", "modification", "Campagne de notifications arrêtée", String(id));
  }
  async function historiqueParts() {
    const l = await Supabase.rpcLecture("parts_vendeurs_historique_liste", {});
    return (Array.isArray(l) ? l : []).map((h) => ({
      le: h.le || "", produit: h.produit || "", boutique: h.boutique || "",
      vendeurAvant: h.vendeur_avant || "", vendeurApres: h.vendeur_apres || "",
      tauxAvant: h.taux_avant == null ? null : Number(h.taux_avant),
      tauxApres: h.taux_apres == null ? null : Number(h.taux_apres), prix: n0(h.prix), par: h.par || "",
    }));
  }

  async function caisseLivreurs() {
    const lignes = await Supabase.rpcLecture("caisse_livreurs", {});
    return (lignes || []).map((l) => ({
      id: l.id == null ? null : Number(l.id),
      commandeId: l.commande_id, numero: l.numero || "",
      boutiqueId: l.boutique_id || "", nomBoutique: l.nom_boutique || "",
      livreurId: l.livreur_id || "", livreurNom: l.livreur_nom || "", livreurTel: l.livreur_tel || "",
      du: Number(l.du) || 0, montant: l.montant == null ? null : Number(l.montant),
      mode: l.mode || "", motif: l.motif || "",
      encaisseLe: l.encaisse_le || "", remisLe: l.remis_le || "", remisPar: l.remis_par_nom || "",
      contesteLe: l.conteste_le || "", contesteMotif: l.conteste_motif || "",
      declare: l.declare !== false, devise: l.devise || "FCFA",
    }));
  }

  /** Le livreur refuse une course pas encore partie (3.59.0). La
      boutique est prévenue et peut la confier à nouveau ; la demande se
      rouvre aux autres livreurs. */
  async function refuserCourse(commande, motif) {
    return Supabase.rpc("refuser_course", { commande, motif: motif || "" });
  }

  /** Ce que la boutique voit de la livraison de ses commandes : qui a
      pris la course, s'il l'a acceptée, et le dernier refus. Une base
      d'avant ne connaît pas la question : rien. */
  async function livraisonDesCommandes(ids) {
    if (!ids || !ids.length) return [];
    try {
      const lignes = await Supabase.rpcLecture("livraison_des_commandes", { cibles: ids });
      return (lignes || []).map((l) => ({
        commandeId: l.commande_id, boutiqueId: l.boutique_id || "",
        livreurNom: l.livreur_nom || "", livreurTel: l.livreur_tel || "",
        livreurBizzoo: !!l.livreur_bizzoo, recuLe: l.recu_le || "",
        refusNom: l.refus_nom || "", refusMotif: l.refus_motif || "", refuseLe: l.refuse_le || "",
      }));
    } catch (_) {
      return [];
    }
  }

  /** « Argent reçu du livreur ». */
  async function marquerRemis(ids) {
    return Number(await Supabase.rpc("marquer_remis", { ids })) || 0;
  }

  /** « Je l'ai prise » / « Je l'ai remise ». Deux gestes, pas plus. */
  async function avancerLivraison(commande, boutique, vers) {
    const combien = await Supabase.rpc("avancer_livraison",
      { commande, boutique, vers });
    return Number(combien) || 0;
  }

  /** Ce compte est-il sous ma responsabilité ? */
  /* CEUX QUI VOUS ONT CRÉÉ (3.59.0) : votre créateur, le sien, et ainsi
     de suite. On ne modifie pas leurs droits — la base le refuse, l'écran
     ne propose donc pas de crayon. Recalculé à chaque lecture des comptes. */
  let mesCreateurs = new Set();
  function calculerCreateurs(comptes) {
    /* (3.81.0) Entre superadministrateurs, plus de créateur protégé : un
       superadministrateur nommé par un autre a tous les droits. */
    if (Supabase.estSuper()) { mesCreateurs = new Set(); return; }
    const parId = new Map(comptes.map((c) => [c.id, c]));
    const vus = new Set();
    let ici = parId.get(Supabase.identifiant());
    while (ici && ici.creePar && !vus.has(ici.creePar) && vus.size < 20) {
      vus.add(ici.creePar);
      ici = parId.get(ici.creePar);
    }
    mesCreateurs = vus;
  }
  const estMonCreateur = (c) => !!c && mesCreateurs.has(c.id);

  function gereLeCompte(c) {
    if (!c) return false;
    if (estMonCreateur(c)) return false;
    if (Supabase.estSuper()) return true;
    /* (3.63.0) L'ADMINISTRATEUR DE BIZZOO : tous les livreurs, et les
       modérateurs qu'il a créés tant qu'ils attendent leur validation.
       Avant, aucun crayon ne s'affichait sur ses livreurs — la règle
       ci-dessous exige une boutique, et il n'en a pas. */
    if (Supabase.estAdminBizzoo()) {
      return c.role === "livreur" ||
        (c.role === "moderateur" && c.aValider && c.creePar === Supabase.identifiant());
    }
    /* LES DEUX RANGS QU'UN ADMINISTRATEUR NOMME, ET DONC LES DEUX
       QU'IL DOIT POUVOIR REPRENDRE. Le livreur manquait ici alors que
       « rolesAttribuables() » le lui offrait déjà : il créait un
       porteur et n'avait plus aucun crayon pour lui donner son nom et
       son numéro. Un rang qu'on peut donner et jamais reprendre n'est
       pas un rang, c'est un piège. */
    return Supabase.estAdmin() &&
      (c.role === "moderateur" || c.role === "livreur") &&
      !!c.boutiqueId && c.boutiqueId === Supabase.boutiqueDuCompte();
  }

  function compteDepuisLigne(l) {
    return {
      id: l.id,
      email: l.email || "",
      role: ROLES[l.role] ? l.role : "moderateur",
      actif: l.actif !== false,
      nom: l.nom || "",
      tel: l.tel || "",
      peutModifier: l.peut_modifier_produits !== false,
      boutiqueId: l.boutique_id || "",
      /* Les interrupteurs d'un compte d'enseigne. Une base pas encore
         mise à jour n'a pas ces colonnes : on prend les défauts du
         schéma, et rien ne s'ouvre pour autant — « est_compte_enseigne() »
         reste faux tant que les colonnes n'existent pas. */
      peutCommandes: l.peut_commandes !== false,
      peutBoutiques: l.peut_boutiques === true,
      peutFinances: l.peut_finances === true,
      /* (3.68.0) Le droit « Faire livrer », accordé par le superadministrateur. */
      faireLivrer: l.peut_faire_livrer === true,
      creeLe: versMs(l.cree_le),
      /* Qui l'a créé, et son numéro vérifié par un code reçu. Écrits par
         la base, jamais par cet écran ; une base d'avant ne les a pas, et
         l'écran dit alors simplement qu'il ne sait pas. */
      creePar: l.cree_par || "",
      creeParNom: l.cree_par_nom || "",
      telVerifie: l.tel_verifie === true,
      /* (3.63.0) Créé par l'administrateur de BIZZOO : il attend que le
         superadministrateur l'active. */
      aValider: l.a_valider === true,
      /* (3.64.0) Le véhicule d'un livreur. Une base d'avant n'a pas la
         colonne : undefined, et l'écran ne le propose pas. */
      vehicule: l.vehicule === undefined ? undefined : (l.vehicule === "tricycle" ? "tricycle" : "moto"),
      /* (3.72.0) Le nom du compte MoMo d'un livreur, noté par l'équipe :
         c'est lui qu'on compare au nom affiché par MoMo avant de lui
         reverser ses gains. Une base d'avant : undefined, rien à l'écran. */
      momoNom: l.momo_nom === undefined ? undefined : String(l.momo_nom || ""),
      /* (4.7.0) « Disponible pour les courses » : son téléphone envoie alors
         sa position, application fermée. Une base d'avant : undefined. */
      disponible: l.disponible === undefined ? undefined : l.disponible !== false,
    };
  }

  /**
   * Un compte de BIZZOO : de l'équipe, rattaché à AUCUNE boutique, et
   * pas superadministrateur. C'est la boutique vide qui le définit, pas
   * son rang — le même critère qu'en base.
   */
  const estCompteEnseigne = (c) => !!c && !c.boutiqueId &&
    (c.role === "administrateur" || c.role === "moderateur");

  /* Le mot que les écrans envoient pour dire « aucune boutique, et
     c'est voulu ». Il ne descend jamais jusqu'à la base : le store le
     traduit en « null ». */
  const ENSEIGNE = "__enseigne";

  /* ---------- La position des livreurs ----------
     Un livreur valide son compte en enregistrant sa position : la
     géolocalisation de son téléphone, et son adresse. C'est lui qui
     l'écrit (« enregistrer_ma_position ») ; sa boutique et l'enseigne la
     lisent. */

  /** La position de chaque livreur visible, par identifiant. null : base d'avant. */
  async function positionsLivreurs() {
    try {
      const lignes = await Supabase.requete("GET",
        "positions_livreurs?select=profil_id,latitude,longitude,adresse,enregistre_le",
        undefined, { avecSession: true });
      const parId = {};
      for (const l of lignes || []) parId[l.profil_id] = l;
      return parId;
    } catch (_) {
      return null;
    }
  }

  /** La position du livreur connecté : la ligne, null s'il n'en a pas,
      undefined si la base ne connaît pas encore la question. */
  async function maPosition() {
    const moi = Supabase.identifiant();
    if (!moi) return undefined;
    try {
      const lignes = await Supabase.requete("GET",
        "positions_livreurs?select=*&profil_id=eq." + encodeURIComponent(moi),
        undefined, { avecSession: true });
      return (lignes || [])[0] || null;
    } catch (_) {
      return undefined;
    }
  }

  async function enregistrerMaPosition({ latitude, longitude, adresse, precision }) {
    return Supabase.rpcLecture("enregistrer_ma_position", {
      lat: latitude, lng: longitude, adresse: String(adresse || "").trim(),
      precision_m: precision == null ? null : Math.round(precision) });
  }

  async function listerComptes() {
    const lignes = await Supabase.requete("GET",
      "profils?select=*&order=role.asc,email.asc", undefined, { avecSession: true });
    const comptes = (lignes || []).map(compteDepuisLigne);
    calculerCreateurs(comptes);
    return comptes;
  }

  /**
   * Crée le compte dans Supabase, puis lui donne son rôle. La fiche existe
   * déjà — la base la pose à la création du compte — il ne reste qu'à
   * l'activer et à inscrire le rôle voulu.
   */
  async function creerCompte(email, motDePasse, role, boutiqueRattachee, nom, tel) {
    const adresse = String(email || "").trim().toLowerCase();
    /* UN LIVREUR ENTRE PAR SON NUMÉRO : son e-mail est facultatif. Le
       reste de l'équipe garde l'e-mail comme identifiant. */
    const parNumero = role === "livreur" || role === "vendeur";
    if (parNumero ? adresse && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adresse)
                  : !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adresse)) {
      throw new Error("Indiquez une adresse email valide.");
    }
    /* LE NUMÉRO N'EST PLUS FACULTATIF : c'est là que part le code de
       connexion par SMS. Un compte créé sans numéro ne pourrait plus
       entrer le jour où l'enseigne exige le code. */
    if (String(tel || "").replace(/\D/g, "").length < 8) {
      throw new Error("Indiquez son numéro de téléphone : c'est là que partira son code de connexion.");
    }
    if (String(motDePasse || "").length < 6) throw new Error("Le mot de passe doit faire 6 caractères au moins.");
    if (!ROLES[role]) throw new Error("Choisissez le rôle du compte.");

    /* Une boutique et une seule — ou AUCUNE, et cela veut dire DEUX
       choses selon le rang. Pour un administrateur ou un modérateur,
       c'est un compte de BIZZOO qui travaille sur toutes les
       boutiques. Pour un LIVREUR, c'est un porteur de BIZZOO : toutes
       les boutiques peuvent lui confier une course, et il n'hérite
       d'aucun droit pour autant. Les deux cas sont réservés au
       superadministrateur — lui seul décide de ce qui dépasse une
       boutique. */
    let attachee = null;
    /* (3.70.0) Un vendeur est de BIZZOO : il peut vendre dans plusieurs
       boutiques à vendeurs multiples, et n'est rattaché à aucune. */
    if (role !== "superadministrateur" && role !== "vendeur" && boutiques.length) {
      const choix = boutiqueRattachee || "";
      /* « __enseigne » EST UN CHOIX, « » EST UN OUBLI. Les confondre,
         c'était faire d'un menu laissé vide un compte qui regarde
         toutes les boutiques — le contraire de ce qu'on voulait. */
      if (choix === ENSEIGNE) {
        if (!Supabase.estSuper() && !(Supabase.estAdminBizzoo() &&
            (role === "livreur" || role === "moderateur" || role === "vendeur"))) {
          throw new Error("Seul le superadministrateur crée un compte de BIZZOO.");
        }
        attachee = null;
      } else if (!choix) {
        throw new Error("Choisissez la boutique confiée à ce compte.");
      } else if (!lireBoutique(choix)) {
        throw new Error("Cette boutique n'existe plus.");
      } else {
        attachee = choix;
      }
    }
    if (!rolesAttribuables().includes(role)) {
      throw new Error("Vous ne pouvez pas créer un compte de ce rang.");
    }
    if (!Supabase.estSuper() &&
        !(Supabase.estAdminBizzoo() && (role === "livreur" || role === "moderateur" || role === "vendeur")) &&
        (attachee || "") !== Supabase.boutiqueDuCompte()) {
      throw new Error("Vous ne créez des comptes que pour votre boutique.");
    }

    /* « compte: equipe » : un compte né d'un numéro passerait, sinon,
       pour un acheteur — la base ne lui poserait pas de fiche. */
    const cree = parNumero
      ? await Supabase.creerCompteTelephone(tel, motDePasse,
          /* (3.76.0) Pas de code à la création : la première connexion
             du livreur en demande un, le seul qui serve. */
          { compte: "equipe", nom: String(nom || "").trim(), sans_premier_sms: true })
      : await Supabase.creerCompte(adresse, motDePasse);
    /* LE NOM ET LE NUMÉRO SONT POSÉS ICI, à la création, et pas
       laissés pour plus tard. « Plus tard » n'arrive pas : le compte
       part en service avec son adresse e-mail pour seul nom, et c'est
       cette adresse que la boutique lit dans « Confier à un livreur »
       le jour où elle cherche qui appeler. */
    /* (3.63.0) Le modérateur de l'administrateur de BIZZOO naît inactif :
       le superadministrateur le validera. La base y veille aussi.
       (4.5.0) Le vendeur aussi : l'administrateur le crée sur place, avec
       son lieu ; le superadministrateur n'a plus qu'à le valider. */
    const aValider = !Supabase.estSuper() && Supabase.estAdminBizzoo() &&
      (role === "moderateur" || role === "vendeur");
    const fiche = {
      id: cree.id, email: adresse, role, actif: !aValider, boutique_id: attachee,
      nom: String(nom || "").trim(), tel: String(tel || "").trim(),
    };
    await Supabase.requete("POST", "profils?on_conflict=id", fiche, { upsert: true });
    const ou = attachee ? " (" + (lireBoutique(attachee) || {}).nomBoutique + ")"
      : role === "livreur" ? " (BIZZOO — toutes les boutiques)"
      : role === "vendeur" ? " (BIZZOO)" : "";
    const qui = adresse || String(tel || "").trim();
    journaliser("compte", "ajout", ROLES[role].nom + " ajouté : " + qui + ou +
      (aValider ? " — à valider par le superadministrateur" : ""), qui,
      undefined, attachee || null);
    return { ...compteDepuisLigne({ ...fiche, a_valider: aValider }),
      confirmationRequise: cree.confirmationRequise };
  }

  /**
   * BIZZOO crée un revendeur (3.59.0) : le compte naît par son numéro,
   * comme un client qui s'inscrit, puis la base pose sa fiche — une
   * demande en attente, avec son commerce et son adresse.
   */
  async function creerRevendeur({ nom, tel, motDePasse, commerce, adresse }) {
    const n = String(nom || "").trim();
    const t = String(tel || "").trim();
    if (!n) throw new Error("Indiquez le nom du revendeur.");
    if (t.replace(/\D/g, "").length < 8) throw new Error("Indiquez son numéro de téléphone.");
    if (String(motDePasse || "").length < 6) throw new Error("Le mot de passe doit faire 6 caractères au moins.");
    if (String(adresse || "").trim().length < 3) throw new Error("Indiquez l'adresse de son commerce.");
    /* (3.59.0) Tout administrateur crée un revendeur ; BIZZOO seul le valide. */
    if (!(Supabase.estSuper() || Supabase.estAdminBizzoo() || Supabase.estAdmin())) {
      throw new Error("Seul un administrateur crée un compte revendeur.");
    }
    const cree = await Supabase.creerCompteTelephone(t, motDePasse, { compte: "client", nom: n, sans_premier_sms: true });
    await Supabase.rpc("creer_fiche_revendeur", {
      cible: cree.id, nom: n, tel: t, message: String(commerce || "").trim(),
      adresse: String(adresse || "").trim(),
    });
    journaliser("compte", "ajout", "Revendeur créé : " + n + " (" + t + ")", n);
    return cree;
  }

  async function majCompte(id, maj) {
    /* Les noms de l'application ne sont pas ceux de la base. */
    const ligne = { ...maj };
    if (maj.peutModifier !== undefined) {
      ligne.peut_modifier_produits = !!maj.peutModifier;
      delete ligne.peutModifier;
    }
    if (maj.boutiqueId !== undefined) {
      ligne.boutique_id = maj.boutiqueId || null;
      delete ligne.boutiqueId;
    }
    if (maj.momoNom !== undefined) {
      ligne.momo_nom = String(maj.momoNom || "").trim().slice(0, 80);
      delete ligne.momoNom;
    }
    for (const [ici, enBase] of [["peutCommandes", "peut_commandes"],
                                 ["peutBoutiques", "peut_boutiques"],
                                 ["peutFinances", "peut_finances"],
                                 ["faireLivrer", "peut_faire_livrer"]]) {
      if (maj[ici] !== undefined) {
        ligne[enBase] = !!maj[ici];
        delete ligne[ici];
      }
    }
    const avant = await ligneBrute("profils", id);
    const lignes = await Supabase.requete("PATCH", "profils?id=eq." + encodeURIComponent(id), ligne);
    const c = compteDepuisLigne((lignes || [])[0] || { id, ...ligne });
    const retour = aAnnuler("profils", [avant], [id]);
    if (maj.role) {
      journaliser("compte", "modification",
        c.email + " devient " + ROLES[c.role].nom.toLowerCase(), c.email, retour,
        c.boutiqueId || null);
    } else if (maj.actif !== undefined) {
      journaliser("compte", maj.actif ? "activation" : "desactivation",
        (maj.actif ? "Compte réactivé : " : "Compte désactivé : ") + c.email, c.email, retour,
        c.boutiqueId || null);
    } else if (maj.boutiqueId !== undefined) {
      const nom = (lireBoutique(maj.boutiqueId) || {}).nomBoutique || "toutes les boutiques";
      journaliser("compte", "modification", c.email + " s'occupe de " + nom, c.email, retour,
        c.boutiqueId || null);
    } else if (maj.vehicule !== undefined) {
      journaliser("compte", "modification",
        (c.nom || c.email || c.tel) + " livre " + (maj.vehicule === "tricycle" ? "en tricycle" : "à moto"),
        c.email, retour, c.boutiqueId || null);
    } else if (maj.momoNom !== undefined) {
      journaliser("compte", "modification",
        "Nom du compte MoMo de " + (c.nom || c.email || c.tel) + " : " + (ligne.momo_nom || "(effacé)"),
        c.email, retour, c.boutiqueId || null);
    } else if (maj.peutModifier !== undefined) {
      journaliser("compte", "modification",
        (maj.peutModifier
          ? "Autorisé à modifier les produits : "
          : "Ne peut plus modifier les produits : ") + c.email, c.email, retour,
        c.boutiqueId || null);
    }
    return c;
  }

  /**
   * Supprime définitivement un compte : sa fiche et son identifiant de
   * connexion. Passe par une fonction de la base, seule habilitée.
   */
  async function supprimerCompte(id) {
    const liste = await listerComptes();
    const compte = liste.find((c) => c.id === id);
    await Supabase.rpc("supprimer_compte", { cible: id });
    journaliser("compte", "suppression",
      "Compte supprimé : " + ((compte && compte.email) || id), compte ? compte.email : "",
      undefined, (compte && compte.boutiqueId) || null);
  }

  /** L'administrateur redonne un mot de passe à un membre de l'équipe. */
  async function changerMotDePasseCompte(id, nouveau) {
    if (String(nouveau || "").length < 6) {
      throw new Error("Le mot de passe doit faire 6 caractères au moins.");
    }
    const liste = await listerComptes();
    const compte = liste.find((c) => c.id === id);
    await Supabase.rpc("changer_mot_de_passe", { cible: id, nouveau });
    journaliser("compte", "modification",
      "Mot de passe redéfini : " + ((compte && compte.email) || id), compte ? compte.email : "",
      undefined, (compte && compte.boutiqueId) || null);
  }

  /* ---------- Journal des actions ----------
     Chaque geste du gérant laisse une trace lisible : qui, quoi, quand.
     L'écriture ne bloque jamais l'action elle-même. */

  /* ---------- De quoi annuler une action ----------
     On garde la ligne telle qu'elle était AVANT l'écriture. Annuler,
     c'est la réécrire ; et si elle n'existait pas avant, c'est la
     supprimer. Le même mécanisme sert donc pour un ajout, une
     modification et une suppression, sans code particulier. */

  /** La ligne brute d'une table, colonnes de la base telles quelles. */
  async function ligneBrute(table, id) {
    if (id === undefined || id === null || id === "") return null;
    const lignes = await Supabase.requete("GET",
      table + "?select=*&id=eq." + encodeURIComponent(id), undefined, { avecSession: true })
      .catch(() => null);
    return (lignes && lignes[0]) || null;
  }

  /**
   * Décrit ce qu'il faudra remettre en place.
   * @param table  la table concernée
   * @param avant  les lignes telles qu'elles étaient (celles qui n'existaient pas : rien)
   * @param ids    les lignes touchées par l'action
   */
  function aAnnuler(table, avant, ids) {
    return {
      table,
      avant: (avant || []).filter(Boolean).map((ligne) => ({ table, ligne })),
      ids: (ids || []).filter((id) => id !== undefined && id !== null && id !== "")
        .map((id) => ({ table, id: String(id) })),
    };
  }

  /**
   * Écrit une ligne d'historique.
   *
   * `boutiqueDeLAction` dit de quelle boutique parle la ligne — c'est
   * ce qui décide qui la lira. Sans précision, c'est celle sur
   * laquelle on travaille ; `null` dit « l'enseigne », et la ligne ne
   * se montre alors qu'au superadministrateur. La base rectifie de
   * toute façon : pour qui n'est pas superadministrateur, elle impose
   * sa boutique, quoi qu'on lui envoie.
   */
  function journaliser(famille, action, libelle, cible, retour, boutiqueDeLAction) {
    const ligne = {
      utilisateur: Supabase.utilisateur() || "",
      famille, action, libelle,
      cible: cible || "",
      boutique_id: boutiqueDeLAction === undefined
        ? (boutiqueId || null)
        : (boutiqueDeLAction || null),
      fait_le: new Date().toISOString(),
    };
    /* Une action sans « retour » reste au journal, simplement elle ne
       s'annule pas : une suppression de compte, par exemple. */
    if (retour && retour.ids && retour.ids.length) {
      ligne.cible_table = retour.table || "";
      ligne.retour = { avant: retour.avant || [], ids: retour.ids };
    }
    return Supabase.requete("POST", "journal", ligne, { sansRetour: true })
      .catch(() => { /* le journal ne doit jamais gêner le travail */ });
  }

  /**
   * Remet les choses comme elles étaient avant une action du journal.
   * Réservé au superadministrateur — la base le vérifie aussi, l'écran
   * n'est qu'une politesse.
   */
  async function annulerAction(idJournal) {
    if (!Supabase.estSuper()) {
      throw new Error("Seul un superadministrateur peut annuler une action.");
    }
    const lignes = await Supabase.requete("GET",
      "journal?select=*&id=eq." + encodeURIComponent(idJournal), undefined, { avecSession: true });
    const entree = (lignes || [])[0];
    if (!entree) throw new Error("Action introuvable.");
    if (entree.annule_le) throw new Error("Cette action a déjà été annulée.");
    const retour = entree.retour || {};
    const ids = retour.ids || [];
    if (!ids.length) throw new Error("Cette action ne peut pas être annulée.");

    /* Ce qu'une annulation a le droit de toucher. Le contenu de
       « retour » vient du journal, où TOUTE l'équipe écrit : un
       modérateur pouvait y déposer une fausse ligne au libellé anodin
       dont l'annulation — exécutée avec le compte du
       superadministrateur qui clique — l'aurait nommé
       superadministrateur à son tour. La base porte désormais le même
       garde-fou ; celui-ci évite d'en dépendre seul. */
    const interdite = ids.concat(retour.avant || [])
      .map((x) => (x || {}).table)
      .find((t) => !TABLES_ANNULABLES.includes(t));
    if (interdite !== undefined) {
      throw new Error("Cette action ne peut pas être annulée : elle vise « " +
        (interdite || "une table inconnue") + " ».");
    }

    const avant = retour.avant || [];
    for (const cible of ids) {
      const precedent = avant.find((a) =>
        a.table === cible.table && String(a.ligne && a.ligne.id) === String(cible.id));
      if (precedent) {
        let ligne = precedent.ligne;
        /* LE STOCK A VÉCU DEPUIS. Chaque vente payée ôte ses pièces toute
           seule : remettre la fiche d'hier remettrait aussi en rayon ce
           qui est parti entre-temps, et la boutique vendrait ce qu'elle
           n'a plus. Défaire une retouche du prix ou de la description
           garde donc la disponibilité du moment ; seule une action SUR le
           stock remet le chiffre d'avant. */
        if (cible.table === "produits" && !ACTIONS_DE_STOCK.includes(entree.action)) {
          const actuelle = await ligneBrute("produits", cible.id);
          if (actuelle) {
            ligne = { ...ligne, stock: actuelle.stock, disponible: actuelle.disponible,
              sur_commande: actuelle.sur_commande, appro_le: actuelle.appro_le };
          }
        }
        /* (4.19.0) Défaire une retouche ne remet jamais en vente un produit
           que la base a arrêté, et ne touche pas à sa limite par client. */
        if (cible.table === "produits") {
          const actuelle = await ligneBrute("produits", cible.id);
          if (actuelle && actuelle.max_client !== undefined) {
            ligne = { ...ligne, en_pause: actuelle.en_pause, en_pause_le: actuelle.en_pause_le,
              max_client: actuelle.max_client };
          }
        }
        await Supabase.requete("POST", cible.table + "?on_conflict=id", ligne,
          { upsert: true });
      } else {
        await Supabase.requete("DELETE",
          cible.table + "?id=eq." + encodeURIComponent(cible.id));
      }
    }

    await Supabase.requete("PATCH", "journal?id=eq." + encodeURIComponent(idJournal), {
      annule_le: new Date().toISOString(),
      annule_par: Supabase.utilisateur() || "",
    });
    /* L'annulation est elle-même une action : elle laisse sa trace, mais
       ne s'annule pas — sinon on tournerait en rond. */
    await journaliser(entree.famille || "autre", "annulation",
      "Action annulée : " + (entree.libelle || ""), entree.cible || "",
      undefined, entree.boutique_id || null);
  }

  /** Les dernières actions, de la plus récente à la plus ancienne.
      Le journal n'est pas public : la lecture porte le jeton du compte. */
  async function lireJournal(limite = 100, decalage = 0) {
    const lignes = await Supabase.requete("GET",
      "journal?select=*&order=fait_le.desc&limit=" + limite + "&offset=" + decalage,
      undefined, { avecSession: true });
    return (lignes || []).map((l) => ({
      id: l.id,
      date: versMs(l.fait_le),
      utilisateur: l.utilisateur || "",
      famille: l.famille || "autre",
      action: l.action || "",
      libelle: l.libelle || "",
      cible: l.cible || "",
      /* Annulable si on a gardé de quoi remettre les lignes en place et
         que personne ne l'a déjà fait. Les actions d'avant cette
         version n'ont rien gardé : elles ne s'annulent pas. */
      annulable: !!(l.retour && (l.retour.ids || []).length) && !l.annule_le &&
        l.action !== "annulation",
      /* Pas de versMs ici : il retombe sur « maintenant » quand la date
         manque, ce qui marquerait toutes les lignes comme annulées. */
      annuleLe: l.annule_le ? Date.parse(l.annule_le) || 0 : 0,
      annulePar: l.annule_par || "",
    }));
  }

  /* ---------- Réglages boutique ---------- */

  const lireReglages = () => ({ ...reglages });

  /* Ce qu'a donné le dernier enregistrement : rien, ou une demande
     envoyée. L'écran s'en sert pour dire ce qui s'est passé. */
  let dernierEnvoi = null;
  const dernierEnvoiValidation = () => (dernierEnvoi ? { ...dernierEnvoi } : null);

  /** Quelques colonnes d'une ligne brute, pour montrer l'avant. */
  function extraireChamps(ligne, colonnes) {
    const sortie = {};
    for (const c of colonnes) sortie[c] = ligne ? ligne[c] : null;
    return sortie;
  }

  /** Sépare ce qui s'écrit tout de suite de ce qui demande un accord. */
  function trierParValidation(maj) {
    const libre = {};
    const aValider = {};
    const noms = [];
    for (const cle of Object.keys(maj)) {
      if (!CHAMPS_A_VALIDER[cle]) { libre[cle] = maj[cle]; continue; }
      /* Une valeur inchangée ne demande rien à personne : sans cela,
         enregistrer les horaires enverrait une demande pour le nom. */
      if (JSON.stringify(maj[cle] ?? null) === JSON.stringify(reglages[cle] ?? null)) continue;
      aValider[CHAMPS_A_VALIDER[cle]] = maj[cle] ?? null;
      const nom = NOM_DU_CHAMP[cle];
      if (nom && !noms.includes(nom)) noms.push(nom);
    }
    return { libre, aValider, noms };
  }

  /** Dépose une demande. La base y met la date, l'auteur et l'état. */
  async function deposerDemande(type, apres, avant, objet, cibleId) {
    const ligne = {
      id: Utils.uid("dem"),
      boutique_id: boutiqueId,
      type,
      objet,
      avant: avant || null,
      apres,
      cible_id: cibleId || null,
    };
    await Supabase.requete("POST", "demandes", ligne, { sansRetour: true });
    journaliser("boutique", "demande", "Demande envoyée à BIZZOO : " + objet,
      reglages.nomBoutique, undefined, boutiqueId);
    dernierEnvoi = { type, objet };
    return ligne;
  }

  /* ---------- Les demandes, vues des deux côtés ---------- */

  function demandeDepuisLigne(l) {
    return {
      id: l.id,
      boutiqueId: l.boutique_id || "",
      nomBoutique: (lireBoutique(l.boutique_id) || {}).nomBoutique || "",
      type: l.type, objet: l.objet || "",
      avant: l.avant || null, apres: l.apres || {},
      cibleId: l.cible_id || "",
      demandePar: l.demande_par || "",
      demandeLe: versMs(l.demande_le),
      etat: l.etat || "en_attente",
      decidePar: l.decide_par || "",
      decideLe: l.decide_le ? Date.parse(l.decide_le) || 0 : 0,
      motif: l.motif || "",
      /* Où le demandeur dit tenir son commerce. La base a déjà écarté ce
         qui n'était pas une position : ici, c'est vrai ou c'est vide. */
      adresse: l.adresse || "",
      latitude: l.latitude === null || l.latitude === undefined ? null : Number(l.latitude),
      longitude: l.longitude === null || l.longitude === undefined ? null : Number(l.longitude),
    };
  }

  /** Les demandes. Sans état précisé, celles qui attendent. */
  async function listerDemandes(etat) {
    const lignes = await Supabase.requete("GET",
      "demandes?select=*&order=demande_le.desc" +
      (etat ? "&etat=eq." + encodeURIComponent(etat) : ""),
      undefined, { avecSession: true });
    return (lignes || []).map(demandeDepuisLigne);
  }

  /* Approuver et refuser passent par la base : elle vérifie qui
     appelle et n'écrit que les colonnes prévues. L'application ne
     touche pas elle-même à la boutique — ce serait rouvrir la porte
     que la validation vient de fermer. */
  async function approuverDemande(id) {
    await Supabase.rpc("approuver_demande", { cible: id });
    await chargerBoutiques();
  }
  const refuserDemande = (id, motif) =>
    Supabase.rpc("refuser_demande", { cible: id, raison: motif || "" });
  const retirerDemande = (id) =>
    Supabase.requete("DELETE", "demandes?id=eq." + encodeURIComponent(id));

  /* ---------- Les comptes revendeurs ----------

     Un revendeur validé achète au PRIX BIZZOO, sur tout le catalogue et
     dans toutes les boutiques. La décision engage l'enseigne entière :
     la base ne la laisse qu'au superadministrateur, et ces fonctions ne
     font que la lui présenter.

     Tout passe par la base. La liste, parce que l'adresse e-mail vit
     dans « auth.users », que personne ne lit directement. La décision,
     parce qu'écrire « validé » depuis un écran rouvrirait la porte que
     la validation vient de fermer. */

  function revendeurDepuisLigne(l) {
    return {
      id: l.id,
      nom: l.nom || "",
      email: l.email || "",
      tel: l.tel || "",
      indicatif: l.indicatif || "229",
      message: l.message || "",
      etat: l.etat || "en_attente",
      demandeLe: versMs(l.demande_le),
      decidePar: l.decide_par || "",
      decideLe: l.decide_le ? Date.parse(l.decide_le) || 0 : 0,
      motif: l.motif || "",
      /* Où se trouve son commerce : l'adresse écrite, et la position
         relevée par son téléphone. La base les rend ; il manquait de les
         reprendre ici, et l'écran ne les voyait jamais. */
      adresse: l.adresse || "",
      latitude: l.latitude == null ? null : Number(l.latitude),
      longitude: l.longitude == null ? null : Number(l.longitude),
    };
  }

  /** Les demandes de compte revendeur. Sans état précisé, toutes. */
  async function listerRevendeurs(etat) {
    const lignes = await Supabase.rpcLecture("revendeurs", { filtre: etat || "" });
    return (lignes || []).map(revendeurDepuisLigne);
  }

  /* ---------- Les codes promo ----------
     UNE REMISE SORT DE LA MARGE DE L'ENSEIGNE : la boutique touche son
     prix BIZZOO en entier. C'est pour cela que seule l'enseigne pose un
     code — on ne laisse pas quelqu'un d'autre engager sa marge.

     « utilisations » et « coute » se comptent sur les commandes PAYÉES :
     un panier abandonné n'a rien coûté à personne. */

  function codeDepuisLigne(l) {
    return {
      code: l.code || "",
      libelle: l.libelle || "",
      mode: l.mode || "pourcent",
      valeur: Number(l.valeur) || 0,
      minimum: Number(l.minimum) || 0,
      maximum: Number(l.maximum) || 0,
      uneParClient: l.une_par_client !== false,
      fin: l.fin || "",
      actif: l.actif !== false,
      creeLe: l.cree_le || "",
      creePar: l.cree_par || "",
      utilisations: Number(l.utilisations) || 0,
      coute: Number(l.coute) || 0,
    };
  }

  async function listerCodes() {
    const lignes = await Supabase.rpcLecture("codes_promo_liste", {});
    return (lignes || []).map(codeDepuisLigne);
  }

  async function enregistrerCode(c) {
    const cle = await Supabase.rpc("enregistrer_code", {
      brut: c.code || "",
      libelle: c.libelle || "",
      mode: c.mode || "pourcent",
      valeur: Number(c.valeur) || 0,
      minimum: Number(c.minimum) || 0,
      maximum: Number(c.maximum) || 0,
      une_par_client: c.uneParClient !== false,
      fin: c.fin || null,
      actif: c.actif !== false,
    });
    /* Au journal de l'enseigne : un code engage sa marge, on doit
       pouvoir dire qui l'a posé et quand. */
    journaliser("boutique", "modification",
      (c.actif === false ? "Code promo fermé : " : "Code promo posé : ") +
        (c.code || ""),
      "Codes promo", undefined, null);
    return cle;
  }

  /* ---------- Les codes des particuliers ----------
     Un compte CLIENT, un code à son nom : le client qui le tape a sa
     remise, le propriétaire touche sa commission à la livraison. */

  async function creerParrain({ prenom, nom, email, motDePasse, code, remise, commission }) {
    const adresse = String(email || "").trim().toLowerCase();
    const complet = (String(prenom || "").trim() + " " + String(nom || "").trim()).trim();
    if (!complet) throw new Error("Le nom et le prénom de la personne.");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(adresse)) throw new Error("Une adresse e-mail valide.");
    if (String(motDePasse || "").length < 8) {
      throw new Error("Le mot de passe fait au moins 8 caractères.");
    }
    const cree = await Supabase.creerCompte(adresse, motDePasse,
      { compte: "client", nom: complet, type: "client" });
    const cle = await Supabase.rpcLecture("creer_code_parrain", {
      compte: cree.id, le_code: code || "", remise: Number(remise) || 0,
      taux: Number(commission) || 0, nom: complet });
    journaliser("boutique", "modification",
      "Code de particulier posé : " + cle + " (" + complet + ")", "Codes promo", undefined, null);
    return { code: cle, email: adresse, nom: complet, confirmationRequise: cree.confirmationRequise };
  }

  async function listerParrains() {
    const lignes = await Supabase.rpcLecture("parrains_liste", {});
    return (lignes || []).map((l) => ({
      code: l.code, nom: l.libelle || "", email: l.email || "",
      remise: Number(l.remise) || 0, commission: Number(l.commission) || 0,
      actif: l.actif !== false, ventes: Number(l.ventes) || 0,
      gagne: Number(l.gagne) || 0, retire: Number(l.retire) || 0,
      enAttente: Number(l.en_attente) || 0, solde: Number(l.solde) || 0,
    }));
  }

  async function retraitsATraiter() {
    const lignes = await Supabase.rpcLecture("retraits_a_traiter", {});
    return (lignes || []).map((l) => ({
      id: l.id, code: l.code || "", email: l.email || "", montant: Number(l.montant) || 0,
      numero: l.numero || "", reseau: l.reseau || "", etat: l.etat,
      demandeLe: l.demande_le, traiteLe: l.traite_le, reference: l.reference || "",
      motif: l.motif || "",
    }));
  }

  async function traiterRetrait(id, payee, reference, motif) {
    const etat = await Supabase.rpcLecture("traiter_retrait", {
      cible: id, payee: !!payee, la_reference: reference || "", le_motif: motif || "" });
    journaliser("boutique", "modification",
      (payee ? "Retrait versé" : "Retrait refusé") + " (n° " + id + ")", "Codes promo", undefined, null);
    return etat;
  }

  /* ---------- Le live TikTok ----------
     Le démarrer passe par la fonction Edge « annoncer-live » : c'est
     elle qui envoie la notification à tous les téléphones. La base, elle,
     décide qui en a le droit. */

  async function demarrerLive(boutique) {
    const d = await Supabase.fonctionEdge("annoncer-live", { boutique });
    if (!d || !d.ok) throw new Error((d && d.message) || "Le live n'a pas pu démarrer.");
    if (!d.deja) {
      journaliser("boutique", "modification", "Live TikTok démarré", "Live TikTok",
        undefined, boutique);
    }
    return d;
  }

  /* ---------- (4.12.0) Le live du vendeur ----------
     Dans une boutique à vendeurs multiples, chaque vendeur a son compte
     TikTok et annonce lui-même : « Je suis en live ». */
  async function monLiveVendeur() {
    const x = (await Supabase.rpcLecture("mon_live_vendeur", {})) || {};
    return { tiktok: x.tiktok || "", lien: x.lien || "",
      boutiques: (Array.isArray(x.boutiques) ? x.boutiques : []).map((b) => ({
        id: b.id, nom: b.nom || "", enLive: !!b.en_live, aMoi: !!b.a_moi, debut: b.debut || null,
        restant: Number(b.restant) || 0 })) };
  }
  /** Le compte TikTok d'un vendeur (vide : le sien). Une base d'avant : null. */
  async function tiktokVendeur(vendeur) {
    try { return String((await Supabase.rpcLecture("tiktok_vendeur", { cible: vendeur || null })) || ""); }
    catch (_) { return null; }
  }
  async function reglerTiktokVendeur(vendeur, tiktok) {
    return String((await Supabase.rpc("regler_tiktok_vendeur", { cible: vendeur || null, tiktok: tiktok || "" })) || "");
  }
  async function demarrerLiveVendeur(boutique) {
    const d = await Supabase.fonctionEdge("annoncer-live", { vendeur: true, boutique: boutique || "" });
    if (!d || !d.ok) throw new Error((d && d.message) || "Le live n'a pas pu démarrer.");
    return d;
  }
  async function arreterLiveVendeur() {
    await Supabase.rpcLecture("arreter_live_vendeur", {});
  }

  async function arreterLive(boutique) {
    await Supabase.rpcLecture("arreter_live", { cible: boutique });
  }

  async function liveEnCours(boutique) {
    const lignes = await Supabase.rpcLecture("lives_en_cours", {});
    return (lignes || []).find((l) => l.boutique_id === boutique) || null;
  }

  /** Ce que les remises ont coûté sur la période, par boutique. */
  async function remisesPeriode({ depuis, jusqu, boutique } = {}) {
    const lignes = await Supabase.rpcLecture("remises_periode", {
      depuis: depuis || null, jusqu: jusqu || null, boutique: boutique || null });
    return (lignes || []).map((l) => ({
      boutiqueId: l.boutique_id || "",
      remise: Number(l.remise) || 0,
    }));
  }

  /* ---------- Le journal des versements ----------
     Une ligne par TENTATIVE, jamais modifiée ensuite : c'est ce qui
     permet de répondre à « combien d'échecs cette semaine » et « chez
     quel opérateur ». La commande, elle, ne garde que son état actuel.

     Réservé à l'enseigne : c'est l'argent de BIZZOO qui transite. */

  /* « entre » : la ligne compte-t-elle dans l'argent réellement entré ?
     « montre » : lequel des deux montants l'écran affiche en gros.

     Les deux ne se confondent pas. Un versement arrivé pour une commande
     introuvable n'entre PAS dans le chiffre d'affaires — mais l'argent,
     lui, est bien arrivé : afficher l'attendu (zéro, puisqu'il n'y a pas
     de commande) donnerait « 0 FCFA » sur la ligne qui mérite le plus
     qu'on la regarde. Même chose pour un conflit. À l'inverse, une
     demande envoyée n'a encore rien reçu : c'est l'attendu qui la décrit. */
  const VERDICTS = {
    payee: { mot: "Encaissé", classe: "badge-ok", entre: true, montre: "recu" },
    ouverte: { mot: "Demande envoyée", classe: "badge-commande", entre: false, montre: "attendu" },
    /* L'incomplet montre l'attendu en gros, et le détail juste en
       dessous dit ce qui manque : voir « 12 000 » seul ferait croire la
       commande réglée. */
    incomplete: { mot: "Incomplet", classe: "badge-rupture", entre: false, montre: "attendu" },
    conflit: { mot: "Conflit", classe: "badge-rupture", entre: false, montre: "recu" },
    refusee: { mot: "Refusé", classe: "badge-annulee", entre: false, montre: "attendu" },
    inconnue: { mot: "Commande introuvable", classe: "badge-rupture", entre: false, montre: "recu" },
  };

  async function journalVersements({ depuis, jusqu, verdict } = {}) {
    const lignes = await Supabase.rpcLecture("versements_liste", {
      depuis: depuis || null, jusqu: jusqu || null, filtre: verdict || "" });
    return (lignes || []).map((l) => ({
      id: Number(l.id) || 0,
      commandeId: l.commande_id || "",
      numero: l.numero || "",
      fournisseur: l.fournisseur || "",
      reseau: l.reseau || "",
      reference: l.reference || "",
      transactionId: l.transaction_id || "",
      attendu: Number(l.attendu) || 0,
      recu: Number(l.recu) || 0,
      verdict: l.verdict || "inconnue",
      detail: l.detail || "",
      creeLe: l.cree_le || "",
    }));
  }

  /* Le résumé compte sur TOUTES les lignes de la période, pas sur les
     trois cents que la liste rend : « ce qui est entré cette semaine »
     ne peut pas dépendre de la longueur d'un écran. */
  async function resumeVersements({ depuis, jusqu } = {}) {
    const lignes = await Supabase.rpcLecture("versements_resume", {
      depuis: depuis || null, jusqu: jusqu || null });
    return (lignes || []).map((l) => ({
      fournisseur: l.fournisseur || "",
      reseau: l.reseau || "",
      verdict: l.verdict || "inconnue",
      combien: Number(l.combien) || 0,
      total: Number(l.total) || 0,
    }));
  }

  /* ---------- Les fiches clients ----------
     Un client appelle pour un litige : il faut le retrouver, et voir ce
     qu'il a commandé. La recherche accepte un nom ou un numéro, avec ou
     sans espaces, avec ou sans indicatif — c'est la base qui les
     rapproche, pas l'écran.

     Réservé à l'enseigne : une boutique voit déjà le nom et le numéro
     sur SES commandes, mais le fichier entier ne la regarde pas. La
     base rend zéro ligne à qui n'y a pas droit. */

  function clientDepuisLigne(l) {
    return {
      id: l.id,
      nom: l.nom || "",
      email: l.email || "",
      tel: l.tel || "",
      indicatif: l.indicatif || "229",
      telVerifie: l.tel_verifie === true,
      adresse: l.adresse || "",
      creeLe: l.cree_le || "",
      typeCompte: l.type_compte || "client",
      revendeurEtat: l.revendeur_etat || "aucune",
      revendeurAdresse: l.revendeur_adresse || "",
      revendeurLatitude: l.revendeur_latitude === null || l.revendeur_latitude === undefined
        ? null : Number(l.revendeur_latitude),
      revendeurLongitude: l.revendeur_longitude === null || l.revendeur_longitude === undefined
        ? null : Number(l.revendeur_longitude),
      commandes: Number(l.commandes) || 0,
      payees: Number(l.payees) || 0,
      totalPaye: Number(l.total_paye) || 0,
      derniere: l.derniere || "",
    };
  }

  async function listerClients(recherche) {
    const lignes = await Supabase.rpcLecture("clients_liste", {
      filtre: recherche || "", cible: null });
    return (lignes || []).map(clientDepuisLigne);
  }

  async function lireClient(id) {
    const lignes = await Supabase.rpcLecture("clients_liste", {
      filtre: "", cible: id });
    return (lignes || []).map(clientDepuisLigne)[0] || null;
  }

  /** Les commandes d'un client, celles de son compte et celles d'avant. */
  async function commandesDuClient(id) {
    const lignes = await Supabase.rpcLecture("client_commandes", { client: id });
    return (lignes || []).map((l) => ({
      id: l.id,
      numero: l.numero || "",
      creeLe: l.cree_le || "",
      payeLe: l.paye_le || "",
      etat: l.etat || "a_payer",
      total: Number(l.total) || 0,
      revendeur: l.revendeur === true,
      articles: Number(l.articles) || 0,
      boutiques: l.boutiques || "",
      /* Faux = la commande date d'avant le compte. La base la reconnaît
         au numéro vérifié ; elle se rattachera au prochain passage du
         client dans « Mes commandes ». */
      rattachee: l.rattachee === true,
    }));
  }

  /* ---------- Le service après-vente ----------

     LA BOUTIQUE D'ABORD, BIZZOO EN RECOURS. La boutique répond à ce
     qui la concerne ; elle ne CLÔT pas — c'est le client qui dit que
     son problème est réglé, ou l'enseigne qui tranche. Une boutique
     capable de fermer une réclamation fermerait toutes celles qui la
     gênent, et le SAV ne serait plus qu'un formulaire.

     L'enseigne, elle, voit tout : c'est elle le recours. Mais elle ne
     tranche que ce qui lui a été REMONTÉ — retirer un dossier des
     mains d'une boutique sans qu'on le lui demande n'est pas un
     recours, c'est une mise sous tutelle. La base le vérifie. */

  const SUJETS_SAV = {
    non_recu: "Rien reçu",
    abime: "Article abîmé",
    pas_conforme: "Pas conforme",
    incomplet: "Commande incomplète",
    autre: "Autre problème",
  };

  function reclamationDepuisLigne(l) {
    return {
      id: l.id,
      commandeId: l.commande_id || "",
      boutiqueId: l.boutique_id || "",
      nomBoutique: (lireBoutique(l.boutique_id) || {}).nomBoutique || "",
      produitId: l.produit_id || "",
      sujet: l.sujet || "autre",
      etat: l.etat || "ouverte",
      escaladeLe: l.escalade_le ? Date.parse(l.escalade_le) || 0 : 0,
      escaladeMotif: l.escalade_motif || "",
      decision: l.decision || "",
      decidePar: l.decide_par || "",
      reponduLe: l.repondu_le ? Date.parse(l.repondu_le) || 0 : 0,
      creeLe: versMs(l.cree_le),
      majLe: versMs(l.maj_le),
    };
  }

  /** Les réclamations visibles : celles de sa boutique, ou toutes. */
  async function listerReclamations(combien) {
    const lignes = await Supabase.requete("GET",
      "reclamations?select=*&order=cree_le.desc&limit=" + (Number(combien) || 100),
      undefined, { avecSession: true });
    return (lignes || []).map(reclamationDepuisLigne);
  }

  /** Le fil : ce qui a été dit, dans l'ordre. */
  async function messagesReclamation(id) {
    const lignes = await Supabase.requete("GET",
      "reclamation_messages?select=id,auteur_role,auteur_nom,texte,cree_le" +
      "&reclamation_id=eq." + encodeURIComponent(id) + "&order=cree_le.asc",
      undefined, { avecSession: true });
    return (lignes || []).map((m) => ({
      id: m.id, role: m.auteur_role || "client", nom: m.auteur_nom || "",
      texte: m.texte || "", quand: versMs(m.cree_le),
    }));
  }

  /** Tous les fils d'un coup, rangés par réclamation. */
  async function filsReclamations(ids) {
    const fils = new Map(ids.map((id) => [id, []]));
    const paquets = [];
    for (let i = 0; i < ids.length; i += 25) paquets.push(ids.slice(i, i + 25));
    const lots = await Promise.all(paquets.map((p) => Supabase.requete("GET",
      "reclamation_messages?select=id,reclamation_id,auteur_role,auteur_nom,texte,cree_le" +
      "&reclamation_id=in.(" + p.map(encodeURIComponent).join(",") + ")&order=cree_le.asc",
      undefined, { avecSession: true })));
    for (const m of lots.flat()) {
      if (m && fils.has(m.reclamation_id)) fils.get(m.reclamation_id).push({
        id: m.id, role: m.auteur_role || "client", nom: m.auteur_nom || "",
        texte: m.texte || "", quand: versMs(m.cree_le),
      });
    }
    return fils;
  }

  async function repondreReclamation(id, texte) {
    await Supabase.rpcLecture("repondre_reclamation", { cible: id, message: texte || "" });
    journaliser("boutique", "sav", "Réponse à une réclamation client", id);
  }

  /** Trancher un recours. Réservé à l'enseigne — la base le vérifie. */
  async function trancherReclamation(id, verdict) {
    await Supabase.rpcLecture("trancher_reclamation", { cible: id, verdict: verdict || "" });
    journaliser("boutique", "sav", "Recours tranché : " + (verdict || ""), id, undefined, null);
  }

  /* ---------- Les avis des clients ----------

     La boutique RÉPOND, elle n'efface pas. C'est la règle qui donne sa
     valeur à tout le reste : une boutique qui peut faire disparaître ce
     qui la gêne rend ses bons avis suspects par la même occasion.

     Masquer existe, mais pour ce qui n'a pas sa place — insultes,
     numéro de téléphone, règlement de comptes — et c'est l'enseigne
     seule qui en décide. La base le vérifie ; cet écran ne fait que ne
     pas proposer le bouton. */

  function avisDepuisLigne(l) {
    return {
      id: l.id,
      produitId: l.produit_id || "",
      /* Le nom du produit ne vient PAS d'ici : « lireProduit » va le
         chercher en base, et cette fonction-ci doit rester synchrone.
         L'écran l'affiche à partir de la liste qu'il a déjà — un avis
         sans produit est un avis sur la boutique, et c'est tout ce qu'il
         faut savoir pour le ranger. */
      boutiqueId: l.boutique_id || "",
      nomBoutique: (lireBoutique(l.boutique_id) || {}).nomBoutique || "",
      note: Number(l.note) || 0,
      texte: l.texte || "",
      auteur: l.auteur || "",
      reponse: l.reponse || "",
      reponseLe: l.reponse_le ? Date.parse(l.reponse_le) || 0 : 0,
      masque: !!l.masque,
      motifMasque: l.motif_masque || "",
      creeLe: versMs(l.cree_le),
    };
  }

  /** Les avis visibles par ce compte : les siens, ou tous pour l'enseigne. */
  async function listerAvis(combien) {
    const lignes = await Supabase.requete("GET",
      "avis?select=*&order=cree_le.desc&limit=" + (Number(combien) || 100),
      undefined, { avecSession: true });
    return (lignes || []).map(avisDepuisLigne);
  }

  /** File des signalements : seuls les superadministrateurs la lisent. */
  async function listerSignalementsAvis() {
    const lignes = await Supabase.requete("GET",
      "avis_signalements?select=*&etat=eq.ouvert&order=cree_le.asc&limit=100",
      undefined, { avecSession: true });
    return (lignes || []).map((l) => ({
      id: Number(l.id), avisId: l.avis_id, auteurId: l.auteur_id,
      cible: l.cible, motif: l.motif, details: l.details || "",
      creeLe: versMs(l.cree_le),
    }));
  }

  /** Sanctions de publication d'avis, réservées au superadministrateur. */
  async function listerAuteursAvisBloques() {
    const lignes = await Supabase.requete("GET",
      "avis_auteurs_bloques?select=*&order=bloque_le.desc&limit=300",
      undefined, { avecSession: true });
    return (lignes || []).map((l) => ({
      id: l.client_id, auteur: l.auteur || "", motif: l.motif || "",
      bloqueLe: versMs(l.bloque_le),
    }));
  }

  async function bloquerAuteurAvis(id, bloquer, motif) {
    await Supabase.rpcLecture("bloquer_auteur_avis", {
      auteur_cible: id, bloquer: !!bloquer, justification: motif || "",
    });
    journaliser("compte", bloquer ? "avis auteur bloque" : "avis auteur retabli",
      (bloquer ? "Publication d'avis interdite" : "Publication d'avis rétablie") +
      (motif ? " : " + motif : ""), id, undefined, null);
  }

  async function listerSignalementsProduits() {
    const lignes = await Supabase.requete("GET",
      "produits_signalements?select=*&etat=eq.ouvert&order=cree_le.asc&limit=100",
      undefined, { avecSession: true });
    return (lignes || []).map((l) => ({
      id: Number(l.id), produitId: l.produit_id, nomProduit: l.nom_produit || "",
      boutiqueId: l.boutique_id || "", motif: l.motif,
      details: l.details || "", creeLe: versMs(l.cree_le),
    }));
  }

  async function traiterSignalementProduit(id, justification) {
    await Supabase.rpcLecture("traiter_signalement_produit", {
      signalement: Number(id), justification: justification || "",
    });
    journaliser("produit", "signalement traite",
      "Signalement de fiche traité : " + justification, String(id), undefined, null);
  }

  async function lireAvis(id) {
    const lignes = await Supabase.requete("GET",
      "avis?select=*&id=eq." + encodeURIComponent(id) + "&limit=1",
      undefined, { avecSession: true });
    return lignes && lignes[0] ? avisDepuisLigne(lignes[0]) : null;
  }

  async function traiterSignalementAvis(id, masquer, justification) {
    await Supabase.rpcLecture("traiter_signalement_avis", {
      signalement: Number(id), masquer: !!masquer,
      justification: justification || "",
    });
    journaliser("boutique", masquer ? "signalement masque" : "signalement classe",
      (masquer ? "Avis masqué après signalement" : "Signalement classé") +
      (justification ? " : " + justification : ""), String(id), undefined, null);
  }

  /** Répondre — ou effacer sa réponse, en envoyant un texte vide. */
  async function repondreAvis(id, texte) {
    await Supabase.rpcLecture("repondre_avis", { cible: id, texte: texte || "" });
    journaliser("boutique", "reponse", "Réponse publiée sur un avis client", id);
  }

  /** Masquer, ou rendre. Réservé à l'enseigne — la base le vérifie. */
  async function masquerAvis(id, cacher, motif) {
    await Supabase.rpcLecture("masquer_avis",
      { cible: id, cacher: !!cacher, raison: motif || "" });
    journaliser("boutique", cacher ? "masquage" : "demasquage",
      (cacher ? "Avis masqué" : "Avis rendu public") + (motif ? " : " + motif : ""),
      id, undefined, null);
  }

  /** Valider, ou refuser avec un motif que le demandeur lira. */
  async function deciderRevendeur(compte, accord, motif) {
    await Supabase.rpcLecture("valider_revendeur",
      { cible: compte.id, accord: !!accord, raison: motif || "" });
    /* Au journal de l'enseigne, pas à celui d'une boutique : la remise
       vaut partout. */
    journaliser("compte", accord ? "validation" : "refus",
      (accord ? "Compte revendeur validé" : "Compte revendeur refusé") +
      (motif ? " : " + motif : ""),
      compte.email || compte.nom || compte.id, undefined, null);
  }

  /* =====================================================
     Les commandes des clients

     Un client remplit son panier dans l'application BIZZOO,
     paie par Mobile Money, et sa commande arrive ici. Elle se
     répartit entre les boutiques concernées : chacune ne voit
     que SES lignes — c'est la base qui le décide, pas cet
     écran.

     Rien de ce qui touche à l'argent ne s'écrit d'ici : ni le
     prix, ni le total, ni « payée ». La boutique fait avancer
     ses lignes — vue, préparée, remise —, c'est tout.
     ===================================================== */

  const ETATS_LIGNE = {
    nouvelle: { nom: "Nouvelle", classe: "badge-nouvelle", suivant: "Marquer vue" },
    vue: { nom: "Vue", classe: "badge-commande", suivant: "Marquer préparée" },
    preparee: { nom: "Préparée", classe: "badge-approvisionnement",
                suivant: "Marquer en livraison" },
    /* L'étape qui manquait : entre le comptoir et le client, la
       marchandise est QUELQUE PART. Sans elle, rien ne distinguait une
       commande prête à partir d'une commande déjà partie — et personne
       ne pouvait répondre à « où en est ma commande ? ». */
    en_livraison: { nom: "En livraison", classe: "badge-commande",
                    suivant: "Marquer remise" },
    remise: { nom: "Remise au client", classe: "badge-ok", suivant: "" },
    annulee: { nom: "Annulée", classe: "badge-annulee", suivant: "" },
  };
  /** Ce qui vient après, quand la boutique fait avancer une ligne. */
  const SUITE_LIGNE = {
    nouvelle: "vue", vue: "preparee",
    preparee: "en_livraison", en_livraison: "remise",
  };

  /* ---------- Le statut de la commande, en un mot ----------

     Les badges par ligne disent où en est CHAQUE article. Sur une
     commande de cinq articles, cela fait cinq badges à lire pour
     répondre à « où en est cette commande ? ». Celui-ci répond d'un
     coup d'œil, en tête de carte.

     LE STATUT EST CELUI DE LA LIGNE LA MOINS AVANCÉE. Une commande
     n'est pas « livrée » parce qu'un article sur trois l'est — et
     l'annoncer ainsi ferait classer une commande qu'il reste à
     préparer.

     LA BOUTIQUE NE VOIT QUE SA PART. La base ne lui renvoie que ses
     propres lignes : son statut porte donc sur ce qu'elle doit faire,
     pas sur la commande entière. Le client, lui, voit le moins avancé
     de TOUTES les boutiques — c'est la même règle, un cran au-dessus.

     Les mots sont ceux du client, pas ceux de l'atelier : il vaut
     mieux que les deux écrans disent la même chose au téléphone. */
  const ORDRE_SUIVI = ["nouvelle", "vue", "preparee", "en_livraison", "remise"];
  const STATUTS_COMMANDE = {
    payee:        { mot: "Payé",               classe: "badge-commande" },
    preparee:     { mot: "Colis préparé",      classe: "badge-approvisionnement" },
    en_livraison: { mot: "Livraison en cours", classe: "badge-livraison" },
    remise:       { mot: "Livré",              classe: "badge-ok" },
    confirme:     { mot: "Reçu confirmé",      classe: "badge-ok" },
    annulee:      { mot: "Annulée",            classe: "badge-annulee" },
  };

  /**
   * Où en est la part de cette boutique. Rend null tant que la
   * commande n'est pas payée : il n'y a alors rien à préparer, et
   * c'est l'état du paiement qui doit s'afficher.
   */
  function statutCommande(c) {
    if (!c || c.etat !== "payee") return null;
    /* Une ligne annulée ne retient rien : elle ne sera jamais remise,
       et la compter ferait rester la commande « à préparer » pour
       toujours. */
    const lignes = (c.lignes || []).filter((l) => l.etat !== "annulee");
    if (!lignes.length) {
      return (c.lignes || []).length ? STATUTS_COMMANDE.annulee : null;
    }
    if (lignes.every((l) => l.confirmeLe)) return STATUTS_COMMANDE.confirme;
    let moins = "";
    for (const l of lignes) {
      const e = l.etat || "nouvelle";
      if (!moins || ORDRE_SUIVI.indexOf(e) < ORDRE_SUIVI.indexOf(moins)) moins = e;
    }
    /* « nouvelle » et « vue » retombent sur « Payé » : ce sont des
       affaires de comptoir, et le client n'en attend rien de plus que
       « c'est payé, ça vient ». */
    return STATUTS_COMMANDE[moins] || STATUTS_COMMANDE.payee;
  }

  function commandeDepuisLigne(l) {
    /* Le reste à la livraison, tel que la base le rend à CE compte :
       toutes les parts pour l'enseigne, la sienne pour une boutique. */
    const restes = l.restes || null;
    const lignes = (l.commande_lignes || []).map((x) => ({
      id: x.id,
      boutiqueId: x.boutique_id || "",
      nomBoutique: (lireBoutique(x.boutique_id) || {}).nomBoutique || "",
      produitId: x.produit_id || "",
      nom: x.nom || "", code: x.code || "", reference: x.reference || "",
      prix: Number(x.prix) || 0,
      quantite: Number(x.quantite) || 1,
      etat: x.etat || "nouvelle",
      /* Quand le CLIENT a confirmé avoir reçu. Vide tant qu'il ne l'a
         pas dit — et la boutique ne peut pas le poser elle-même : la
         base le lui refuse. C'est ce qui donne du poids à sa propre
         déclaration « remise ». */
      confirmeLe: x.confirme_le || "",
    }));
    return {
      id: l.id,
      numero: l.numero || "",
      client: {
        nom: l.client_nom || "", tel: l.client_tel || "",
        indicatif: l.client_indicatif || "229",
        adresse: l.client_adresse || "",
      },
      /* (3.63.0) LE COMPTE DU CLIENT, s'il y en a un. Une commande passée
         sans compte n'aura jamais de « reçu confirmé » : la base n'accepte
         cette parole que d'un compte, et l'écran doit le dire plutôt que
         d'attendre une confirmation qui ne viendra pas. */
      clientId: l.client_id || "",
      note: l.note || "",
      /* Le total de la commande entière ; « montant » ne compte que ce
         qui revient à la boutique qui regarde. */
      total: Number(l.total) || 0,
      montant: lignes.reduce((somme, x) => somme + x.prix * x.quantite, 0),
      /* L'ACOMPTE payé en ligne, et ce qui reste à encaisser à la
         livraison. Une commande d'avant l'acompte n'en porte pas : elle
         s'est payée en entier. « aEncaisser » est la part de CE compte —
         pour une boutique, la sienne ; pour l'enseigne, tout le reste. */
      acompte: l.acompte == null ? Number(l.total) || 0 : Number(l.acompte) || 0,
      tauxAcompte: l.taux_acompte == null ? 100 : Number(l.taux_acompte) || 100,
      verse: l.verse == null ? null : Number(l.verse),
      /* Les frais de livraison, dans le total : une fois par commande. */
      fraisLivraison: Math.max(0, Number(l.frais_livraison) || 0),
      /* (3.64.0) Au kilomètre : le véhicule et la distance figés. */
      livraison: l.livraison && typeof l.livraison === "object" ? l.livraison : null,
      aEncaisser: restes ? Math.max(0, Number(restes.reste) || 0) : 0,
      devise: l.devise || "FCFA",
      etat: l.etat || "a_payer",
      /* Partie au prix revendeur ? La boutique touche la même chose
         qu'à l'ordinaire — c'est BIZZOO qui laisse sa marge. Mais un
         montant deux fois plus bas que d'habitude s'explique mieux
         écrit que deviné. */
      revendeur: !!l.revendeur,
      /* Ce que KkiaPay a PROUVÉ, et ce que le téléphone du client a
         seulement AFFIRMÉ : deux choses différentes, deux colonnes. */
      transactionId: l.transaction_id || "",
      transactionAnnoncee: l.transaction_annoncee || "",
      /* QUI A ENCAISSÉ. Une commande passée par FeexPay porte la référence
         que FeexPay a donnée à la tentative ; celles de KkiaPay n'en ont
         pas. L'écran disait « confirmée par KkiaPay » à toutes — y compris
         quand l'enseigne encaisse par FeexPay. */
      agregateur: l.fournisseur_ref ? "FeexPay" : "KkiaPay",
      confirmePar: l.confirme_par || "",
      /* (3.68.0) Une commande prise sur WhatsApp et saisie par l'équipe
         (« Faire livrer ») : elle le dit, et qui l'a saisie. */
      origine: l.origine === "whatsapp" ? "whatsapp" : "application",
      /* (3.70.0) Où le livreur récupère une commande WhatsApp, tel que
         l'équipe l'a saisi. Vide pour les autres. */
      lieuRetrait: l.lieu_retrait || "",
      remarque: l.remarque || "",
      annonceLe: l.annonce_le ? Date.parse(l.annonce_le) || 0 : 0,
      payeLe: l.paye_le ? Date.parse(l.paye_le) || 0 : 0,
      creeLe: versMs(l.cree_le),
      lignes,
    };
  }

  /**
   * Les commandes qui concernent le compte. La base ne renvoie que les
   * lignes de sa boutique : une commande partagée avec une autre
   * boutique arrive donc amputée de ce qui ne le regarde pas — c'est
   * voulu.
   *
   * `options.etat` : « payee » pour ne voir que ce qui est réglé.
   */
  async function listerCommandes(options) {
    const o = options || {};
    /* Les colonnes sont NOMMÉES, pas prises en bloc. La base ne laisse
       plus « commande_lignes(*) » à un compte connecté : le prix d'achat
       de la boutique et la marge de l'enseigne y vivent, et un acheteur
       connecté lit ses propres lignes depuis que les comptes clients
       existent. Ces deux chiffres-là arrivent par
       « statistiques_ventes() », qui vérifie qui appelle. */
    /* « restes » : le reste à encaisser à la livraison, que la base
       calcule et filtre selon qui regarde. Une base d'avant l'acompte ne
       le connaît pas et refuserait toute la lecture : on relit alors
       sans lui, et l'on ne le redemande plus. */
    const suite = ",commande_lignes(" +
      "id,boutique_id,produit_id,nom,code,reference,prix,quantite,etat,confirme_le" +
      ")&order=cree_le.desc" +
      "&limit=" + (o.combien || 100) +
      (o.etat ? "&etat=eq." + encodeURIComponent(o.etat) : "");
    let lignes;
    if (avecRestes) {
      try {
        lignes = await Supabase.requete("GET", "commandes?select=*,restes" + suite,
          undefined, { avecSession: true });
      } catch (err) {
        /* « Supabase.requete » traduit une colonne inconnue en « mise à
           jour de la base » : c'est ce message-là qui arrive ici. */
        if (!/restes|does not exist|could not find|mise à jour de la base/i.test(err.message || "")) throw err;
        avecRestes = false;
      }
    }
    if (!avecRestes) {
      lignes = await Supabase.requete("GET", "commandes?select=*" + suite,
        undefined, { avecSession: true });
    }
    return (lignes || [])
      .map(commandeDepuisLigne)
      /* Une commande dont la base n'a renvoyé aucune ligne ne parle pas
         de cette boutique : elle n'a rien à faire à l'écran. */
      .filter((c) => c.lignes.length);
  }

  let avecRestes = true;

  /* ---------- Faire livrer : une commande prise sur WhatsApp (3.68.0) ----------
     L'équipe saisit pour le client ce qu'il a commandé et payé sur
     WhatsApp. Les frais de livraison sont ceux convenus avec le client
     (saisis) ; la BASE fait tout le reste — prix, stock, paiement, course
     aux livreurs — comme pour une commande passée dans l'application. */
  const articlesPour = (panier) => panier.map((a) => ({ produit_id: a.produitId, quantite: a.quantite }));
  /* (3.76.0) Avec le point de livraison, la base calcule aussi les frais
     au kilomètre (« livraison »), comme pour une commande de
     l'application ; une base d'avant ne les donne pas : null. */
  async function devisFaireLivrer(panier, destination) {
    const ou = destination && isFinite(destination.latitude) && isFinite(destination.longitude)
      ? { latitude: Number(destination.latitude), longitude: Number(destination.longitude) } : null;
    const d = await Supabase.rpc("devis_faire_livrer", { articles: articlesPour(panier), destination: ou });
    const l = d && d.livraison && typeof d.livraison === "object" ? d.livraison : null;
    return {
      sousTotal: Number(d && d.sous_total) || 0,
      devise: (d && d.devise) || "FCFA",
      vehicule: d && d.vehicule === "tricycle" ? "tricycle" : "moto",
      livraison: l && isFinite(Number(l.frais)) ? {
        frais: Math.round(Number(l.frais)),
        distanceKm: Number(l.distance_km) || 0,
        kmFactures: Number(l.km_factures) || 0,
        rayonKm: Number(l.rayon_km) || 0,
        forfait: Number(l.forfait) || 0,
        prixKm: Number(l.prix_km) || 0,
        nbBoutiques: Number(l.nb_boutiques) || 0,
        supplements: Number(l.supplements) || 0,
        calcul: l.calcul || "vol_oiseau",
        tournee: Array.isArray(l.tournee) ? l.tournee : [],
        destination: l.destination || ou,
      } : null,
    };
  }
  async function faireLivrer(m) {
    const r = await Supabase.rpc("faire_livrer", {
      articles: articlesPour(m.panier),
      /* (3.70.0) « retrait » : où le livreur récupère la commande. */
      client: { nom: m.nom, tel: m.tel, indicatif: m.indicatif || "229", adresse: m.adresse, note: m.note || "",
        retrait: m.retrait || "" },
      destination: m.destination || null,
      /* (3.68.0) Les frais convenus avec le client : saisis, pas calculés. */
      frais: m.frais,
      transaction: m.transaction, montant: m.montant, reseau: m.reseau || "",
    });
    journaliser("commande", "creation",
      "Commande WhatsApp " + ((r && r.numero) || "") + " saisie (« Faire livrer »)", (r && r.id) || "");
    return r;
  }

  /** Combien de lignes payées attendent encore d'être préparées. */
  async function commandesEnAttente() {
    const lignes = await Supabase.requete("GET",
      "commandes?select=id,etat,commande_lignes(etat)&etat=eq.payee&limit=200",
      undefined, { avecSession: true });
    let combien = 0;
    for (const c of lignes || []) {
      if ((c.commande_lignes || []).some((l) => l.etat === "nouvelle" || l.etat === "vue")) {
        combien++;
      }
    }
    return combien;
  }

  /**
   * Faire avancer une ligne. Seul son état bouge : la base y veille.
   *
   * « sansRetour » N'EST PAS UNE OPTIMISATION. Sans lui, PostgREST
   * ajoute « returning * » à la modification — et « commande_lignes »
   * a une lecture restreinte par colonne, pour que l'équipe ne voie ni
   * le prix BIZZOO ni le taux de marge. La base refusait alors toute
   * la requête, et « Marquer vue » répondait « votre compte n'a pas ce
   * droit » alors que le droit d'écrire, lui, était bien là.
   *
   * On ne perd rien : le nouvel état, on vient de le donner.
   */
  async function avancerLigne(ligneId, etat) {
    await Supabase.requete("PATCH",
      "commande_lignes?id=eq." + encodeURIComponent(ligneId), { etat },
      { sansRetour: true });
    return etat;
  }

  /**
   * Se porter garant d'un paiement que KkiaPay n'a pas confirmé. C'est
   * le filet quand la notification se perd : le superadministrateur
   * vérifie dans son tableau de bord KkiaPay, puis signe — et la
   * commande garde la trace de qui a signé.
   */
  async function confirmerPaiement(id) {
    await Supabase.rpc("confirmer_paiement", { cible: id });
    journaliser("commande", "modification",
      "Paiement confirmé à la main", id, undefined, null);
  }

  /* ---------- Le paiement en ligne ----------
     La clé publique de KkiaPay vit en base, pas dans le code : on passe
     des essais à la production sans reconstruire les applications.
     Chez KkiaPay, bac à sable et production sont deux mondes séparés —
     clés différentes, webhooks différents. Les trois interrupteurs se
     poussent ensemble. */

  /* ---------- (3.70.0) Les préfixes des opérateurs ----------
     Lus par tout le monde, réglés par le superadmin. Chaque réglage
     remet aussitôt la liste en service dans cette application ; les
     autres la relisent à leur prochaine ouverture. */
  async function listerPrefixes() {
    const lignes = await Supabase.requete("GET",
      "prefixes_operateurs?select=prefixe,operateur&order=prefixe.asc");
    Utils.appliquerPrefixes(lignes || []);
    return (lignes || []).map((l) => ({ prefixe: l.prefixe, operateur: l.operateur }));
  }

  /** Ajoute ou réattribue (« operateur » donné), retire (« operateur » vide). */
  async function reglerPrefixe(prefixe, operateur) {
    const r = await Supabase.rpc("regler_prefixe_operateur", { prefixe, operateur: operateur || "" });
    journaliser("reglages", "modification",
      operateur ? "Préfixe 01 " + r.prefixe + " → " + operateur : "Préfixe 01 " + r.prefixe + " retiré",
      "prefixes", undefined, null);
    return r;
  }

  async function lirePaiement() {
    const lignes = await Supabase.requete("GET", "paiement?select=*&id=eq.1");
    const l = (lignes || [])[0] || {};
    return {
      actif: l.actif === true,
      /* Base d'avant les deux agrégateurs : c'était KkiaPay. */
      fournisseur: l.fournisseur || "kkiapay",
      clePublique: l.cle_publique || "",
      bacASable: l.bac_a_sable !== false,
      /* L'acompte à la commande, en pour cent. Une base d'avant ne le
         connaît pas : null, et l'écran ne propose pas d'y toucher. */
      tauxAcompte: l.taux_acompte == null ? null : Number(l.taux_acompte),
      /* Les frais de livraison par commande. Même règle. */
      fraisLivraison: l.frais_livraison == null ? null : Number(l.frais_livraison),
      /* Le code MoMoPay de BIZZOO (3.59.0) : le reste se paie à la porte
         sur ce compte. Une base d'avant ne le connaît pas : null. */
      momopayCode: l.momopay_code == null ? null : String(l.momopay_code),
      momopayNom: l.momopay_nom == null ? "" : String(l.momopay_nom),
      /* (3.64.0) LA LIVRAISON AU KILOMÈTRE. Une base d'avant ne la
         connaît pas : null, et l'écran ne la propose pas. Le point vide :
         elle n'est pas en service. */
      livraison: l.moto_forfait == null ? null : {
        latitude: l.livraison_latitude == null ? null : Number(l.livraison_latitude),
        longitude: l.livraison_longitude == null ? null : Number(l.livraison_longitude),
        adresse: String(l.livraison_adresse || ""),
        rayon: Number(l.livraison_rayon_km),
        coef: Number(l.livraison_coef),
        motoForfait: Number(l.moto_forfait), motoPrixKm: Number(l.moto_prix_km),
        tricycleForfait: Number(l.tricycle_forfait), tricyclePrixKm: Number(l.tricycle_prix_km),
        tauxLivreur: Number(l.taux_livreur),
        /* (3.74.0) Le supplément par boutique de la tournée ; null sur une
           base d'avant (l'écran ne le propose pas). */
        supplement: l.livraison_supplement_boutique == null ? null : Number(l.livraison_supplement_boutique),
      },
    };
  }
  /** (3.64.0) Le point BIZZOO et les tarifs au kilomètre. « point » null :
      la livraison au kilomètre s'arrête, les frais par boutique reviennent. */
  async function majLivraisonKm(m) {
    const entier = (v, min, max, quoi) => {
      const n = Number(String(v).replace(/\s|fcfa|%/gi, "").replace(",", "."));
      if (!isFinite(n) || n < min || n > max) throw new Error(quoi);
      return Math.round(n);
    };
    const corps = {
      livraison_rayon_km: entier(m.rayon, 0, 500, "Le rayon du forfait va de 0 à 500 km."),
      /* (3.66.0) Le coefficient de la route : un nombre à virgule, deux
         décimales, comme la colonne. Absent (écran d'avant) : on n'y touche pas. */
      ...(m.coef === undefined ? {} : { livraison_coef: (() => {
        const n = Number(String(m.coef).replace(/\s|×|x/gi, "").replace(",", "."));
        if (!String(m.coef).trim() || !isFinite(n) || n < 1 || n > 3) {
          throw new Error("Le coefficient de la route va de 1 à 3 (par exemple 1,3).");
        }
        return Math.round(n * 100) / 100;
      })() }),
      moto_forfait: entier(m.motoForfait, 0, 1000000, "Le forfait moto n'est pas un montant valable."),
      moto_prix_km: entier(m.motoPrixKm, 0, 100000, "Le prix du km à moto n'est pas valable."),
      tricycle_forfait: entier(m.tricycleForfait, 0, 1000000, "Le forfait tricycle n'est pas un montant valable."),
      tricycle_prix_km: entier(m.tricyclePrixKm, 0, 100000, "Le prix du km en tricycle n'est pas valable."),
      taux_livreur: entier(m.tauxLivreur, 0, 100, "La part du livreur va de 0 à 100 %."),
      ...(m.supplement === undefined ? {} : {
        livraison_supplement_boutique: entier(m.supplement, 0, 100000, "Le supplément par boutique n'est pas un montant valable.") }),
      livraison_adresse: String(m.adresse || "").trim().slice(0, 200),
      livraison_latitude: m.point ? Number(m.point.latitude) : null,
      livraison_longitude: m.point ? Number(m.point.longitude) : null,
      maj_le: new Date().toISOString(),
    };
    if (m.point && (!isFinite(corps.livraison_latitude) || !isFinite(corps.livraison_longitude) ||
        Math.abs(corps.livraison_latitude) > 90 || Math.abs(corps.livraison_longitude) > 180)) {
      throw new Error("Le point BIZZOO n'est pas une position valable.");
    }
    await Supabase.requete("PATCH", "paiement?id=eq.1", corps);
    journaliser("boutique", "modification",
      m.point ? "Livraison au kilomètre réglée (point " + corps.livraison_latitude + ", " +
                corps.livraison_longitude + ")"
              : "Livraison au kilomètre arrêtée", "livraison", undefined, null);
    return corps;
  }

  /** Le code MoMoPay de BIZZOO, que le livreur montre au client. */
  async function majMomopay(code, nom) {
    const propre = String(code || "").replace(/\s+/g, "").slice(0, 30);
    if (propre && !/^[0-9A-Za-z*#-]{3,30}$/.test(propre)) {
      throw new Error("Le code MoMoPay ne porte que des chiffres ou des lettres.");
    }
    await Supabase.requete("PATCH", "paiement?id=eq.1", {
      momopay_code: propre, momopay_nom: String(nom || "").trim().slice(0, 60),
      maj_le: new Date().toISOString() });
    journaliser("boutique", "modification",
      propre ? "Code MoMoPay enregistré : " + propre : "Code MoMoPay retiré", "momopay", undefined, null);
    return propre;
  }

  async function majPaiement(maj) {
    const fournisseur = maj.fournisseur === "kkiapay" ? "kkiapay" : "feexpay";
    const corps = {
      actif: !!maj.actif,
      fournisseur,
      cle_publique: (maj.clePublique || "").trim(),
      bac_a_sable: !!maj.bacASable,
      maj_le: new Date().toISOString(),
    };
    /* Le taux ne part que s'il est connu : une base d'avant l'acompte
       refuserait toute la mise à jour pour une colonne qu'elle n'a pas.
       La base le borne de 1 à 100 ; on ne lui envoie rien d'autre. */
    if (maj.tauxAcompte != null) {
      const taux = Math.round(Number(maj.tauxAcompte));
      if (!(taux >= 1 && taux <= 100)) {
        throw new Error("L'acompte se règle entre 1 et 100 %.");
      }
      corps.taux_acompte = taux;
    }
    if (maj.fraisLivraison != null) {
      const frais = Math.round(Number(maj.fraisLivraison));
      if (!(frais >= 0 && frais <= 100000)) {
        throw new Error("Les frais de livraison vont de 0 à 100 000 FCFA.");
      }
      corps.frais_livraison = frais;
    }
    await Supabase.requete("PATCH", "paiement?id=eq.1", corps);
    /* Changer d'agrégateur engage l'argent de toute l'enseigne : le
       journal doit dire LEQUEL, pas seulement « modifié ». */
    const nom = fournisseur === "feexpay" ? "FeexPay" : "KkiaPay";
    journaliser("boutique", "modification",
      "Paiement en ligne " + (maj.actif ? "ouvert" : "fermé") + " — " + nom +
      (fournisseur === "kkiapay" && maj.bacASable ? " (mode essai)" : "") +
      (corps.taux_acompte != null ? " — acompte " + corps.taux_acompte + " %" : "") +
      (corps.frais_livraison != null ? " — livraison " + corps.frais_livraison + " FCFA" : ""),
      nom, undefined, null);
  }

  /* ---------- La règle de la maison ----------
     Une seule pour l'instant : faut-il un compte pour commander ? Elle
     vaut pour toutes les boutiques de BIZZOO, et la base ne laisse que
     le superadministrateur y toucher. L'écran cache l'interrupteur aux
     autres ; c'est la règle de la base qui ferme vraiment la porte.

     Une base d'avant cette règle ne répond rien : on lit « éteint », ce
     qui est exactement l'état d'avant. */

  async function lireRegles() {
    const lignes = await Supabase.requete(
      "GET", "reglages?select=compte_obligatoire,maj_le&id=eq.1");
    const l = (lignes || [])[0] || {};
    return {
      compteObligatoire: l.compte_obligatoire === true,
      majLe: l.maj_le || "",
    };
  }

  async function majRegles(maj) {
    await Supabase.requete("PATCH", "reglages?id=eq.1", {
      compte_obligatoire: !!maj.compteObligatoire,
      maj_le: new Date().toISOString(),
    });
    /* Fermer la caisse à qui n'a pas de compte se voit tout de suite
       dans les ventes : le journal doit dire quand on l'a décidé. */
    journaliser("boutique", "modification",
      maj.compteObligatoire
        ? "Un compte est désormais exigé pour commander"
        : "La commande sans compte est de nouveau permise",
      "Règles de la maison", undefined, null);
  }

  /* ---------- Ce que chaque boutique rapporte ----------
     Les ventes réellement encaissées, produit par produit, avec le prix
     BIZZOO et la marge FIGÉS le jour de la vente. C'est la base qui
     refuse ces chiffres à qui n'est pas l'enseigne — l'écran ne fait
     que ne pas les demander. */

  async function statistiquesVentes({ depuis, jusqu, boutique } = {}) {
    const lignes = await Supabase.rpcLecture("statistiques_ventes", {
      depuis: depuis || null,
      jusqu: jusqu || null,
      boutique: boutique || null,
    });
    return (lignes || []).map((l) => ({
      boutiqueId: l.boutique_id || "",
      nomBoutique: l.nom_boutique || "",
      produitId: l.produit_id || "",
      code: l.code || "",
      nom: l.nom || "",
      quantite: Number(l.quantite) || 0,
      prixBizzoo: Number(l.prix_bizzoo) || 0,
      prixVente: Number(l.prix_vente) || 0,
      tauxMarge: l.taux_marge === null || l.taux_marge === undefined
        ? null : Number(l.taux_marge),
      totalBizzoo: Number(l.total_bizzoo) || 0,
      totalVente: Number(l.total_vente) || 0,
      benefice: Number(l.benefice) || 0,
    }));
  }

  /* ---------- Ce que MA boutique a vendu ----------
     Une seconde fonction en base, volontairement plus pauvre : ce que la
     boutique a vendu et ce qui lui revient. Pas le prix payé par le
     client, pas la marge, pas le bénéfice de l'enseigne — ces colonnes
     ne sont pas masquées ici, elles ne sortent pas de la base.

     Et pas de paramètre « boutique » non plus : la base prend toujours
     celle du compte connecté. On ne peut donc pas viser la voisine, même
     en modifiant l'application. */

  async function statistiquesBoutique({ depuis, jusqu } = {}) {
    const lignes = await Supabase.rpcLecture("statistiques_boutique", {
      depuis: depuis || null,
      jusqu: jusqu || null,
    });
    return (lignes || []).map((l) => ({
      produitId: l.produit_id || "",
      code: l.code || "",
      nom: l.nom || "",
      quantite: Number(l.quantite) || 0,
      nbVentes: Number(l.nb_ventes) || 0,
      prixBizzoo: Number(l.prix_bizzoo) || 0,
      totalBizzoo: Number(l.total_bizzoo) || 0,
    }));
  }

  /** Le filtre « seulement ma boutique », ajouté à chaque lecture. */
  const filtreBoutique = () =>
    (boutiqueId ? "boutique_id=eq." + encodeURIComponent(boutiqueId) : "");

  async function majReglages(maj, libelleJournal) {
    /* Depuis les boutiques multiples, les réglages sont ceux de la
       boutique ouverte : on écrit dans sa ligne à elle. */
    if (boutiqueId) {
      dernierEnvoi = null;
      let propre = { ...maj };
      if (maj.telephones !== undefined) propre.telephones = telephonesDepuisListe(maj.telephones);
      if (maj.adresses !== undefined) propre.adresses = adressesDepuisListe(maj.adresses);
      if (maj.tauxMarge !== undefined) {
        const taux = lireTaux(maj.tauxMarge);
        if (taux === null) throw new Error("Le taux doit être un nombre entre 0 et " + TAUX_MAX + " %.");
        propre.tauxMarge = taux;
      }
      /* La marge revendeur appartient à l'enseigne, comme la marge
         ordinaire : le verrou « boutique_verrous » refuse les deux à
         qui n'est pas superadministrateur. On ne les envoie donc que
         dans ce cas, pour éviter un refus que l'administrateur d'une
         boutique ne comprendrait pas. */
      if (maj.tauxRevendeur !== undefined && Supabase.estSuper()) {
        const taux = lireTaux(maj.tauxRevendeur);
        if (taux === null) throw new Error("Le taux revendeur doit être un nombre entre 0 et " + TAUX_MAX + " %.");
        propre.tauxRevendeur = taux;
      } else {
        delete propre.tauxRevendeur;
      }
      if (maj.revendeurMode !== undefined && Supabase.estSuper()) {
        propre.revendeurMode = maj.revendeurMode === "public" ? "public" : "bizzoo";
      } else {
        delete propre.revendeurMode;
      }

      /* Un logo neuf part d'abord au stockage : ce qui circule ensuite —
         et ce qui part en demande — n'est qu'un chemin, pas une image. */
      if (propre.logo && propre.logo.dataUrl) {
        const chemin = "boutiques/" + Utils.uid("bou") + ".jpg";
        await Supabase.televerserImage(chemin, propre.logo.dataUrl);
        propre.logo = chemin;
      } else if (propre.logo === null) {
        propre.logo = "";
      } else if (propre.logo && propre.logo.chemin !== undefined) {
        propre.logo = propre.logo.chemin || "";
      }

      const avant = await ligneBrute("boutiques", boutiqueId);

      /* Nom, logo, description, adresse, contacts : l'enseigne tranche.
         Le reste s'écrit tout de suite. La base refuserait l'écriture
         de toute façon — ici on choisit simplement le bon chemin, et on
         évite à l'administrateur une erreur qu'il ne comprendrait pas. */
      let envoiValidation = null;
      if (!Supabase.estSuper()) {
        const tri = trierParValidation(propre);
        if (tri.noms.length) {
          envoiValidation = await deposerDemande(
            "reglages", tri.aValider,
            avant ? extraireChamps(avant, Object.keys(tri.aValider)) : null,
            tri.noms.join(", "));
        }
        propre = tri.libre;
      }

      reglages = { ...reglages, ...propre };
      /* Ni « actif » ni « ordre » : ouvrir, fermer ou déplacer une
         boutique appartient à l’enseigne, et la base le refuserait à
         son administrateur. Les renvoyer tels quels risquait en outre
         d’écraser une valeur changée entre-temps. */
      const aEcrire = ligneDepuisBoutique(reglages);
      delete aEcrire.actif;
      delete aEcrire.ordre;
      /* Ce qui attend un accord ne s'écrit pas : la boutique garde son
         ancienne valeur jusqu'à la décision. */
      if (envoiValidation) {
        for (const colonne of Object.keys(envoiValidation.apres)) delete aEcrire[colonne];
      }
      if (Object.keys(aEcrire).length) {
        await Supabase.requete("PATCH", "boutiques?id=eq." + encodeURIComponent(boutiqueId),
          aEcrire);
        const index = boutiques.findIndex((b) => b.id === boutiqueId);
        if (index >= 0) boutiques[index] = { ...reglages };
        if (libelleJournal) {
          journaliser("boutique", "modification", libelleJournal, reglages.nomBoutique,
            aAnnuler("boutiques", [avant], [boutiqueId]));
        }
      }
      return lireReglages();
    }
    return majReglagesUnique(maj, libelleJournal);
  }

  /** Ancienne base, boutique unique : on écrit dans la ligne « boutique ». */
  async function majReglagesUnique(maj, libelleJournal) {
    const propre = { ...maj };
    if (maj.telephones !== undefined) propre.telephones = telephonesDepuisListe(maj.telephones);
    if (maj.adresses !== undefined) propre.adresses = adressesDepuisListe(maj.adresses);
    /* La marge n'entre plus par les réglages d'une boutique : elle
       appartient à l'enseigne, qui la pose en créant la boutique. La
       base refuserait de toute façon. */
    if (maj.tauxMarge !== undefined && Supabase.estSuper()) {
      const taux = lireTaux(maj.tauxMarge);
      if (taux === null) throw new Error("Le taux doit être un nombre entre 0 et " + TAUX_MAX + " %.");
      propre.tauxMarge = taux;
    }
    const avant = await ligneBrute("boutique", 1);
    reglages = { ...reglages, ...propre };
    const r = reglages;
    await Supabase.requete("PATCH", "boutique?id=eq.1", {
      nom: r.nomBoutique,
      slogan: r.slogan,
      description: r.description,
      tel: r.tel,
      whatsapp: r.whatsapp,
      indicatif: r.indicatif,
      devise: r.devise,
      adresse: r.adresse,
      horaires: r.horaires,
      site_web: r.siteWeb || "",
      facebook: r.facebook,
      instagram: r.instagram,
      tiktok: r.tiktok,
      youtube: r.youtube,
      snapchat: r.snapchat,
      latitude: r.latitude,
      longitude: r.longitude,
      photos: r.photos || [],
      telephones: r.telephones || [],
      adresses: r.adresses || [],
      video: r.video || "",
      taux_marge: r.tauxMarge,
      maj_le: new Date().toISOString(),
    });
    if (libelleJournal) {
      journaliser("boutique", "modification", libelleJournal, r.nomBoutique,
        aAnnuler("boutique", [avant], [1]));
    }
    return lireReglages();
  }

  /** URL publiques des photos de la boutique, pour l'aperçu. */
  /* Photos et vidéo se règlent de la même façon pour l'enseigne et pour
     une boutique : seule change la ligne où l'on écrit. */
  const sourceReglages = (cible) => (cible === "enseigne" ? enseigne : reglages);
  const ecrireReglages = (cible, maj, libelle) =>
    (cible === "enseigne" ? majEnseigne(maj, libelle) : majReglages(maj, libelle));

  function photosBoutique(cible) {
    return (sourceReglages(cible).photos || []).map((chemin) => ({
      id: chemin.replace(/^boutique\//, "").replace(/\.jpg$/i, ""),
      chemin,
      apercu: Supabase.urlImage(chemin),
    }));
  }

  /**
   * Enregistre les photos de l'enseigne ou d'une boutique.
   * `photosFinales` : [{ id, chemin? (en ligne), dataUrl? (nouvelle) }]
   */
  async function sauverPhotosBoutique(photosFinales, cible) {
    const photos = (photosFinales || []).slice(0, MAX_PHOTOS_BOUTIQUE);
    const chemins = [];
    for (const photo of photos) {
      if (photo.chemin) {
        chemins.push(photo.chemin);
      } else if (photo.dataUrl) {
        const chemin = "boutique/" + (photo.id || Utils.uid("bou")) + ".jpg";
        await Supabase.televerserImage(chemin, photo.dataUrl);
        chemins.push(chemin);
      }
    }
    const retirees = (sourceReglages(cible).photos || []).filter((chemin) => !chemins.includes(chemin));
    await Supabase.supprimerImages(retirees);
    return ecrireReglages(cible, { photos: chemins },
      "Photos mises à jour (" + chemins.length + " photo" + (chemins.length > 1 ? "s" : "") + ")");
  }

  /** L'URL de la vidéo de présentation, pour l'aperçu dans l'admin. */
  function videoBoutique(cible) {
    const chemin = sourceReglages(cible).video || "";
    return chemin ? { chemin, url: Supabase.urlImage(chemin) } : null;
  }

  /**
   * Enregistre la vidéo de présentation. `video` vaut { chemin } pour
   * garder celle en ligne, { fichier } pour une nouvelle, null pour la
   * retirer.
   */
  async function sauverVideoBoutique(video, cible) {
    const actuelle = sourceReglages(cible).video || "";
    let chemin = "";
    if (video && video.chemin) {
      chemin = video.chemin;
    } else if (video && video.fichier) {
      const octets = video.fichier.size || 0;
      if (octets > MAX_VIDEO_MO * 1024 * 1024) {
        throw new Error("Vidéo trop lourde (" + Utils.tailleLisible(octets) + "). " +
          "Filmez une présentation plus courte : " + MAX_VIDEO_MO + " Mo au maximum.");
      }
      const extension = (video.fichier.name || "").match(/\.([a-z0-9]{2,4})$/i);
      /* Dans « boutique/ » : ce dossier est réservé à l'administrateur. */
      chemin = "boutique/" + Utils.uid("vid") + (extension ? "." + extension[1].toLowerCase() : ".mp4");
      await Supabase.televerserVideo(chemin, video.fichier);
    }
    if (actuelle && actuelle !== chemin) await Supabase.supprimerImages([actuelle]);
    return ecrireReglages(cible, { video: chemin },
      chemin ? "Vidéo de présentation mise à jour" : "Vidéo de présentation retirée");
  }

  /* ---------- Catégories ---------- */

  /* LA LISTE EST CELLE DE BIZZOO, PLUS CELLE D'UNE BOUTIQUE : aucun
     filtre de boutique ici. Il y en avait un, du temps où chaque
     commerce inventait ses rayons ; le garder montrerait une liste
     vide, puisque aucune catégorie n'appartient plus à personne. */
  async function listerCategories() {
    const lignes = await Supabase.requete("GET",
      "categories?select=*,sous_categories(*)&order=ordre.asc");
    return (lignes || []).map((c) => ({
      id: c.id,
      nom: c.nom,
      icone: c.icone || "categories",
      couleur: c.couleur || "#007F7C",
      /* Le CHEMIN de la photo du rond, dans le seau, ou « ». Une base
         pas encore mise à jour n'a pas la colonne : pas de photo. */
      image: c.image || "",
      enAvant: c.en_avant === true,
      ordre: c.ordre || 0,
      sousCategories: (c.sous_categories || [])
        .map((s) => ({ id: s.id, nom: s.nom, ordre: s.ordre || 0 }))
        .sort((a, b) => a.ordre - b.ordre),
    }));
  }

  /** Les rayons du secteur d'une boutique : ce dans quoi elle classe. */
  async function sousCategoriesDuSecteur(secteur) {
    if (!secteur) return [];
    const categories = await listerCategories();
    const c = categories.find((x) => x.id === secteur);
    return c ? c.sousCategories : [];
  }

  async function lireCategorie(id) {
    const categories = await listerCategories();
    return categories.find((c) => c.id === id) || null;
  }

  async function sauverCategorie(donnees) {
    const nom = (donnees.nom || "").trim();
    if (!nom) throw new Error("Le nom de la catégorie est obligatoire.");

    const existantes = await listerCategories();
    const existante = donnees.id ? existantes.find((c) => c.id === donnees.id) : null;

    const id = existante ? existante.id : Utils.uid("cat");
    const ordre = existante
      ? existante.ordre
      : existantes.reduce((m, c) => Math.max(m, c.ordre || 0), 0) + 1;

    /* Un rayon, ce sont deux tables : la catégorie et ses
       sous-catégories. On garde les deux pour pouvoir revenir dessus. */
    const avantCategorie = existante ? await ligneBrute("categories", id) : null;
    const avantSous = existante
      ? await Supabase.requete("GET",
          "sous_categories?select=*&categorie_id=eq." + encodeURIComponent(id),
          undefined, { avecSession: true }).catch(() => [])
      : [];

    const pastille = {
      icone: (donnees.icone || "categories").trim() || "categories",
      en_avant: donnees.enAvant === true,
    };
    /* LA COULEUR NE SE CHOISIT PLUS depuis la 3.56 : toutes les tuiles
       ont le même fond. Une catégorie existante garde la sienne — les
       applications d'avant s'en servent encore —, une nouvelle prend
       le bleu de BIZZOO. */
    if (donnees.couleur !== undefined) {
      pastille.couleur = (donnees.couleur || "#007F7C").trim() || "#007F7C";
    } else if (!existante) {
      pastille.couleur = "#007F7C";
    }

    /* LA PHOTO DE LA TUILE. `donnees.photo` vaut { dataUrl } pour une
       nouvelle, { chemin } pour garder celle en place, null pour la
       retirer ; absente, on n'y touche pas — c'est ainsi qu'une
       illustration d'avant la 3.56 (« img/categories/… ») reste en
       base pour les applications déjà installées.

       Dans « enseigne/categories/ » et nulle part ailleurs : le stockage
       y réserve le dépôt au superadministrateur, et la base refuse tout
       autre chemin. Le fichier part AVANT la ligne, pour que la ligne ne
       désigne jamais une photo qui n'existe pas.

       L'ANCIENNE PHOTO RESTE DANS LE STOCKAGE, comme celle d'un écran
       retiré du slider : annuler depuis le journal remet l'ancien
       chemin, et il faut que le fichier soit encore là. Plus rien ne la
       désignant, le ménage du stockage la proposera à la suppression. */
    if (donnees.photo && donnees.photo.dataUrl) {
      const chemin = "enseigne/categories/" + Utils.uid("cat") + ".jpg";
      await Supabase.televerserImage(chemin, donnees.photo.dataUrl);
      pastille.image = chemin;
    } else if (donnees.photo === null) {
      pastille.image = "";
    } else if (donnees.photo && donnees.photo.chemin !== undefined) {
      pastille.image = donnees.photo.chemin || "";
    }
    /* Rien de changé, rien d'écrit : une base pas encore mise à jour
       n'a pas la colonne, et refuserait jusqu'au renommage. */
    if (pastille.image === (existante ? existante.image : "")) delete pastille.image;

    if (existante) {
      await Supabase.requete("PATCH", "categories?id=eq." + encodeURIComponent(id),
        Object.assign({ nom, ordre }, pastille));
    } else {
      /* AUCUN « boutique_id » : la liste est celle de l'enseigne. En
         poser un rattacherait la catégorie à la boutique ouverte, et
         elle disparaîtrait de l'écran des autres. */
      await Supabase.requete("POST", "categories",
        Object.assign({ id, nom, ordre }, pastille));
    }

    /* Sous-catégories : aligner la base sur la liste finale. */
    const voulues = (donnees.sousCategories || [])
      .map((s, i) => ({ id: s.id || null, nom: (s.nom || "").trim(), ordre: i + 1 }))
      .filter((s) => s.nom);
    const anciennes = existante ? existante.sousCategories : [];
    const gardees = new Set(voulues.filter((s) => s.id).map((s) => s.id));

    for (const ancienne of anciennes) {
      if (!gardees.has(ancienne.id)) {
        await Supabase.requete("DELETE", "sous_categories?id=eq." + encodeURIComponent(ancienne.id));
      }
    }
    for (const s of voulues) {
      if (s.id) {
        const avant = anciennes.find((x) => x.id === s.id);
        if (!avant || avant.nom !== s.nom || avant.ordre !== s.ordre) {
          await Supabase.requete("PATCH", "sous_categories?id=eq." + encodeURIComponent(s.id),
            { nom: s.nom, ordre: s.ordre });
        }
      } else {
        await Supabase.requete("POST", "sous_categories",
          { id: Utils.uid("sc"), categorie_id: id, nom: s.nom, ordre: s.ordre });
      }
    }

    /* Les sous-catégories d'après, pour que l'annulation efface celles
       qui viennent d'être créées. */
    const apresSous = await Supabase.requete("GET",
      "sous_categories?select=id&categorie_id=eq." + encodeURIComponent(id),
      undefined, { avecSession: true }).catch(() => []);
    const retour = aAnnuler("categories", [avantCategorie], [id]);
    for (const ligne of avantSous || []) retour.avant.push({ table: "sous_categories", ligne });
    const idsSous = new Set([
      ...(avantSous || []).map((x) => x.id),
      ...(apresSous || []).map((x) => x.id),
    ]);
    for (const sousId of idsSous) retour.ids.push({ table: "sous_categories", id: String(sousId) });

    /* Ce que la photo est devenue, dit au journal : c'est là qu'on
       cherchera la ligne à annuler si la nouvelle déplaît. */
    const photoAvant = existante ? existante.image : "";
    const photoApres = pastille.image === undefined ? photoAvant : pastille.image;
    const motPhoto = photoApres === photoAvant ? ""
      : (!photoApres ? ", photo retirée" : (photoAvant ? ", photo changée" : ", photo ajoutée"));

    journaliser("categorie", existante ? "modification" : "ajout",
      (existante ? "Catégorie modifiée : " : "Nouvelle catégorie : ") + nom +
      " (" + voulues.length + " sous-catégorie" + (voulues.length > 1 ? "s" : "") + motPhoto + ")", nom,
      retour);
    return lireCategorie(id);
  }

  async function supprimerCategorie(id) {
    const produits = await produitsDeCategorie(id);
    if (produits.length) {
      throw new Error("Impossible : " + produits.length + " produit" + (produits.length > 1 ? "s" : "") +
        " se trouve" + (produits.length > 1 ? "nt" : "") + " dans cette catégorie. Déplacez-les d'abord.");
    }
    const categorie = await lireCategorie(id);
    /* La suppression emporte les sous-catégories : on les garde aussi,
       sinon annuler rendrait un rayon vide. */
    const avantCategorie = await ligneBrute("categories", id);
    const avantSous = await Supabase.requete("GET",
      "sous_categories?select=*&categorie_id=eq." + encodeURIComponent(id),
      undefined, { avecSession: true }).catch(() => []);
    await Supabase.requete("DELETE", "categories?id=eq." + encodeURIComponent(id));
    const retour = aAnnuler("categories", [avantCategorie], [id]);
    for (const ligne of avantSous || []) {
      retour.avant.push({ table: "sous_categories", ligne });
      retour.ids.push({ table: "sous_categories", id: String(ligne.id) });
    }
    journaliser("categorie", "suppression",
      "Catégorie supprimée : " + (categorie ? categorie.nom : id), categorie ? categorie.nom : "",
      retour);
  }

  /** Échange l'ordre avec la catégorie voisine (direction -1 ou +1). */
  async function deplacerCategorie(id, direction) {
    const categories = await listerCategories();
    const index = categories.findIndex((c) => c.id === id);
    const voisin = categories[index + direction];
    if (index < 0 || !voisin) return;
    const courant = categories[index];
    const avant = [await ligneBrute("categories", courant.id), await ligneBrute("categories", voisin.id)];
    await Supabase.requete("PATCH", "categories?id=eq." + encodeURIComponent(courant.id), { ordre: voisin.ordre });
    await Supabase.requete("PATCH", "categories?id=eq." + encodeURIComponent(voisin.id), { ordre: courant.ordre });
    journaliser("categorie", "ordre", "Ordre des catégories modifié : " + courant.nom, courant.nom,
      aAnnuler("categories", avant, [courant.id, voisin.id]));
  }

  /* ---------- Produits ---------- */

  /**
   * Les produits, prix d'achat compris. La lecture porte le jeton du
   * compte : la table des prix d'achat est fermée à la clé publique.
   * Sur une base pas encore mise à jour, elle n'existe pas — on la
   * laisse alors de côté plutôt que de bloquer tout le catalogue.
   */
  /* (4.18.0) La base ne rend que 1 000 lignes par réponse, sans le dire :
     on demande la suite tant qu'il en vient. */
  async function toutesLesPages(lire, cle) {
    const tout = await lire("");
    if (!Array.isArray(tout) || tout.length < 1000) return tout;
    const vus = new Set(tout.map((l) => l[cle]));
    for (let tour = 0; tour < 50; tour++) {
      const suite = await lire("&offset=" + tout.length);
      const neufs = (Array.isArray(suite) ? suite : []).filter((l) => !vus.has(l[cle]));
      if (!neufs.length) break;
      neufs.forEach((l) => { vus.add(l[cle]); tout.push(l); });
    }
    return tout;
  }

  async function lignesProduits(suite, toutesBoutiques) {
    /* Le slider de l'enseigne peut renvoyer vers n'importe quel produit :
       il ne dépend d'aucune boutique. */
    const morceaux = [suite, toutesBoutiques ? "" : filtreBoutique()].filter(Boolean);
    const fin = morceaux.length ? "&" + morceaux.join("&") : "";
    if (prixAchatEnBase) {
      try {
        return await toutesLesPages((page) => Supabase.requete("GET", "produits?select=*,produits_prive(*)" + fin + page,
          undefined, { avecSession: true }), "id");
      } catch (err) {
        if (!/produits_prive|relationship/i.test(err.message || "")) throw err;
        prixAchatEnBase = false;
      }
    }
    return toutesLesPages((page) => Supabase.requete("GET", "produits?select=*" + fin + page,
      undefined, { avecSession: true }), "id");
  }

  async function listerProduits(options) {
    const lignes = await lignesProduits("order=modifie_le.desc,id.asc",
      options && options.toutesBoutiques);
    return (lignes || []).map(produitDepuisLigne);
  }

  /** Masquer un produit aux clients, ou le réafficher (3.59.0). La base
      décide qui peut : l'administrateur ou le modérateur de la boutique. */
  async function masquerProduit(id, cacher) {
    await Supabase.rpc("masquer_produit", { cible: id, cacher: !!cacher });
    journaliser("produit", "modification", (cacher ? "Produit masqué" : "Produit réaffiché"), id);
    return !!cacher;
  }

  /** (4.19.0) Tant de pièces au plus par client ; 0 retire la limite. */
  async function limiterParClient(id, nombre) {
    const n = Math.round(Number(nombre) || 0);
    if (n < 0 || n > 99) throw new Error("La limite va de 1 à 99 pièces par client.");
    const avant = await ligneBrute("produits", id);
    const ecrites = await Supabase.requete("PATCH", "produits?id=eq." + encodeURIComponent(id),
      { max_client: n || null, modifie_le: new Date().toISOString() });
    if (Array.isArray(ecrites) && !ecrites.length) throw new Error("La limite n'a pas été enregistrée.");
    journaliser("produit", "modification", (n ? "Limité à " + n + " par client : " : "Limite par client retirée : ") +
      ((avant && avant.nom) || id), id);
    return n;
  }

  /** (4.19.0) Lever l'arrêt posé par la base après une commande payée en trop. */
  async function remettreEnVente(id) {
    const ecrites = await Supabase.requete("PATCH", "produits?id=eq." + encodeURIComponent(id),
      { en_pause: false, en_pause_le: null, modifie_le: new Date().toISOString() });
    if (Array.isArray(ecrites) && !ecrites.length) throw new Error("Le produit n'a pas été remis en vente.");
    journaliser("produit", "modification", "Remis en vente après un arrêt automatique", id);
  }

  async function lireProduit(id) {
    const lignes = await lignesProduits("id=eq." + encodeURIComponent(id));
    return lignes && lignes.length ? produitDepuisLigne(lignes[0]) : null;
  }

  /* TOUTES BOUTIQUES CONFONDUES. Une catégorie de BIZZOO traverse les
     commerces : compter dans la seule boutique ouverte annoncerait
     « aucun produit » avant d'en supprimer une qui en tient trente
     ailleurs. Seul le superadministrateur ouvre cet écran, et la base
     ne lui cache rien. */
  async function produitsDeCategorie(categorieId) {
    const lignes = await lignesProduits(
      "categorie_id=eq." + encodeURIComponent(categorieId), true);
    return (lignes || []).map(produitDepuisLigne);
  }

  /* ---------- Le secteur d'une boutique ---------- */

  /** Combien de produits perdraient leur rayon si l'on changeait le secteur. */
  async function produitsClasses(boutique) {
    const n = await Supabase.rpcLecture("produits_classes", { boutique });
    return Number(n) || 0;
  }

  /** (3.70.0) Ce que ferait le changement : { produits, suivent, aClasser }.
      « suivent » : un rayon du même nom les attend dans le nouveau secteur.
      Une base d'avant ne sait pas le dire : tout produit classé y perdait
      son rayon. */
  async function apercuSecteur(boutique, vers) {
    try {
      const r = await Supabase.rpcLecture("apercu_secteur", { boutique, vers: vers || null });
      if (r && typeof r === "object") {
        return { produits: Number(r.produits) || 0, suivent: Number(r.suivent) || 0,
                 aClasser: Number(r.a_classer) || 0, ancienneBase: false };
      }
    } catch (_) { /* base d'avant : on retombe sur l'ancien décompte */ }
    const classes = await produitsClasses(boutique);
    return { produits: classes, suivent: 0, aClasser: classes, ancienneBase: true };
  }

  /** Change le secteur ; les produits suivent. Rend le nombre resté « à classer ». */
  async function changerSecteur(boutique, vers) {
    const combien = await Supabase.rpc("changer_secteur", { boutique, vers: vers || null });
    journaliser("boutique", "modification",
      vers ? "Secteur de la boutique changé" : "Secteur de la boutique retiré",
      boutique, undefined, boutique);
    return Number(combien) || 0;
  }

  function chercherProduits(produits, terme) {
    const t = Utils.sansAccent(terme).trim();
    if (!t) return produits;
    return produits.filter((p) => {
      const texte = Utils.sansAccent(p.nom + " " + (p.code || "") + " " +
        (p.reference || "") + " " + (p.description || ""));
      return t.split(/\s+/).every((mot) => texte.includes(mot));
    });
  }

  /** Prochaine référence libre au format IMP-0001, IMP-0002… */
  /**
   * La prochaine référence libre. Elle se compte sur TOUTES les boutiques :
   * deux produits de rayons différents ne doivent jamais porter le même
   * numéro, sinon une commande WhatsApp devient ambiguë.
   */
  async function prochaineReference() {
    const lignes = await toutesLesPages((page) =>
      Supabase.requete("GET", "produits?select=id,reference&order=id.asc" + page), "id");
    let max = 0;
    for (const l of lignes || []) {
      const m = /^IMP-(\d+)$/i.exec(String(l.reference || "").trim());
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    return "IMP-" + String(max + 1).padStart(4, "0");
  }

  /**
   * Parmi des fichiers qu'on s'apprête à effacer, ceux qu'AUCUN AUTRE
   * produit ne désigne. Deux fiches peuvent partager une photo : un
   * double envoi en a créé en ligne, jumelles jusqu'au fichier, et
   * retirer la photo de l'une l'effaçait sous les yeux de l'autre.
   *
   * Au moindre doute — réseau coupé, réponse illisible, nom de fichier
   * inattendu — on n'efface rien : un fichier de trop se rattrape au
   * ménage du stockage, un fichier perdu ne se rattrape pas.
   */
  async function sansAutreUsage(chemins, produitId) {
    const surs = (chemins || []).filter((c) => /^[A-Za-z0-9._\/-]+$/.test(c));
    if (!surs.length) return [];
    /* Entre guillemets : la forme d'une liste que la base lit sans
       ambiguïté, pour un tableau (ov) comme pour une valeur (in). */
    const liste = surs.map((c) => '"' + c + '"').join(",");
    const autres = "produits?id=neq." + encodeURIComponent(produitId);
    try {
      const [photos, videos] = await Promise.all([
        Supabase.requete("GET", autres + "&select=images&images=ov." +
          encodeURIComponent("{" + liste + "}")),
        Supabase.requete("GET", autres + "&select=video&video=in." +
          encodeURIComponent("(" + liste + ")")),
      ]);
      const pris = new Set();
      for (const l of photos || []) for (const c of l.images || []) pris.add(c);
      for (const l of videos || []) if (l.video) pris.add(l.video);
      return surs.filter((c) => !pris.has(c));
    } catch (_) {
      return [];
    }
  }

  /**
   * Crée ou met à jour un produit.
   * `photosFinales` : liste ordonnée [{ id, chemin?, dataUrl? }] —
   * `chemin` pour une photo déjà en ligne, `dataUrl` pour une nouvelle.
   * `donnees.video` : { chemin } (inchangée), { fichier } (nouvelle) ou null.
   */
  async function sauverProduit(donnees, photosFinales) {
    const existant = donnees.id ? await lireProduit(donnees.id) : null;

    const nom = (donnees.nom || "").trim();
    if (!nom) throw new Error("Le nom du produit est obligatoire.");

    /* LE RAYON EST OBLIGATOIRE, et c'est une règle de l'application, pas
       de la base : celle-ci accepte un produit « à classer », puisque la
       reprise en a laissé beaucoup. Mais rien ne justifie d'en créer de
       nouveaux — un produit sans rayon n'apparaît sous aucune catégorie
       chez le client, et personne ne le trouve. */
    if (!(donnees.sousCategorieId || "").trim()) {
      throw new Error("Choisissez le rayon du produit : sans lui, vos clients " +
        "ne le trouveront sous aucune catégorie.");
    }

    let reference = (donnees.reference || "").trim();
    if (!reference) reference = await prochaineReference();
    const tous = await listerProduits();
    const doublon = tous.find((x) => x.reference &&
      x.reference.toLowerCase() === reference.toLowerCase() && x.id !== (existant && existant.id));
    if (doublon) {
      throw new Error("La référence « " + reference + " » est déjà utilisée par « " + doublon.nom + " ».");
    }

    /* Le prix de vente NE SE SAISIT PAS : il découle du prix BIZZOO et
       de la marge de l'enseigne. Accepter un prix envoyé par l'écran
       rendrait les comptes de l'enseigne faux — le bénéfice ne serait
       plus la marge annoncée. */
    /* (3.70.0) SAUF DANS UNE BOUTIQUE À VENDEURS MULTIPLES : on y saisit le
       prix de vente, le vendeur et sa part ; la part en francs (le prix
       BIZZOO) s'en déduit, au franc inférieur — la base la recalcule
       elle-même et ne croit pas celle-ci. */
    const laBoutique = boutiqueCourante() || {};
    const multi = baseVendeurs && laBoutique.vendeurs === "multiples";
    let vendeur = null;
    let prixSaisi = 0;
    if (multi) {
      prixSaisi = Math.max(0, Math.round(Utils.lireNombre(donnees.prix) || 0));
      if (!prixSaisi) throw new Error("Indiquez le prix de vente du produit.");
      const vendeurId = String(donnees.vendeurId || "").trim();
      if (!vendeurId) {
        throw new Error("Choisissez le vendeur propriétaire du produit : dans cette boutique, " +
          "chaque produit a son vendeur.");
      }
      const taux = lireTaux(donnees.tauxVendeur);
      const max = Number(laBoutique.partVendeurMax) || 80;
      if (taux === null || taux < 1 || taux > max) {
        throw new Error("La part du vendeur : un pourcentage entre 1 et " +
          Utils.fmtTaux(max) + " % dans cette boutique.");
      }
      vendeur = { vendeurId, tauxVendeur: taux };
    }
    const prixGrossiste = multi
      ? Math.floor(prixSaisi * vendeur.tauxVendeur / 100)
      : Math.max(0, Math.round(Utils.lireNombre(donnees.prixGrossiste) || 0));
    if (!prixGrossiste) {
      throw new Error(multi ? "La part du vendeur est nulle : vérifiez le prix et le pourcentage."
        : "Indiquez le prix BIZZOO : le prix de vente s'en déduit.");
    }
    const tauxMarge = null;   // la marge est celle de la boutique, jamais du produit
    /* Le taux REVENDEUR, lui, peut être propre à l'article. Un champ vide
       vaut « null » : c'est le taux de la boutique qui s'appliquera. */
    const tauxRevendeur = String(donnees.tauxRevendeur === undefined
      ? "" : donnees.tauxRevendeur).trim() === "" ? null : lireTaux(donnees.tauxRevendeur);
    if (donnees.tauxRevendeur !== undefined
        && String(donnees.tauxRevendeur).trim() !== "" && tauxRevendeur === null) {
      throw new Error("Le taux revendeur doit être un nombre entre 0 et " + TAUX_MAX + " %.");
    }
    const prix = multi ? prixSaisi : prixPublic(prixGrossiste, null);
    if (prix <= 0) {
      throw new Error("Le prix de vente est vide : vérifiez le prix BIZZOO.");
    }

    let ancienPrix = donnees.ancienPrix === "" || donnees.ancienPrix === null || donnees.ancienPrix === undefined
      ? null : Math.round(Utils.lireNombre(donnees.ancienPrix));
    if (!ancienPrix) ancienPrix = null;
    if (ancienPrix !== null && ancienPrix <= prix) {
      throw new Error("Le prix barré doit être supérieur au prix actuel (c'est l'ancien prix).");
    }

    /* LE RAYON SEUL DÉCIDE, et il a déjà été exigé en tête de cette
       fonction. La catégorie ne se demande plus : c'est le secteur de
       la boutique, et la base la déduit du rayon. Ce contrôle-ci
       réclamait encore une catégorie que le formulaire n'envoie plus —
       aucun produit ne pouvait être enregistré.

       On vérifie donc ce qui reste vrai : que le rayon existe, et qu'il
       appartient bien au secteur de cette boutique. La base le refuse
       aussi, mais elle répond d'une phrase de base de données : autant le dire ici, avec
       les mots de l'écran. */
    const sousCategorieId = (donnees.sousCategorieId || "").trim();
    const secteurBoutique = await lireCategorie(
      (boutiqueCourante() || {}).categorieId || "");
    if (!secteurBoutique) {
      throw new Error("Votre boutique n'a pas encore de secteur : demandez à " +
        "l'enseigne de lui en attribuer un.");
    }
    if (!secteurBoutique.sousCategories.some((s) => s.id === sousCategorieId)) {
      throw new Error("Ce rayon n'appartient pas à votre secteur (" +
        secteurBoutique.nom + "). Rouvrez la liste et choisissez-en un.");
    }

    const enAvant = !!donnees.enAvant;
    let ordreAvant = existant ? existant.ordreAvant || 0 : 0;
    if (enAvant && !(existant && existant.enAvant)) {
      const autres = (await listerEnAvant()).filter((p) => p.id !== (existant && existant.id));
      if (autres.length >= MAX_EN_AVANT) {
        throw new Error("Déjà " + MAX_EN_AVANT + " produits dans le slider (le maximum). Retirez-en un d'abord.");
      }
      ordreAvant = autres.reduce((m, p) => Math.max(m, p.ordreAvant || 0), 0) + 1;
    }
    if (!enAvant) ordreAvant = 0;

    const surCommande = !!donnees.surCommande;
    /* Les deux options s'excluent : un produit qu'on ne tient jamais
       n'est pas en cours de réassort. */
    const approLe = !surCommande && donnees.approJours
      ? dateApproDans(donnees.approJours)
      : "";
    const stock = surCommande || approLe ? 0 : lireStock(donnees.stock);

    /* LE STOCK BOUGE TOUT SEUL depuis que chaque vente payée ôte ses
       pièces, et ce formulaire a été rempli à l'ouverture. Renvoyer son
       chiffre rendrait en silence les pièces vendues entre-temps — pour
       une simple retouche de la description. Le stock ne part donc que
       si on l'a changé, et seulement s'il n'a pas bougé depuis. Passer
       en « Sur commande » ou en réassort le remet à zéro, comme avant :
       celui-là ne se compte pas.
       Tranché ICI, avant le moindre envoi de photo : un refus ne doit
       rien laisser derrière lui. */
    let garde = "";
    let vu = null;
    let stockInchange = false;
    const mode = modeDispo({ surCommande, approLe });
    if (existant && donnees.stockVu !== undefined && mode === modeDispo(existant)) {
      vu = lireStock(donnees.stockVu);
      if (mode !== "stock" || stock === vu) {
        stockInchange = true;
      } else if (existant.stock !== vu) {
        throw stockAChange(existant.stock);
      } else {
        garde = "&stock=eq." + vu;
      }
    }

    /* Photos : envoyer les nouvelles. Celles qu'on a retirées ne partent
       du stockage qu'APRÈS l'écriture de la fiche : une écriture refusée
       — un stock qui a bougé, un réseau coupé — laisserait sinon une
       fiche qui désigne des photos effacées. Un fichier de trop, le
       ménage du stockage le rattrape ; un fichier perdu, rien. */
    const photos = (photosFinales || []).slice(0, MAX_PHOTOS);
    const chemins = [];
    for (const photo of photos) {
      if (photo.chemin) {
        chemins.push(photo.chemin);
      } else if (photo.dataUrl) {
        const chemin = (photo.id || Utils.uid("pho")) + ".jpg";
        await Supabase.televerserImage(chemin, photo.dataUrl);
        chemins.push(chemin);
      }
    }
    /* Vidéo de présentation : une seule par produit. */
    let cheminVideo = "";
    const video = donnees.video;
    if (video && video.chemin) {
      cheminVideo = video.chemin;
    } else if (video && video.fichier) {
      const octets = video.fichier.size || 0;
      if (octets > MAX_VIDEO_MO * 1024 * 1024) {
        throw new Error("Vidéo trop lourde (" + Utils.tailleLisible(octets) + "). " +
          "Filmez une présentation plus courte : " + MAX_VIDEO_MO + " Mo au maximum.");
      }
      const extension = (video.fichier.name || "").match(/\.([a-z0-9]{2,4})$/i);
      cheminVideo = Utils.uid("vid") + (extension ? "." + extension[1].toLowerCase() : ".mp4");
      await Supabase.televerserVideo(cheminVideo, video.fichier);
    }

    const retirees = existant
      ? (existant.images || []).filter((chemin) => !chemins.includes(chemin))
          .concat(existant.video && existant.video !== cheminVideo ? [existant.video] : [])
      : [];

    const produit = {
      id: existant ? existant.id : Utils.uid("prod"),
      nom,
      reference,
      description: (donnees.description || "").trim(),
      prix,
      prixGrossiste,
      tauxMarge,
      ancienPrix,
      /* Déduite du rayon, comme le fait la base : l'objet rendu à
         l'écran doit dire la même chose qu'elle. */
      categorieId: secteurBoutique.id,
      sousCategorieId,
      stock,
      surCommande,
      approLe,
      enAvant,
      ordreAvant,
      images: chemins,
      video: cheminVideo,
      vehicule: donnees.vehicule || (existant && existant.vehicule) || undefined,
      accompagnements: donnees.accompagnements !== undefined ? donnees.accompagnements
        : (existant ? existant.accompagnements : undefined),
    };

    const ligne = ligneDepuisProduit(produit);
    /* Le stock non touché ne part pas : c'est celui de la base qui reste. */
    if (stockInchange) {
      delete ligne.stock;
      delete ligne.disponible;
    }
    /* La ligne d'avant, pour pouvoir revenir dessus. */
    const avant = existant ? await ligneBrute("produits", produit.id) : null;
    let lignes;
    if (existant) {
      lignes = await Supabase.requete("PATCH",
        "produits?id=eq." + encodeURIComponent(produit.id) + garde, ligne);
      /* La garde tient jusque dans l'écriture : une vente payée entre la
         lecture et l'envoi ne passe pas non plus. */
      if (garde && Array.isArray(lignes) && !lignes.length) {
        throw await pourquoiRienNaBouge(produit.id, vu);
      }
      /* La fiche ne les désigne plus : les fichiers retirés peuvent partir. */
      if (retirees.length) {
        await Supabase.supprimerImages(await sansAutreUsage(retirees, existant.id));
      }
      journaliser("produit", "modification",
        "Produit modifié : " + produit.nom + " — " + Utils.fmtMontant(produit.prix, reglages.devise),
        produit.reference || produit.nom,
        aAnnuler("produits", [avant], [produit.id]));
    } else {
      ligne.cree_le = new Date().toISOString();
      /* Le produit naît dans la boutique ouverte, et n'en bougera plus. */
      if (boutiqueId) ligne.boutique_id = boutiqueId;
      lignes = await Supabase.requete("POST", "produits", ligne);
      journaliser("produit", "ajout",
        "Nouveau produit : " + produit.nom + " — " + Utils.fmtMontant(produit.prix, reglages.devise),
        produit.reference || produit.nom,
        aAnnuler("produits", [], [produit.id]));
    }
    await sauverPrixAchat(produit.id, prixGrossiste, tauxMarge, tauxRevendeur, vendeur);
    const enregistre = produitDepuisLigne(Array.isArray(lignes) ? lignes[0] : ligne);
    return { ...enregistre, prixGrossiste, tauxMarge, tauxRevendeur,
      vendeurId: vendeur ? vendeur.vendeurId : "", tauxVendeur: vendeur ? vendeur.tauxVendeur : null };
  }

  /**
   * Le prix d'achat vit à part : une ligne par produit, écrite en même
   * temps que lui. Une base pas encore mise à jour n'en a pas la table —
   * le produit s'enregistre quand même, sans son prix d'achat.
   */
  async function sauverPrixAchat(id, prixGrossiste, tauxMarge, tauxRevendeur, vendeur) {
    if (!prixAchatEnBase) return;
    try {
      await Supabase.requete("POST", "produits_prive?on_conflict=produit_id", {
        produit_id: id,
        prix_grossiste: prixGrossiste,
        taux_marge: tauxMarge,
        /* À null, c'est le taux de la boutique qui s'applique. C'est le
           cas de tous les produits tant qu'on n'en décide pas autrement. */
        taux_revendeur: tauxRevendeur === undefined ? null : tauxRevendeur,
        /* (3.70.0) Le vendeur et sa part — seulement dans une boutique à
           vendeurs multiples ; une base d'avant ne connaît pas ces colonnes. */
        ...(vendeur ? { vendeur_id: vendeur.vendeurId, taux_vendeur: vendeur.tauxVendeur } : {}),
        maj_le: new Date().toISOString(),
      }, { upsert: true });
    } catch (err) {
      if (!/produits_prive|relationship/i.test(err.message || "")) throw err;
      prixAchatEnBase = false;
    }
  }

  async function supprimerProduit(id) {
    const produit = await lireProduit(id);
    const avant = await ligneBrute("produits", id);
    /* Les photos et la vidéo restent dans le stockage : sans elles,
       annuler la suppression rendrait un produit aux images mortes.
       Elles ne pèsent que quelques centaines de kilo-octets. */
    await Supabase.requete("DELETE", "produits?id=eq." + encodeURIComponent(id));
    if (produit) {
      journaliser("produit", "suppression", "Produit supprimé : " + produit.nom,
        produit.reference || produit.nom,
        aAnnuler("produits", [avant], [id]));
    }
  }

  /** Photos d'un produit, prêtes pour le formulaire et la visionneuse. */
  async function photosDeProduit(produitId) {
    const produit = await lireProduit(produitId);
    return ((produit && produit.images) || []).map((chemin) => ({
      id: chemin.replace(/\.jpg$/i, ""),
      chemin,
      apercu: Supabase.urlImage(chemin),
    }));
  }

  /**
   * Change l'état d'un produit sans repasser par le formulaire : un
   * nombre de pièces, le passage en « Sur commande », ou un réassort
   * annoncé (`approJours` de 1 à 8, ou 0 pour l'annuler).
   */
  async function majDisponibilite(id, maj) {
    const produit = await lireProduit(id);
    if (!produit) throw new Error("Produit introuvable.");
    /* UN CHIFFRE SAISI SUR CELUI QU'ON A VU. Chaque vente payée ôte ses
       pièces toute seule : si le stock a bougé depuis l'affichage, écrire
       par-dessus rendrait en silence ce qui vient d'être vendu. On le dit
       plutôt, avec le chiffre du moment. « stockVu » ne vaut que pour un
       produit dont le stock se compte — pas sur commande, pas en réassort. */
    const vu = maj.stockVu === undefined || modeDispo(produit) !== "stock"
      ? null : lireStock(maj.stockVu);
    if (vu !== null && vu !== produit.stock) throw stockAChange(produit.stock);
    const ligneAvant = await ligneBrute("produits", id);
    const surCommande = maj.surCommande !== undefined ? !!maj.surCommande : produit.surCommande;
    /* Les trois options s'excluent : dire l'une efface les autres. */
    let approLe = produit.approLe;
    if (maj.approJours !== undefined) approLe = maj.approJours ? dateApproDans(maj.approJours) : "";
    else if (surCommande || maj.stock !== undefined) approLe = "";
    const stock = surCommande || approLe
      ? 0
      : lireStock(maj.stock !== undefined ? maj.stock : produit.stock);
    if (stock === produit.stock && surCommande === produit.surCommande &&
        approLe === produit.approLe) {
      return produit;
    }

    /* La garde tient jusque dans l'écriture : une vente payée entre la
       lecture ci-dessus et cette ligne-ci ne passe pas non plus. */
    const ecrites = await Supabase.requete("PATCH", "produits?id=eq." + encodeURIComponent(id) +
      (vu !== null ? "&stock=eq." + vu : ""), {
      stock,
      sur_commande: surCommande,
      appro_le: approLe || null,
      disponible: surCommande || stock > 0,
      modifie_le: new Date().toISOString(),
    });
    if (vu !== null && Array.isArray(ecrites) && !ecrites.length) {
      throw await pourquoiRienNaBouge(id, vu);
    }

    const avant = statut(produit);
    const apres = statut({ stock, surCommande, approLe });
    /* Un changement d'état a plus de sens dans l'historique qu'un simple chiffre. */
    const action = apres === "rupture" ? "rupture"
      : apres === "commande" ? "sur_commande"
      : apres === "approvisionnement" ? "appro"
      : (avant === "disponible" ? "stock" : "retour_stock");
    const libelle = apres === "commande"
      ? "Passé en « Sur commande » : " + produit.nom
      : apres === "approvisionnement"
        ? "En approvisionnement, arrive " +
          Utils.delaiEnMots(Utils.joursAvant(approLe)) + " : " + produit.nom
        : apres === "rupture"
          ? "En rupture : " + produit.nom
          : (avant === "disponible"
              ? "Stock : " + produit.stock + " → " + stock + " — " + produit.nom
              : "Réapprovisionné (" + stock + ") : " + produit.nom);
    journaliser("produit", action, libelle, produit.reference || produit.nom,
      aAnnuler("produits", [ligneAvant], [id]));
    return { ...produit, stock, surCommande, approLe };
  }

  /* ---------- Produits mis en avant ----------
     Ils défilent dans le slider à la suite des images libres. */

  async function listerEnAvant() {
    const produits = await listerProduits();
    return produits
      .filter((p) => p.enAvant)
      .sort((a, b) => (a.ordreAvant || 0) - (b.ordreAvant || 0));
  }

  async function basculerEnAvant(id) {
    const produit = await lireProduit(id);
    if (!produit) throw new Error("Produit introuvable.");
    const avant = await ligneBrute("produits", id);
    if (!produit.enAvant) {
      const actuels = (await listerEnAvant()).filter((p) => p.id !== id);
      if (actuels.length >= MAX_EN_AVANT) {
        throw new Error("Déjà " + MAX_EN_AVANT + " produits dans le slider (le maximum). Retirez-en un d'abord.");
      }
      produit.enAvant = true;
      produit.ordreAvant = actuels.reduce((m, p) => Math.max(m, p.ordreAvant || 0), 0) + 1;
    } else {
      produit.enAvant = false;
      produit.ordreAvant = 0;
    }
    await Supabase.requete("PATCH", "produits?id=eq." + encodeURIComponent(id), {
      en_avant: produit.enAvant,
      ordre_avant: produit.ordreAvant,
      modifie_le: new Date().toISOString(),
    });
    journaliser("produit", produit.enAvant ? "mise_en_avant" : "retrait_avant",
      (produit.enAvant ? "Ajouté au slider client : " : "Retiré du slider client : ") + produit.nom,
      produit.reference || produit.nom,
      aAnnuler("produits", [avant], [id]));
    return produit;
  }

  /** Monte ou descend un produit dans le slider (direction -1 ou +1). */
  async function deplacerEnAvant(id, direction) {
    const liste = await listerEnAvant();
    const index = liste.findIndex((p) => p.id === id);
    const voisin = liste[index + direction];
    if (index < 0 || !voisin) return;
    liste.forEach((p, i) => { p.ordreAvant = i + 1; });
    const courant = liste[index];
    /* Un échange touche deux lignes : on garde les deux, sinon annuler
       laisserait le classement de travers. */
    const avant = [await ligneBrute("produits", courant.id), await ligneBrute("produits", voisin.id)];
    const tmp = courant.ordreAvant;
    courant.ordreAvant = voisin.ordreAvant;
    voisin.ordreAvant = tmp;
    for (const p of [courant, voisin]) {
      await Supabase.requete("PATCH", "produits?id=eq." + encodeURIComponent(p.id),
        { ordre_avant: p.ordreAvant });
    }
    journaliser("produit", "ordre_slider",
      "Ordre du slider modifié : " + courant.nom + " en position " + courant.ordreAvant,
      courant.reference || courant.nom,
      aAnnuler("produits", avant, [courant.id, voisin.id]));
  }

  /* ---------- Écrans du slider ----------
     Photos et vidéos choisies une par une, dans l'ordre voulu. Chacune
     peut renvoyer vers un produit — ou n'être qu'une affiche.

     Deux sliders sans rapport l'un avec l'autre : celui de l'enseigne
     BIZZOO, qui défile sur l'accueil de l'application client, et celui
     d'une boutique, qui défile sur son écran à elle. */

  function slideDepuisLigne(l) {
    const video = l.video || "";
    return {
      id: l.id,
      chemin: l.image || "",
      apercu: l.image ? Supabase.urlImage(l.image) : "",
      video,
      videoUrl: video ? Supabase.urlImage(video) : "",
      estVideo: !!video,
      titre: l.titre || "",
      produitId: l.produit_id || "",
      ordre: l.ordre || 0,
      actif: l.actif !== false,
      portee: l.portee === "enseigne" || l.portee === "publicite" ? l.portee : "boutique",
    };
  }

  /* Ce qui appartient à l'enseigne — son slider et sa publicité — n'a
     pas de boutique ; le slider d'une boutique ne sort jamais de la
     sienne. */
  const auNiveauEnseigne = (cible) => cible === "enseigne" || cible === "publicite";
  const filtreSlides = (cible) =>
    auNiveauEnseigne(cible)
      ? "portee=eq." + cible
      : "portee=eq.boutique" + (filtreBoutique() ? "&" + filtreBoutique() : "");

  async function listerSlides(cible) {
    const lignes = await Supabase.requete("GET",
      "slides?select=*&order=ordre.asc&" + filtreSlides(cible));
    return (lignes || []).map(slideDepuisLigne);
  }

  /** « (BIZZOO) », « (Publicité BIZZOO) », ou rien pour une boutique. */
  const ditLaVitrine = (cible) =>
    cible === "publicite" ? " (Publicité BIZZOO)" : (cible === "enseigne" ? " (BIZZOO)" : "");

  const lireSlide = async (id, cible) =>
    (await listerSlides(cible)).find((s) => s.id === id) || null;

  /**
   * Enregistre un écran du slider. `donnees.media` porte la photo ou la
   * vidéo : { type:"photo", chemin } ou { type:"photo", dataUrl } pour
   * une image, { type:"video", chemin } ou { type:"video", fichier }
   * pour une vidéo. Un écran ne montre qu'un seul média.
   */
  async function sauverSlide(donnees, cible) {
    const enseigne = auNiveauEnseigne(cible);
    /* Ce qui est à l'enseigne va dans son dossier à elle : la base y
       réserve le dépôt au superadministrateur, quand « slider/ » reste
       ouvert aux administrateurs de boutique. */
    const dossier = enseigne ? "enseigne/" : "slider/";
    const existant = donnees.id ? await lireSlide(donnees.id, cible) : null;
    const liste = await listerSlides(cible);
    if (!existant && liste.length >= MAX_SLIDES) {
      throw new Error("Le slider accepte " + MAX_SLIDES + " écrans au maximum. Retirez-en un d'abord.");
    }

    const avant = existant ? await ligneBrute("slides", existant.id) : null;
    const media = donnees.media || {};
    let chemin = "";
    let cheminVideo = "";
    if (media.type === "video") {
      cheminVideo = media.chemin || "";
      if (media.fichier) {
        const octets = media.fichier.size || 0;
        if (octets > MAX_VIDEO_MO * 1024 * 1024) {
          throw new Error("Vidéo trop lourde (" + Utils.tailleLisible(octets) + "). " +
            "Le slider accepte " + MAX_VIDEO_MO + " Mo au maximum par écran.");
        }
        const extension = (media.fichier.name || "").match(/\.([a-z0-9]{2,4})$/i);
        cheminVideo = dossier + Utils.uid("vid") +
          (extension ? "." + extension[1].toLowerCase() : ".mp4");
        await Supabase.televerserVideo(cheminVideo, media.fichier);
      }
      if (!cheminVideo) throw new Error("Choisissez la vidéo à faire défiler.");
    } else {
      chemin = media.chemin || "";
      if (media.dataUrl) {
        chemin = dossier + Utils.uid("sli") + ".jpg";
        await Supabase.televerserImage(chemin, media.dataUrl);
      }
      if (!chemin) throw new Error("Choisissez la photo à faire défiler.");
    }

    const slide = {
      id: existant ? existant.id : Utils.uid("sli"),
      image: chemin,
      video: cheminVideo,
      titre: (donnees.titre || "").trim(),
      produit_id: donnees.produitId || null,
      ordre: existant ? existant.ordre : liste.reduce((m, s) => Math.max(m, s.ordre || 0), 0) + 1,
      actif: donnees.actif !== false,
      portee: enseigne ? cible : "boutique",
      /* Ce qui est à l'enseigne n'appartient à aucune boutique. */
      boutique_id: enseigne ? null : boutiqueId || null,
    };
    /* Le slider d'une boutique est sa vitrine chez le client :
       l'enseigne veut voir ce qu'on y met. Retirer un écran ou changer
       l'ordre reste libre — on n'y ajoute rien. */
    if (!enseigne && !Supabase.estSuper()) {
      await deposerDemande("slider", {
        id: slide.id, image: slide.image, video: slide.video,
        titre: slide.titre, produit_id: slide.produit_id,
        ordre: slide.ordre, actif: slide.actif,
      }, avant, (existant ? "Écran du slider modifié" : "Écran ajouté au slider") +
        (slide.titre ? " : " + slide.titre : ""), existant ? existant.id : null);
      return slideDepuisLigne(slide);
    }
    const lignes = await Supabase.requete("POST", "slides?on_conflict=id", slide, { upsert: true });

    /* L'ancien média ne sert plus à rien : on libère la place. */
    const anciens = existant
      ? [existant.chemin, existant.video].filter((c) => c && c !== chemin && c !== cheminVideo)
      : [];
    if (anciens.length) await Supabase.supprimerImages(anciens);

    const quoi = cheminVideo ? "Vidéo" : "Photo";
    journaliser("slider", existant ? "modification" : "ajout",
      (existant ? quoi + " modifiée" : quoi + " ajoutée") + ditLaVitrine(cible) +
        (cible === "publicite" ? "" : " (slider)"),
      slide.titre,
      aAnnuler("slides", [avant], [slide.id]),
      enseigne ? null : undefined);
    return slideDepuisLigne((lignes && lignes[0]) || slide);
  }

  async function supprimerSlide(id, cible) {
    const slide = await lireSlide(id, cible);
    const avant = await ligneBrute("slides", id);
    /* La photo ou la vidéo reste dans le stockage : sans elle, annuler
       le retrait rendrait un écran vide. */
    await Supabase.requete("DELETE", "slides?id=eq." + encodeURIComponent(id));
    journaliser("slider", "suppression",
      (slide && slide.estVideo ? "Vidéo retirée" : "Photo retirée") + ditLaVitrine(cible) +
        (cible === "publicite" ? "" : " (slider)"),
      slide ? slide.titre : "",
      aAnnuler("slides", [avant], [id]),
      auNiveauEnseigne(cible) ? null : undefined);
  }

  /** Monte ou descend un écran dans le slider (direction -1 ou +1). */
  async function deplacerSlide(id, direction, cible) {
    const liste = await listerSlides(cible);
    const index = liste.findIndex((s) => s.id === id);
    const voisin = liste[index + direction];
    if (index < 0 || !voisin) return;
    liste.forEach((s, i) => { s.ordre = i + 1; });
    const courant = liste[index];
    const avant = [await ligneBrute("slides", courant.id), await ligneBrute("slides", voisin.id)];
    const tmp = courant.ordre;
    courant.ordre = voisin.ordre;
    voisin.ordre = tmp;
    for (const s of [courant, voisin]) {
      await Supabase.requete("PATCH", "slides?id=eq." + encodeURIComponent(s.id), { ordre: s.ordre });
    }
    journaliser("slider", "ordre",
      "Ordre modifié : écran en position " + courant.ordre + ditLaVitrine(cible) +
        (cible === "publicite" ? "" : " (slider)"),
      courant.titre,
      aAnnuler("slides", avant, [courant.id, voisin.id]),
      auNiveauEnseigne(cible) ? null : undefined);
  }

  /* ---------- Statistiques ---------- */

  async function statistiques() {
    const [categories, produits] = await Promise.all([listerCategories(), listerProduits()]);
    return {
      categories: categories.length,
      produits: produits.length,
      slides: (await listerSlides().catch(() => [])).length,
      enAvant: produits.filter((p) => p.enAvant).length,
      promotions: produits.filter((p) => Utils.remisePourcent(p.ancienPrix, p.prix) !== null).length,
      ruptures: produits.filter((p) => statut(p) === "rupture").length,
      photos: produits.reduce((n, p) => n + (p.images || []).length, 0),
      videos: produits.filter((p) => p.video).length,
    };
  }

  /* ---------- Sauvegarde / restauration ---------- */

  async function telechargerEnBase64(url) {
    const reponse = await fetch(url);
    if (!reponse.ok) throw new Error("Photo inaccessible");
    const blob = await reponse.blob();
    return new Promise((resolve, reject) => {
      const lecteur = new FileReader();
      lecteur.onload = () => resolve(lecteur.result);
      lecteur.onerror = () => reject(new Error("Photo illisible"));
      lecteur.readAsDataURL(blob);
    });
  }

  async function exporter(progression) {
    const dire = progression || (() => {});
    const [categories, produits] = await Promise.all([listerCategories(), listerProduits()]);
    const exportProduits = [];
    let fait = 0;
    for (const p of produits) {
      fait++;
      dire("Récupération des photos… (" + fait + "/" + produits.length + ")");
      const photos = [];
      for (const chemin of p.images || []) {
        try {
          photos.push({ chemin, dataUrl: await telechargerEnBase64(Supabase.urlImage(chemin)) });
        } catch (_) { /* photo manquante : on continue */ }
      }
      exportProduits.push({ ...p, vignette: undefined, photos });
    }
    return {
      application: "impact-admin",
      version: 2,
      exporteLe: new Date().toISOString(),
      boutique: lireReglages(),
      categories,
      produits: exportProduits,
    };
  }

  async function importer(donnees, progression) {
    const dire = progression || (() => {});
    if (!donnees || donnees.application !== "impact-admin" || !Array.isArray(donnees.produits)) {
      throw new Error("Ce fichier n'est pas une sauvegarde de l'application.");
    }

    /* Sauvegardes v1 (ancien format local) : retrouver les photos. */
    const photosV1 = {};
    if (donnees.version === 1 && Array.isArray(donnees.photos)) {
      for (const photo of donnees.photos) {
        (photosV1[photo.produitId] = photosV1[photo.produitId] || []).push(photo);
      }
    }

    /* LA LISTE DES CATÉGORIES EST CELLE DE BIZZOO : seule l'enseigne
       l'écrit. Une sauvegarde rapportée par une boutique ne doit pas la
       réécrire — et la base le refuserait, ce qui arrêterait tout
       l'import au premier rayon. On la saute, en le disant. */
    if (Supabase.estSuper()) {
      dire("Enregistrement des catégories…");
      for (const c of donnees.categories || []) {
        await Supabase.requete("POST", "categories?on_conflict=id",
          { id: c.id, nom: c.nom, ordre: c.ordre || 0,
            icone: c.icone || "categories", couleur: c.couleur || "#007F7C",
            en_avant: c.enAvant === true }, { upsert: true });
        for (const s of c.sousCategories || []) {
          await Supabase.requete("POST", "sous_categories?on_conflict=id",
            { id: s.id, categorie_id: c.id, nom: s.nom, ordre: s.ordre || 0 }, { upsert: true });
        }
      }
    } else if ((donnees.categories || []).length) {
      dire("Catégories ignorées : la liste est tenue par BIZZOO.");
    }

    let fait = 0;
    for (const p of donnees.produits) {
      fait++;
      dire("Enregistrement des produits… (" + fait + "/" + donnees.produits.length + ")");
      const photos = donnees.version === 1
        ? (photosV1[p.id] || []).map((photo) => ({ chemin: photo.id + ".jpg", dataUrl: photo.dataUrl }))
        : (p.photos || []);
      const chemins = [];
      for (const photo of photos) {
        if (photo.dataUrl) {
          try {
            await Supabase.televerserImage(photo.chemin, photo.dataUrl);
            chemins.push(photo.chemin);
          } catch (_) { /* photo perdue : on garde le produit */ }
        }
      }
      await Supabase.requete("POST", "produits?on_conflict=id", {
        id: p.id,
        nom: p.nom,
        reference: p.reference || "",
        description: p.description || "",
        prix: Number(p.prix) || 0,
        ancien_prix: p.ancienPrix || null,
        categorie_id: p.categorieId,
        sous_categorie_id: p.sousCategorieId || null,
        stock: p.stock === undefined ? (p.disponible === false ? 0 : 1) : p.stock,
        sur_commande: !!p.surCommande,
        appro_le: p.approLe || p.appro_le || null,
        disponible: !!p.surCommande ||
          (p.stock === undefined ? p.disponible !== false : p.stock > 0),
        en_avant: !!p.enAvant,
        ordre_avant: p.ordreAvant || 0,
        images: chemins,
        modifie_le: new Date().toISOString(),
      }, { upsert: true });
      /* Le prix d'achat suit le produit, s'il figurait dans la sauvegarde. */
      if (p.prixGrossiste) {
        await sauverPrixAchat(p.id, Math.max(0, Math.round(Number(p.prixGrossiste) || 0)),
          lireTaux(p.tauxMarge),
          p.tauxRevendeur === null || p.tauxRevendeur === undefined
            ? null : lireTaux(p.tauxRevendeur));
      }
    }

    const boutique = donnees.boutique || (donnees.reglages ? {
      nomBoutique: donnees.reglages.nomBoutique,
      slogan: donnees.reglages.slogan,
      description: donnees.reglages.description,
      tel: donnees.reglages.tel,
      whatsapp: donnees.reglages.whatsapp,
      indicatif: donnees.reglages.indicatif,
      devise: donnees.reglages.devise,
      adresse: donnees.reglages.adresse,
      horaires: donnees.reglages.horaires,
      siteWeb: donnees.reglages.siteWeb,
      facebook: donnees.reglages.facebook,
    } : null);
    if (boutique) await majReglages(boutique);

    return {
      categories: (donnees.categories || []).length,
      produits: donnees.produits.length,
    };
  }

  return {
    MAX_SLIDES, MAX_EN_AVANT, MAX_PHOTOS, MAX_VIDEO_MO, ALERTE_VIDEO_MO,
    MAX_PHOTOS_BOUTIQUE,
    MAX_TELEPHONES, MAX_ADRESSES, TAUX_MAX, ROLES, rolesAttribuables, gereLeCompte, estMonCreateur,
    prixPublic, prixRevendeur, tauxDepuisPrix, tauxApplique, lireTaux,
    init, lireReglages, majReglages, photosBoutique, sauverPhotosBoutique,
    lireEnseigne, majEnseigne, videoBoutique, sauverVideoBoutique,
    listerBoutiques, lireBoutique, boutiqueCourante, choisirBoutique,
    sauverBoutique, basculerBoutique, deplacerBoutique, supprimerBoutique,
    journaliser, lireJournal,
    listerComptes, creerCompte, creerRevendeur, majCompte, supprimerCompte, changerMotDePasseCompte,
    estCompteEnseigne,
    listerCategories, lireCategorie, sauverCategorie, supprimerCategorie, deplacerCategorie,
    sousCategoriesDuSecteur, produitsClasses, apercuSecteur, changerSecteur,
    listerPrefixes, reglerPrefixe,
    listerProduits, lireProduit, masquerProduit, limiterParClient, remettreEnVente, produitsDeCategorie, chercherProduits, prochaineReference,
    sauverProduit, supprimerProduit, photosDeProduit,
    listerSlides, sauverSlide, supprimerSlide, deplacerSlide,
    listerDemandes, approuverDemande, refuserDemande, retirerDemande,
    listerRevendeurs, deciderRevendeur,
    listerClients, lireClient, commandesDuClient,
    VERDICTS, journalVersements, resumeVersements,
    listerCodes, enregistrerCode, remisesPeriode,
    creerParrain, listerParrains, retraitsATraiter, traiterRetrait,
    positionsLivreurs, maPosition, enregistrerMaPosition, reglerDisponibilite, telephonesLivreurs, declarerEtatTelephone,
    demarrerLive, arreterLive, liveEnCours, monLiveVendeur, tiktokVendeur, reglerTiktokVendeur, demarrerLiveVendeur, arreterLiveVendeur,
    listerLivreurs, confierLivraison, mesLivraisons, coursesProposees, prendreCourse, accepterCourse, avancerLivraison,
    remettreCourse, remettreCommande, maCaisse, caisseLivreurs, soldeBoutique, reglerReception, demanderReversement, commandesAReverser, demanderReversementCommandes, operationsReversement, reversements, deciderReversement, marquerRemis, refuserCourse, livraisonDesCommandes,
    listerAvis, lireAvis, listerSignalementsAvis, listerAuteursAvisBloques,
    traiterSignalementAvis, bloquerAuteurAvis,
    listerSignalementsProduits, traiterSignalementProduit,
    repondreAvis, masquerAvis,
    SUJETS_SAV, listerReclamations, messagesReclamation, filsReclamations,
    repondreReclamation, trancherReclamation,
    listerCommandes, commandesEnAttente, avancerLigne, confirmerPaiement,
    statutCommande,
    statistiquesVentes,
    statistiquesBoutique,
    ETATS_LIGNE, SUITE_LIGNE, devisFaireLivrer, faireLivrer, lirePaiement, majPaiement, majMomopay, majLivraisonKm, connaitVehicule, connaitAccompagnements, soldeLivreur, reglerReceptionLivreur, demanderReversementLivreur, reversementsLivreurs, deciderReversementLivreur, lireRegles, majRegles,
    statistiquesVisiteurs, alertesSecurite, campagnes, resultatsNotifications, apercuCampagne, creerCampagne, arreterCampagne, lireCleCartes, reglerCleCartes, listerVendeurs, lieuVendeur, enregistrerLieuVendeur, lieuxVendeurs, vendeurDuProduit, espaceVendeur, produitDisponible, modifierMonNom, reglerReceptionVendeur, demanderReversementVendeur, reversementsVendeurs,
    deciderReversementVendeur, ventesVendeurs, historiqueParts, connaitVendeurs,
    dernierEnvoiValidation, CHAMPS_A_VALIDER, NOM_DU_CHAMP,
    listerEnAvant, basculerEnAvant, deplacerEnAvant, majDisponibilite, statut, STATUTS, STOCK_BAS,
    annulerAction,
    enAppro, joursAppro, dateApproDans, APPRO_MIN, APPRO_MAX,
    enVenteFlash, majVenteFlash,
    statistiques, exporter, importer,
  };
})();
