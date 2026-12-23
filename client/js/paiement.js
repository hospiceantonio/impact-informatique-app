/* =========================================================
   Paiement — commander, puis payer l'acompte par Mobile Money.

   Ce qui se joue ici tient en une phrase : CE FICHIER NE DÉCIDE
   RIEN. Il demande à la base de créer la commande — c'est elle
   qui relit les prix et annonce le montant —, il ouvre la page
   de paiement de KkiaPay, puis il ATTEND que la base dise
   « payée ». Il ne l'annonce jamais de lui-même.

   La raison : tout ce fichier tourne sur le téléphone du
   client, donc n'importe qui peut le modifier. Si l'application
   disait « c'est payé », il suffirait de le lui faire dire.
   Seul KkiaPay, qui détient le secret du webhook, peut valider
   un encaissement (voir supabase/functions/kkiapay-webhook).

   Aucune clé privée ici : la clé publique est faite pour être
   publique, et elle est lue en base — on passe du bac à sable à
   la production sans reconstruire l'application.
   ========================================================= */
const Paiement = (() => {

  const SCRIPT = "https://cdn.kkiapay.me/k.js";
  const ATTENTE_MAX = 90000;    // 1 min 30 : le bac à sable prend son temps
  const INTERVALLE = 3000;

  let reglages = null;          // { actif, fournisseur, clePublique, bacASable, tauxAcompte, livraison }
  const CLE_DESTINATION = "bizzoo-destination";
  let widgetCharge = null;      // promesse de chargement du script
  let enCours = null;           // la promesse du paiement ouvert

  /* ---------- Les opérateurs du Bénin ----------
     (3.70.0) Une seule table, dans Utils : l'ancienne table à 8 chiffres
     d'ici se trompait (« 90 », « 91 » donnés à Moov, « 94 », « 95 » à
     MTN). On ne s'en sert que pour PROPOSER l'opérateur : le client
     garde la main. */
  const operateurDuNumero = (tel) => Utils.reseauDuNumero(tel);

  /* ---------- Dialogue avec la base ---------- */

  async function rpc(nom, parametres) {
    const c = Catalogue.configuration();
    if (!c) throw new Error("L'application n'est pas reliée à la base.");
    let reponse;
    try {
      /* LA SESSION PART AVEC L'APPEL, quand il y en a une. C'est elle qui
         permet à « creer_commande » de rattacher la commande à son compte :
         sans ce jeton, la base ne voit personne et la commande naît
         orpheline — le client ne la retrouverait pas sur un autre
         téléphone. Un visiteur sans compte commande toujours : la base
         accepte les deux. */
      const t = typeof Compte !== "undefined" ? await Compte.jeton() : "";
      reponse = await fetch(c.url + "/rest/v1/rpc/" + nom, {
        method: "POST",
        headers: {
          "apikey": c.cle,
          "Content-Type": "application/json",
          ...(t ? { "Authorization": "Bearer " + t } : {}),
        },
        body: JSON.stringify(parametres || {}),
      });
    } catch (_) {
      throw new Error("Impossible de joindre la boutique. Vérifiez votre connexion internet.");
    }
    const donnees = await reponse.json().catch(() => null);
    if (!reponse.ok) {
      const message = (donnees && (donnees.message || donnees.hint)) || "";
      if (reponse.status === 404 || /does not exist|Could not find/i.test(message)) {
        const err = new Error("La commande en ligne n'est pas encore ouverte sur cette boutique.");
        /* La base ne connaît pas cette fonction, ou pas sous cette forme :
           celui qui appelle peut retenter autrement (« creerCommande »). */
        err.inconnue = true;
        throw err;
      }
      throw new Error(message || "La commande n'a pas pu être enregistrée.");
    }
    return donnees;
  }

  /* ---------- Les réglages, lus en base ---------- */

  /** Un taux d'acompte lisible, de 1 à 100 ; sinon 100 — tout en ligne. */
  function tauxValable(brut) {
    const n = Math.round(Number(brut));
    return n >= 1 && n <= 100 ? n : 100;
  }

  /**
   * `options.garder` : en cas d'échec, garder les réglages déjà connus.
   * L'écran de commande relit le taux en s'ouvrant — le superadministrateur
   * a pu le changer depuis le démarrage —, et un réseau capricieux à cet
   * instant-là ne doit pas fermer un paiement qui était ouvert.
   */
  /** (3.70.0) Le dernier réglage lu, gardé pour une ouverture sans réseau. */
  const CLE_REGLAGES = "bizzoo-paiement-reglages";

  async function charger(options) {
    const c = Catalogue.configuration();
    if (!c) return (reglages = { actif: false, clePublique: "", bacASable: true, tauxAcompte: 100,
                                 fraisLivraison: 0 });
    try {
      const reponse = await fetch(c.url + "/rest/v1/paiement?select=*&id=eq.1",
        { headers: { "apikey": c.cle } });
      if (!reponse.ok) throw new Error("indisponible");
      const ligne = (await reponse.json())[0] || {};
      reglages = {
        actif: ligne.actif === true,
        /* Base d'avant les deux agrégateurs : c'était KkiaPay. */
        fournisseur: String(ligne.fournisseur || "kkiapay").trim(),
        clePublique: String(ligne.cle_publique || "").trim(),
        bacASable: ligne.bac_a_sable !== false,
        /* L'ACOMPTE À LA COMMANDE, en pour cent, réglé par le
           superadministrateur. Une base d'avant ne le connaît pas : on y
           payait le total, et c'est donc ce qu'on annonce. */
        tauxAcompte: tauxValable(ligne.taux_acompte),
        /* LES FRAIS DE LIVRAISON, par commande, en FCFA. Une base d'avant
           ne les connaît pas : il n'y en a pas, et on n'en annonce pas. */
        fraisLivraison: Math.max(0, Math.round(Number(ligne.frais_livraison) || 0)),
        /* (3.64.0) LA LIVRAISON AU KILOMÈTRE : en service dès que le
           superadministrateur a réglé le point BIZZOO. Une base d'avant
           ne la connaît pas : null, et rien ne change. */
        livraison: lireLivraison(ligne),
      };
      try { localStorage.setItem(CLE_REGLAGES, JSON.stringify(reglages)); } catch (_) { /* vide */ }
    } catch (_) {
      /* (3.70.0) UNE LECTURE RATÉE NE FERME PAS LE PAIEMENT. Un réseau
         faible à l'ouverture faisait croire le paiement « pas encore
         ouvert » : la commande partait sur WhatsApp, sans payer, et
         l'écran ne revérifiait plus jamais. On garde ce qu'on savait — de
         cette ouverture, ou de la précédente. */
      if (reglages) return reglages;
      try {
        const garde = JSON.parse(localStorage.getItem(CLE_REGLAGES) || "null");
        if (garde && typeof garde === "object" && "actif" in garde) {
          reglages = garde;
          document.dispatchEvent(new CustomEvent("paiement:charge"));
          return reglages;
        }
      } catch (_) { /* vide */ }
      /* Base d'avant le paiement, ou hors connexion : la boutique
         fonctionne comme avant, commande par WhatsApp. */
      reglages = { actif: false, fournisseur: "kkiapay", clePublique: "", bacASable: true,
                   tauxAcompte: 100, fraisLivraison: 0 };
    }
    /* Les écrans déjà dessinés sans eux peuvent se compléter. */
    document.dispatchEvent(new CustomEvent("paiement:charge"));
    return reglages;
  }

  function lireLivraison(ligne) {
    const lat = ligne.livraison_latitude, lng = ligne.livraison_longitude;
    if (lat === null || lat === undefined || lng === null || lng === undefined) return null;
    const n = (v, d) => (v === null || v === undefined || isNaN(Number(v)) ? d : Number(v));
    return {
      point: { latitude: Number(lat), longitude: Number(lng) },
      adresse: String(ligne.livraison_adresse || ""),
      rayon: n(ligne.livraison_rayon_km, 10),
      coef: n(ligne.livraison_coef, 1.3),
      moto: { forfait: n(ligne.moto_forfait, 1000), prixKm: n(ligne.moto_prix_km, 100) },
      tricycle: { forfait: n(ligne.tricycle_forfait, 4000), prixKm: n(ligne.tricycle_prix_km, 500) },
      /* (3.74.0) Le supplément de chaque boutique de la tournée. Une base
         d'avant ne le connaît pas : 0, comme elle compte. */
      supplement: n(ligne.livraison_supplement_boutique, 0),
    };
  }

  /* ---------- La livraison au kilomètre (3.64.0) ----------
     UN frais pour la commande, du point BIZZOO jusqu'au client : le
     forfait du véhicule jusqu'au rayon (10 km), puis chaque kilomètre
     ENTAMÉ. Le tricycle dès qu'un seul produit l'exige. Ce qui suit est
     un APERÇU, calculé comme « devis_livraison » le fait en base : c'est
     elle qui fige les frais sur la commande, et c'est son montant qui se
     paie. */
  const livraisonAuKm = () => !!(reglages && reglages.livraison);
  const tarifs = () => (reglages && reglages.livraison) || null;

  /** Le véhicule du panier : tricycle dès qu'un produit l'exige. */
  function vehiculePanier() {
    const lignes = typeof Panier !== "undefined" ? Panier.lignes() : [];
    return lignes.some((l) => l.produit && l.produit.vehicule === "tricycle") ? "tricycle" : "moto";
  }

  /* ---------- (3.70.0) La distance PAR LA ROUTE ----------
     La fonction serveur « distance-route » demande le vrai trajet à
     Google (sa clé ne descend jamais ici) et l'écrit dans la base, qui
     s'en sert pour figer les frais. Ici, ce n'est qu'un APERÇU : tant
     qu'elle n'a pas répondu — ou si elle n'a pas de clé —, l'écran
     montre le vol d'oiseau × coefficient, comme la base le ferait.
     (3.74.0) Un TRONÇON à la fois : d'une boutique à l'autre, puis au
     client. */
  const routes = new Map();     // « départ>arrivée » → km par la route, ou null
  const routesEnCours = new Map();
  let routeInactive = false;    // pas de clé, ou fonction absente : on ne redemande plus
  const fixe = (v) => Number(v).toFixed(6);
  const cleRoute = (o, d) => fixe(o.latitude) + "," + fixe(o.longitude) + ">" + fixe(d.latitude) + "," + fixe(d.longitude);
  const valable = (d) => !!d && isFinite(d.latitude) && isFinite(d.longitude);
  /* La grille de la base (0,0005°, ≈ 55 m) : deux points dans la même case
     sont le même endroit. */
  const grille = (x) => Math.round(Number(x) * 2000) / 2000;
  const memeCase = (a, b) => grille(a.latitude) === grille(b.latitude) && grille(a.longitude) === grille(b.longitude);

  function demanderRoute(origine, dest) {
    if (routeInactive || !valable(origine) || !valable(dest)) return Promise.resolve(null);
    const k = cleRoute(origine, dest);
    if (routes.has(k)) return Promise.resolve(routes.get(k));
    if (routesEnCours.has(k)) return routesEnCours.get(k);
    const c = Catalogue.configuration();
    if (!c) return Promise.resolve(null);
    const arret = new AbortController();
    const minuteur = setTimeout(() => arret.abort(), 9000);
    const promesse = fetch(c.url + "/functions/v1/distance-route", {
      method: "POST",
      headers: { "apikey": c.cle, "Content-Type": "application/json" },
      body: JSON.stringify({ origine: { latitude: Number(origine.latitude), longitude: Number(origine.longitude) },
                             latitude: Number(dest.latitude), longitude: Number(dest.longitude) }),
      signal: arret.signal,
    }).then(async (r) => {
      if (r.status === 404) { routeInactive = true; return null; }   // pas encore déployée
      return r.json().catch(() => null);
    }).catch(() => null).then((d) => {
      clearTimeout(minuteur);
      routesEnCours.delete(k);
      if (!d) return null;           // réseau : on redemandera
      if (d.actif === false) { routeInactive = true; return null; }
      const km = typeof d.distance_km === "number" && d.distance_km > 0 ? d.distance_km : null;
      routes.set(k, km);
      if (km !== null) document.dispatchEvent(new CustomEvent("route:maj"));
      return km;
    });
    routesEnCours.set(k, promesse);
    return promesse;
  }

  /* (4.14.0) LA ROUTE D'UN COLIS, d'un lieu quelconque à un autre : la
     même fonction serveur, mais au nom du compte connecté — elle ne mesure
     pour personne d'autre. Elle écrit la distance dans la base ; c'est le
     devis (« devis_colis ») qui s'en sert. Ici, on attend seulement qu'elle
     ait fini — ou renoncé : le devis reste alors estimé. */
  const routesColis = new Map();
  async function routeColis(de, a) {
    if (routeInactive || !valable(de) || !valable(a) || memeCase(de, a)) return null;
    const k = cleRoute(de, a);
    if (routesColis.has(k)) return routesColis.get(k);
    const c = Catalogue.configuration();
    const t = typeof Compte !== "undefined" ? await Compte.jeton() : "";
    if (!c || !t) return null;
    const arret = new AbortController();
    const minuteur = setTimeout(() => arret.abort(), 9000);
    try {
      const r = await fetch(c.url + "/functions/v1/distance-route", {
        method: "POST",
        headers: { "apikey": c.cle, "Content-Type": "application/json", "Authorization": "Bearer " + t },
        body: JSON.stringify({ colis: true,
                               origine: { latitude: Number(de.latitude), longitude: Number(de.longitude) },
                               latitude: Number(a.latitude), longitude: Number(a.longitude) }),
        signal: arret.signal,
      });
      if (r.status === 404) { routeInactive = true; return null; }
      const d = await r.json().catch(() => null);
      if (!d) return null;
      if (d.actif === false) { routeInactive = true; return null; }
      const km = typeof d.distance_km === "number" && d.distance_km > 0 ? d.distance_km : null;
      /* Une distance obtenue ne se redemande pas ; un refus passager, si. */
      if (km !== null) routesColis.set(k, km);
      return km;
    } catch (_) {
      return null;
    } finally {
      clearTimeout(minuteur);
    }
  }

  /** Un tronçon, en km au mètre près : par la route si on la connaît (on la
      demande sinon), à vol d'oiseau × coefficient en attendant. */
  function troncon(t, o, d) {
    if (memeCase(o, d)) return { km: 0, route: true };
    const k = cleRoute(o, d);
    const parRoute = routes.get(k);
    if (typeof parRoute === "number") return { km: Math.round(parRoute * 1000) / 1000, route: true };
    if (!routes.has(k)) demanderRoute(o, d);
    const rad = (x) => x * Math.PI / 180;
    const dlat = rad(d.latitude - o.latitude);
    const dlng = rad(d.longitude - o.longitude);
    const a = Math.sin(dlat / 2) ** 2 +
      Math.cos(rad(o.latitude)) * Math.cos(rad(d.latitude)) * Math.sin(dlng / 2) ** 2;
    return { km: Math.round(2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a))) * t.coef * 1000) / 1000, route: false };
  }

  /** Les lieux de retrait du panier, une fois chacun, dans l'ordre de leur
      clé — celle de la base (« points_commande »), pour départager deux
      trajets égaux : l'identifiant de la boutique, ou (3.78.0)
      « v:<vendeur> » pour ce qui se récupère chez un vendeur d'une
      boutique multivendeur — à SA position, jamais à celle de la boutique. */
  function boutiquesPanier() {
    const groupes = typeof Panier !== "undefined" ? Panier.parBoutique() : [];
    const vues = new Map();
    const pointDe = (p) => (p && typeof Catalogue !== "undefined" && Catalogue.pointDe ? Catalogue.pointDe(p.id) : null);
    for (const g of groupes) {
      for (const l of g.lignes || []) {
        const v = pointDe(l.produit);
        if (v) {
          const cle = "v:" + v.id;
          if (!vues.has(cle)) {
            vues.set(cle, { id: cle, nom: v.nom, latitude: v.latitude, longitude: v.longitude, vendeur: true });
          }
        } else if (g.boutique && g.boutique.id) {
          vues.set(g.boutique.id, g.boutique);
        }
      }
    }
    return [...vues.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  /** Les étapes de la tournée : chaque boutique, à sa position — ou au
      point BIZZOO si elle n'en a pas. */
  function etapes(t, boutiques) {
    return boutiques.map((b) => {
      const ok = b && typeof b.latitude === "number" && typeof b.longitude === "number" &&
        isFinite(b.latitude) && isFinite(b.longitude) && !(b.latitude === 0 && b.longitude === 0) &&
        Math.abs(b.latitude) <= 90 && Math.abs(b.longitude) <= 180;
      return { boutique: b, nom: (b && b.nom) || "", sansPosition: !ok,
               latitude: ok ? b.latitude : t.point.latitude, longitude: ok ? b.longitude : t.point.longitude };
    });
  }

  /** L'ordre le plus court, comme la base : toutes les possibilités jusqu'à
      7 étapes (algorithme de Heap, la première à égalité) ; au-delà, de la
      plus proche en plus proche depuis chaque départ. */
  function meilleurOrdre(d, w) {
    const cout = (a) => {
      let c = 0;
      for (let k = 0; k < w - 1; k++) c += d[a[k]][a[k + 1]];
      return Math.round((c + d[a[w - 1]][w]) * 1000) / 1000;
    };
    let a = Array.from({ length: w }, (_, i) => i);
    let meil = a.slice();
    let best = null;
    if (w <= 7) {
      const c = new Array(w).fill(0);
      for (;;) {
        const x = cout(a);
        if (best === null || x < best) { best = x; meil = a.slice(); }
        let i = 1;
        while (i < w && c[i] >= i) { c[i] = 0; i++; }
        if (i >= w) break;
        const j = i % 2 === 0 ? 0 : c[i];
        [a[j], a[i]] = [a[i], a[j]];
        c[i]++;
      }
    } else {
      for (let s = 0; s < w; s++) {
        const libre = new Array(w).fill(true);
        a = [s]; libre[s] = false;
        for (let k = 1; k < w; k++) {
          let m = null;
          for (let j = 0; j < w; j++) {
            if (libre[j] && (m === null || d[a[k - 1]][j] < d[a[k - 1]][m])) m = j;
          }
          a.push(m); libre[m] = false;
        }
        const x = cout(a);
        if (best === null || x < best) { best = x; meil = a.slice(); }
      }
    }
    return meil;
  }

  /** Avant de créer la commande : laisser à chaque tronçon par la route le
      temps d'arriver (5 secondes au plus), pour que la base fige les mêmes
      frais que ceux que l'écran vient de montrer. */
  function attendreRoute(dest) {
    const t = tarifs();
    if (!t || !valable(dest)) return Promise.resolve(null);
    const bs = etapes(t, boutiquesPanier());
    const points = bs.length ? bs : [t.point];
    const attentes = [];
    for (const o of points) {
      for (const d of points.concat([dest])) {
        if (o !== d && !memeCase(o, d)) attentes.push(demanderRoute(o, d));
      }
    }
    return Promise.race([Promise.all(attentes),
      new Promise((ok) => setTimeout(() => ok(null), 5000))]);
  }

  /**
   * (3.74.0) Le devis de la TOURNÉE vers « dest », ou null : de boutique en
   * boutique, dans l'ordre le plus court, puis au client. Le forfait du
   * véhicule jusqu'au rayon, le km entamé au-delà, et le supplément de
   * chaque boutique. Sans boutique (panier vide), du point BIZZOO, sans
   * supplément — comme la base (« devis_tournee »).
   */
  function devis(dest, vehicule, boutiques) {
    const t = tarifs();
    if (!t || !valable(dest)) return null;
    const v = vehicule === "tricycle" ? "tricycle" : "moto";
    const bs = etapes(t, boutiques || boutiquesPanier());
    const n = bs.length;
    const pts = n ? bs : [{ latitude: t.point.latitude, longitude: t.point.longitude }];
    const w = pts.length;
    /* Les tronçons : d[i][j], j = w étant le client. */
    const d = [], r = [];
    for (let i = 0; i < w; i++) {
      d.push([]); r.push([]);
      for (let j = 0; j <= w; j++) {
        if (i === j) { d[i].push(0); r[i].push(true); continue; }
        const x = troncon(t, pts[i], j < w ? pts[j] : dest);
        d[i].push(x.km); r[i].push(x.route);
      }
    }
    const ordre = meilleurOrdre(d, w);
    let dist = 0, routesOk = 0;
    const tournee = [];
    ordre.forEach((i, k) => {
      const j = k < w - 1 ? ordre[k + 1] : w;
      dist += d[i][j];
      if (r[i][j]) routesOk++;
      if (n) tournee.push({ boutique: bs[i].boutique, nom: bs[i].nom, sansPosition: bs[i].sansPosition,
                            versSuivanteKm: Math.round(d[i][j] * 10) / 10 });
    });
    dist = Math.round(dist * 1000) / 1000;
    const km = dist > t.rayon ? Math.ceil(Math.round((dist - t.rayon) * 1000) / 1000) : 0;
    const tarif = t[v];
    /* (3.74.1) Le supplément : commande groupée seulement (2 boutiques ou plus). */
    const sup = n > 1 ? (t.supplement || 0) : 0;
    return { vehicule: v, distanceKm: Math.round(dist * 10) / 10, rayon: t.rayon, kmFactures: km,
             calcul: routesOk === w ? "route" : routesOk === 0 ? "vol_oiseau" : "mixte",
             forfait: tarif.forfait, prixKm: tarif.prixKm,
             supplementBoutique: sup, nbBoutiques: n, supplements: n * sup, tournee,
             frais: tarif.forfait + km * tarif.prixKm + n * sup };
  }

  /** « Livraison tricycle : 4 000 F jusqu'à 10 km, 500 F par km au-delà. » */
  function phraseTarif(vehicule, devise) {
    const t = tarifs();
    if (!t) return "";
    const v = vehicule === "tricycle" ? "tricycle" : "moto";
    const f = (n) => Utils.fmtMontant(n, devise || "FCFA");
    return "Livraison " + (v === "tricycle" ? "en tricycle" : "à moto") + " : " + f(t[v].forfait) +
      " jusqu'à " + String(t.rayon).replace(".", ",") + " km, " + f(t[v].prixKm) + " par km au-delà" +
      /* (3.74.0) Le supplément de chaque boutique de la tournée. */
      (t.supplement > 0 ? ". Commande de plusieurs boutiques : + " + f(t.supplement) + " par boutique ou vendeur." : ".");
  }

  /* Où livrer : gardé sur le téléphone, pour ne pas le redemander à
     chaque commande. Le client le change d'un geste. */
  function destination() {
    try {
      const d = JSON.parse(localStorage.getItem(CLE_DESTINATION) || "null");
      if (d && isFinite(d.latitude) && isFinite(d.longitude) &&
          Math.abs(d.latitude) <= 90 && Math.abs(d.longitude) <= 180 &&
          !(d.latitude === 0 && d.longitude === 0)) {
        return { latitude: Number(d.latitude), longitude: Number(d.longitude) };
      }
    } catch (_) { /* navigation privée */ }
    return null;
  }
  function choisirDestination(d) {
    try {
      if (d) localStorage.setItem(CLE_DESTINATION, JSON.stringify({
        latitude: Number(Number(d.latitude).toFixed(6)), longitude: Number(Number(d.longitude).toFixed(6)) }));
      else localStorage.removeItem(CLE_DESTINATION);
    } catch (_) { /* stockage plein : elle vivra le temps de l'écran */ }
    document.dispatchEvent(new CustomEvent("destination:maj"));
  }

  const fournisseur = () => (reglages && reglages.fournisseur) || "kkiapay";
  const tauxAcompte = () => (reglages && reglages.tauxAcompte) || 100;
  /** Les frais de livraison d'une commande. Un APERÇU : la base fige les
      siens sur la commande, et c'est ce montant-là qui se paie. */
  const fraisLivraison = () => (reglages && reglages.fraisLivraison) || 0;

  /**
   * L'acompte que la base posera sur ce total. C'EST UN APERÇU, pour que
   * le client sache avant de commander ce qu'il paiera maintenant : la
   * règle est celle de « creer_commande » — le taux sur le total remise
   * déduite, au franc supérieur, 100 FCFA au moins, jamais plus que le
   * total. Le montant qui part chez l'agrégateur est celui que la base
   * RENVOIE en créant la commande, jamais celui-ci.
   */
  function acompteDe(total) {
    const t = Math.max(0, Math.round(Number(total) || 0));
    if (t <= 0) return 0;
    return Math.min(t, Math.max(Math.ceil(t * tauxAcompte() / 100), 100));
  }

  /**
   * CE QUE COÛTERA LE PANIER, boutique par boutique (3.59.0). Chaque
   * boutique a ses frais de livraison et sa condition de paiement : tout
   * à la commande, ou un acompte (en %) à la commande et le reste à la
   * livraison. C'EST UN APERÇU, calculé comme « creer_commande » le fait :
   * la part d'une boutique, c'est ses articles, remise déduite au prorata,
   * plus ses frais ; son acompte, cette part par son taux, au franc
   * supérieur. Le montant qui part chez l'agrégateur est celui que la
   * base renvoie, jamais celui-ci.
   *
   * Une base d'avant ne connaît pas ces réglages : on retombe sur ceux de
   * l'enseigne — un acompte unique, des frais une fois par commande.
   */
  /* (3.77.0) « sansLivraison » : le panier, qui ne parle que des articles —
     au kilomètre, la livraison ne se compte qu'à l'étape suivante, une
     fois le lieu choisi. */
  function apercu(remise, options) {
    const sansLivraison = !!(options && options.sansLivraison);
    const groupes = typeof Panier !== "undefined" ? Panier.parBoutique() : [];
    const sousTotal = groupes.reduce((s, g) => s + g.montant, 0);
    const r = Math.min(Math.max(0, Math.round(Number(remise) || 0)), sousTotal);
    /* (3.64.0) Au kilomètre, plus de frais par boutique : UN frais pour
       la commande, payé en entier en ligne avec l'acompte. Tant que le
       client n'a pas dit où livrer, on n'en connaît que le forfait. */
    const auKm = livraisonAuKm();
    const leDevis = auKm && !sansLivraison ? devis(destination(), vehiculePanier()) : null;
    const parBoutique = !auKm && groupes.some((g) => g.boutique && g.boutique.fraisLivraison !== undefined);
    const parts = groupes.map((g) => {
      const b = g.boutique || {};
      const net = Math.max(0, Math.round(g.montant - (sousTotal ? r * g.montant / sousTotal : 0)));
      const frais = parBoutique ? (b.fraisLivraison || 0) : 0;
      const taux = b.modePaiement === "total" ? 100
        : b.modePaiement === "acompte" ? (b.tauxAcompte || 100)
        : tauxAcompte();
      const du = net + frais;
      return { boutique: b, frais, taux, du, acompte: Math.min(du, Math.ceil(du * taux / 100)) };
    });
    const fraisKm = leDevis && groupes.length ? leDevis.frais : 0;
    const fraisUniques = auKm ? fraisKm : parBoutique ? 0 : (groupes.length ? fraisLivraison() : 0);
    const frais = parts.reduce((s, p) => s + p.frais, 0) + fraisUniques;
    const total = Math.max(0, sousTotal - r) + frais;
    let acompte = auKm
      ? parts.reduce((s, p) => s + p.acompte, 0) + fraisKm
      : parBoutique
        ? parts.reduce((s, p) => s + p.acompte, 0)
        : (total > 0 ? Math.ceil(total * tauxAcompte() / 100) : 0);
    if (total > 0) acompte = Math.min(total, Math.max(acompte, 100));
    const taux = [...new Set(parts.map((p) => p.taux))];
    return { sousTotal, remise: r, frais, total, acompte, reste: total - acompte, parts,
      /* Au kilomètre : le devis, ou null tant qu'on ne sait pas où livrer. */
      auKm, devis: leDevis, vehicule: auKm ? vehiculePanier() : null,
      /* Un seul taux pour tout le panier : on peut l'écrire. */
      tauxUnique: parBoutique ? (taux.length === 1 ? taux[0] : null) : tauxAcompte() };
  }

  /**
   * Le paiement en ligne est-il ouvert ?
   *
   * KkiaPay a besoin de sa clé publique dans l'application. FeexPay,
   * non : c'est notre serveur qui ouvre le paiement, et son jeton ne
   * descend jamais jusqu'ici. Il n'y a donc rien à vérifier de ce
   * côté-là — l'Edge Function dira elle-même si elle est configurée.
   */
  const disponible = () => {
    if (!reglages || !reglages.actif) return false;
    if (reglages.fournisseur === "feexpay") return true;
    return !!reglages.clePublique;
  };
  const bacASable = () => !!(reglages && reglages.bacASable);
  const connu = () => reglages !== null;

  /* ---------- Le widget de KkiaPay ---------- */

  function chargerWidget() {
    if (widgetCharge) return widgetCharge;
    widgetCharge = new Promise((resoudre, rejeter) => {
      if (typeof window.openKkiapayWidget === "function") return resoudre();
      const balise = document.createElement("script");
      balise.src = SCRIPT;
      balise.async = true;
      balise.onload = () => {
        /* Le script se déclare chargé avant d'avoir posé ses fonctions :
           on laisse passer un tour de boucle. */
        setTimeout(() => {
          if (typeof window.openKkiapayWidget === "function") resoudre();
          else rejeter(new Error("La page de paiement n'a pas pu s'ouvrir."));
        }, 0);
      };
      balise.onerror = () => {
        widgetCharge = null;   // une prochaine tentative pourra réessayer
        rejeter(new Error("Page de paiement injoignable. Vérifiez votre connexion internet."));
      };
      document.head.appendChild(balise);
    });
    return widgetCharge;
  }

  /* Les écouteurs de KkiaPay se posent une fois pour toutes : les
     rebrancher à chaque essai les empilerait, et un paiement réussi
     serait annoncé autant de fois qu'on a ouvert la page. */
  let ecouteursPoses = false;

  function poserEcouteurs() {
    if (ecouteursPoses) return;
    ecouteursPoses = true;
    if (typeof window.addSuccessListener === "function") {
      window.addSuccessListener((reponse) => {
        if (enCours) enCours.reussi(reponse || {});
      });
    }
    if (typeof window.addFailedListener === "function") {
      window.addFailedListener((reponse) => {
        if (enCours) enCours.echoue(reponse || {});
      });
    }
  }

  /**
   * Ouvre la page de paiement et attend la réponse de KkiaPay.
   * Résout avec { transactionId } — un simple indice, pas une preuve.
   *
   * Les champs facultatifs ne sont transmis QUE s'ils portent une
   * vraie valeur : une chaîne vide pré-remplit le formulaire d'un
   * champ invisiblement invalide, et le paiement échoue sur « numéro
   * non valide » sans qu'on comprenne pourquoi.
   */
  async function payer({ montant, commande, nom, tel }) {
    if (!disponible()) throw new Error("Le paiement en ligne n'est pas ouvert sur cette boutique.");
    await chargerWidget();
    poserEcouteurs();

    if (enCours) throw new Error("Un paiement est déjà en cours.");

    return new Promise((resoudre, rejeter) => {
      let termine = false;
      const finir = (fn, valeur) => {
        if (termine) return;
        termine = true;
        enCours = null;
        fn(valeur);
      };
      enCours = {
        reussi: (r) => finir(resoudre, {
          transactionId: String(r.transactionId || r.transaction_id || r.id || ""),
        }),
        echoue: (r) => finir(rejeter, new Error(
          (r && (r.reason || r.message)) || "Le paiement n'a pas abouti.")),
      };

      const options = {
        amount: Math.round(montant),
        key: reglages.clePublique,
        sandbox: !!reglages.bacASable,
        position: "center",
        theme: "#007F7C",        // le bleu des écrans, celui de l'icône
        data: commande,          // la référence que KkiaPay nous renverra
      };
      if (nom && nom.trim()) options.name = nom.trim();
      /* En bac à sable, un vrai numéro est TOUJOURS refusé : seuls les
         numéros de test passent. Le pré-remplir ferait croire à une
         panne. */
      if (!reglages.bacASable && tel && /\d{6}/.test(tel)) options.phone = String(tel).trim();

      try {
        window.openKkiapayWidget(options);
      } catch (err) {
        finir(rejeter, new Error("La page de paiement n'a pas pu s'ouvrir."));
      }
    });
  }

  /* ---------- FeexPay : notre serveur ouvre, et notre serveur vérifie ----------

     Rien de ce qui suit ne décide d'un paiement. « ouvrir » demande à
     notre Edge Function de lancer la demande chez FeexPay ; « verifier »
     lui demande d'aller voir où elle en est. C'est elle qui interroge
     FeexPay, avec un jeton qui ne descend jamais jusqu'ici — et c'est la
     réponse de FeexPay qui fait passer la commande à « payée », jamais
     ce fichier.
  */

  async function edgeFeexpay(corps) {
    const c = Catalogue.configuration();
    if (!c) throw new Error("L'application n'est pas reliée à la base.");
    let reponse;
    try {
      reponse = await fetch(c.url + "/functions/v1/feexpay", {
        method: "POST",
        headers: { "apikey": c.cle, "Content-Type": "application/json" },
        body: JSON.stringify(corps),
      });
    } catch (_) {
      throw new Error("Impossible de joindre le paiement. Vérifiez votre connexion internet.");
    }
    const donnees = await reponse.json().catch(() => ({}));
    if (!reponse.ok) {
      /* Ce que l'agrégateur a répondu, quand il a répondu quelque chose.
         « FeexPay a refusé la demande » tout seul n'apprend rien à
         personne : ni au client devant son écran, ni à la boutique qu'il
         va appeler. Sa phrase à lui, même maladroite, dit au moins où
         chercher. */
      const details = typeof donnees.details === "string" ? donnees.details.trim() : "";
      const erreur = new Error((donnees.erreur || "Le paiement n'a pas pu s'ouvrir.") +
                      (details ? " — " + details : ""));
      /* (3.75.0) Un produit parti en rupture : l'écran le dit, durablement. */
      if (donnees.rupture) {
        erreur.rupture = true;
        erreur.manquants = Array.isArray(donnees.manquants) ? donnees.manquants : [];
      }
      throw erreur;
    }
    return donnees;
  }

  /** (3.75.0) Les produits d'une commande à payer partis en rupture depuis,
      et les autres (pour refaire le panier). Une base d'avant ne connaît
      pas la fonction : rien ne manque, comme avant. */
  async function manquants(commande, tel) {
    const c = Catalogue.configuration();
    if (!c) return { manquants: [], autres: [] };
    try {
      const d = await rpc("manquants_commande", { cible: commande, tel: tel || "" });
      return { manquants: Array.isArray(d && d.manquants) ? d.manquants : [],
               autres: Array.isArray(d && d.autres) ? d.autres : [] };
    } catch (_) {
      return { manquants: [], autres: [] };
    }
  }

  /** Lance la demande de paiement. Le client valide ensuite sur son téléphone. */
  const ouvrirFeexpay = ({ commande, tel, numero, reseau }) =>
    edgeFeexpay({ action: "payer", commande, tel, numero, reseau });

  /** « Où en est ce versement ? » — la question est posée à FeexPay. */
  const verifierFeexpay = (commande, tel) =>
    edgeFeexpay({ action: "verifier", commande, tel });

  /** (4.4.0) Annuler une commande non payée. Le serveur demande d'abord à
      FeexPay qu'aucun versement ne soit en cours ni arrivé : s'il en
      trouve un, il refuse, et le dit. */
  const annulerCommande = (commande, tel) =>
    edgeFeexpay({ action: "annuler", commande, tel });

  /* ---------- Commander ---------- */

  /**
   * Crée la commande. On envoie des coordonnées et une liste
   * d'identifiants ; la base répond avec le montant à payer —
   * l'acompte — et c'est CE montant-là qui part chez l'agrégateur.
   *
   * « avec_acompte » dit à la base que cette application sait annoncer
   * un acompte et un reste. Les applications d'avant ne l'envoient pas :
   * leurs commandes se paient en entier, comme elles le disent. Une base
   * d'avant l'acompte ne connaît pas ce paramètre : on recommande alors
   * sans lui, et la commande se paie en entier — la réponse le dit, et
   * l'écran suit la réponse.
   */
  async function creerCommande(client, articles, code, ou) {
    /* Du plus récent au plus ancien : une base d'avant les frais de
       livraison, ou d'avant l'acompte, ne connaît pas ces paramètres. */
    /* (3.64.0) Où livrer : la base en tire la distance et les frais. Une
       base d'avant ne connaît pas « destination » : on retombe plus bas. */
    if (ou) {
      await attendreRoute(ou);
      try {
        return await rpc("creer_commande",
          { client, articles, code: code || "", avec_acompte: true, avec_frais: true,
            destination: { latitude: ou.latitude, longitude: ou.longitude } });
      } catch (err) {
        if (!err.inconnue) throw err;
      }
    }
    try {
      return await rpc("creer_commande",
        { client, articles, code: code || "", avec_acompte: true, avec_frais: true });
    } catch (err) {
      if (!err.inconnue) throw err;
    }
    try {
      return await rpc("creer_commande",
        { client, articles, code: code || "", avec_acompte: true });
    } catch (err) {
      if (!err.inconnue) throw err;
      return rpc("creer_commande", { client, articles, code: code || "" });
    }
  }

  /* ---------- (4.13.0) Livraison de colis ----------
     Le prix d'une course d'un lieu à l'autre, tel que la base le compte,
     puis la demande elle-même : une commande d'un genre à part, qui se
     paie et se suit comme les autres. */
  const devisColis = (de, a, vehicule) => rpc("devis_colis", {
    de_lat: Number(de.latitude), de_lng: Number(de.longitude),
    a_lat: Number(a.latitude), a_lng: Number(a.longitude),
    vehicule: vehicule === "tricycle" ? "tricycle" : "moto",
  });
  const creerColis = (demandeur, retrait, destinataire, description, vehicule) => rpc("creer_colis", {
    demandeur, retrait, destinataire, description: description || "",
    vehicule: vehicule === "tricycle" ? "tricycle" : "moto",
  });

  /**
   * « Ce code vaut-il quelque chose sur ce panier-ci ? »
   *
   * C'est la BASE qui répond, avec la même fonction que la caisse
   * appellera au moment de commander. L'application ne calcule aucune
   * remise elle-même : deux calculs finiraient par diverger, et le
   * client verrait un montant puis en paierait un autre.
   *
   * Rend { ok, remise, raison } — « raison » est écrite pour être
   * montrée telle quelle.
   */
  const verifierCode = (code, articles) =>
    rpc("verifier_code", { brut: code || "", articles });

  /** « KkiaPay m'a répondu ceci » : un indice noté pour la boutique. */
  async function signalerTransaction(id, transaction) {
    if (!transaction) return;
    try {
      await rpc("signaler_transaction", { cible: id, transaction });
    } catch (_) { /* sans importance : la notification de KkiaPay fait foi */ }
  }

  /** Le livreur de chaque boutique de la commande — nom et numéro —,
      pour le client qui l'a passée. */
  const livreurs = (id, tel) => rpc("livreurs_de_ma_commande", { cible: id, tel: tel || "" });

  /* Le propriétaire d'un code de particulier : son solde, et ses retraits.
     null quand le compte n'a pas de code — la carte ne s'affiche pas. */
  /* Les boutiques en live sur TikTok en ce moment : le bandeau « En
     live » de l'accueil et de la fiche d'une boutique. */
  const lives = () => rpc("lives_en_cours", {});
  const soldeParrain = () => rpc("mon_solde_parrain", {});
  const demanderRetrait = (montant, numero, reseau) =>
    rpc("demander_retrait", { montant: Math.round(Number(montant) || 0),
      numero: String(numero || ""), reseau: String(reseau || "") });

  /** L'état d'une commande, tel que la base le connaît. */
  const suivre = (id, tel) => rpc("suivre_commande", { cible: id, tel });
  /* (4.1.0) L'heure de chaque étape, pour qui suit sa commande sans compte. */
  const heuresSuivies = (id, tel) => rpc("heures_etapes_suivies", { cible: id, tel });
  /** Le client conteste ce que le livreur a déclaré avoir encaissé (3.59.0). */
  const contester = (id, boutique, motif, tel) =>
    rpc("contester_encaissement", { commande: id, boutique, motif, tel: tel || "" });

  /**
   * Attend que la base confirme le paiement. On patiente au lieu
   * d'annoncer : quelques secondes passent entre le moment où le client
   * valide sur son téléphone et celui où l'encaissement est constaté.
   *
   * Les deux agrégateurs s'attendent différemment :
   *
   *   KkiaPay  sa notification signée arrive toute seule chez nous. Il
   *            n'y a qu'à relire l'état de la commande.
   *
   *   FeexPay  personne ne nous préviendra. À chaque tour, on demande à
   *            notre serveur d'aller INTERROGER FeexPay. Le tour de
   *            boucle ne décide de rien : il ne fait que poser la
   *            question, et c'est la réponse de FeexPay qui tranche.
   *
   * Renvoie l'état atteint. « a_payer » au bout du compte ne veut pas
   * dire « échoué » — seulement « pas encore confirmé ».
   *
   * DEUX RÉPONSES DE FEEXPAY ARRÊTENT L'ATTENTE SUR-LE-CHAMP, parce
   * qu'attendre encore ferait croire que le versement peut aboutir :
   *
   *   { echoue: true, erreur }  FeexPay a répondu FAILED. C'est un
   *                             verdict : le sablier tournait jusqu'au
   *                             bout, puis annonçait « vous n'avez rien à
   *                             refaire » à un client qui n'avait rien
   *                             payé ;
   *   { rien: true }            aucune demande de paiement n'est ouverte
   *                             pour cette commande : elle n'est jamais
   *                             partie sur le téléphone.
   *
   * « controle.arrete », posé par l'écran — le client a appuyé sur
   * « Arrêter l'attente », ou il a quitté le reçu —, rend la main au
   * tour suivant, sans rien conclure.
   */
  async function attendreConfirmation(id, tel, pendant, controle) {
    const limite = Date.now() + (pendant || ATTENTE_MAX);
    const parFeexpay = fournisseur() === "feexpay";
    const arrete = () => !!(controle && controle.arrete);
    let dernier = null;
    /* Avec FeexPay, le premier tour part tout de suite : rouvrir le reçu
       d'un versement déjà refusé doit le dire aussitôt, pas au bout de
       trois secondes de sablier. */
    let patienter = !parFeexpay;
    while (Date.now() < limite && !arrete()) {
      if (patienter) await new Promise((r) => setTimeout(r, INTERVALLE));
      patienter = true;
      if (arrete()) break;
      if (parFeexpay) {
        /* Une vérification qui échoue n'interrompt pas l'attente : le
           versement peut très bien aboutir au tour suivant. */
        let verdict = null;
        try { verdict = await verifierFeexpay(id, tel); } catch (_) { /* on redemandera */ }
        if (arrete()) break;
        if (verdict && verdict.echoue) {
          return { etat: "a_payer", echoue: true,
                   erreur: verdict.erreur || "Le versement n'a pas abouti." };
        }
        /* La phrase exacte de notre fonction « feexpay » quand la commande
           n'a aucune référence de paiement. */
        if (verdict && verdict.raison === "aucun paiement ouvert") {
          return { etat: "a_payer", rien: true };
        }
      }
      try {
        dernier = await suivre(id, tel);
      } catch (_) {
        continue;   // réseau capricieux : un délai dépassé n'est pas un échec
      }
      if (dernier && dernier.etat && dernier.etat !== "a_payer") return dernier;
      if (dernier && dernier.remarque) return dernier;   // paiement incomplet
    }
    return dernier;
  }

  return {
    charger, disponible, bacASable, connu, fournisseur, operateurDuNumero,
    tauxAcompte, acompteDe, fraisLivraison, apercu,
    livraisonAuKm, tarifs, devis, vehiculePanier, phraseTarif, destination, choisirDestination,
    demanderRoute, attendreRoute, manquants,
    creerCommande, devisColis, creerColis, routeColis, verifierCode, payer, ouvrirFeexpay, verifierFeexpay, annulerCommande,
    signalerTransaction, suivre, heuresSuivies, contester, attendreConfirmation, livreurs,
    soldeParrain, demanderRetrait, lives,
  };
})();
