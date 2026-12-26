/* =========================================================
   Campagnes (4.17.0) — écrire à ceux qui acceptent les offres.

   Trois choses sur un écran :
     · composer une notification : à tous, ou à ceux qui ont regardé
       un rayon, avec la page qu'elle ouvre — et COMBIEN de personnes
       la recevront, dit AVANT d'envoyer ;
     · ce que donnent les notifications : envoyées, ouvertes, ventes ;
     · ce que les clients cherchent sans le trouver.

   Les limites (une par jour et par personne, trois par semaine, jamais
   entre 20 h et 8 h) sont tenues par la base, pas ici. Et la base ne
   rend que des nombres : jamais qui a reçu, ouvert ou acheté.
   ========================================================= */
const VueCampagnes = (() => {
  const e = (s) => Utils.echapper(s);
  const nb = (n) => Utils.fmtNombre(Number(n) || 0);
  const PERIODES = [{ jours: 7, nom: "7 jours" }, { jours: 30, nom: "30 jours" }, { jours: 90, nom: "90 jours" }];
  const GENRES = {
    campagne: "Campagnes", panier: "Panier oublié", baisse: "Prix qui baisse",
    recherche: "Produit cherché, arrivé", retour: "Retour en stock",
  };
  const ETATS = { prevue: "Prévue", en_cours: "En cours", finie: "Terminée", arretee: "Arrêtée" };
  const TITRE_MAX = 60, CORPS_MAX = 160;
  let jours = 30;

  const tuile = (valeur, nom) => '<div class="vi-tuile"><strong>' + e(valeur) + "</strong><span>" + e(nom) + "</span></div>";
  const personnes = (n) => nb(n) + (Number(n) > 1 ? " personnes" : " personne");
  const attente = (t) => '<div class="chargement"><span class="chargement-rond"></span>' + e(t) + "</div>";
  const chiffres = (x) =>
    nb(x.envoyees) + (x.envoyees > 1 ? " envoyées" : " envoyée") + " · " +
    nb(x.ouvertes) + (x.ouvertes > 1 ? " ouvertes" : " ouverte") +
      (x.envoyees > 0 ? " (" + Math.round(x.ouvertes / x.envoyees * 100) + " %)" : "") + " · " +
    nb(x.ventes) + (x.ventes > 1 ? " ventes" : " vente") +
      (x.montant > 0 ? " (" + Utils.fmtMontant(x.montant, Store.lireReglages().devise) + ")" : "");

  async function afficher(vue) {
    UI.entete({ titre: "Campagnes", sous: "Écrire à vos clients", retour: true });
    if (!Supabase.estSuper()) {
      vue.innerHTML = UI.vide("cloche", "Réservé au superadministrateur",
        "Seul le superadministrateur envoie des campagnes.");
      return;
    }
    vue.innerHTML =
      '<div class="carte" id="ca-gens">' + attente("Lecture…") + "</div>" +
      '<div id="ca-composer" hidden><button type="button" class="btn" id="ca-nouvelle">' + UI.icone("cloche") + "Nouvelle campagne</button></div>" +
      '<div id="ca-liste"></div>' +
      '<div class="carte"><div class="st-filtres" id="ca-periodes">' +
        PERIODES.map((p) => '<button type="button" class="puce' + (p.jours === jours ? " active" : "") +
          '" data-jours="' + p.jours + '">' + e(p.nom) + "</button>").join("") + "</div></div>" +
      '<div id="ca-resultats"></div>';
    for (const b of UI.$$("[data-jours]", vue)) {
      b.onclick = () => {
        jours = Number(b.dataset.jours);
        for (const x of UI.$$("[data-jours]", vue)) x.classList.toggle("active", x === b);
        resultats(vue);
      };
    }
    UI.$("#ca-nouvelle", vue).onclick = () => composer(vue);
    await Promise.all([resultats(vue), liste(vue)]);
  }

  /* ---------- Les campagnes déjà créées ---------- */
  function htmlCampagne(c) {
    const vivante = c.etat === "en_cours" || c.etat === "prevue";
    return '<div class="sd-ligne" data-campagne="' + e(String(c.id)) + '">' +
      '<div class="sd-ligne-haut"><strong translate="no">' + e(c.titre) + "</strong><span>" + e(ETATS[c.etat] || "") + "</span></div>" +
      '<div class="aide" translate="no">' + e(c.corps) + "</div>" +
      '<div class="aide">' + (c.cible === "categorie"
        ? "Ceux qui ont regardé : " + e(c.categorie || "rayon supprimé") : "Tous ceux qui acceptent les offres") + "</div>" +
      '<div class="aide">' + e(c.etat === "prevue" ? "Part à partir du " + Utils.fmtDateHeure(c.debut_le)
        : "Depuis le " + Utils.fmtDateHeure(c.debut_le)) + "</div>" +
      '<div class="ca-chiffres">' + e(chiffres(c)) + "</div>" +
      (vivante ? '<button type="button" class="btn btn-clair" data-arreter="' + e(String(c.id)) + '">Arrêter</button>' : "") +
    "</div>";
  }
  async function liste(vue) {
    const zone = UI.$("#ca-liste", vue);
    let l;
    try { l = await Store.campagnes(); } catch (_) { return; }     // déjà dit plus haut
    if (!zone.isConnected) return;
    zone.innerHTML = '<div class="carte"><div class="carte-titre">Vos campagnes</div>' +
      (l.length ? l.map(htmlCampagne).join("")
        : '<p class="aide" style="margin:0">Aucune campagne pour le moment.</p>') + "</div>";
    for (const b of UI.$$("[data-arreter]", zone)) {
      b.onclick = async () => {
        if (!(await UI.confirmer({ titre: "Arrêter cette campagne ?", bouton: "Arrêter", danger: true,
          texte: "Ceux qui ne l'ont pas encore reçue ne la recevront pas. Une notification déjà partie ne se reprend pas." }))) return;
        b.disabled = true;
        try { await Store.arreterCampagne(b.dataset.arreter); UI.toast("Campagne arrêtée.", "ok"); }
        catch (err) { UI.toast(err.message, "err"); }
        liste(vue);
      };
    }
  }

  /* ---------- Ce que ça donne ---------- */
  let demande = 0;
  async function resultats(vue) {
    const moi = ++demande;
    const gens = UI.$("#ca-gens", vue), zone = UI.$("#ca-resultats", vue);
    let r;
    try {
      r = await Store.resultatsNotifications(jours);
    } catch (err) {
      if (moi !== demande || !gens.isConnected) return;
      gens.innerHTML = '<p class="aide" style="margin:0">' + e(err.message) +
        " — la base est-elle à jour (supabase/campagnes-visiteurs.sql) ?</p>";
      return;
    }
    if (moi !== demande || !gens.isConnected) return;
    UI.$("#ca-composer", vue).hidden = false;
    gens.innerHTML = '<div class="carte-titre">Qui vous pouvez joindre</div><div class="vi-tuiles">' +
        tuile(nb(r.offres), "acceptent les offres") + tuile(nb(r.rappels), "acceptent les rappels") + "</div>" +
      '<p class="aide" style="margin:10px 0 0">' + (Number(r.offres)
        ? "Une campagne part seulement à ceux qui acceptent les offres."
        : "Personne n'a encore accepté les offres. L'invitation s'affiche dans la boutique après trois produits regardés, " +
          "et sur le reçu d'une commande payée.") + "</p>";
    const genres = r.genres || [], recherches = r.recherches || [];
    zone.innerHTML =
      '<div class="carte" id="ca-genres"><div class="carte-titre">Ce que donnent les notifications</div>' +
        (genres.length
          ? genres.map((g) => '<div class="sd-ligne"><div class="sd-ligne-haut"><strong>' + e(GENRES[g.genre] || "Autre") +
              '</strong></div><div class="ca-chiffres">' + e(chiffres(g)) + "</div></div>").join("") +
            '<p class="aide" style="margin:10px 0 0">Une vente : une commande payée dans les trois jours après l\'ouverture. ' +
              "Montant des articles, sans la livraison.</p>"
          : '<p class="aide" style="margin:0">Aucune notification envoyée sur cette période.</p>') + "</div>" +
      '<div class="carte" id="ca-recherches"><div class="carte-titre">Cherché, mais introuvable</div>' +
        (recherches.length
          ? '<p class="aide">Ce que les clients ont tapé sans rien trouver : de quoi guider vos achats.</p>' +
            recherches.map((x) => '<div class="sd-ligne"><div class="sd-ligne-haut"><strong translate="no">' + e(x.mots) +
              "</strong><span>" + e(nb(x.fois) + " fois") + "</span></div></div>").join("")
          : '<p class="aide" style="margin:0">Aucune recherche sans résultat sur cette période.</p>') + "</div>";
  }

  /* ---------- Composer ---------- */
  async function composer(vue) {
    let categories, boutiques, produits;
    try {
      [categories, boutiques, produits] = await Promise.all([
        Store.listerCategories(), Store.listerBoutiques(), Store.listerProduits({ toutesBoutiques: true })]);
    } catch (err) { UI.toast(err.message, "err"); return; }
    const options = (l) => l.map((x) => '<option value="' + e(x.id) + '">' + e(x.nom) + "</option>").join("");
    const parNom = (a, b) => String(a.nom).localeCompare(String(b.nom), "fr");
    const CHOIX = {
      categorie: options(categories),
      boutique: options(boutiques.filter((b) => b.actif !== false)),
      produit: options(produits.filter((p) => (p.stock > 0 || p.surCommande) && !p.masque).sort(parNom)),
    };
    const corps = UI.ouvrirFeuille("Nouvelle campagne",
      '<div class="champ"><label for="ca-titre">Titre</label>' +
        '<input id="ca-titre" type="text" maxlength="' + TITRE_MAX + '" placeholder="Rentrée : -20 % sur les cartables"></div>' +
      '<div class="champ"><label for="ca-corps">Message</label>' +
        '<textarea id="ca-corps" rows="3" maxlength="' + CORPS_MAX + '"></textarea>' +
        '<div class="aide" id="ca-reste"></div></div>' +
      '<div class="champ"><label for="ca-cible">À qui</label><select id="ca-cible">' +
        '<option value="">Tous ceux qui acceptent les offres</option>' +
        '<optgroup label="Seulement ceux qui ont regardé ce rayon">' + CHOIX.categorie + "</optgroup></select>" +
        '<div class="aide" id="ca-combien" role="status"></div></div>' +
      '<div class="champ"><label for="ca-ouvre">Ce qu\'elle ouvre</label><select id="ca-ouvre">' +
        '<option value="accueil">L\'accueil</option><option value="promos">Les promotions</option>' +
        '<option value="categorie">Un rayon</option><option value="boutique">Une boutique</option>' +
        '<option value="produit">Un produit</option></select></div>' +
      '<div class="champ" id="ca-zone-id" hidden><label for="ca-id">Lequel</label><select id="ca-id"></select></div>' +
      '<div class="champ"><label for="ca-quand">Quand (facultatif)</label><input id="ca-quand" type="datetime-local">' +
        '<div class="aide">Vide : tout de suite. Les envois se font entre 8 h et 20 h, pendant trois jours : ' +
          "qui a déjà reçu sa notification du jour l'aura le lendemain.</div></div>" +
      '<div class="ca-apercu" aria-hidden="true"><strong id="ca-vu-titre" translate="no"></strong><span id="ca-vu-corps" translate="no"></span></div>' +
      '<div class="btn-rangee"><button type="button" class="btn" id="ca-envoyer">' + UI.icone("cloche") + "Envoyer</button></div>");
    const $ = (s) => UI.$(s, corps);
    const net = (s) => $(s).value.replace(/\s+/g, " ").trim();
    let vises = null, tour = 0;

    const relire = () => {
      $("#ca-vu-titre").textContent = net("#ca-titre") || "Le titre";
      $("#ca-vu-corps").textContent = net("#ca-corps") || "Le message";
      $("#ca-reste").textContent = (CORPS_MAX - $("#ca-corps").value.length) + " caractères restants";
    };
    $("#ca-titre").oninput = $("#ca-corps").oninput = relire;
    relire();

    async function compter() {
      const moi = ++tour, cat = $("#ca-cible").value;
      vises = null;
      $("#ca-combien").textContent = "Calcul…";
      try {
        const a = await Store.apercuCampagne(cat);
        if (moi !== tour) return;
        vises = Number(a.vises) || 0;
        $("#ca-combien").textContent = vises
          ? (vises > 1 ? personnes(vises) + " la recevront." : "1 personne la recevra.")
          : "Personne à prévenir pour le moment.";
      } catch (err) { if (moi === tour) $("#ca-combien").textContent = err.message; }
    }
    $("#ca-cible").onchange = compter;
    compter();

    const montrerId = () => {
      const quoi = $("#ca-ouvre").value;
      $("#ca-zone-id").hidden = !CHOIX[quoi];
      $("#ca-id").innerHTML = CHOIX[quoi] || "";
      /* Viser un rayon et ouvrir un rayon : le même, d'office. */
      if (quoi === "categorie" && $("#ca-cible").value) $("#ca-id").value = $("#ca-cible").value;
    };
    $("#ca-ouvre").onchange = montrerId;

    $("#ca-envoyer").onclick = async () => {
      const titre = net("#ca-titre"), message = net("#ca-corps"), ouvre = $("#ca-ouvre").value, quand = $("#ca-quand").value;
      if (titre.length < 3) { UI.toast("Écrivez un titre.", "err"); $("#ca-titre").focus(); return; }
      if (message.length < 3) { UI.toast("Écrivez un message.", "err"); $("#ca-corps").focus(); return; }
      if (CHOIX[ouvre] !== undefined && !$("#ca-id").value) { UI.toast("Choisissez la page à ouvrir.", "err"); return; }
      if (vises === null) { UI.toast("Un instant : on compte encore les personnes à prévenir.", "err"); return; }
      const donnees = { titre, corps: message, categorieId: $("#ca-cible").value, ouvre,
        ouvreId: CHOIX[ouvre] === undefined ? "" : $("#ca-id").value, quand: quand ? new Date(quand).toISOString() : null };
      const bouton = $("#ca-envoyer");
      /* Un second toucher pour partir : une notification ne se reprend pas. */
      if (bouton.dataset.sur !== JSON.stringify(donnees)) {
        bouton.dataset.sur = JSON.stringify(donnees);
        bouton.textContent = vises ? "Confirmer : " + personnes(vises) : "Confirmer : personne pour le moment";
        return;
      }
      bouton.disabled = true;
      try {
        await Store.creerCampagne(donnees);
        UI.fermerFeuille();
        UI.toast(quand ? "Campagne prévue." : "Campagne lancée.", "ok");
        liste(vue);
      } catch (err) { UI.toast(err.message, "err"); bouton.disabled = false; }
    };
  }

  return { afficher };
})();
