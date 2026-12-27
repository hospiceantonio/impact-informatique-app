/* =========================================================
   Catalogue — lecture du catalogue de la boutique.

   Source normale : la base Supabase (config.js), mise à jour
   en direct par l'application admin. Une copie du dernier
   catalogue vu est gardée sur le téléphone (localStorage)
   pour consulter hors connexion.

   Tant que config.js n'est pas rempli, l'application tourne
   en mode démonstration (demo-catalogue.json embarqué).
   ========================================================= */
const Catalogue = (() => {

  const CLE_CACHE = "impact-catalogue";
  const CLE_CONFIG = "impact-config";   // configuration saisie dans l'app (page Infos)
  const NB_EN_AVANT = 5;               // produits qui défilent après les images

  /* Deux catalogues, et il faut les tenir séparés.
       « brutes »  — ce qui arrive de la base : les prix de la vitrine.
                     C'est LUI qu'on garde sur le téléphone.
       « donnees » — le même, aux prix du compte connecté. Un revendeur
                     validé y voit le prix BIZZOO.
     Sans cette séparation, la copie locale garderait les prix
     revendeur : se déconnecter ne les rendrait pas, et le téléphone
     montrerait ces prix à qui l'emprunte. */
  let brutes = null;        // le catalogue tel qu'il arrive
  let donnees = null;       // le même, aux prix du compte connecté
  let prixCompte = null;    // id de produit → prix, pour ce compte-ci
  let source = "aucune";    // "aucune" | "cache" | "reseau" | "demo"

  /* ---------- Configuration Supabase ---------- */

  function configuration() {
    let url = "", cle = "";
    try {
      const brut = localStorage.getItem(CLE_CONFIG);
      if (brut) {
        const c = JSON.parse(brut);
        url = c.url || "";
        cle = c.cle || "";
      }
    } catch (_) { /* configuration locale illisible */ }
    if (!url && typeof CONFIG !== "undefined") {
      url = CONFIG.SUPABASE_URL || "";
      cle = CONFIG.SUPABASE_ANON_KEY || "";
    }
    url = url.trim().replace(/\/+$/, "");
    cle = cle.trim();
    if (!/^https:\/\//.test(url) || !cle) return null;
    return { url, cle };
  }

  const estConfigure = () => !!configuration();

  function majConfiguration(url, cle) {
    localStorage.setItem(CLE_CONFIG, JSON.stringify({
      url: (url || "").trim().replace(/\/+$/, ""),
      cle: (cle || "").trim(),
    }));
    localStorage.removeItem(CLE_CACHE);
    oublierEtat();
  }

  /* ---------- Copie locale ---------- */

  function lireCache() {
    try {
      const brut = localStorage.getItem(CLE_CACHE);
      if (!brut) return null;
      const d = JSON.parse(brut);
      return d && d.application === "impact-catalogue" ? d : null;
    } catch (_) {
      return null;
    }
  }

  function ecrireCache(d) {
    try {
      localStorage.setItem(CLE_CACHE, JSON.stringify(d));
      return true;
    } catch (_) { /* stockage plein : on garde juste la version en mémoire */ }
    return false;
  }

  /* ---------- « Quelque chose a changé ? » (4.18.0) ----------

     Le catalogue pèse un mégaoctet, et chaque téléphone ouvert le
     reprenait en entier toutes les 45 secondes. On demande d'abord à la
     base son ÉTAT — quelques nombres, quelques millisecondes — et on ne
     reprend que les parties qui ont bougé ; pour les produits, seulement
     ceux dont l'empreinte a changé.

     L'état se lit TOUJOURS AVANT les données : un changement survenu entre
     les deux sera vu au prochain passage. Dans l'autre ordre, il serait
     perdu.

     FORME : à augmenter si la façon de ranger le catalogue change (un
     champ de plus) — les copies d'avant se reprennent alors en entier. */
  const CLE_ETAT = "impact-catalogue-etat";
  const FORME = 1;
  const AGE_MAX = 12 * 3600000;      // une reprise entière deux fois par jour, par prudence
  const PRODUITS_MAX = 60;           // au-delà, tout reprendre coûte moins cher
  const PARTIES = ["enseigne", "boutiques", "categories", "slides", "produits", "points"];
  let etatConnu = null;              // { forme, quand, etat, empreintes }

  function oublierEtat() {
    etatConnu = null;
    try { localStorage.removeItem(CLE_ETAT); } catch (_) { /* privée */ }
  }
  function lireEtat() {
    try {
      const e = JSON.parse(localStorage.getItem(CLE_ETAT) || "null");
      return e && e.forme === FORME && etatValide(e.etat) ? e : null;
    } catch (_) { return null; }
  }
  function retenirEtat(e, range) {
    etatConnu = e;
    try {
      if (e && range) localStorage.setItem(CLE_ETAT, JSON.stringify(e));
      else localStorage.removeItem(CLE_ETAT);
    } catch (_) {
      /* Plus de place : jamais l'état d'une autre copie que celle gardée. */
      try { localStorage.removeItem(CLE_ETAT); } catch (__) { /* privée */ }
    }
  }
  const etatValide = (e) => !!e && typeof e === "object" && PARTIES.every((p) => typeof e[p] === "string");

  /** L'état de la base ; « null » si elle ne connaît pas encore la question. */
  async function demanderEtat(c, avecProduits, signal) {
    const r = await fetch(c.url + "/rest/v1/rpc/etat_catalogue", {
      method: "POST", headers: { "apikey": c.cle, "Content-Type": "application/json" },
      body: JSON.stringify({ avec_produits: !!avecProduits }), signal,
    });
    if (r.status === 404) return null;
    /* Une base débordée répond en erreur : lui redemander tout le
       catalogue à ce moment-là l'achèverait. */
    if (!r.ok) throw new Error("Catalogue indisponible (" + r.status + ")");
    const e = await r.json().catch(() => null);
    return etatValide(e) ? e : null;
  }

  /**
   * Le catalogue du moment, au moindre coût. « avant » : la copie qu'on a.
   * Rend « avant » lui-même si rien n'a changé.
   */
  async function synchroniser(c, avant) {
    const controleur = new AbortController();
    const minuterie = setTimeout(() => controleur.abort(), 15000);
    try {
      const connu = avant && etatConnu && Date.now() - etatConnu.quand < AGE_MAX
        && Date.now() >= etatConnu.quand ? etatConnu : null;
      let etat = await demanderEtat(c, !connu, controleur.signal);
      if (!etat) { oublierEtat(); return await telechargerDepuisBase(c); }
      let parties = null, ids = null;
      if (connu) {
        parties = PARTIES.filter((p) => etat[p] !== connu.etat[p]);
        if (!parties.length) return avant;
        /* Les lieux de retrait dépendent aussi du réglage des boutiques. */
        if (parties.includes("boutiques") && !parties.includes("points")) parties.push("points");
        if (parties.includes("produits")) {
          etat = await demanderEtat(c, true, controleur.signal);
          if (!etat) { oublierEtat(); return await telechargerDepuisBase(c); }
          /* Une autre partie a pu bouger entre les deux questions. */
          PARTIES.forEach((p) => { if (etat[p] !== connu.etat[p] && !parties.includes(p)) parties.push(p); });
          const a = connu.empreintes || {}, b = etat.empreintes || {};
          const changes = Object.keys(b).filter((id) => a[id] !== b[id]);
          const partis = Object.keys(a).filter((id) => !(id in b));
          if (changes.length <= PRODUITS_MAX && changes.every((id) => /^[\w-]+$/.test(id))) ids = { changes, partis };
        }
      }
      const empreintes = etat.empreintes || (connu && connu.empreintes) || {};
      const frais = await telechargerDepuisBase(c, parties ? { avant, parties, ids } : null);
      const nombres = {};
      PARTIES.forEach((p) => { nombres[p] = etat[p]; });
      if (!incomplets.has(frais)) {
        etatsRecus.set(frais, { forme: FORME, quand: connu ? connu.quand : Date.now(), etat: nombres, empreintes });
      }
      return frais;
    } finally {
      clearTimeout(minuterie);
    }
  }
  const etatsRecus = new WeakMap();  // un catalogue reçu → son état
  /* Les boutiques ou les lieux de retrait n'ont pas répondu : on affiche
     ce qu'on a, mais on ne dit pas « à jour » — sinon le manque resterait
     jusqu'au prochain changement. */
  const incomplets = new WeakSet();

  /** Ranger la copie, puis son état — jamais l'un sans l'autre. */
  function garder(frais) {
    retenirEtat(etatsRecus.get(frais) || null, ecrireCache(frais));
  }

  /** Ce dont dépendent les prix d'un compte : change quand il faut les relire. */
  const reperePrix = () => (etatConnu
    ? [etatConnu.etat.produits, etatConnu.etat.points, etatConnu.etat.boutiques].join("|") : "");

  /* ---------- Les prix du compte connecté ----------

     Un revendeur validé par BIZZOO achète au prix BIZZOO. La base lui
     sert ses prix par « mes_prix() » — et c'est la MÊME règle qui
     facture la commande, sinon il verrait un montant et en paierait
     un autre.

     Ce qui n'a pas de prix revendeur garde le prix de la vitrine : un
     produit dont la boutique n'a pas renseigné son prix BIZZOO ne
     devient gratuit pour personne. */

  function appliquerPrix() {
    if (!brutes) { donnees = null; return; }
    if (!prixCompte || !prixCompte.size) { donnees = brutes; return; }
    donnees = Object.assign({}, brutes, {
      produits: (brutes.produits || []).map((p) => {
        const prix = prixCompte.get(p.id);
        if (prix === undefined || prix === p.prix) return p;
        /* Un prix revendeur n'est pas une promotion : pas de prix barré,
           sinon tout le catalogue se retrouverait en « bonnes affaires ».
           On garde le prix public à part, pour pouvoir le montrer. */
        return Object.assign({}, p, {
          prix, ancienPrix: null, prixPublic: p.prix, prixRevendeur: true,
          /* La promotion du public, gardée pour l'affichage « prix
             publics » (3.59.0). */
          ancienPrixPublic: p.ancienPrix,
        });
      }),
    });
  }

  /**
   * Poser (ou retirer) les prix du compte connecté. Appelée à la
   * connexion, à la déconnexion, et quand la validation d'un revendeur
   * arrive. Redessine l'écran si quelque chose a bougé.
   */
  function definirPrixCompte(liste) {
    const avant = prixCompte;
    prixCompte = null;
    if (Array.isArray(liste) && liste.length) {
      prixCompte = new Map();
      for (const l of liste) {
        const prix = Number(l && (l.prix !== undefined ? l.prix : l.p));
        const id = l && (l.produit_id || l.id);
        if (id && isFinite(prix) && prix >= 0) prixCompte.set(String(id), Math.round(prix));
      }
      if (!prixCompte.size) prixCompte = null;
    }
    const change = (avant ? avant.size : 0) !== (prixCompte ? prixCompte.size : 0)
      || (prixCompte && [...prixCompte].some(([id, prix]) => !avant || avant.get(id) !== prix));
    appliquerPrix();
    if (change && donnees) maj([]);
    return change;
  }

  /* « catalogue:maj » DIT CE QUI EST NOUVEAU (3.59.0). L'écran se redessine
     à chaque changement, mais on ne l'annonce que s'il y a de quoi : un
     produit qui vient d'apparaître. Une vente qui fait baisser un stock,
     une boutique qui change ses horaires, un prix revendeur qui arrive :
     l'écran suit, sans « Catalogue mis à jour » à chaque fois. */
  const idsVisibles = () => new Set(produits().map((p) => p.id));
  function maj(nouveaux) {
    document.dispatchEvent(new CustomEvent("catalogue:maj", { detail: { nouveaux: nouveaux || [] } }));
  }
  function nouveauxDepuis(avant) {
    if (!avant || !avant.size) return [];
    return produits().filter((p) => !avant.has(p.id)).map((p) => p.nom);
  }

  /** Ce compte voit-il des prix qui lui sont propres ? */
  const auxPrixRevendeur = () => !!(prixCompte && prixCompte.size);

  /* ---------- Prix revendeur ou prix publics, à l'écran (3.59.0) ----------
     Un revendeur peut afficher les PRIX PUBLICS — pour les montrer à son
     propre client, téléphone en main. Ce n'est qu'un AFFICHAGE, gardé sur
     ce téléphone : le catalogue et la fiche montrent le prix public, mais
     la base facture toujours son prix revendeur, et le panier dit ce
     qu'il paiera vraiment. */
  const CLE_AFFICHAGE = "bizzoo-prix-affiches";
  function affichePrixPublics() {
    try { return localStorage.getItem(CLE_AFFICHAGE) === "public"; } catch (_) { return false; }
  }
  function afficherPrixPublics(oui) {
    try {
      if (oui) localStorage.setItem(CLE_AFFICHAGE, "public");
      else localStorage.removeItem(CLE_AFFICHAGE);
    } catch (_) { /* navigation privée : le choix ne survivra pas */ }
    if (donnees) maj([]);
  }
  /** Le prix à MONTRER : celui du revendeur, ou le public s'il l'a choisi. */
  function prixVu(p) {
    if (p && p.prixRevendeur && affichePrixPublics()) {
      return { prix: p.prixPublic, ancienPrix: p.ancienPrixPublic || null, revendeur: false };
    }
    return { prix: p.prix, ancienPrix: p.ancienPrix, revendeur: !!(p && p.prixRevendeur) };
  }

  /* ---------- Lecture de la base Supabase ---------- */

  /**
   * Le stock d'un produit. Une base d'avant la gestion de stock, ou une
   * copie hors connexion plus ancienne, n'a que l'ancien oui/non : il
   * vaut alors 1 ou 0.
   */
  function stockDeLigne(p) {
    const brut = p.stock;
    if (brut === null || brut === undefined) return p.disponible === false ? 0 : 1;
    return Math.max(0, Math.round(Number(brut) || 0));
  }

  async function lireTable(c, chemin, signal) {
    const reponse = await fetch(c.url + "/rest/v1/" + chemin, {
      headers: { "apikey": c.cle },
      signal,
    });
    if (!reponse.ok) throw new Error("Catalogue indisponible (" + reponse.status + ")");
    return reponse.json();
  }

  /**
   * (4.18.0) TOUTES les lignes, pas les mille premières. La base ne rend
   * que 1 000 lignes par réponse, sans le dire : au 1 001e produit, les
   * plus anciens avaient disparu de l'application. On demande la suite
   * tant qu'il en vient.
   */
  async function toutesLesPages(lire) {
    const PAGE = 1000;
    const tout = await lire("");
    if (!Array.isArray(tout) || tout.length < PAGE) return tout;
    const vus = new Set(tout.map((l) => l.id));
    for (let tour = 0; tour < 50; tour++) {
      const suite = await lire("&offset=" + tout.length);
      const neufs = (Array.isArray(suite) ? suite : []).filter((l) => !vus.has(l.id));
      if (!neufs.length) break;
      neufs.forEach((l) => { vus.add(l.id); tout.push(l); });
    }
    return tout;
  }

  /* Les autres numéros et les autres adresses de la boutique. Le gérant
     en ajoute autant qu'il veut depuis l'application admin ; ici on ne
     garde que les lignes réellement utilisables. */

  const nombreOuNull = (v) => (typeof v === "number" && isFinite(v) ? v : null);

  function autresNumeros(liste) {
    return (Array.isArray(liste) ? liste : [])
      .map((t) => ({
        libelle: String((t && t.libelle) || "").trim(),
        numero: String((t && t.numero) || "").trim(),
        whatsapp: !!(t && t.whatsapp),
      }))
      .filter((t) => /\d/.test(t.numero));
  }

  function autresAdresses(liste) {
    return (Array.isArray(liste) ? liste : [])
      .map((a) => ({
        libelle: String((a && a.libelle) || "").trim(),
        texte: String((a && a.texte) || "").trim(),
        latitude: nombreOuNull(a && a.latitude),
        longitude: nombreOuNull(a && a.longitude),
      }))
      .filter((a) => a.texte);
  }

  /** Tout le catalogue ; ou, avec « partiel », seulement ce qui a changé
      depuis « partiel.avant » (voir « synchroniser »). */
  async function telechargerDepuisBase(c, partiel) {
    const voulu = (p) => !partiel || partiel.parties.includes(p);
    const seuls = partiel && partiel.ids;
    let manque = false;
    const controleur = new AbortController();
    const minuterie = setTimeout(() => controleur.abort(), 15000);
    try {
      const [boutiques, categories, produits, slides, lesBoutiques] = await Promise.all([
        voulu("enseigne") ? lireTable(c, "boutique?select=*&id=eq.1", controleur.signal) : null,
        voulu("categories") ? lireTable(c, "categories?select=*,sous_categories(*)&order=ordre.asc", controleur.signal) : null,
        !voulu("produits") || (seuls && !seuls.changes.length) ? []
          : toutesLesPages((suite) => lireTable(c, "produits?select=*&order=modifie_le.desc,id.asc" +
              (seuls ? "&id=in.(" + seuls.changes.join(",") + ")" : "") + suite, controleur.signal)),
        voulu("slides") ? lireTable(c, "slides?select=*&order=ordre.asc", controleur.signal) : null,
        /* Les secteurs de l'enseigne. Base pas encore mise à jour :
           l'application retombe sur la boutique unique d'avant. */
        !voulu("boutiques") ? null
          : lireTable(c, "boutiques?select=*&order=ordre.asc", controleur.signal)
              .catch((e) => { if (partiel) throw e; manque = true; return []; }),
      ]);
      /* (3.78.0) Les vendeurs des boutiques multivendeurs : leur position,
         leurs horaires, et les produits qui se récupèrent chez eux. Une
         base d'avant n'en sait rien : aucun. */
      const lesPoints = !voulu("points") ? [] : await fetch(c.url + "/rest/v1/rpc/points_retrait", {
        method: "POST", headers: { "apikey": c.cle, "Content-Type": "application/json" }, body: "{}",
        signal: controleur.signal,
      }).then((r) => {
        if (r.status === 404) return [];
        if (!r.ok) throw new Error("Catalogue indisponible (" + r.status + ")");
        return r.json();
      }).catch((e) => { if (partiel) throw e; manque = true; return []; });
      const b = (boutiques && boutiques[0]) || {};
      const urlImagePublique = (chemin) =>
        c.url + "/storage/v1/object/public/produits/" + chemin;
      /* LA PHOTO D'UNE CATÉGORIE, déposée par l'enseigne, dans le seau.
         « img/categories/… », c'est une illustration en 3D d'avant la
         3.56 : la base en ligne les garde, parce que les applications
         déjà installées les montrent encore, mais ici la tuile dessine
         son pictogramme — elles ne voyagent plus avec l'application. */
      const urlImageCategorie = (chemin) =>
        /^img\/categories\//.test(chemin) ? "" : urlImagePublique(chemin);
      const recu = {
        application: "impact-catalogue",
        version: 2,
        publieLe: b.maj_le || new Date().toISOString(),
        boutique: {
          nom: b.nom || "", slogan: b.slogan || "", description: b.description || "",
          tel: b.tel || "", whatsapp: b.whatsapp || "", indicatif: b.indicatif || "",
          devise: b.devise || "", adresse: b.adresse || "", horaires: b.horaires || "",
          siteWeb: b.site_web || "",
          facebook: b.facebook || "", instagram: b.instagram || "",
          tiktok: b.tiktok || "", youtube: b.youtube || "", snapchat: b.snapchat || "",
          latitude: b.latitude === null || b.latitude === undefined ? null : Number(b.latitude),
          longitude: b.longitude === null || b.longitude === undefined ? null : Number(b.longitude),
          photos: (Array.isArray(b.photos) ? b.photos : []).map(urlImagePublique),
          telephones: autresNumeros(b.telephones),
          adresses: autresAdresses(b.adresses),
          video: b.video ? urlImagePublique(b.video) : "",
        },
        points: (Array.isArray(lesPoints) ? lesPoints : []).map((v) => ({
          id: String(v.id || ""), nom: String(v.nom || "Vendeur"),
          latitude: typeof v.latitude === "number" ? v.latitude : null,
          longitude: typeof v.longitude === "number" ? v.longitude : null,
          ouvertures: v.ouvertures && typeof v.ouvertures === "object" ? v.ouvertures : null,
          produits: Array.isArray(v.produits) ? v.produits.map(String) : [],
        })).filter((v) => v.id),
        boutiques: (lesBoutiques || []).map((b2) => ({
          id: b2.id,
          nom: b2.nom || "",
          secteur: b2.secteur || "",
          /* Le secteur STRUCTUREL : la catégorie de BIZZOO où se range
             la boutique. « secteur » juste au-dessus n'est que le texte
             affiché sous son nom. */
          categorieId: b2.categorie_id || "",
          slogan: b2.slogan || "",
          description: b2.description || "",
          icone: b2.icone || "magasin",
          couleur: b2.couleur || "#007F7C",
          logo: b2.logo ? urlImagePublique(b2.logo) : "",
          actif: b2.actif !== false,
          ordre: b2.ordre || 0,
          tel: b2.tel || "", whatsapp: b2.whatsapp || "", indicatif: b2.indicatif || "",
          devise: b2.devise || "", adresse: b2.adresse || "", horaires: b2.horaires || "",
          /* Les jours et heures d'ouverture (3.59.0). « null » : pas encore
             renseignés — la boutique reste ouverte, comme avant. */
          ouvertures: b2.ouvertures && typeof b2.ouvertures === "object" ? b2.ouvertures : null,
          /* Ses conditions de paiement et ses frais (3.59.0). « undefined »
             sur une base d'avant : l'application applique alors les
             réglages de l'enseigne, comme avant. */
          modePaiement: b2.mode_paiement === "total" || b2.mode_paiement === "acompte" ? b2.mode_paiement : undefined,
          tauxAcompte: b2.taux_acompte == null ? undefined : Number(b2.taux_acompte),
          fraisLivraison: b2.frais_livraison == null ? undefined : Math.max(0, Number(b2.frais_livraison) || 0),
          siteWeb: b2.site_web || "",
          facebook: b2.facebook || "", instagram: b2.instagram || "",
          tiktok: b2.tiktok || "", youtube: b2.youtube || "", snapchat: b2.snapchat || "",
          latitude: b2.latitude === null || b2.latitude === undefined ? null : Number(b2.latitude),
          longitude: b2.longitude === null || b2.longitude === undefined ? null : Number(b2.longitude),
          photos: (Array.isArray(b2.photos) ? b2.photos : []).map(urlImagePublique),
          telephones: autresNumeros(b2.telephones),
          adresses: autresAdresses(b2.adresses),
          video: b2.video ? urlImagePublique(b2.video) : "",
          /* La note et le nombre d'avis viennent de la base, tenus par
             elle : l'écran les lit, il ne les additionne pas. Sans cela,
             dessiner une carte demanderait de charger tous les avis de
             tous les produits. */
          note: b2.note_moyenne === null || b2.note_moyenne === undefined
            ? null : Number(b2.note_moyenne),
          nbAvis: Number(b2.nb_avis) || 0,
        })),
        categories: (categories || []).map((cat) => ({
          id: cat.id,
          boutiqueId: cat.boutique_id || "",
          nom: cat.nom,
          /* Le pictogramme de sa tuile. Une base pas encore mise à jour
             n'a pas ces colonnes : la catégorie garde alors le
             pictogramme passe-partout plutôt qu'une tuile vide. */
          icone: cat.icone || "categories",
          couleur: cat.couleur || "#007F7C",
          /* La photo de la tuile, posée par l'enseigne ; sans elle — ou
             sur une base qui n'a pas encore la colonne —, le
             pictogramme suffit. */
          image: cat.image ? urlImageCategorie(cat.image) : "",
          enAvant: cat.en_avant === true,
          ordre: cat.ordre || 0,
          sousCategories: (cat.sous_categories || [])
            .map((s) => ({ id: s.id, nom: s.nom, ordre: s.ordre || 0 }))
            .sort((a, x) => a.ordre - x.ordre),
        })),
        /* UN PRODUIT MASQUÉ par sa boutique (3.59.0) n'existe pas pour le
           client : ni catalogue, ni recherche, ni fiche, ni lien partagé. */
        produits: (produits || []).filter((p) => p.masque !== true).map((p) => ({
          id: p.id,
          boutiqueId: p.boutique_id || "",
          nom: p.nom,
          /* Le code vient de la base et n'en bouge jamais ; la référence
             appartient à la boutique. Deux choses différentes. */
          code: p.code || "",
          reference: p.reference || "",
          description: p.description || "",
          prix: Number(p.prix) || 0,
          ancienPrix: p.ancien_prix === null || p.ancien_prix === undefined ? null : Number(p.ancien_prix),
          categorieId: p.categorie_id,
          sousCategorieId: p.sous_categorie_id || "",
          stock: stockDeLigne(p),
          surCommande: !!p.sur_commande,
          /* (3.64.0) Le véhicule qui le livre : un seul produit en
             tricycle fait livrer toute la commande en tricycle. */
          vehicule: p.vehicule === "tricycle" ? "tricycle" : "moto",
          approLe: p.appro_le || "",
          flashFin: p.flash_fin ? Date.parse(p.flash_fin) || null : null,
          enAvant: !!p.en_avant,
          ordreAvant: p.ordre_avant || 0,
          images: (Array.isArray(p.images) ? p.images : []).map(urlImagePublique),
          video: p.video ? urlImagePublique(p.video) : "",
          creeLe: Date.parse(p.cree_le || "") || 0,
          modifieLe: Date.parse(p.modifie_le || "") || 0,
          modifieLeBrut: p.modifie_le || "",   // tel quel : sert de repère aux notifications
          /* Idem pour un produit : la note est calculée par la base à
             chaque avis, et voyage avec le catalogue. */
          note: p.note_moyenne === null || p.note_moyenne === undefined
            ? null : Number(p.note_moyenne),
          nbAvis: Number(p.nb_avis) || 0,
          /* (3.80.0) Mis « Non disponible » par son vendeur : visible, pas commandable. */
          enPause: p.en_pause === true,
          /* (4.19.0) Tant de pièces au plus par client ; 0 = sans limite. */
          maxClient: Math.max(0, Math.floor(Number(p.max_client) || 0)),
          /* (3.80.0) « 1 Poulet + 2 Riz » : ce qui peut l'accompagner. */
          accompagnements: (Array.isArray(p.accompagnements) ? p.accompagnements : [])
            .map((a) => ({ id: String((a && a.id) || ""), nom: String((a && a.nom) || ""),
              prix: Math.max(0, Number(a && a.prix) || 0),
              max: Math.max(1, Math.min(20, Math.round(Number(a && a.max) || 1))) }))
            .filter((a) => a.id && a.nom),
        })),
        slides: (slides || []).map((s) => ({
          id: s.id,
          boutiqueId: s.boutique_id || "",
          /* « enseigne »  : le slider de BIZZOO, en haut de l'accueil.
             « publicite » : ce que BIZZOO met en avant plus bas sur
                             l'accueil — affiches et produits choisis
                             dans n'importe quelle boutique.
             « boutique »  : le slider d'une boutique, sur son écran. */
          portee: s.portee === "enseigne" || s.portee === "publicite" ? s.portee : "boutique",
          image: s.image ? urlImagePublique(s.image) : "",
          video: s.video ? urlImagePublique(s.video) : "",
          titre: s.titre || "",
          produitId: s.produit_id || "",
          ordre: s.ordre || 0,
          actif: s.actif !== false,
        })),
      };
      if (manque) incomplets.add(recu);
      if (!partiel) return recu;
      /* Ce qui n'a pas bougé reste celui d'avant. */
      const suite = Object.assign({}, partiel.avant);
      if (voulu("enseigne")) { suite.publieLe = recu.publieLe; suite.boutique = recu.boutique; }
      for (const p of ["boutiques", "categories", "slides", "points"]) if (voulu(p)) suite[p] = recu[p];
      if (voulu("produits")) {
        if (!seuls) suite.produits = recu.produits;
        else {
          const touches = new Set(seuls.changes.concat(seuls.partis));
          suite.produits = (partiel.avant.produits || []).filter((p) => !touches.has(p.id))
            .concat(recu.produits)
            .sort((x, y) => (y.modifieLe || 0) - (x.modifieLe || 0));
        }
      }
      return suite;
    } finally {
      clearTimeout(minuterie);
    }
  }

  async function telechargerDemo() {
    const reponse = await fetch("demo-catalogue.json");
    if (!reponse.ok) throw new Error("Catalogue de démonstration introuvable");
    const d = await reponse.json();
    if (!d || d.application !== "impact-catalogue") throw new Error("Catalogue invalide");
    return d;
  }

  /* ---------- Notifications Android ---------- */

  /**
   * Repère du catalogue affiché : identifiant et date du produit
   * modifié en dernier. La vérification de fond d'Android compare
   * exactement la même chaîne (VerificateurCatalogue.java).
   */
  function signature() {
    const liste = (donnees && donnees.produits) || [];
    if (!liste.length) return "";
    let recent = liste[0];
    for (const p of liste) {
      if ((p.modifieLe || 0) > (recent.modifieLe || 0)) recent = p;
    }
    if (!recent.modifieLeBrut) return "";
    return String(recent.id) + "|" + recent.modifieLeBrut;
  }

  /** « Ceci, le client vient de le voir » : pas de notification pour rien. */
  function signalerAndroid() {
    const sig = signature();
    if (!sig) return;
    try {
      if (typeof AndroidPont !== "undefined" && AndroidPont.majDerniereVue) {
        AndroidPont.majDerniereVue(sig);
      }
    } catch (_) { /* version web ou ancienne application : rien à signaler */ }
  }

  /**
   * Charge le catalogue : la copie locale d'abord (affichage
   * immédiat), puis la base en ligne. Renvoie true si des
   * données sont disponibles. Émet "catalogue:maj" quand une
   * version plus récente arrive du réseau.
   */
  async function charger() {
    const c = configuration();
    const enCache = c ? lireCache() : null;
    if (enCache) {
      brutes = enCache;
      etatConnu = lireEtat();
      appliquerPrix();
      source = "cache";
    }

    try {
      const frais = c ? await synchroniser(c, enCache) : await telechargerDemo();
      if (enCache && frais === enCache) {
        source = "reseau";
        signalerAndroid();
        return !!donnees;
      }
      const changement = brutes && JSON.stringify(frais) !== JSON.stringify(brutes);
      const avant = donnees ? idsVisibles() : null;
      brutes = frais;
      appliquerPrix();
      source = c ? "reseau" : "demo";
      /* On garde les prix de la vitrine, jamais ceux du compte. */
      if (c) garder(frais);
      signalerAndroid();
      if (changement && enCache) maj(nouveauxDepuis(avant));
    } catch (_) {
      /* hors connexion : on reste sur la copie locale si elle existe */
    }
    return !!donnees;
  }

  /**
   * Recharge le catalogue depuis la base sans rien casser à l'écran.
   * Émet "catalogue:maj" uniquement si quelque chose a changé.
   * Renvoie true dans ce cas.
   *
   * « silencieux » : l'appelant redessine lui-même, et a quelque chose
   * à dire. Sans cela, l'écran se redessinait deux fois et « Catalogue
   * mis à jour » recouvrait l'explication qu'on venait de donner.
   */
  async function rafraichir(options) {
    const c = configuration();
    if (!c) return false;
    let frais;
    try {
      const avant = source === "demo" ? null : brutes;
      frais = await synchroniser(c, avant);
      if (avant && frais === avant) { source = "reseau"; return false; }
    } catch (_) {
      return false; // hors connexion : on garde l'affichage actuel
    }
    const change = JSON.stringify(frais) !== JSON.stringify(brutes);
    const avant = donnees ? idsVisibles() : null;
    brutes = frais;
    appliquerPrix();
    source = "reseau";
    garder(frais);
    signalerAndroid();
    if (change && !(options && options.silencieux)) maj(nouveauxDepuis(avant));
    return change;
  }

  const pret = () => !!donnees;
  const depuisCache = () => source === "cache";
  const modeDemo = () => source === "demo";

  /* =====================================================
     Les boutiques

     L'application réunit plusieurs secteurs d'activité. L'accueil
     les présente en icônes ; on entre dans l'une d'elles et tout
     l'écran — rayons, produits, coordonnées — ne parle plus que
     d'elle. Le choix se retient d'une visite à l'autre.
     ===================================================== */

  const CLE_BOUTIQUE = "impact-boutique";
  let boutiqueId = "";
  try { boutiqueId = localStorage.getItem(CLE_BOUTIQUE) || ""; } catch (_) { /* privée */ }

  /** Les boutiques ouvertes aux clients, dans l'ordre voulu par le gérant —
      (3.79.0) celles OUVERTES EN CE MOMENT d'abord. */
  function boutiques() {
    return ((donnees && donnees.boutiques) || [])
      .filter((b) => b.actif !== false)
      .slice()
      .sort((a, b) => (ouverteMaintenant(a) ? 0 : 1) - (ouverteMaintenant(b) ? 0 : 1) ||
                      (a.ordre || 0) - (b.ordre || 0));
  }

  /* ---------- Ouverte maintenant ? (3.59.0) ----------
     (3.79.0) UNE BOUTIQUE FERMÉE GARDE SES PRODUITS EN VITRINE : on les
     voit, on les cherche, on les met en favori, un lien partagé y mène —
     mais on ne les commande pas avant l'ouverture (« Fermé · ouvre demain
     à 8 h »). Avant, ils disparaissaient : le catalogue semblait vide la
     nuit, et favoris, liens et recherches ne menaient plus à rien. On lit ses jours et heures
     d'ouverture À L'HEURE DU BÉNIN (UTC+1, sans heure d'été) — pas à celle
     du téléphone, qui peut être réglé ailleurs. La base fait le même
     calcul, et refuse la commande : l'écran ne fait que l'annoncer. */
  const JOURS = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"];
  const NOMS_JOURS = { lun: "lundi", mar: "mardi", mer: "mercredi", jeu: "jeudi",
    ven: "vendredi", sam: "samedi", dim: "dimanche" };
  function heureBenin(moment) {
    const d = new Date((moment ? moment.getTime() : Date.now()) + 3600000);
    const deux = (n) => String(n).padStart(2, "0");
    return { jour: (d.getUTCDay() + 6) % 7, hm: deux(d.getUTCHours()) + ":" + deux(d.getUTCMinutes()) };
  }
  function ouverteMaintenant(b, moment) {
    if (!b || b.actif === false) return false;
    const o = b.ouvertures;
    if (!o) return true;
    const t = heureBenin(moment);
    const plage = o[JOURS[t.jour]];
    return !!(plage && plage.de && plage.a && t.hm >= plage.de && t.hm < plage.a);
  }
  /* (3.78.0) LE VENDEUR D'UN PRODUIT, dans une boutique multivendeur : sa
     position et ses horaires à lui (ou null). */
  let pointsLus = null, pointsParProduit = new Map();
  function pointDe(idProduit) {
    const liste = (donnees && donnees.points) || [];
    if (liste !== pointsLus) {
      pointsLus = liste;
      pointsParProduit = new Map();
      for (const v of liste) for (const id of v.produits || []) pointsParProduit.set(id, v);
    }
    return pointsParProduit.get(idProduit) || null;
  }
  /**
   * (3.79.0) POURQUOI CE PRODUIT NE SE COMMANDE PAS EN CE MOMENT, ou null :
   * sa boutique est fermée, ou (boutique multivendeur) son vendeur.
   * { qui: « boutique » | « vendeur », nom, quand: « demain à 8 h » }.
   */
  function fermeture(p, moment) {
    if (!p) return null;
    /* (3.80.0) Le vendeur l'a mis « Non disponible » : pas d'heure de retour. */
    if (p.enPause) return { qui: "produit", nom: p.nom || "", quand: "" };
    const b = multiBoutiques() && p.boutiqueId
      ? ((donnees && donnees.boutiques) || []).find((x) => x.id === p.boutiqueId) : null;
    if (b && !ouverteMaintenant(b, moment)) {
      return { qui: "boutique", nom: b.nom || "", quand: prochaineOuverture(b, moment) };
    }
    const v = pointDe(p.id);
    if (v && !ouverteMaintenant({ actif: true, ouvertures: v.ouvertures }, moment)) {
      return { qui: "vendeur", nom: v.nom || "", quand: prochaineOuverture({ ouvertures: v.ouvertures }, moment) };
    }
    return null;
  }
  const commandable = (p, moment) => !fermeture(p, moment);
  /** « Fermé · ouvre demain à 8 h » — le badge d'un produit. */
  const motFermeture = (f) => (!f ? "" : f.qui === "produit" ? "Indisponible pour le moment"
    : "Fermé" + (f.quand ? " · ouvre " + f.quand : ""));
  /** Les produits commandables d'abord, sans rien changer à l'ordre de chacun.
      (4.4.1) À poser APRÈS tout tri : un tri par prix ou par nouveauté
      refait sur « produits() » remêlait les boutiques fermées aux autres
      (rayons, promotions, nouveautés, ventes flash, mis en avant…). */
  const ouvertsDabord = (liste) => liste
    .map((p, i) => ({ p, i, f: fermeture(p) ? 1 : 0 }))
    .sort((a, b) => a.f - b.f || a.i - b.i)
    .map((x) => x.p);

  /** (3.79.0) Qui est ouvert en ce moment : boutiques et vendeurs. Change à
      chaque ouverture ou fermeture — l'application redessine alors l'écran. */
  function signatureOuvertures(moment) {
    const b = ((donnees && donnees.boutiques) || []).filter((x) => ouverteMaintenant(x, moment)).map((x) => x.id);
    const v = ((donnees && donnees.points) || [])
      .filter((x) => ouverteMaintenant({ actif: true, ouvertures: x.ouvertures }, moment)).map((x) => x.id);
    return b.join(",") + "|" + v.join(",");
  }

  /** Le vendeur du produit est-il ouvert ? (Pas de vendeur : oui.) */
  function vendeurOuvert(p, moment) {
    const v = p && pointDe(p.id);
    return !v || ouverteMaintenant({ actif: true, ouvertures: v.ouvertures }, moment);
  }

  /** « aujourd'hui à 14:00 », « demain à 08:00 », « lundi à 08:00 » — ou "". */
  function prochaineOuverture(b, moment) {
    const o = b && b.ouvertures;
    if (!o) return "";
    const t = heureBenin(moment);
    for (let ecart = 0; ecart < 8; ecart++) {
      const jour = JOURS[(t.jour + ecart) % 7];
      const plage = o[jour];
      if (!plage || !plage.de) continue;
      if (ecart === 0 && plage.de <= t.hm) continue;
      const quand = ecart === 0 ? "aujourd'hui" : ecart === 1 ? "demain" : NOMS_JOURS[jour];
      /* (3.79.0) « 8 h », « 14 h 30 » : court, comme on le dit. */
      const [h, m] = plage.de.split(":");
      return quand + " à " + Number(h) + " h" + (m && m !== "00" ? " " + m : "");
    }
    return "";
  }
  /** Les horaires, lisibles : « lundi : 08 h 00 – 19 h 00 », jour par jour. */
  function horairesLisibles(b) {
    const o = b && b.ouvertures;
    if (!o) return [];
    return JOURS.map((j) => {
      const p = o[j];
      return { jour: NOMS_JOURS[j], texte: p && p.de
        ? p.de.replace(":", " h ") + " – " + p.a.replace(":", " h ") : "Fermé" };
    });
  }

  /** Vrai dès que la base connaît des boutiques : sinon, on garde l'ancien mode. */
  const multiBoutiques = () => boutiques().length > 0;

  /** La boutique visitée. Sans choix valable, la première ouverte. */
  function boutiqueChoisie() {
    if (!multiBoutiques()) return null;
    const choisie = boutiques().find((b) => b.id === boutiqueId);
    return choisie || null;
  }

  function choisirBoutique(id) {
    const cible = boutiques().find((b) => b.id === id);
    boutiqueId = cible ? cible.id : "";
    try {
      if (boutiqueId) localStorage.setItem(CLE_BOUTIQUE, boutiqueId);
      else localStorage.removeItem(CLE_BOUTIQUE);
    } catch (_) { /* navigation privée */ }
    return cible || null;
  }

  const quitterBoutique = () => choisirBoutique("");

  /** Le filtre appliqué au catalogue : rien à filtrer en mode boutique unique. */
  const dansLaBoutique = (x) => {
    const b = boutiqueChoisie();
    return !b || !x.boutiqueId || x.boutiqueId === b.id;
  };

  /* ---------- Boutique ---------- */

  function boutique() {
    /* Une boutique choisie parle en son nom ; sinon, c'est l'enseigne. */
    const choisie = boutiqueChoisie();
    const b = choisie || (donnees && donnees.boutique) || {};
    return {
      id: b.id || "",
      nom: b.nom || "BIZZOO",
      /* Sur l'accueil de l'enseigne, aucune boutique ne parle : afficher
         le slogan de l'une d'elles tromperait sur les autres. */
      slogan: !choisie && multiBoutiques() ? "" : (b.slogan || ""),
      description: b.description || "",
      tel: b.tel || "",
      whatsapp: b.whatsapp || b.tel || "69842516",
      indicatif: b.indicatif || "229",
      devise: b.devise || "FCFA",
      adresse: b.adresse || "",
      horaires: b.horaires || "",
      ouvertures: b.ouvertures || null,
      actif: b.actif !== false,
      siteWeb: b.siteWeb || "",
      facebook: b.facebook || "",
      instagram: b.instagram || "",
      tiktok: b.tiktok || "",
      youtube: b.youtube || "",
      snapchat: b.snapchat || "",
      latitude: typeof b.latitude === "number" ? b.latitude : null,
      longitude: typeof b.longitude === "number" ? b.longitude : null,
      photos: Array.isArray(b.photos) ? b.photos : [],
      telephones: autresNumeros(b.telephones),
      adresses: autresAdresses(b.adresses),
      video: b.video || "",
      /* La note que les acheteurs lui ont donnée À ELLE : la livraison,
         l'accueil, le sérieux. Pas la moyenne de ses produits — ce sont
         deux questions différentes, et les mélanger rendrait les deux
         illisibles. L'enseigne, elle, ne se note pas : on note des
         boutiques, pas une galerie marchande. */
      note: choisie && typeof choisie.note === "number" ? choisie.note : null,
      nbAvis: choisie ? (choisie.nbAvis || 0) : 0,
      /* Vrai quand on parle de l'enseigne et non d'une boutique. */
      estEnseigne: !choisie,
    };
  }

  /**
   * L'enseigne BIZZOO elle-même, quelle que soit la boutique visitée.
   * C'est à elle qu'écrit l'onglet « Contact » : le client s'adresse à
   * la maison, pas au rayon où il se trouvait par hasard.
   *
   * Pas de numéro inventé ici, contrairement à `boutique()` : sans
   * numéro renseigné, l'onglet disparaît plutôt que d'ouvrir WhatsApp
   * sur personne.
   */
  function enseigne() {
    const b = (donnees && donnees.boutique) || {};
    return {
      nom: b.nom || "BIZZOO",
      /* LE SLOGAN DE BIZZOO, et pas celui d'une boutique. « boutique() »
         le vide exprès sur l'accueil de l'enseigne — celui d'une
         boutique y tromperait sur les autres —, mais la barre du haut
         a besoin de celui de la maison précisément là. On le prend
         donc ici, où il n'y a aucun doute sur qui parle. */
      slogan: b.slogan || "",
      siteWeb: b.siteWeb || "",
      whatsapp: b.whatsapp || b.tel || "",
      tel: b.tel || "",
      indicatif: b.indicatif || "229",
    };
  }

  const versionPubliee = () => (donnees ? donnees.publieLe : null);

  /* ---------- Catégories ---------- */

  function categories() {
    const liste = ((donnees && donnees.categories) || []).filter(dansLaBoutique);
    return liste.slice().sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  }

  /* Un lien direct vers un rayon peut arriver avant tout choix de
     boutique : on retrouve la catégorie même hors de la boutique en cours. */
  const toutesCategories = () => ((donnees && donnees.categories) || []).slice();
  const categorie = (id) => toutesCategories().find((c) => c.id === id) || null;

  function sousCategories(categorieId) {
    const c = categorie(categorieId);
    if (!c || !Array.isArray(c.sousCategories)) return [];
    return c.sousCategories.slice().sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  }

  function sousCategorie(categorieId, scId) {
    return sousCategories(categorieId).find((s) => s.id === scId) || null;
  }

  /* ---------- Produits ---------- */

  const normaliser = (p) => ({
    ...p,
    stock: stockDeLigne(p),
    surCommande: !!p.surCommande,
    vehicule: p.vehicule === "tricycle" ? "tricycle" : "moto",
    images: Array.isArray(p.images) ? p.images : [],
    video: p.video || "",
  });

  function produits() {
    /* (3.79.0) UNE BOUTIQUE FERMÉE GARDE SES PRODUITS EN VITRINE (voir
       « fermeture ») : ils viennent seulement après les autres. Une
       boutique désactivée, elle, n'est plus dans « boutiques() ». */
    const actives = {};
    boutiques().forEach((b) => { actives[b.id] = true; });
    return ouvertsDabord(((donnees && donnees.produits) || [])
      .filter(dansLaBoutique)
      .filter((p) => !multiBoutiques() || !p.boutiqueId || actives[p.boutiqueId])
      .map(normaliser));
  }

  /* Comme pour les rayons : un lien direct doit ouvrir la fiche même
     si la boutique visitée n'est pas encore la bonne. */
  const tousProduits = () => ((donnees && donnees.produits) || []).map(normaliser);
  const produit = (id) => tousProduits().find((p) => {
    if (p.id !== id) return false;
    if (!p.boutiqueId) return true;
    const listeBoutiques = (donnees && donnees.boutiques) || [];
    /* Une erreur de lecture des boutiques donne une liste vide, pas une
       preuve que toutes les fiches ont été retirées. En revanche, une
       boutique explicitement fermée rend sa fiche inaccessible. */
    if (!listeBoutiques.length) return true;
    return listeBoutiques.some((b) =>
      b.id === p.boutiqueId && b.actif !== false);
  }) || null;

  /* Les quatre états d'un produit, tels que le client les voit. */
  const STATUTS = {
    disponible: { nom: "Disponible", classe: "badge-disponible" },
    rupture: { nom: "En rupture", classe: "badge-rupture" },
    commande: { nom: "Sur commande", classe: "badge-commande" },
    approvisionnement: { nom: "En approvisionnement", classe: "badge-approvisionnement" },
  };

  /* Réassort annoncé : la date d'arrivée est posée et pas encore
     passée. Le décompte se fait tout seul, jour après jour ; passée la
     date, le produit repasse « En rupture » sans rien demander. */
  const joursAppro = (p) => (p ? Utils.joursAvant(p.approLe) : null);
  const enAppro = (p) => {
    const jours = joursAppro(p);
    return jours !== null && jours >= 0;
  };

  /**
   * « disponible » s'il reste des pièces, « rupture » s'il n'en reste
   * plus, « commande » pour un produit que la boutique ne tient pas,
   * « approvisionnement » pour un produit qui arrive.
   */
  function statut(p) {
    if (!p) return "rupture";
    if (p.surCommande) return "commande";
    if (enAppro(p)) return "approvisionnement";
    return p.stock > 0 ? "disponible" : "rupture";
  }

  /** Du moins cher au plus cher ; à prix égal, par ordre alphabétique. */
  function parPrixCroissant(a, b) {
    const ecart = (Number(a.prix) || 0) - (Number(b.prix) || 0);
    if (ecart) return ecart;
    return Utils.sansAccent(a.nom).localeCompare(Utils.sansAccent(b.nom), "fr");
  }

  function produitsDeCategorie(categorieId, scId) {
    return ouvertsDabord(produits()
      .filter((p) => p.categorieId === categorieId && (!scId || p.sousCategorieId === scId))
      .sort(parPrixCroissant));
  }


  /** Les derniers arrivés d'abord ; à date égale, du moins cher au plus cher. */
  const parNouveaute = (a, b) => (b.creeLe || 0) - (a.creeLe || 0) || parPrixCroissant(a, b);

  /**
   * Tout ce que l'enseigne vend, boutiques ouvertes confondues : c'est
   * l'onglet Produits. Une boutique peut être demandée pour n'en garder
   * qu'elle — les puces en haut de l'écran. `tri` : « recents » pour les
   * derniers arrivés d'abord (« Nos produits » de l'accueil), sinon du
   * moins cher au plus cher.
   */
  function produitsDeLEnseigne(idBoutique, tri) {
    const actives = {};
    boutiques().forEach((b) => { actives[b.id] = true; });
    return ouvertsDabord(tousProduits()
      .filter((p) => !multiBoutiques() || !p.boutiqueId || actives[p.boutiqueId])
      .filter((p) => !idBoutique || p.boutiqueId === idBoutique)
      .sort(tri === "recents" ? parNouveaute : parPrixCroissant));
  }

  /**
   * LA LISTE DE BIZZOO, dans l'ordre que l'enseigne lui a donné.
   *
   * Ce n'est plus une collection de rayons de boutiques : c'est un
   * MENU, le même pour tout le monde, et c'est ce qui permet à
   * l'acheteur de s'y retrouver d'un commerce à l'autre. Les
   * catégories vides restent dedans — le menu d'une place de marché
   * annonce ce qu'on peut y chercher, pas seulement ce qui s'y trouve
   * aujourd'hui, et leur écran dit lui-même qu'il se remplira.
   */
  function categoriesBizzoo() {
    const comptes = {};
    for (const p of produitsDeLEnseigne()) {
      if (p.categorieId) comptes[p.categorieId] = (comptes[p.categorieId] || 0) + 1;
    }
    return toutesCategories()
      .slice()
      .sort((a, b) => (a.ordre || 0) - (b.ordre || 0))
      .map((c) => ({ categorie: c, compte: comptes[c.id] || 0 }));
  }

  /** Celles que l'enseigne montre sur l'accueil : les autres attendent. */
  const categoriesEnAvant = () =>
    categoriesBizzoo().filter((r) => r.categorie.enAvant);

  /**
   * Les rayons d'une catégorie TELS QUE LES BOUTIQUES LES TIENNENT.
   *
   * C'est le second étage de l'écran « Catégories » : on ouvre
   * « Mode & Vêtements » et on voit ce que les boutiques de ce secteur
   * proposent vraiment. Un rayon vide n'y figure pas — sur une place de
   * marché, c'est une porte qui ne mène nulle part.
   */
  function rayonsDeLaCategorie(categorieId) {
    /* Les produits EN VUE : ceux de toutes les boutiques sur BIZZOO,
       ceux de la boutique quand on s'y tient — ses rayons à elle, comme
       l'onglet Catégories qui y mène. Hors boutique, c'est la même
       chose que « produitsDeLEnseigne() ». */
    const comptes = {};
    for (const p of produits()) {
      if (p.categorieId === categorieId && p.sousCategorieId) {
        comptes[p.sousCategorieId] = (comptes[p.sousCategorieId] || 0) + 1;
      }
    }
    return sousCategories(categorieId)
      .filter((s) => comptes[s.id])
      .map((s) => ({ sousCategorie: s, compte: comptes[s.id] }));
  }

  /**
   * Les rayons de la boutique visitée : ses sous-catégories tenues.
   *
   * « Les catégories d'une boutique » n'existent plus en tant que
   * telles ; ce sont les rayons du secteur de BIZZOO où elle se range,
   * et seulement ceux où elle a quelque chose.
   */
  function rayonsDeLaBoutique() {
    /* Sans liste de boutiques — le catalogue de démonstration, ou une
       base d'avant — « boutiqueChoisie() » ne rend rien. On part donc
       des PRODUITS EN VUE, qui sont déjà filtrés à la boutique
       visitée : le résultat est le même, et il tient dans les deux cas. */
    const b = boutiqueChoisie();
    const enVue = b ? produitsDeLEnseigne(b.id) : produits();
    const comptes = {};
    for (const p of enVue) {
      if (p.sousCategorieId) comptes[p.sousCategorieId] = (comptes[p.sousCategorieId] || 0) + 1;
    }
    const sortie = [];
    for (const c of toutesCategories()) {
      for (const s of sousCategories(c.id)) {
        if (comptes[s.id]) {
          sortie.push({ sousCategorie: s, compte: comptes[s.id], categorieId: c.id });
        }
      }
    }
    return sortie;
  }

  /** Un écran de slider montre quelque chose et n'est pas masqué. */
  const ecranVisible = (s) => s.actif !== false && (s.image || s.video);

  /** Les écrans que la boutique visitée fait défiler, dans son ordre. */
  function slides() {
    const b = boutiqueChoisie();
    return ((donnees && donnees.slides) || [])
      .filter((s) => ecranVisible(s) && s.portee !== "enseigne" &&
        (!b ? !s.boutiqueId : s.boutiqueId === b.id))
      .sort((a, b2) => (a.ordre || 0) - (b2.ordre || 0));
  }

  /**
   * Le slider de l'accueil : les photos et vidéos de l'enseigne BIZZOO,
   * composées dans ses réglages, et elles seules. Les boutiques n'y
   * envoient plus rien — chacune garde le sien pour son écran.
   */
  function slidesGeneral() {
    return ((donnees && donnees.slides) || [])
      .filter((s) => ecranVisible(s) && s.portee === "enseigne")
      .sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  }

  /**
   * La publicité de BIZZOO, sur l'accueil de l'enseigne : des affiches
   * — photos ou vidéos — et des produits choisis dans n'importe quelle
   * boutique. Elle a pris la place des ventes flash, qui appartiennent
   * désormais aux boutiques et s'annoncent sur leur écran à elles.
   *
   * Une annonce qui renvoie vers un produit disparu, ou vers une
   * boutique fermée, s'efface d'elle-même : mieux vaut un écran plus
   * court qu'une promesse qu'on ne peut pas tenir.
   */
  function publicites() {
    const actives = {};
    boutiques().forEach((b) => { actives[b.id] = true; });
    return ((donnees && donnees.slides) || [])
      .filter((s) => s.actif !== false && s.portee === "publicite")
      .filter((s) => {
        if (!s.produitId) return !!(s.image || s.video);
        const p = produit(s.produitId);
        return !!p && (!multiBoutiques() || !p.boutiqueId || actives[p.boutiqueId]);
      })
      .sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  }

  /** En vente flash : une fin posée, pas encore passée. */
  const enVenteFlash = (p) => !!(p && p.flashFin && p.flashFin > Date.now());

  /**
   * Les ventes flash de la boutique visitée, la plus pressée d'abord.
   * Une vente flash appartient à la boutique qui la fait : elle
   * s'annonce sur son écran à elle, et non sur l'accueil de BIZZOO —
   * là, c'est la publicité de l'enseigne qui parle.
   */
  function ventesFlash() {
    return ouvertsDabord(produits()
      .filter(enVenteFlash)
      .sort((a, b) => (a.flashFin || 0) - (b.flashFin || 0)));
  }

  /** Combien de produits dans chaque boutique — affiché sous son icône. */
  function nombreParBoutique() {
    const table = {};
    for (const p of tousProduits()) {
      if (p.boutiqueId) table[p.boutiqueId] = (table[p.boutiqueId] || 0) + 1;
    }
    return table;
  }

  /** Les produits mis en avant, qui défilent à la suite des images. */
  function misEnAvant() {
    return ouvertsDabord(produits()
      .filter((p) => p.enAvant)
      .sort((a, b) => (a.ordreAvant || 0) - (b.ordreAvant || 0)))
      .slice(0, NB_EN_AVANT);
  }

  function nouveautes(n = 8) {
    return ouvertsDabord(produits()
      .sort((a, b) => (b.creeLe || 0) - (a.creeLe || 0)))
      .slice(0, n);
  }

  function promotions() {
    return ouvertsDabord(produits()
      .filter((p) => Utils.remisePourcent(p.ancienPrix, p.prix) !== null)
      .sort(parPrixCroissant));
  }

  /**
   * La plus forte remise en cours, en pourcentage — ou null.
   *
   * C'EST CE CHIFFRE QU'ANNONCE LE BANDEAU DE L'ACCUEIL, et il se
   * calcule sur les prix réellement affichés. Écrire « jusqu'à -40 % »
   * en dur serait plus simple et plus faux : le jour où la dernière
   * promotion se termine, l'accueil continuerait de la promettre, et
   * le client qui s'est déplacé ne la trouverait nulle part. Un
   * bandeau qui ment coûte plus cher que pas de bandeau.
   */
  function meilleureRemise() {
    let haut = 0;
    for (const p of promotions()) {
      const r = Utils.remisePourcent(p.ancienPrix, p.prix);
      if (r !== null && r > haut) haut = r;
    }
    return haut > 0 ? haut : null;
  }

  /**
   * Ce qui se vend le mieux, servi par la base.
   *
   * La base rend un ORDRE — des identifiants, sans les quantités : un
   * classement public ne doit pas livrer à chaque commerçant les
   * volumes de vente de son voisin. On retrouve donc la marchandise
   * dans le catalogue déjà chargé, et on écarte ce qui n'y est plus.
   *
   * Ouvert aux visiteurs : c'est l'accueil, il s'affiche avant qu'on
   * se connecte — d'où la clé publique plutôt qu'un jeton.
   */
  async function produitsPopulaires(combien) {
    const c = configuration();
    if (!c) return [];
    let lignes;
    try {
      const reponse = await fetch(c.url + "/rest/v1/rpc/produits_populaires", {
        method: "POST",
        headers: { "apikey": c.cle, "Content-Type": "application/json" },
        body: JSON.stringify({ limite: combien || 8 }),
      });
      if (!reponse.ok) return [];
      lignes = await reponse.json();
    } catch (_) {
      /* Hors connexion, ou base d'avant ce chantier : la rangée ne
         s'affiche pas, et le reste de l'accueil tient debout. */
      return [];
    }
    if (!Array.isArray(lignes)) return [];
    const parId = new Map(produits().map((p) => [p.id, p]));
    return ouvertsDabord(lignes.map((l) => parId.get(l && l.produit_id)).filter(Boolean));
  }

  /* ---------- Recherche ----------
     Ce qu'on attend d'une recherche dans une enseigne à plusieurs
     boutiques : taper quelques lettres et voir ce qui s'en approche,
     où que ce soit. Trois règles en découlent.

     1. Quelques lettres suffisent : « ordi » trouve « Ordinateur ».
     2. Un seul des mots tapés suffit : « ordinateur portable » sort
        aussi les ordinateurs qui ne sont pas des portables — mais
        après ceux qui le sont. Exiger tous les mots ne rendait plus
        rien dès qu'on en tapait un de trop.
     3. On cherche dans TOUTES les boutiques ouvertes, pas seulement
        celle qu'on visite : le client cherche un produit, il ne sait
        pas encore qui le vend.

     Le classement suit L'ENDROIT où le mot a été trouvé, dans cet
     ordre : le nom, le rayon, le sous-rayon, le code, la référence,
     la description. C'est un ordre STRICT — un produit trouvé par son
     nom passe devant un produit trouvé par son rayon, quel que soit
     le nombre de mots retrouvés. Sans quoi trois mots dans une
     description finiraient par battre le titre exact. */

  const CHAMPS_RECHERCHE = ["nom", "categorie", "sousCategorie",
                            "code", "reference", "description"];

  /* La finesse départage à l'intérieur d'un rang ; elle ne doit jamais
     faire franchir la frontière du rang suivant. */
  const LARGEUR_RANG = 1000;
  const DEBUT_NOM = 6;   // le nom commence par le mot
  const DEBUT_MOT = 3;   // ... ou c'est le début d'un des mots du nom
  const COMPLET = 2.5;   // tout retrouver vaut mieux que la moitié

  /** Les six endroits où l'on cherche, déjà mis à plat. */
  function champsDeRecherche(p) {
    const cat = categorie(p.categorieId);
    const sc = sousCategorie(p.categorieId, p.sousCategorieId);
    return {
      nom: Utils.sansAccent(p.nom),
      categorie: Utils.sansAccent(cat ? cat.nom : ""),
      sousCategorie: Utils.sansAccent(sc ? sc.nom : ""),
      code: Utils.sansAccent(p.code || ""),
      reference: Utils.sansAccent(p.reference || ""),
      description: Utils.sansAccent(p.description || ""),
    };
  }

  /** Ce que vaut un produit pour les mots cherchés. Zéro : il ne sort pas. */
  function noteRecherche(p, mots) {
    const champs = champsDeRecherche(p);
    let meilleur = CHAMPS_RECHERCHE.length;   // aucun endroit trouvé
    let trouves = 0;
    let finesse = 0;

    for (const mot of mots) {
      let rang = -1;
      for (let i = 0; i < CHAMPS_RECHERCHE.length; i++) {
        if (champs[CHAMPS_RECHERCHE[i]].includes(mot)) { rang = i; break; }
      }
      if (rang < 0) continue;
      trouves++;
      if (rang < meilleur) meilleur = rang;
      finesse += CHAMPS_RECHERCHE.length - rang;
      if (rang === 0) {
        if (champs.nom.startsWith(mot)) finesse += DEBUT_NOM;
        else if (champs.nom.includes(" " + mot) || champs.nom.includes("-" + mot)) {
          finesse += DEBUT_MOT;
        }
      }
    }
    if (!trouves) return 0;

    /* L'endroit le plus fort donne le rang ; le reste ne fait que
       départager à l'intérieur, jamais changer de rang. */
    const rangDuProduit = (CHAMPS_RECHERCHE.length - meilleur) * LARGEUR_RANG;
    const detail = finesse * (trouves === mots.length ? COMPLET : 1);
    return rangDuProduit + Math.min(LARGEUR_RANG - 1, detail);
  }

  function rechercher(terme) {
    const t = Utils.sansAccent(terme).trim();
    if (!t) return [];
    const mots = t.split(/\s+/).filter(Boolean);
    const actives = {};
    boutiques().forEach((b) => { actives[b.id] = true; });
    /* (3.79.0) Une boutique fermée reste trouvable : ses produits
       remontent, après ceux qu'on peut commander tout de suite. */
    return ouvertsDabord(tousProduits()
      .filter((p) => !multiBoutiques() || !p.boutiqueId || actives[p.boutiqueId])
      .map((p) => ({ produit: p, note: noteRecherche(p, mots) }))
      .filter((x) => x.note > 0)
      .sort((a, b) => b.note - a.note || parPrixCroissant(a.produit, b.produit))
      .map((x) => x.produit));
  }

  /** D'où vient un produit. La recherche traversant les boutiques, il
      faut pouvoir dire laquelle le vend — et dans quelle monnaie. */
  const boutiqueDuProduit = (p) =>
    (p && p.boutiqueId ? boutiques().find((b) => b.id === p.boutiqueId) : null) || null;

  /** La devise d'un produit : celle de sa boutique, sinon celle affichée. */
  const deviseDe = (p) => {
    const b = boutiqueDuProduit(p);
    return (b && b.devise) || boutique().devise;
  };

  /** Produits proches : même sous-catégorie d'abord, puis même catégorie. */
  function similaires(p, n = 4) {
    if (!p) return [];
    const autres = produits().filter((x) => x.id !== p.id);
    const memeSc = autres.filter((x) =>
      x.categorieId === p.categorieId && p.sousCategorieId && x.sousCategorieId === p.sousCategorieId);
    const memeCat = autres.filter((x) =>
      x.categorieId === p.categorieId && !memeSc.includes(x));
    return ouvertsDabord(memeSc.concat(memeCat)).slice(0, n);
  }

  /**
   * (3.73.0) LE RAYON D'UN PRODUIT, dans l'ordre de l'écran du rayon (du
   * moins cher au plus cher) : la fiche se balaie vers le suivant ou le
   * précédent. Le rayon, c'est la sous-catégorie ; un produit rangé sans
   * sous-catégorie suit ceux de sa catégorie qui n'en ont pas non plus.
   * Le produit lui-même en fait partie, pour savoir où il se place.
   */
  function rayonDuProduit(p) {
    if (!p || !p.categorieId) return [];
    const liste = produits().filter((x) => x.categorieId === p.categorieId &&
      (x.sousCategorieId || "") === (p.sousCategorieId || ""));
    if (!liste.some((x) => x.id === p.id)) liste.push(p);
    /* Le même ordre que l'écran du rayon : ouverts d'abord. */
    return ouvertsDabord(liste.sort(parPrixCroissant));
  }

  /* ---------- Images ---------- */

  /** Les images du catalogue sont des URL complètes ; on tolère les anciens chemins. */
  function urlImage(chemin) {
    if (!chemin) return "";
    if (/^(https?:|data:)/.test(chemin)) return chemin;
    return String(chemin).replace(/^\.?\//, "");
  }

  const imagePrincipale = (p) => (p && p.images && p.images.length ? urlImage(p.images[0]) : "");

  return {
    charger, rafraichir, pret, depuisCache, modeDemo,
    definirPrixCompte, auxPrixRevendeur, affichePrixPublics, afficherPrixPublics, prixVu,
    estConfigure, majConfiguration, configuration,
    boutique, enseigne, versionPubliee,
    boutiques, multiBoutiques, boutiqueChoisie, choisirBoutique,
    quitterBoutique, nombreParBoutique,
    categories, categorie, sousCategories, sousCategorie,
    produits, produit, produitsDeCategorie, rayonDuProduit,
    categoriesBizzoo, categoriesEnAvant, rayonsDeLaCategorie,
    rayonsDeLaBoutique, produitsDeLEnseigne,
    slides, slidesGeneral, publicites, misEnAvant,
    enVenteFlash, ventesFlash,
    nouveautes, promotions, meilleureRemise, produitsPopulaires,
    rechercher, similaires,
    boutiqueDuProduit, deviseDe, ouverteMaintenant, prochaineOuverture, horairesLisibles,
    pointDe, vendeurOuvert, fermeture, commandable, motFermeture, signatureOuvertures, ouvertsDabord,
    urlImage, imagePrincipale, statut, STATUTS, enAppro, joursAppro,
    signature, signalerAndroid, reperePrix,
  };
})();
