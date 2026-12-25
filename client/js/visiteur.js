/* =========================================================
   Visiteur — des notifications SANS COMPTE (4.15.0)

   Presque tous les visiteurs repartent sans compte, et plus personne ne
   pouvait leur écrire. Ce téléphone, ou ce navigateur, peut maintenant
   donner son accord sans rien dire de lui :
     - « Me prévenir quand il revient », sur un produit épuisé ;
     - « Offres et nouveautés », seulement si la personne dit oui.

   TROIS RÈGLES.
   1. ON DEMANDE AU BON MOMENT. Jamais à l'ouverture : quand la personne
      touche « Me prévenir », ou l'invitation de l'accueil — qui n'apparaît
      qu'après trois produits regardés, et se tait un mois si on la ferme.
   2. RIEN SUR LA PERSONNE. L'appareil tire une clé au hasard ; la base ne
      garde qu'elle, l'adresse d'envoi et ce qui est demandé. Aucun lien
      avec le compte, ni avec les statistiques de visite.
   3. ON DIT QUAND ÇA NE PEUT PAS MARCHER. Le navigateur de Facebook, celui
      d'Instagram ou de TikTok ne savent pas recevoir de notification : on
      propose Chrome au lieu d'un bouton qui échoue.

   (4.16.0) LES RAPPELS SELON CE QU'ON REGARDE : panier oublié, baisse de
   prix, recherche sans résultat. Un accord À PART (« gouts ») : sans lui,
   rien ne sort d'ici. Le téléphone dit quel produit, jamais quel prix.

   (4.17.0) CE QUE DONNE UNE NOTIFICATION : son lien porte un numéro tiré au
   hasard, rendu à la base quand on l'ouvre, puis si on achète dans les
   trois jours. La base ne sait pas de quel appareil il vient. Et les
   recherches qui ne trouvent rien se comptent, pour tout le monde : des
   mots, sans personne derrière.

   Le suivi des COMMANDES n'est pas ici : push.js et pushweb.js, avec le
   compte.
   ========================================================= */
