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

   Le suivi des COMMANDES n'est pas ici : push.js et pushweb.js, avec le
   compte.
   ========================================================= */
const Visiteur = (() => {
  const CLE = "bizzoo-visiteur-push";        // { cle, adresse, bons_plans, attentes }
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
  const activer = async (bonsPlans) => declarer(await adresse(true), bonsPlans);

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
    const m = moi();
    if (!m) return;
    try {
      if (!pont() && !(PushWeb.possible() && Notification.permission === "granted")) return;
      const ou = await adresse(false);
      if (ou) await declarer(ou);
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
        '<button type="button" class="btn" id="vj-activer">' + UI.icone("cloche") + "Activer</button>";
    } else {
      html += empechement(quoi);
    }
    zone.innerHTML = html;
    const refaire = () => monterChoix(zone);
    brancher(UI.$("#vj-activer", zone), () => activer(true), refaire);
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
  function vu() {
    const n = Number(lire(CLE_VUS)) || 0;
    if (n < VUS_AVANT_INVITATION) ecrire(CLE_VUS, String(n + 1));
  }

  /** L'invitation de l'accueil : pas au premier venu, et pas deux fois dans le mois. */
  async function inviter(zone) {
    if (!zone || (Number(lire(CLE_VUS)) || 0) < VUS_AVANT_INVITATION) return;
    if (Date.now() - (Number(lire(CLE_TAIRE)) || 0) < SILENCE) return;
    if (await etat() !== "inactive" || !zone.isConnected) return;
    zone.innerHTML = '<div class="carte vj-invite"><div class="carte-titre">' + UI.icone("cloche", "ic-sm") +
        " Soyez prévenu des bonnes affaires</div>" +
      '<p class="aide">Offres et nouveautés de BIZZOO, sans créer de compte : une notification par jour au plus, ' +
        "trois par semaine, jamais la nuit.</p>" +
      '<div class="btn-rangee"><button type="button" class="btn" id="vj-oui">Me prévenir</button>' +
        '<button type="button" class="btn btn-clair" id="vj-non">Plus tard</button></div></div>';
    const fermer = () => { ecrire(CLE_TAIRE, String(Date.now())); zone.innerHTML = ""; };
    UI.$("#vj-non", zone).onclick = fermer;
    brancher(UI.$("#vj-oui", zone), async () => {
      await activer(true);
      UI.toast("C'est noté. Vous pouvez changer d'avis dans Notifications.", "ok");
    }, fermer);
  }

  return { etat, demarrer, oublier, vu, inviter, monterProduit, monterChoix,
    adresse: () => (moi() || {}).adresse || "" };
})();