const Visiteur = (() => {
  const CLE = "bizzoo-visiteur-push";        // { cle, adresse, bons_plans, gouts, attentes }
  const CLE_VUS = "bizzoo-visiteur-vus";     // produits regardés sur cet appareil
  const CLE_TAIRE = "bizzoo-visiteur-taire"; // l'invitation fermée : quand
  const VUS_AVANT_INVITATION = 3;
  const SILENCE = 30 * 24 * 3600 * 1000;

  /* « ?ouvrir=produit/… » : l'adresse que « Ouvrir dans Chrome » donne à
     Chrome — un lien « intent: » ne sait pas porter un « # ». */
  try {
    const q = new URLSearchParams(location.search).get("ouvrir") || "";
    const m = /^produit\/([^/]+)$/.exec(q);
    if (m) history.replaceState(null, "", location.pathname + "#/produit/" + encodeURIComponent(m[1]));
  } catch (_) { /* un vieux navigateur : l'accueil s'ouvre */ }

  const lire = (cle) => { try { return localStorage.getItem(cle) || ""; } catch (_) { return ""; } };
  const ecrire = (cle, v) => {
    try { if (v) localStorage.setItem(cle, v); else localStorage.removeItem(cle); } catch (_) { /* vide */ }
  };
  function moi() {
    try {
      const m = JSON.parse(lire(CLE) || "null");
      return m && /^[a-z0-9]{32,64}$/.test(m.cle || "") ? m : null;
    } catch (_) { return null; }
  }
  const garder = (m) => ecrire(CLE, m ? JSON.stringify(m) : "");
  function nouvelleCle() {
    const t = new Uint8Array(24);
    crypto.getRandomValues(t);
    return Array.from(t, (o) => o.toString(16).padStart(2, "0")).join("");
  }

  const pont = () => (typeof window.AndroidPont === "undefined" ? null : window.AndroidPont);
  const agent = () => navigator.userAgent || "";
  const integre = () => /FBAN|FBAV|FB_IAB|Instagram|musical_ly|BytedanceWebview|TikTok/i.test(agent());
  const langue = () => (window.Langue && Langue.courante() === "en" ? "en" : "fr");

  /* La base, sans session : même connecté, rien ne relie l'appareil au compte. */
  async function appel(nom, corps) {
    const c = Catalogue.configuration();
    if (!c) throw new Error("La boutique n'est pas reliée à sa base.");
    let r;
    try {
      r = await fetch(c.url + "/rest/v1/rpc/" + nom, {
        method: "POST",
        headers: { "apikey": c.cle, "Content-Type": "application/json" },
        body: JSON.stringify(corps),
      });
    } catch (_) {
      throw new Error("Pas de connexion. Réessayez dans un instant.");
    }
    const d = await r.json().catch(() => null);
    if (!r.ok) {
      const dit = d && d.code === "P0001" && d.message;
      throw new Error(dit || "Les notifications ne répondent pas. Réessayez plus tard.");
    }
    return d;
  }
  function retenir(m, etat) {
    if (etat) {
      m.bons_plans = !!etat.bons_plans;
      if ("gouts" in etat) m.gouts = !!etat.gouts;
      m.attentes = Array.isArray(etat.attentes) ? etat.attentes : [];
    }
    garder(m);
    return m;
  }

  /** « active », « inactive », « refusee », « integre », « ecran-accueil », « indisponible ». */
  async function etat() {
    if (pont()) {
      if (typeof pont().jetonPush !== "function") return "indisponible";
      return moi() && permisAndroid() ? "active" : "inactive";
    }
    if (window.BizzooIOS) return "iphone-app";
    if (integre()) return "integre";
    const e = await PushWeb.etat();
    if (e !== "active" && e !== "inactive") return e;
    const m = moi();
    if (!m || Notification.permission !== "granted") return "inactive";
    const abo = await PushWeb.abonnement();
    return abo && abo.endpoint === m.adresse ? "active" : "inactive";
  }
  function permisAndroid() {
    try {
      const p = pont();
      return typeof p.notificationsPermises !== "function" || p.notificationsPermises() !== false;
    } catch (_) { return true; }
  }

  /** De quoi écrire à cet appareil ; « demander » : on peut poser la question. */
  async function adresse(demander) {
    const p = pont();
    if (p) {
      if (!permisAndroid()) {
        if (demander && typeof p.reglerNotifications === "function") p.reglerNotifications();
        throw new Error("Autorisez les notifications de BIZZOO sur ce téléphone, puis touchez à nouveau.");
      }
      for (let i = 0; i < 6; i++) {
        const jeton = String(p.jetonPush() || "").trim();
        if (jeton) return { canal: "android", adresse: jeton, cle: "", secret: "" };
        await new Promise((r) => setTimeout(r, 1000));
      }
      throw new Error("Ce téléphone n'est pas encore prêt. Réessayez dans un instant.");
    }
    const abo = demander ? await PushWeb.abonner() : await PushWeb.abonnement();
    if (!abo) return null;
    const j = abo.toJSON();
    return { canal: "web", adresse: j.endpoint, cle: (j.keys && j.keys.p256dh) || "", secret: (j.keys && j.keys.auth) || "" };
  }
  async function declarer(ou, bonsPlans) {
    const m = moi() || { cle: nouvelleCle(), attentes: [], bons_plans: false };
    const e = await appel("declarer_visiteur", {
      la_cle: m.cle, le_canal: ou.canal, l_adresse: ou.adresse, la_p256dh: ou.cle, le_secret: ou.secret,
      la_langue: langue(), veut_bons_plans: bonsPlans === undefined ? null : bonsPlans,
    });
    m.adresse = ou.adresse;
    return retenir(m, e);
  }

  /** La permission, l'adresse, et la base le sait. */
  async function activer(bonsPlans, gouts) {
    const m = await declarer(await adresse(true), bonsPlans);
    if (gouts) { try { await reglerGouts(true); } catch (_) { /* base d'avant : les offres suffisent */ } }
    return m;
  }

  /* ---------- (4.16.0) Ce qu'il regarde, s'il l'a accepté ---------- */

  async function reglerGouts(oui) {
    const e = await appel("regler_gouts", { la_cle: moi().cle, veut_rappels: oui });
    if (!e || !("gouts" in e)) throw new Error("Les rappels ne sont pas disponibles pour le moment.");
    retenir(moi(), e);
    dernierPanier = null;
    if (oui) noterPanier();
  }

  /** En silence : une visite ne doit jamais souffrir d'un rappel. */
  async function noter(genre, quoi) {
    const m = moi();
    if (!m || !m.gouts) return;
    try {
      const r = await appel("noter_visiteur", { la_cle: m.cle, le_genre: genre, les_quoi: quoi });
      /* Nul : la base n'a pas (ou plus) cet accord. On cesse d'envoyer. */
      if (r === null) { const n = moi(); if (n) { n.gouts = false; garder(n); } }
    } catch (_) { /* vide */ }
  }

  let dernierPanier = null;
  function noterPanier() {
    if (typeof Panier === "undefined" || !(moi() || {}).gouts) return;
    /* Catalogue pas encore lu : un panier plein passerait pour vide. */
    if (!Catalogue.produits().length) return;
    const liste = [...new Set(Panier.lignes().map((l) => l.produit.id))].sort().slice(0, 30);
    if (dernierPanier === liste.join()) return;
    dernierPanier = liste.join();
    noter("panier", liste);
  }
  let minuterie = 0;
  document.addEventListener("panier:maj", () => {
    clearTimeout(minuterie);
    minuterie = setTimeout(noterPanier, 2000);
  });

  /** Une recherche finie de taper, qui n'a rien donné dans TOUT BIZZOO. */
  const dejaCherches = new Set();
  function recherche(terme) {
    const t = String(terme || "").trim().slice(0, 60);
    /* Catalogue pas encore lu : tout semblerait introuvable. */
    if (t.length < 3 || dejaCherches.has(t.toLowerCase()) || !Catalogue.produits().length || Catalogue.rechercher(t).length) return;
    dejaCherches.add(t.toLowerCase());
    appel("noter_recherche_vide", { les_mots: t }).catch(() => { /* base d'avant, sans réseau */ });
    noter("recherche", [t]);
  }

  /* ---------- (4.17.0) La notification qui l'a fait venir ---------- */
  const CLE_OUVERTE = "bizzoo-visiteur-push-ouverte";   // { n, le, dit }
  const TROIS_JOURS = 3 * 24 * 3600 * 1000;
  function ouverte() {
    try {
      const o = JSON.parse(lire(CLE_OUVERTE) || "null");
      return o && Date.now() - o.le < TROIS_JOURS ? o : null;
    } catch (_) { return null; }
  }
  /** Le numéro du lien : retenu, puis retiré de l'adresse. */
  function lireNumero() {
    const m = /^(#[^?]*)\?n=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(location.hash);
    if (!m) return;
    try { history.replaceState(history.state, "", location.pathname + location.search + m[1]); } catch (_) { /* l'adresse reste */ }
    ecrire(CLE_OUVERTE, JSON.stringify({ n: m[2], le: Date.now(), dit: false }));
    direOuverte();
  }
  async function direOuverte() {
    const o = ouverte();
    if (!o || o.dit) return;
    try {
      await appel("noter_ouverture", { le_jeton: o.n });
      const la = ouverte();
      if (la && la.n === o.n) ecrire(CLE_OUVERTE, JSON.stringify({ ...o, dit: true }));
    } catch (_) { /* sans réseau : à la prochaine ouverture */ }
  }
  window.addEventListener("hashchange", lireNumero);
  lireNumero();

  /** Acheté : on n'en parle plus. */
  function achat(commande) {
    const o = ouverte();
    if (o && commande && commande.id) {
      direOuverte()
        .then(() => appel("noter_vente_push", { le_jeton: o.n, la_commande: commande.id }))
        .then((oui) => { if (oui) ecrire(CLE_OUVERTE, ""); })
        .catch(() => { /* un chiffre de moins, rien de plus */ });
    }
    const liste = [];
    for (const b of (commande && commande.boutiques) || []) for (const l of b.lignes || []) if (l.produit_id) liste.push(l.produit_id);
    if (liste.length) noter("achat", [...new Set(liste)].slice(0, 60));
  }

  /** « Me prévenir » / « Ne plus me prévenir ». */
  async function attendre(produitId, oui) {
    if (await etat() !== "active") {
      if (!oui) return;
      await activer();
    }
    const demande = () => appel("attendre_produit", { la_cle: moi().cle, le_produit: produitId, oui });
    let e = await demande();
    if (!e) {                       // la base ne connaît plus cet appareil : il se redéclare
      await activer();
      e = await demande();
    }
    retenir(moi(), e);
  }
  const attend = (produitId) => { const m = moi(); return !!m && (m.attentes || []).includes(produitId); };

  async function regler(bonsPlans) {
    const e = await appel("regler_visiteur", { la_cle: moi().cle, veut_bons_plans: bonsPlans });
    if (!e) return activer(bonsPlans);
    return retenir(moi(), e);
  }

  /** « Ne plus rien recevoir ». Le navigateur reste abonné si un compte s'en sert. */
  async function oublier() {
    const m = moi();
    if (!m) return;
    await appel("oublier_visiteur", { la_cle: m.cle });
    garder(null);
    if (!pont() && !PushWeb.declareCompte()) {
      const abo = await PushWeb.abonnement();
      if (abo) { try { await abo.unsubscribe(); } catch (_) { /* vide */ } }
    }
  }

  /** À l'ouverture : l'adresse change parfois ; et ce qui est arrivé n'est plus attendu. */
  async function demarrer() {
    direOuverte();
    const m = moi();
    if (!m) return;
    try {
      if (!pont() && !(PushWeb.possible() && Notification.permission === "granted")) return;
      const ou = await adresse(false);
      if (ou) await declarer(ou);
      noterPanier();
    } catch (_) { /* sans réseau, base d'avant : à la prochaine ouverture */ }
  }

  /* ---------- Les écrans ---------- */
  const e = (t) => Utils.echapper(t);

  /** Ouvrir ce produit dans Chrome, depuis le navigateur de Facebook (Android). */
  function lienChrome(produitId) {
    if (!/Android/i.test(agent())) return "";
    return "intent://www.bizzoomarket.com/client/" +
      (produitId ? "?ouvrir=" + encodeURIComponent("produit/" + produitId) : "") +
      "#Intent;scheme=https;package=com.android.chrome;end";
  }
  function empechement(quoi, produitId) {
    if (quoi === "integre") {
      const lien = lienChrome(produitId);
      return '<p class="aide">' + (lien
        ? "Vous êtes dans le navigateur d'une autre application : il ne sait pas recevoir de notifications. Ouvrez BIZZOO dans Chrome."
        : "Vous êtes dans le navigateur d'une autre application : il ne sait pas recevoir de notifications. Ouvrez BIZZOO dans Safari.") + "</p>" +
        (lien ? '<a class="btn btn-clair" id="vj-chrome" href="' + e(lien) + '">Ouvrir dans Chrome</a>' : "");
    }
    return '<p class="aide">' + e(PushWeb.texte(quoi)) + "</p>";
  }

  /* Un bouton qui travaille : pas deux fois, et l'erreur se dit. */
  function brancher(bouton, faire, ensuite) {
    if (!bouton) return;
    bouton.onclick = async () => {
      bouton.disabled = true;
      try { await faire(); } catch (err) { UI.toast(err.message, "err"); }
      ensuite();
    };
  }

  /** Sur la fiche d'un produit épuisé, ou qui arrive. */
  async function monterProduit(zone, produitId) {
    if (!zone) return;
    const quoi = await etat();
    if (!zone.isConnected) return;
    if (quoi === "iphone-app") { zone.hidden = true; return; }
    const attendu = quoi === "active" && attend(produitId);
    zone.hidden = false;
    zone.innerHTML = '<div class="carte-titre">' + UI.icone("cloche", "ic-sm") +
        (attendu ? " Vous serez prévenu" : " Prévenez-moi de son retour") + "</div>" +
      (attendu
        ? '<p class="aide">Une notification partira dès que ce produit sera de nouveau en stock.</p>' +
          '<button type="button" class="btn btn-clair" id="vj-retirer">Ne plus me prévenir</button>'
        : quoi === "active" || quoi === "inactive"
          ? '<p class="aide">Une seule notification, quand il revient en stock. Sans créer de compte.</p>' +
            '<button type="button" class="btn" id="vj-prevenir">' + UI.icone("cloche") + "Me prévenir</button>"
          : empechement(quoi, produitId));
    const refaire = () => monterProduit(zone, produitId);
    brancher(UI.$("#vj-prevenir", zone), async () => {
      await attendre(produitId, true);
      UI.toast("C'est noté : vous serez prévenu.", "ok");
    }, refaire);
    brancher(UI.$("#vj-retirer", zone), () => attendre(produitId, false), refaire);
  }

  const RETENU = "BIZZOO retient pour cela les produits regardés, le panier et les recherches sans résultat, " +
    "90 jours au plus, sans votre nom.";

  /** L'écran « Notifications » : ce que cet appareil accepte et attend. */
  async function monterChoix(zone) {
    if (!zone) return;
    const quoi = await etat();
    if (!zone.isConnected) return;
    if (quoi === "iphone-app") { zone.hidden = true; return; }
    zone.hidden = false;
    const m = moi();
    let html = '<div class="carte-titre">Offres et produits attendus</div>';
    if (quoi === "active") {
      html += '<label class="adr-case"><input type="checkbox" id="vj-offres"' + (m.bons_plans ? " checked" : "") +
          "> Offres et nouveautés</label>" +
        '<label class="adr-case"><input type="checkbox" id="vj-rappels"' + (m.gouts ? " checked" : "") +
          "> Rappels selon ce que je regarde</label>" +
        '<p class="aide">Panier oublié, prix qui baisse, produit que vous cherchiez. ' + RETENU + "</p>" +
        '<p class="aide">Une par jour au plus, trois par semaine, jamais entre 20 h et 8 h.</p>' +
        ((m.attentes || []).length
          ? '<div class="vj-liste">' + m.attentes.map((id) => {
              const p = Catalogue.produit(id);
              return '<div class="vj-ligne"><a href="#/produit/' + encodeURIComponent(id) + '" translate="no">' +
                e(p ? p.nom : "Produit") + '</a><button type="button" class="btn-ic" data-vj-retirer="' + e(id) +
                '" aria-label="Ne plus me prévenir">' + UI.icone("fermer", "ic-sm") + "</button></div>";
            }).join("") + "</div>"
          : '<p class="aide">Aucun produit attendu. Sur un produit en rupture, touchez « Me prévenir ».</p>') +
        '<button type="button" class="btn btn-clair" id="vj-stop">Ne plus rien recevoir</button>' +
        '<p class="aide vj-note">Le suivi de vos commandes n\'est pas concerné.</p>';
    } else if (quoi === "inactive") {
      html += '<p class="aide">Soyez prévenu des offres et des nouveautés, sans créer de compte : une notification ' +
          "par jour au plus, trois par semaine, jamais entre 20 h et 8 h.</p>" +
        '<p class="aide">Vous serez aussi prévenu selon ce que vous regardez : panier oublié, prix qui baisse. ' + RETENU + "</p>" +
        '<button type="button" class="btn" id="vj-activer">' + UI.icone("cloche") + "Activer</button>";
    } else {
      html += empechement(quoi);
    }
    zone.innerHTML = html;
    const refaire = () => monterChoix(zone);
    const rappels = UI.$("#vj-rappels", zone);
    if (rappels) {
      rappels.onchange = async () => {
        rappels.disabled = true;
        try { await reglerGouts(rappels.checked); } catch (err) { UI.toast(err.message, "err"); }
        refaire();
      };
    }
    brancher(UI.$("#vj-activer", zone), () => activer(true, true), refaire);
    brancher(UI.$("#vj-stop", zone), oublier, refaire);
    for (const b of UI.$$("[data-vj-retirer]", zone)) brancher(b, () => attendre(b.dataset.vjRetirer, false), refaire);
    const offres = UI.$("#vj-offres", zone);
    if (offres) {
      offres.onchange = async () => {
        offres.disabled = true;
        try { await regler(offres.checked); } catch (err) { UI.toast(err.message, "err"); }
        refaire();
      };
    }
  }

  /** Un produit regardé de plus : l'invitation attend le troisième. */
  const dejaNotes = new Set();
  function vu(produitId) {
    if (produitId && !dejaNotes.has(produitId)) { dejaNotes.add(produitId); noter("vu", [produitId]); }
    const n = Number(lire(CLE_VUS)) || 0;
    if (n < VUS_AVANT_INVITATION) ecrire(CLE_VUS, String(n + 1));
  }

  /** L'invitation de l'accueil : pas au premier venu, et pas deux fois dans le mois. */
  async function inviter(zone) {
    if (!zone || (Number(lire(CLE_VUS)) || 0) < VUS_AVANT_INVITATION) return;
    if (Date.now() - (Number(lire(CLE_TAIRE)) || 0) < SILENCE) return;
    if (await etat() !== "inactive" || !zone.isConnected) return;
    carteOffres(zone);
  }
  function carteOffres(zone) {
    zone.innerHTML = '<div class="carte vj-invite"><div class="carte-titre">' + UI.icone("cloche", "ic-sm") +
        " Soyez prévenu des bonnes affaires</div>" +
      '<p class="aide">Offres et nouveautés de BIZZOO, sans créer de compte : une notification par jour au plus, ' +
        "trois par semaine, jamais la nuit.</p>" +
      '<p class="aide">Aussi quand un prix baisse ou que votre panier attend. ' + RETENU + "</p>" +
      '<div class="btn-rangee"><button type="button" class="btn" id="vj-oui">Me prévenir</button>' +
        '<button type="button" class="btn btn-clair" id="vj-non">Plus tard</button></div></div>';
    const fermer = () => { ecrire(CLE_TAIRE, String(Date.now())); zone.innerHTML = ""; };
    UI.$("#vj-non", zone).onclick = fermer;
    brancher(UI.$("#vj-oui", zone), async () => {
      await activer(true, true);
      UI.toast("C'est noté. Vous pouvez changer d'avis dans Notifications.", "ok");
    }, fermer);
  }

  /* ---------- (4.16.0) Le reçu d'une commande payée ----------
     C'est là qu'on a le plus de raisons d'accepter. AVEC UN COMPTE : le
     suivi de la commande, et les offres si on le veut — un seul toucher
     pour tout, un autre pour la commande seule. SANS COMPTE, la base n'a
     personne à prévenir d'une étape : on ne propose que les offres, et on
     ne promet pas le suivi. « Plus tard » vaut pour cette commande. */
  const CLE_RECU = "bizzoo-visiteur-push-recu";
  const compte = () => ({ application: "client", rpc: (n, c) => Compte.rpc(n, c) });

  async function suiviActif() {
    if (pont()) return typeof pont().jetonPush !== "function" || permisAndroid();
    return await PushWeb.etat() !== "inactive";      // active, ou impossible ici : rien à demander
  }
  async function activerSuivi() {
    if (pont()) { await adresse(true); await Push.declarer(); return; }
    await PushWeb.activer(compte());
  }

  async function inviterRecu(zone, commande) {
    if (!zone || !commande || window.BizzooIOS || lire(CLE_RECU) === commande.id) return;
    const finie = (commande.boutiques || []).length &&
      commande.boutiques.every((b) => b.confirme || b.etat === "remise" || b.etat === "annulee");
    if (finie) return;
    const connecte = typeof Compte !== "undefined" && Compte.connecte();
    const demanderSuivi = connecte && !await suiviActif();
    const offres = await etat() === "inactive";
    if (!zone.isConnected) return;
    if (!demanderSuivi) {
      if (offres && Date.now() - (Number(lire(CLE_TAIRE)) || 0) >= SILENCE) carteOffres(zone);
      return;
    }
    zone.innerHTML = '<div class="carte vj-invite"><div class="carte-titre">' + UI.icone("cloche", "ic-sm") +
        " Suivez votre livraison en direct</div>" +
      '<p class="aide">Une notification à chaque étape de votre commande, même l\'application fermée.</p>' +
      '<p class="aide">« Tout accepter » ajoute les offres, les baisses de prix et le rappel de votre panier : ' +
        "une par jour au plus, trois par semaine, jamais la nuit. " + RETENU + "</p>" +
      '<div class="btn-rangee"><button type="button" class="btn" id="vj-tout">Tout accepter</button>' +
        '<button type="button" class="btn btn-clair" id="vj-commande">Seulement ma commande</button>' +
        '<button type="button" class="btn btn-clair" id="vj-plus-tard">Plus tard</button></div></div>';
    /* Le reçu se redessine quand la commande avance : on reprend la place
       du moment, pas celle d'avant. */
    const refaire = () => {
      const ici = UI.$("#re-notif");
      if (ici) { ici.innerHTML = ""; inviterRecu(ici, commande); }
    };
    UI.$("#vj-plus-tard", zone).onclick = () => { ecrire(CLE_RECU, commande.id); refaire(); };
    brancher(UI.$("#vj-tout", zone), async () => {
      await activerSuivi();
      await activer(true, true);
      UI.toast("C'est noté. Vous pouvez changer d'avis dans Notifications.", "ok");
    }, refaire);
    brancher(UI.$("#vj-commande", zone), async () => {
      await activerSuivi();
      ecrire(CLE_RECU, commande.id);                 // ne pas reproposer les offres aussitôt
      ecrire(CLE_TAIRE, String(Date.now()));
      UI.toast("C'est noté : vous serez prévenu à chaque étape.", "ok");
    }, refaire);
  }

  return { etat, demarrer, oublier, vu, recherche, achat, inviter, inviterRecu, monterProduit, monterChoix,
    adresse: () => (moi() || {}).adresse || "" };
})();
