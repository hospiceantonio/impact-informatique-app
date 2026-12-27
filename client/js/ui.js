/* =========================================================
   UI — briques d'interface : entête avec logo, cartes
   produit, prix, badges, toasts, visionneuse.
   ========================================================= */
const UI = (() => {

  const $ = (sel, base) => (base || document).querySelector(sel);
  const $$ = (sel, base) => Array.from((base || document).querySelectorAll(sel));
  const e = Utils.echapper;

  /* ---------- Le logo : le monogramme, puis le nom ---------- */

  /**
   * LE NOM BIZZOO, écrit et non dessiné : « Bizz » en bleu, « oo » en
   * orange. En texte plutôt qu'en image, il reste net à toutes les
   * tailles, ne pèse rien, et s'affiche sans réseau comme sans fichier.
   *
   * Les deux points qu'il portait dessous sont partis avec la 3.56.1 :
   * le logo, c'est désormais le monogramme devant le nom (« logo() »),
   * et les deux roues orange du B disent ce que disaient les points.
   */
  /* (4.0.0) LE NOM DE LA CHARTE BIZZOO MARKET : « BIZZOO » en capitales
     italiques, « Market » en turquoise dessous, entre deux traits. Toujours
     écrit, pas en image : net à toutes les tailles, rien à charger. */
  function motSymbole(classe) {
    return (
      '<span class="logo-mot' + (classe ? " " + classe : "") + '" aria-label="BIZZOO Market">' +
        '<span class="logo-bizz">BIZZOO</span><span class="logo-oo">Market</span>' +
      "</span>"
    );
  }

  /**
   * La marque : l'icône même de l'application, celle qu'on voit sur
   * l'écran d'accueil du téléphone. Un seul dessin pour les deux —
   * plus de version approchée qui finirait par diverger.
   * Le fichier est déjà gardé hors connexion par le service worker.
   */
  function marque(taille = 40) {
    return (
      '<img class="marque" src="icons/icone-b-192.png" alt="" aria-hidden="true"' +
      ' width="' + taille + '" height="' + taille + '">'
    );
  }

  /**
   * LE LOGO DE BIZZOO : la tuile du B de BIZZOO Market, puis le nom — et sous
   * le nom, le slogan de l'enseigne quand on en passe un. Le slogan
   * appartient au logo : il se cale sous le nom, à droite de la tuile.
   *
   * La tuile vient de « icons/logo-bizzoo-b.png » (4.3.0, le logo B), que
   * tools/make-icons.js tire du logo officiel comme toutes les icônes ; le service worker la garde
   * hors connexion. « classe » passe au nom : « clair » sur un fond bleu.
   */
  function logo(sous, classe) {
    return (
      '<span class="logo' + (sous ? " logo-avec-sous" : "") + '">' +
        '<img class="logo-tuile" src="icons/logo-bizzoo-b.png" alt="" aria-hidden="true"' +
        ' width="40" height="40">' +
        '<span class="logo-textes">' +
          motSymbole(classe) +
          (sous ? '<span class="logo-sous">' + e(sous) + "</span>" : "") +
        "</span>" +
      "</span>"
    );
  }

  /* ---------- Barre supérieure ---------- */

  /* Le panier, toujours à portée. Un panier qu'on ne retrouve pas est
     un panier abandonné : le bouton est donc dans la barre du haut, sur
     tous les écrans, avec le nombre d'articles dessus. Il se retire des
     écrans du panier lui-même — y renvoyer depuis là ne mènerait nulle
     part. */

  /* LE COMPTE EST REMONTÉ DANS LA BARRE DU HAUT, juste avant le panier :
     la barre du bas a pris la recherche, et, dans une boutique, le
     retour à BIZZOO. Il s'allume sur les écrans du compte — ceux que la
     table des routes range sous « /compte », la connexion comprise :
     c'est là qu'il mène un visiteur. */
  function boutonCompte() {
    const ici = document.body.dataset.onglet === "/compte";
    return (
      '<a class="btn-ic btn-compte' + (ici ? " actif" : "") + '" href="#/compte" ' +
        'aria-label="Mon compte"' + (ici ? ' aria-current="page"' : "") + ">" +
        icone("compte") +
      "</a>"
    );
  }

  function boutonPanier() {
    if (/^#\/(panier|commande|mes-commandes)/.test(location.hash)) return "";
    const combien = Panier.nombre();
    return (
      '<a class="btn-ic btn-panier" href="#/panier" aria-label="' +
        (combien ? "Mon panier, " + combien + " article" + (combien > 1 ? "s" : "") : "Mon panier") +
        '">' + icone("sacoche") +
        (combien ? '<span class="panier-pastille">' + (combien > 99 ? "99+" : combien) + "</span>" : "") +
      "</a>"
    );
  }

  /** Rafraîchit la pastille sans redessiner tout l'écran. */
  function majPanier() {
    const zone = $("#topbar .topbar-actions");
    if (!zone) return;
    const ancien = $(".btn-panier", zone);
    const neuf = boutonPanier();
    if (ancien) ancien.outerHTML = neuf;
    else if (neuf) zone.insertAdjacentHTML("beforeend", neuf);
  }

  document.addEventListener("panier:maj", majPanier);

  /* ---------- La cloche des notifications ----------

     ELLE NE PARAÎT QUE POUR QUI A UN COMPTE. Sans compte, il n'y a
     personne à prévenir : la base n'a pas de destinataire, et une
     cloche muette sur tous les écrans ne ferait qu'encombrer une barre
     déjà pleine.

     LE NOMBRE EST DANS L'ÉTIQUETTE, pas seulement dans la pastille :
     un lecteur d'écran annonce « Notifications, 3 non lues », là où
     une pastille seule ne dit rien. */
  function boutonCloche() {
    if (typeof Compte === "undefined" || !Compte.connecte()) return "";
    if (/^#\/notifications/.test(location.hash)) return "";
    const combien = typeof Notifs !== "undefined" ? Notifs.compte() : 0;
    return (
      '<a class="btn-ic btn-cloche" href="#/notifications" aria-label="' +
        (combien ? "Notifications, " + combien + " non lue" + (combien > 1 ? "s" : "")
                 : "Notifications") + '">' + icone("cloche") +
        (combien ? '<span class="panier-pastille">' +
          (combien > 99 ? "99+" : combien) + "</span>" : "") +
      "</a>"
    );
  }

  function majCloche() {
    const zone = $("#topbar .topbar-actions");
    if (!zone) return;
    const ancien = $(".btn-cloche", zone);
    const neuf = boutonCloche();
    if (ancien) ancien.outerHTML = neuf;
    else if (neuf) {
      /* La cloche se pose AVANT le compte et le panier : le panier reste
         le dernier geste de la barre, celui qu'on cherche du pouce, et le
         compte le touche. */
      const suivant = $(".btn-compte", zone) || $(".btn-panier", zone);
      if (suivant) suivant.insertAdjacentHTML("beforebegin", neuf);
      else zone.insertAdjacentHTML("beforeend", neuf);
    }
  }

  document.addEventListener("notifs:maj", majCloche);

  /* UNE IMAGE « DE SECOURS » QUI NE VIENT PAS S'EFFACE : ce qu'elle
     recouvrait — l'icône d'une catégorie — reparaît, au lieu du
     carré d'image cassée. Hors connexion, c'est le cas de toute photo
     que le téléphone n'a jamais vue. L'erreur d'une image ne remonte
     pas jusqu'au document ; on l'attrape donc à la descente (« true »),
     une fois pour tous les écrans, sans attribut « onerror » dans le
     HTML. */
  document.addEventListener("error", (ev) => {
    const cible = ev.target;
    if (cible && cible.tagName === "IMG" && cible.hasAttribute("data-secours")) cible.remove();
  }, true);

  /**
   * La barre du haut. `vignette` pose une pastille à gauche du titre :
   * c'est par elle qu'une boutique met son logo à côté de son nom, pour
   * qu'on sache d'un coup d'œil chez qui l'on est.
   */
  function entete({ titre, sous, retour, accueil, actions, vignette }) {
    const zone = $("#topbar");
    const retourHtml = retour
      ? '<button type="button" class="btn-ic" data-action="retour" aria-label="Retour">' +
        icone("retour") + "</button>"
      : "";
    /* Restent la cloche, le compte et le panier : la cloche et le panier
       changent sans prévenir, il faut les voir sans les chercher ; le
       compte est monté ici depuis la barre du bas. */
    actions = (actions || "") + boutonCloche() + boutonCompte() + boutonPanier();
    const actionsHtml = '<div class="topbar-actions">' + (actions || "") + "</div>";

    /* ---------- L'en-tête d'une boutique ----------

       SUR SA PROPRE LIGNE, et c'est le seul moyen que son nom tienne.
       Sur un téléphone de 390 px, une ligne unique porte le retour, le
       logo, quatre boutons et leurs écarts : il restait cent vingt
       pixels pour le nom, soit « IMP… », et le slogan se pliait sur
       quatre lignes en dessous. Une enseigne réduite à trois lettres
       ne dit plus chez qui l'on est.

       Les boutons montent donc sur la ligne du retour, et l'enseigne
       prend toute la largeur : logo à gauche, nom en entier, slogan
       dessous. Trois lignes courtes, et l'en-tête finit PLUS BAS que
       celui qu'il remplace. */
    if (vignette && !accueil) {
      zone.innerHTML =
        '<div class="topbar-ligne topbar-ligne-outils">' +
          retourHtml +
          '<span class="topbar-vide"></span>' +
          actionsHtml +
        "</div>" +
        '<div class="topbar-enseigne">' +
          vignette +
          '<div class="topbar-enseigne-mots">' +
            "<h1>" + e(titre || "") + "</h1>" +
            (sous ? '<div class="sous">' + e(sous) + "</div>" : "") +
          "</div>" +
        "</div>";
      mesurerEntete();
      return;
    }

    /* ---------- Le slogan de BIZZOO, sous le logo ----------

       DEUX ENDROITS POSSIBLES, JAMAIS LES DEUX. Le bandeau orange
       porte le slogan de la boutique en mode mono-boutique : là, la
       maison ET la boutique sont la même, et l'écrire deux fois serait
       du bégaiement. Sur l'accueil de l'enseigne le bandeau se tait —
       « boutique() » vide son slogan exprès, le slogan d'une boutique
       tromperait sur les autres —, et c'est alors sous le logo que
       BIZZOO parle en son nom. Le second n'apparaît donc que lorsque
       le premier se tait. */
    const sloganBandeau = accueil ? Catalogue.boutique().slogan : "";
    const sloganLogo = accueil && !sloganBandeau ? Catalogue.enseigne().slogan : "";

    zone.innerHTML =
      '<div class="topbar-ligne">' +
        retourHtml +
        (accueil
          ? '<div class="topbar-logo">' + logo(sloganLogo) + "</div>"
          : "<div style='flex:1;min-width:0'>" +
              "<h1>" + e(titre || "") + "</h1>" +
              (sous ? '<div class="sous">' + e(sous) + "</div>" : "") +
            "</div>") +
        actionsHtml +
      "</div>" +
      (sloganBandeau
        ? '<div class="topbar-slogan">' + e(sloganBandeau) + "</div>"
        : "");
    mesurerEntete();
  }

  /* La barre du haut ne fait pas toujours la même hauteur : logo et
     slogan sur l'accueil, titre seul ailleurs, deux lignes quand il y a
     un sous-titre. Ce qui doit se figer juste en dessous — les
     sous-catégories d'un rayon — lit sa hauteur dans « --haut-topbar ». */

  let mesureEnAttente = false;

  function mesurerEntete() {
    if (mesureEnAttente) return;
    mesureEnAttente = true;
    requestAnimationFrame(() => {
      mesureEnAttente = false;
      const zone = $("#topbar");
      if (!zone) return;
      const hauteur = Math.round(zone.getBoundingClientRect().height);
      if (hauteur) document.documentElement.style.setProperty("--haut-topbar", hauteur + "px");
    });
  }

  /* Rotation de l'écran, retour de la barre système, police agrandie… */
  window.addEventListener("resize", mesurerEntete);
  if (window.ResizeObserver) {
    const observateur = new ResizeObserver(mesurerEntete);
    const surveiller = () => {
      const zone = $("#topbar");
      if (zone) observateur.observe(zone);
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", surveiller);
    } else {
      surveiller();
    }
  }

  function icone(nom, classe) {
    return '<svg class="ic' + (classe ? " " + classe : "") + '" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-' + nom + '"/></svg>';
  }

  /* ---------- Toasts ---------- */

  function toast(message, type) {
    const zone = $("#toasts");
    zone.innerHTML = ""; // un seul toast à la fois
    const el = document.createElement("div");
    el.className = "toast" + (type ? " toast-" + type : "");
    el.textContent = message;
    zone.appendChild(el);
    setTimeout(() => {
      el.style.transition = "opacity .25s";
      el.style.opacity = "0";
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  /* ---------- Visionneuse ---------- */

  /* ---------- Visionneuse : galerie plein écran ----------
     On ouvre une photo, on fait défiler toutes celles de
     l'article du bout du doigt, et on grossit celle qu'on
     regarde pour en juger le détail. */

  let photosVisionneuse = [];
  let indexVisionneuse = 0;
  let visionneuseBranchee = false;

  function normaliserPhotos(photos) {
    return (Array.isArray(photos) ? photos : [photos])
      .map((p) => (typeof p === "string" ? { src: p, nom: "" } : { src: p.src, nom: p.nom || "" }))
      .filter((p) => p.src);
  }

  function ouvrirVisionneuse(photos, index) {
    const liste = normaliserPhotos(photos);
    if (!liste.length) return;
    photosVisionneuse = liste;
    indexVisionneuse = Math.min(Math.max(Number(index) || 0, 0), liste.length - 1);

    const piste = $("#visionneuse-piste");
    piste.innerHTML = liste.map((p, i) =>
      '<div class="visionneuse-vue"><img src="' + e(p.src) + '" alt="Photo ' + (i + 1) + '"></div>'
    ).join("");

    const points = $("#visionneuse-points");
    points.innerHTML = liste.length > 1
      ? liste.map((_, i) => '<button type="button" data-vue="' + i + '" aria-label="Photo ' + (i + 1) + '"></button>').join("")
      : "";

    $("#visionneuse").hidden = false;
    document.body.style.overflow = "hidden";
    brancherVisionneuse();
    reinitialiserZoom();

    /* Se placer sur la photo choisie une fois la largeur connue. */
    requestAnimationFrame(() => {
      piste.scrollLeft = indexVisionneuse * piste.clientWidth;
      majVisionneuse();
    });
  }

  function brancherVisionneuse() {
    if (visionneuseBranchee) return;
    visionneuseBranchee = true;

    $("#visionneuse-piste").addEventListener("scroll", Utils.tempo(majVisionneuse, 60), { passive: true });
    $("#visionneuse-points").addEventListener("click", (ev) => {
      const bouton = ev.target.closest("[data-vue]");
      if (bouton) allerAPhoto(Number(bouton.dataset.vue));
    });
    $("#visionneuse-precedent").onclick = () => allerAPhoto(indexVisionneuse - 1);
    $("#visionneuse-suivant").onclick = () => allerAPhoto(indexVisionneuse + 1);
    document.addEventListener("keydown", (ev) => {
      if ($("#visionneuse").hidden) return;
      if (ev.key === "ArrowLeft") allerAPhoto(indexVisionneuse - 1);
      if (ev.key === "ArrowRight") allerAPhoto(indexVisionneuse + 1);
      if (ev.key === "+" || ev.key === "=") basculerZoom();
      if (ev.key === "-") reinitialiserZoom();
    });
    brancherZoom($("#visionneuse-piste"));
  }

  function allerAPhoto(rang) {
    const piste = $("#visionneuse-piste");
    const cible = Math.min(Math.max(rang, 0), photosVisionneuse.length - 1);
    reinitialiserZoom();
    piste.scrollTo({ left: cible * piste.clientWidth, behavior: "smooth" });
  }

  /* ---------- Visionneuse : zoom ----------
     Pincer à deux doigts pour grossir, promener la photo du bout
     du doigt, taper deux fois pour aller et venir entre la vue
     d'ensemble et le détail. À la souris : molette et double-clic,
     et le bouton loupe pour ceux qui ne devinent pas le geste.

     On revient toujours à 1× en changeant de photo : sinon la
     suivante s'ouvrirait déjà agrandie, sur un coin qu'on n'a pas
     choisi. */

  const ZOOM_MAX = 4;
  const ZOOM_TAPE = 2.5;   // ce que donne une double-tape
  let zoom = 1;
  let zoomX = 0;           // décalage de la photo, en pixels d'écran
  let zoomY = 0;
  let pince = null;        // geste à deux doigts en cours
  let glisse = null;       // photo agrandie promenée à un doigt
  let derniereTape = 0;
  let dernierToucher = 0;  // pour ignorer le dblclick fabriqué par le tactile

  const borner = (v, min, max) => Math.min(Math.max(v, min), max);
  const estAgrandie = () => zoom > 1.001;

  function imageActive() {
    return $$("#visionneuse-piste .visionneuse-vue img")[indexVisionneuse] || null;
  }

  /** La photo ne quitte jamais le cadre : on retient ses bords. */
  function retenirZoom() {
    const img = imageActive();
    const piste = $("#visionneuse-piste");
    if (!img || !piste) return;
    const debord = (taille, cadre) => Math.max(0, (taille * zoom - cadre) / 2);
    const x = debord(img.clientWidth, piste.clientWidth);
    const y = debord(img.clientHeight, piste.clientHeight);
    zoomX = borner(zoomX, -x, x);
    zoomY = borner(zoomY, -y, y);
  }

  function appliquerZoom() {
    if (!estAgrandie()) { zoomX = 0; zoomY = 0; }
    retenirZoom();
    const img = imageActive();
    const piste = $("#visionneuse-piste");
    if (img) {
      img.style.transform = estAgrandie()
        ? "translate(" + zoomX + "px," + zoomY + "px) scale(" + zoom + ")"
        : "";
    }
    /* Agrandie, la photo garde le doigt pour elle : on ne passe à
       la suivante qu'une fois revenu à 1×. */
    if (piste) piste.classList.toggle("figee", estAgrandie());
    marquerBoutonZoom();
  }

  function marquerBoutonZoom() {
    const bouton = $("#visionneuse-zoom");
    if (!bouton) return;
    bouton.classList.toggle("actif", estAgrandie());
    bouton.setAttribute("aria-label", estAgrandie() ? "Revenir à la taille normale" : "Agrandir la photo");
  }

  function reinitialiserZoom() {
    zoom = 1;
    zoomX = 0;
    zoomY = 0;
    pince = null;
    glisse = null;
    for (const img of $$("#visionneuse-piste .visionneuse-vue img")) img.style.transform = "";
    const piste = $("#visionneuse-piste");
    if (piste) piste.classList.remove("figee", "pincee");
    marquerBoutonZoom();
  }

  /** Grossit autour d'un point de l'écran : ce qu'on vise ne bouge pas. */
  function zoomerVers(niveau, versX, versY) {
    const piste = $("#visionneuse-piste");
    if (!piste) return;
    const cadre = piste.getBoundingClientRect();
    const centreX = cadre.left + cadre.width / 2 + zoomX;
    const centreY = cadre.top + cadre.height / 2 + zoomY;
    const cible = borner(niveau, 1, ZOOM_MAX);
    const rapport = cible / (zoom || 1);
    zoomX += (versX - centreX) * (1 - rapport);
    zoomY += (versY - centreY) * (1 - rapport);
    zoom = cible;
    appliquerZoom();
  }

  /** Le bouton loupe et la double-tape : agrandir, ou tout remettre. */
  function basculerZoom(versX, versY) {
    const piste = $("#visionneuse-piste");
    if (!piste) return;
    if (estAgrandie()) { reinitialiserZoom(); return; }
    const cadre = piste.getBoundingClientRect();
    zoomerVers(ZOOM_TAPE,
      versX == null ? cadre.left + cadre.width / 2 : versX,
      versY == null ? cadre.top + cadre.height / 2 : versY);
  }

  const ecartDoigts = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;

  function brancherZoom(piste) {
    piste.addEventListener("touchstart", (ev) => {
      piste.classList.add("pincee"); // pas d'animation pendant le geste
      if (ev.touches.length === 2) {
        pince = {
          ecart: ecartDoigts(ev.touches[0], ev.touches[1]),
          depart: zoom,
          x: (ev.touches[0].clientX + ev.touches[1].clientX) / 2,
          y: (ev.touches[0].clientY + ev.touches[1].clientY) / 2,
        };
        glisse = null;
        ev.preventDefault();
      } else if (ev.touches.length === 1) {
        const t = ev.touches[0];
        glisse = { x: t.clientX, y: t.clientY, xDepart: t.clientX, yDepart: t.clientY, bouge: false };
      }
    }, { passive: false });

    piste.addEventListener("touchmove", (ev) => {
      if (pince && ev.touches.length === 2) {
        const ecart = ecartDoigts(ev.touches[0], ev.touches[1]);
        const x = (ev.touches[0].clientX + ev.touches[1].clientX) / 2;
        const y = (ev.touches[0].clientY + ev.touches[1].clientY) / 2;
        zoomerVers(pince.depart * (ecart / pince.ecart), x, y);
        zoomX += x - pince.x;   // et la photo suit les deux doigts
        zoomY += y - pince.y;
        pince.x = x;
        pince.y = y;
        appliquerZoom();
        ev.preventDefault();
        return;
      }
      if (!glisse || ev.touches.length !== 1) return;
      const doigt = ev.touches[0];
      const dx = doigt.clientX - glisse.x;
      const dy = doigt.clientY - glisse.y;
      /* Depuis le point de départ, sinon un déplacement lent — quelques
         pixels par image — passerait pour une tape. */
      if (Math.abs(doigt.clientX - glisse.xDepart) > 6 ||
          Math.abs(doigt.clientY - glisse.yDepart) > 6) glisse.bouge = true;
      if (!estAgrandie()) return;  // à 1×, le doigt fait défiler la galerie
      zoomX += dx;
      zoomY += dy;
      glisse.x = doigt.clientX;
      glisse.y = doigt.clientY;
      appliquerZoom();
      ev.preventDefault();
    }, { passive: false });

    piste.addEventListener("touchend", (ev) => {
      dernierToucher = Date.now();
      const tape = !pince && glisse && !glisse.bouge && ev.touches.length === 0;
      const doigt = ev.changedTouches && ev.changedTouches[0];
      if (ev.touches.length === 0) {
        pince = null;
        glisse = null;
        piste.classList.remove("pincee");
      }
      if (!tape || !doigt) return;
      const maintenant = Date.now();
      if (maintenant - derniereTape < 320) {
        derniereTape = 0;
        basculerZoom(doigt.clientX, doigt.clientY);
      } else {
        derniereTape = maintenant;
      }
    }, { passive: false });

    /* Un appel, un volet de notifications : le système reprend les
       doigts sans jamais envoyer de touchend. Sans ceci, le geste
       resterait ouvert et le prochain déplacement partirait de
       travers. */
    piste.addEventListener("touchcancel", () => {
      pince = null;
      glisse = null;
      derniereTape = 0;
      piste.classList.remove("pincee");
    }, { passive: true });

    /* À la souris. */
    piste.addEventListener("wheel", (ev) => {
      if ($("#visionneuse").hidden) return;
      ev.preventDefault();
      zoomerVers(zoom * (ev.deltaY < 0 ? 1.18 : 1 / 1.18), ev.clientX, ev.clientY);
    }, { passive: false });
    /* Une double-tape sur l'écran fabrique aussi un dblclick : sans ce
       garde-fou, le doigt agrandirait puis réduirait aussitôt, et la
       double-tape ne ferait rien du tout. */
    piste.addEventListener("dblclick", (ev) => {
      if (Date.now() - dernierToucher < 700) return;
      basculerZoom(ev.clientX, ev.clientY);
    });

    const bouton = $("#visionneuse-zoom");
    if (bouton) bouton.onclick = () => basculerZoom();
  }

  /** Met à jour points, compteur et flèches selon la photo affichée. */
  function majVisionneuse() {
    const piste = $("#visionneuse-piste");
    if (!piste || !piste.clientWidth) return;
    const total = photosVisionneuse.length;
    const avant = indexVisionneuse;
    indexVisionneuse = Math.min(Math.round(piste.scrollLeft / piste.clientWidth), Math.max(0, total - 1));
    /* Photo suivante : on repart de la vue d'ensemble. */
    if (indexVisionneuse !== avant) reinitialiserZoom();

    for (const point of $$("#visionneuse-points [data-vue]")) {
      point.classList.toggle("actif", Number(point.dataset.vue) === indexVisionneuse);
    }
    const compteur = $("#visionneuse-compteur");
    if (compteur) compteur.textContent = total > 1 ? (indexVisionneuse + 1) + " / " + total : "";

    const precedent = $("#visionneuse-precedent");
    const suivant = $("#visionneuse-suivant");
    if (precedent) precedent.hidden = total < 2 || indexVisionneuse === 0;
    if (suivant) suivant.hidden = total < 2 || indexVisionneuse === total - 1;

    const telecharger = $("#visionneuse-telecharger");
    if (telecharger) telecharger.hidden = !(photosVisionneuse[indexVisionneuse] || {}).nom;
  }

  function fermerVisionneuse() {
    const visionneuse = $("#visionneuse");
    if (!visionneuse || visionneuse.hidden) return;
    visionneuse.hidden = true;
    reinitialiserZoom();
    $("#visionneuse-piste").innerHTML = "";
    photosVisionneuse = [];
    indexVisionneuse = 0;
    document.body.style.overflow = "";
  }

  const photoVisionneuse = () => photosVisionneuse[indexVisionneuse] || null;

  /* ---------- Icônes de catégories ---------- */

  const ICONES_CATEGORIES = [
    [/portable|laptop|ordinateur/, "portable"],
    [/bureau|tour|unite|serveur/, "bureau"],
    [/imprimante|scanner|photocop|multifonction/, "imprimante"],
    [/encre|cartouche|consommable/, "goutte"],
    [/toner|laser/, "goutte"],
    [/papier|rame/, "boite"],
    [/souris|clavier|accessoire/, "souris"],
    [/casque|audio|son|enceinte/, "casque"],
    [/sacoche|sac/, "sacoche"],
    [/cle|usb|stockage/, "usb"],
    [/disque|ssd|memoire|carte/, "disque"],
    [/reseau|wifi|routeur|internet/, "wifi"],
    [/cable|adaptateur|connectique|chargeur/, "cable"],
    [/onduleur|energie|batterie|solaire/, "energie"],
    [/telephone|tablette|mobile|smartphone/, "telephone"],
    [/ecran|moniteur|tele|tv|projecteur/, "ecran"],
  ];

  function iconeCategorie(nom) {
    const t = Utils.sansAccent(nom);
    for (const [motif, ic] of ICONES_CATEGORIES) {
      if (motif.test(t)) return ic;
    }
    return "boite";
  }

  /* ---------- Les icônes des catégories de BIZZOO ----------
     Celles des trois planches choisies par l'enseigne (3.56), reprises
     telles quelles : « img/pictos/<nom>.png », dans l'application, donc
     affichées sans réseau. La colonne « icone » de la base dit laquelle.

     UNE ICÔNE QUI N'EN FAIT PAS PARTIE — choisie avec une admin d'avant
     la 3.56 — garde son dessin d'un trait, en bleu nuit : jamais une
     tuile vide. */
  const PICTOS = [
    "informatique", "electromenager", "energie", "securite", "telephones",
    "bebe-enfant", "livres-education", "formation", "maison-deco", "jardinage",
    "bricolage", "immobilier", "auto-moto", "transport", "mode", "bijoux",
    "beaute", "sante", "alimentation", "restauration", "agriculture",
    "tracteur", "animaux", "sport-loisirs", "musique", "artisanat", "cadeau",
    "evenementiel", "bureau", "materiel-pro", "imprimante", "grossistes",
    "cartons", "services"];

  function picto(nom) {
    const cle = String(nom || "categories");
    if (PICTOS.includes(cle)) {
      return '<img class="picto" src="img/pictos/' + cle + '.png" alt="" draggable="false">';
    }
    /* Ni icône de l'image ni dessin d'un trait connu : les rayons. */
    return icone(document.getElementById("i-" + cle) ? e(cle) : "categories");
  }

  /* LA TUILE D'UNE CATÉGORIE : son icône, et la photo par-dessus quand
     l'enseigne en a posé une. Tant qu'elle charge, et si elle ne vient
     pas (hors connexion), c'est l'icône qu'on voit. La même sur
     l'accueil et sur l'écran « Catégories » : `classe` dit laquelle. */
  function vignetteCategorie(c, classe) {
    return '<span class="' + classe + '">' + picto(c.icone) +
      (c.image ? '<img src="' + e(c.image) + '" alt="" loading="lazy" data-secours>' : "") +
      "</span>";
  }

  /* ---------- Prix & badges ---------- */

  function prixHtml(p, options) {
    const o = options || {};
    /* La devise du produit, pas celle de l'écran : un résultat de
       recherche peut venir d'une boutique qui compte autrement. */
    const devise = Catalogue.deviseDe(p);
    /* Prix revendeur, ou prix publics si le revendeur l'a choisi (3.59.0). */
    const vu = Catalogue.prixVu(p);
    const remise = Utils.remisePourcent(vu.ancienPrix, vu.prix);
    /* Un revendeur voit ce qu'il gagne : son prix, et celui de la
       vitrine barré à côté. Ce n'est pas une promotion — c'est son
       tarif, et il ne s'arrêtera pas dimanche soir. */
    const vitrine = vu.revendeur && p.prixPublic > p.prix ? p.prixPublic : null;
    return (
      /* (4.1.0) EN PROMOTION, LE PRIX PASSE AU ROUGE, l'ancien barré à côté,
         comme les maquettes BIZZOO Market. Le prix revendeur, lui, n'est
         pas une promotion : il garde la couleur des prix. */
      '<span class="prix' + (o.grand ? " prix-grand" : "") + (remise !== null ? " prix-promo" : "") + '">' +
        '<span class="prix-actuel">' + e(Utils.fmtMontant(vu.prix, devise)) + "</span>" +
        (remise !== null
          ? ' <s class="prix-ancien">' + e(Utils.fmtMontant(vu.ancienPrix, devise)) + "</s>"
          : "") +
        (vitrine !== null
          ? ' <s class="prix-ancien">' + e(Utils.fmtMontant(vitrine, devise)) + "</s>"
          : "") +
      "</span>"
    );
  }

  /* ---------- Les étoiles ----------

     Cinq étoiles, pleines jusqu'à la note. On ARRONDIT au demi le plus
     proche pour le dessin, mais le chiffre écrit à côté reste le vrai :
     une note de 4,2 ne doit pas se lire « 4 » — c'est le chiffre qu'on
     compare d'un produit à l'autre, pas le dessin. */

  function etoiles(note, options) {
    const o = options || {};
    const n = Number(note);
    if (!isFinite(n) || n <= 0) return "";
    const pleines = Math.round(n);
    let dessin = "";
    for (let i = 1; i <= 5; i++) {
      dessin += '<span class="et' + (i <= pleines ? " et-pleine" : "") + '">' +
        icone("etoile", "ic-sm") + "</span>";
    }
    return (
      '<span class="etoiles' + (o.grand ? " etoiles-grand" : "") + '">' +
        dessin +
        (o.chiffre === false ? "" :
          '<span class="etoiles-note">' + e(n.toFixed(1).replace(".", ",")) + "</span>") +
        (o.combien
          ? '<span class="etoiles-combien">(' + o.combien + ")</span>"
          : "") +
      "</span>"
    );
  }

  /**
   * LA NOTE DE LA DA : UNE étoile orange, le chiffre, le nombre d'avis —
   * « ★ 4,7 (320 avis) ». Cinq étoiles dessinées disent la même chose
   * en prenant trois fois la place, et sur une ligne de liste c'est le
   * nom de la boutique qu'elles poussent dehors.
   * Rien du tout tant qu'il n'y a pas d'avis : une note sans avis ne
   * veut rien dire.
   */
  function noteCourte(cible) {
    if (!cible || !cible.nbAvis) return "";
    const n = Number(cible.note);
    if (!isFinite(n) || n <= 0) return "";
    return (
      '<span class="note-courte">' + icone("etoile", "ic-sm") +
        "<strong>" + e(n.toFixed(1).replace(".", ",")) + "</strong>" +
        /* « 1 200 », avec l'espace des prix : la même règle partout. */
        "<span>(" + e(Utils.fmtNombre(cible.nbAvis)) + " avis)</span>" +
      "</span>"
    );
  }

  /** La note d'un produit ou d'une boutique, ou rien du tout. */
  function noteHtml(cible, options) {
    if (!cible || !cible.nbAvis) return "";
    return etoiles(cible.note, Object.assign({ combien: cible.nbAvis }, options || {}));
  }

  function badgesProduit(p) {
    const vu = Catalogue.prixVu(p);
    const remise = Utils.remisePourcent(vu.ancienPrix, vu.prix);
    let html = "";
    if (vu.revendeur) {
      html += '<span class="badge badge-revendeur">' + icone("magasin", "ic-sm") +
        "Prix revendeur</span>";
    }
    if (Catalogue.enVenteFlash(p)) {
      html += '<span class="badge badge-flash">' + icone("energie", "ic-sm") + "Flash</span>";
    }
    if (remise !== null) html += '<span class="badge badge-promo">-' + remise + " %</span>";
    const etat = Catalogue.statut(p);
    /* Un produit qui arrive dit quand : c'est ce que le client veut savoir. */
    const nom = etat === "approvisionnement"
      ? "Arrive " + Utils.delaiEnMots(Catalogue.joursAppro(p))
      : Catalogue.STATUTS[etat].nom;
    html += '<span class="badge ' + Catalogue.STATUTS[etat].classe + '">' +
      Utils.echapper(nom) + "</span>";
    return html;
  }

  /** Pastille « vidéo » posée sur la photo d'une carte. */
  function pastilleVideo(p) {
    return p && p.video ? '<span class="pastille-video">' + icone("video", "ic-sm") + "</span>" : "";
  }

  /** Image principale d'un produit, ou pastille logo si aucune photo. */
  function imageProduit(p, classe) {
    const src = Catalogue.imagePrincipale(p);
    if (src) {
      return '<img class="' + classe + '" src="' + e(src) + '" alt="' + e(p.nom) + '" loading="lazy">';
    }
    return '<span class="' + classe + ' img-absente">' + marque(46) + "</span>";
  }

  /* ---------- Cartes produit ---------- */

  /** Carte pour les grilles à 2 colonnes. */
  /* ---------- Le cœur ----------

     UN BOUTON POSÉ SUR UN LIEN. La carte d'un produit est un lien vers
     sa fiche ; le cœur vit dedans. Sans « preventDefault », le toucher
     ouvrirait la fiche et le favori se perdrait en route — d'où
     l'écouteur unique posé plus bas, qui intercepte le clic avant que
     le lien ne l'emporte.

     ET IL S'AFFICHE POUR TOUT LE MONDE, connecté ou non. Le cacher aux
     visiteurs reviendrait à ne jamais leur dire que cela existe ; le
     toucher sans compte les mène à la connexion, avec la raison. */
  function coeur(id, classe) {
    const garde = typeof Favoris !== "undefined" && Favoris.aProduit(id);
    return (
      '<button type="button" class="coeur' + (garde ? " coeur-plein" : "") +
        (classe ? " " + classe : "") + '" data-coeur="' + e(id) + '" ' +
        'aria-pressed="' + (garde ? "true" : "false") + '" ' +
        'aria-label="' + (garde ? "Retirer des favoris" : "Mettre de côté") + '">' +
        icone("coeur") +
      "</button>"
    );
  }

  /* Un seul écouteur pour toute l'application : les cartes se
     redessinent sans arrêt, et en rebrancher une par une laisserait
     tôt ou tard un cœur mort sur un écran. */
  document.addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-coeur]");
    if (!b) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (!Compte.connecte()) {
      toast("Connectez-vous pour garder vos favoris");
      location.hash = "#/connexion";
      return;
    }
    b.disabled = true;
    try {
      const garde = await Favoris.basculerProduit(b.dataset.coeur);
      /* On repeint CE cœur tout de suite. Les autres — la même fiche
         ouverte ailleurs à l'écran — suivent par « surChangement ». */
      b.classList.toggle("coeur-plein", garde);
      b.setAttribute("aria-pressed", garde ? "true" : "false");
      b.setAttribute("aria-label", garde ? "Retirer des favoris" : "Mettre de côté");
      toast(garde ? "Mis de côté" : "Retiré des favoris");
    } catch (e2) {
      toast(e2.message || "Impossible pour l'instant.", "erreur");
    }
    b.disabled = false;
  });

  /* `options.boutique` : dire d'où vient le produit. La recherche
     traverse toute l'enseigne — sans ce nom, on ne saurait pas chez
     qui aller le chercher. */
  function carteProduit(p, options) {
    const o = options || {};
    const sc = Catalogue.sousCategorie(p.categorieId, p.sousCategorieId);
    const cat = Catalogue.categorie(p.categorieId);
    const bou = o.boutique ? Catalogue.boutiqueDuProduit(p) : null;
    /* (3.79.0) Boutique (ou vendeur) fermée : le produit reste en vitrine,
       grisé, avec l'heure de réouverture. */
    const ferme = Catalogue.fermeture ? Catalogue.fermeture(p) : null;
    return (
      '<a class="p-carte' + (ferme ? " p-ferme" : "") + '" href="#/produit/' + e(p.id) + '">' +
        '<span class="p-carte-img">' +
          imageProduit(p, "p-carte-photo") +
          '<span class="p-carte-badges">' + badgesProduit(p) + "</span>" +
          (ferme ? '<span class="p-ferme-badge">' + icone("horloge", "ic-sm") + motFermeture(ferme) + "</span>" : "") +
          pastilleVideo(p) +
          coeur(p.id) +
        "</span>" +
        '<span class="p-carte-corps">' +
          (bou
            ? '<span class="p-carte-boutique">' + icone("magasin", "ic-sm") +
                "<span>" + e(bou.nom) + "</span></span>"
            : "") +
          '<span class="p-carte-nom">' + e(p.nom) + "</span>" +
          /* Le code, sous le nom et avant le prix : c'est par lui qu'un
             client désigne un article sans se tromper. */
          (p.code ? '<span class="p-carte-code">Code ' + e(p.code) + "</span>" : "") +
          /* Les étoiles sans le chiffre : sur une carte, le dessin suffit
             à comparer d'un coup d'œil, et le chiffre exact attend sur la
             fiche. Un produit sans avis n'affiche rien — mieux vaut rien
             que cinq étoiles vides, qui se lisent « mal noté ». */
          noteHtml(p, { chiffre: false }) +
          prixHtml(p) +
          '<span class="p-carte-cat">' + e(sc ? sc.nom : (cat ? cat.nom : "")) + "</span>" +
        "</span>" +
        boutonAjout(p, ferme) +
      "</a>"
    );
  }

  /* ---------- Le « + » des cartes (4.1.0) ----------
     AJOUTER SANS OUVRIR LA FICHE, comme les maquettes BIZZOO Market.
     Seulement quand la fiche n'aurait rien de plus à demander :
       - pas pour un produit en rupture, ni chez une boutique fermée —
         la fiche, elle, n'a pas de bouton non plus ;
       - un produit à ACCOMPAGNEMENTS (3.80.0) garde son « + », mais il
         ouvre la fiche : c'est là qu'on choisit son riz ou son piment.
     Un bouton dans un lien, comme le cœur : l'écouteur unique, plus bas,
     l'intercepte avant que le lien n'ouvre la fiche. */
  function boutonAjout(p, ferme) {
    if (ferme || Catalogue.statut(p) === "rupture") return "";
    const choix = (p.accompagnements || []).length > 0;
    return '<button type="button" class="p-ajout"' + (choix ? "" : ' data-ajout="' + e(p.id) + '"') +
      ' aria-label="' + (choix ? "Choisir et ajouter au panier" : "Ajouter au panier") + '">' +
      icone("plus") + "</button>";
  }

  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-ajout]");
    if (!b) return;
    ev.preventDefault();
    ev.stopPropagation();
    const p = Catalogue.produit(b.dataset.ajout);
    if (!p) return;
    const r = Panier.ajouter(p.id, 1, {});
    if (r.plein) {
      toast("Votre panier est plein (" + Panier.MAX_ARTICLES + " produits différents)", "err");
      return;
    }
    if (!r.ajoute) {
      /* Le stock compte ce qui est déjà dans le panier : la base
         refuserait la commande au moment de payer. */
      toast(Panier.limiteParClient(Catalogue.produit(p.id)) ? "Limité à " + r.plafond + " par client"
        : r.plafond > 0
        ? "Vous avez déjà les " + r.plafond + " pièce" + (r.plafond > 1 ? "s" : "") + " en stock dans votre panier"
        : "Ce produit n'est plus en stock", "err");
      return;
    }
    if (typeof Pixel !== "undefined") Pixel.ajoutPanier(p, 1, Catalogue.deviseDe(p));
    if (typeof Audience !== "undefined") Audience.panier();
    toast("Ajouté au panier", "ok");
    /* Un petit signe sur le bouton lui-même : le toast est en bas de
       l'écran, le pouce est ici. */
    b.classList.remove("p-ajout-fait");
    void b.offsetWidth;
    b.classList.add("p-ajout-fait");
  });

  /* (4.4.0) TROIS PAR RANGÉE SUR UN TÉLÉPHONE (sous 560 px, comme la
     feuille de style), deux ou quatre ailleurs. Les listes qui comptent
     leurs cartes s'en servent pour finir sur une rangée pleine : huit
     cartes à trois de front laisseraient un trou en bas à droite. */
  const troisParRangee = () =>
    !!(window.matchMedia && window.matchMedia("(max-width:559px)").matches);
  /** Un nombre de cartes arrondi à des rangées pleines : 8 → 9 à trois de front. */
  const rangeesPleines = (n) => (troisParRangee() ? Math.ceil(n / 3) * 3 : n);

  function grilleProduits(liste, options) {
    if (!liste.length) return "";
    return '<div class="p-grille">' + liste.map((p) => carteProduit(p, options)).join("") + "</div>";
  }

  /** Petite carte pour les rangées horizontales (nouveautés, similaires). */
  function carteProduitMini(p) {
    const ferme = Catalogue.fermeture ? Catalogue.fermeture(p) : null;
    return (
      '<a class="p-mini' + (ferme ? " p-ferme" : "") + '" href="#/produit/' + e(p.id) + '">' +
        '<span class="p-mini-img">' +
          imageProduit(p, "p-mini-photo") +
          '<span class="p-carte-badges">' + badgesProduit(p) + "</span>" +
          (ferme ? '<span class="p-ferme-badge">' + icone("horloge", "ic-sm") + motFermeture(ferme) + "</span>" : "") +
          pastilleVideo(p) +
        "</span>" +
        '<span class="p-mini-nom">' + e(p.nom) + "</span>" +
        (p.code ? '<span class="p-carte-code">Code ' + e(p.code) + "</span>" : "") +
        noteHtml(p, { chiffre: false }) +
        prixHtml(p) +
      "</a>"
    );
  }

  function rangeeProduits(liste) {
    if (!liste.length) return "";
    return '<div class="p-rangee">' + liste.map(carteProduitMini).join("") + "</div>";
  }

  /* ---------- Divers ---------- */

  function titreSection(titre, lien, texteLien, id) {
    return (
      '<div class="section-titre"' + (id ? ' id="' + e(id) + '"' : "") + ">" +
        "<h2>" + e(titre) + "</h2>" +
        (lien ? '<a class="section-lien" href="' + e(lien) + '">' + e(texteLien || "Tout voir") + " " + icone("chevron", "ic-sm") + "</a>" : "") +
      "</div>"
    );
  }

  /* ---------- La barre de recherche de la DA ----------
     Une pilule claire, la loupe à gauche. SUR L'ACCUEIL CE N'EST PAS UN
     CHAMP, c'est une porte : on y tape, elle mène à l'écran de
     recherche, qui a sa propre zone de saisie et ses résultats. Un vrai
     champ ici ferait lever le clavier sur l'accueil, et le client
     taperait sans rien voir s'afficher dessous. */
  /* (4.1.0) LA LOUPE DANS UN BOUTON TURQUOISE, à droite, comme les
     maquettes BIZZOO Market : la pilule dit où l'on tape, le bouton dit
     qu'on y va. C'est toujours un seul lien — toucher le texte ou la
     loupe mène au même écran. */
  function recherchePilule(texte, lien) {
    return (
      '<a class="recherche-pilule" href="' + e(lien || "#/recherche") + '">' +
        "<span>" + e(texte) + "</span>" +
        '<i class="recherche-pilule-loupe" aria-hidden="true">' + icone("recherche", "ic-sm") + "</i>" +
      "</a>"
    );
  }

  /* ---------- La loupe, ailleurs que sur l'accueil ----------
     La recherche n'est plus un onglet : sur l'accueil, c'est la pilule ;
     partout où l'on parcourt des produits ou des boutiques, c'est cette
     loupe, en tête d'écran. Elle manquait dans une catégorie : entré par
     un rond de l'accueil, on ne pouvait plus chercher qu'en y revenant.
     Une seule fonction, pour qu'aucun écran ne l'oublie plus. */
  function boutonRecherche() {
    return '<a class="btn-ic" href="#/recherche" aria-label="Rechercher un produit">' +
      icone("recherche") + "</a>";
  }

  function boutonPartager(id) {
    return '<button type="button" class="btn-ic" id="' + id + '" aria-label="Partager">' +
      icone("partager") + "</button>";
  }

  /* ---------- Partager un lien ----------
     Le partage du téléphone d'abord : l'application Android a le sien
     (le pont), le navigateur le sien quand il en a. Sinon, une petite
     feuille : WhatsApp, ou copier le lien. */
  async function partager({ titre, texte, lien }) {
    const message = (texte ? texte + "\n" : "") + lien;
    const pont = typeof AndroidPont !== "undefined" ? AndroidPont : null;
    if (pont && typeof pont.partager === "function") {
      try { pont.partager(titre || "BIZZOO", message); return; } catch (_) { /* le navigateur */ }
    }
    if (navigator.share) {
      try { await navigator.share({ title: titre || "BIZZOO", text: texte || "", url: lien }); return; }
      catch (err) { if (err && err.name === "AbortError") return; }
    }
    feuillePartage(titre, message, lien);
  }

  function feuillePartage(titre, message, lien) {
    const ancienne = document.getElementById("feuille-partage");
    if (ancienne) ancienne.remove();
    const f = document.createElement("div");
    f.id = "feuille-partage";
    f.className = "feuille-partage";
    f.innerHTML =
      '<div class="feuille-partage-fond" data-fermer></div>' +
      '<div class="feuille-partage-corps" role="dialog" aria-label="Partager">' +
        '<div class="carte-titre">' + Utils.echapper(titre || "Partager") + "</div>" +
        '<input class="feuille-partage-lien" type="text" readonly value="' + Utils.echapper(lien) + '">' +
        '<div class="btn-rangee">' +
          '<a class="btn btn-wa" target="_blank" rel="noopener" href="' +
            Utils.echapper("https://wa.me/?text=" + encodeURIComponent(message)) + '">' +
            icone("whatsapp") + "WhatsApp</a>" +
          '<button type="button" class="btn btn-clair" id="feuille-partage-copier">Copier le lien</button>' +
        "</div>" +
        '<button type="button" class="lien-texte feuille-partage-fermer" data-fermer>Fermer</button>' +
      "</div>";
    document.body.appendChild(f);
    for (const el of f.querySelectorAll("[data-fermer]")) el.onclick = () => f.remove();
    f.querySelector("#feuille-partage-copier").onclick = async () => {
      const champ = f.querySelector(".feuille-partage-lien");
      try {
        await navigator.clipboard.writeText(lien);
      } catch (_) {
        champ.select();
        try { document.execCommand("copy"); } catch (__) { /* le lien reste sélectionné */ }
      }
      toast("Lien copié", "ok");
    };
  }

  /* ---------- L'action du bas d'un écran de parcours ----------
     « Ajouter au panier », « Passer la commande », « Payer » : fixée au
     bas de l'écran, à la place de la barre d'onglets que ces écrans
     n'ont pas. L'écran suivant la retire (voir le routeur) : une action
     ne survit pas à l'écran qui l'a posée. */
  function barreAction(html) {
    retirerAction();
    const barre = document.createElement("div");
    barre.className = "barre-action";
    barre.id = "barre-action";
    barre.innerHTML = '<div class="barre-action-dedans">' + html + "</div>";
    document.body.appendChild(barre);
    document.body.classList.add("avec-action");
    return barre;
  }

  function retirerAction() {
    const ancienne = document.getElementById("barre-action");
    if (ancienne) ancienne.remove();
    document.body.classList.remove("avec-action");
  }

  function vide(icon, titre, note, bouton) {
    return (
      '<div class="vide">' + icone(icon) +
        "<p>" + e(titre) + "</p>" +
        (note ? "<small>" + e(note) + "</small>" : "") +
        (bouton || "") +
      "</div>"
    );
  }

  /**
   * Le bandeau « vous êtes dans telle boutique », posé en haut des
   * écrans qui ne parlent que d'elle. Il ramène aux autres boutiques.
   */
  /**
   * Une ligne de rayon, partagée par l'accueil de l'enseigne et
   * l'onglet Catégories : le nom du rayon, ce qui le décrit dessous —
   * la boutique qui le tient, ou à défaut ses sous-catégories — et
   * combien de produits s'y trouvent.
   *
   * Le lien mène droit au rayon : la boutique se règle toute seule en
   * chemin, par le mécanisme qui sert déjà aux liens partagés.
   */
  /**
   * Une ligne de la liste « Catégories » : pastille ronde, nom,
   * chevron. La pastille porte l'icône ET LA COULEUR que l'enseigne a
   * choisies — c'est elle qu'on reconnaît d'un écran à l'autre, et
   * c'est pour cela qu'elle vient de la base et non d'une devinette
   * sur le nom.
   */
  /* UNE LIGNE DE LA DA : la pastille, le nom, le chevron — et rien
     d'autre. Le sous-titre d'avant (les rayons, ou « Bientôt des
     articles ici ») et le compteur doublaient la hauteur de la liste :
     huit catégories ne tenaient plus sur un écran. La recherche, elle,
     regarde toujours les rayons (voir categories.js).

     LA PASTILLE EST LA TUILE DE L'ACCUEIL, EN PETIT : même fond, même
     icône. La couleur de la catégorie n'y entre plus — sur l'image
     choisie par l'enseigne, toutes les tuiles ont le même fond. */
  function ligneRayon(r) {
    return (
      '<a class="carte cat-ligne" href="#/categorie/' + e(r.categorie.id) + '">' +
        vignetteCategorie(r.categorie, "cat-pastille") +
        '<span class="cat-ligne-corps">' +
          '<span class="cat-ligne-nom">' + e(r.categorie.nom) + "</span>" +
        "</span>" +
        icone("chevron", "ic-sm") +
      "</a>"
    );
  }

  /**
   * Le second étage : un rayon d'une catégorie. Pas de pastille ici —
   * elle est déjà en haut de l'écran, et la répéter quinze fois ne
   * dirait rien de plus.
   */
  function ligneSousRayon(r, categorieId) {
    return (
      '<a class="carte cat-ligne" href="#/categorie/' + e(categorieId) +
        "?sc=" + e(r.sousCategorie.id) + '">' +
        '<span class="cat-ligne-corps">' +
          '<span class="cat-ligne-nom">' + e(r.sousCategorie.nom) + "</span>" +
        "</span>" +
        '<span class="cat-ligne-compte">' + r.compte + "</span>" +
        icone("chevron", "ic-sm") +
      "</a>"
    );
  }

  /**
   * Le logo d'une boutique, en pastille : son image si elle en a une,
   * sinon son icône sur sa couleur — exactement ce que montre sa carte
   * sur l'accueil, pour qu'on la reconnaisse d'un écran à l'autre.
   */
  function vignetteBoutique(b) {
    if (!b) return "";
    return b.logo
      ? '<span class="topbar-vignette topbar-vignette-photo"><img src="' + e(b.logo) + '" alt=""></span>'
      : '<span class="topbar-vignette" style="background:' + e(b.couleur || "#007F7C") + '">' +
          icone(b.icone || "magasin") + "</span>";
  }

  function bandeauBoutique() {
    const b = Catalogue.boutiqueChoisie();
    if (!b) return "";
    return (
      '<a class="bou-bandeau" href="#/">' +
        (b.logo
          ? '<span class="bou-rond bou-rond-photo"><img src="' + e(b.logo) + '" alt=""></span>'
          : '<span class="bou-rond" style="background:' + e(b.couleur) + '">' + icone(b.icone) + "</span>") +
        "<span><strong>" + e(b.nom) + "</strong>" +
          "Changer de boutique</span>" +
        icone("chevron", "ic-sm") +
      "</a>"
    );
  }

  /* ---------- Une porte dans une liste (3.62.0) ----------
     La rangée « tuile, nom, un mot dessous, chevron » de « À propos de
     BIZZOO », reprise pour « Mon compte » et « Vos données et vos
     droits » : une liste se parcourt, là où quatre boutons empilés se
     lisaient comme quatre alarmes. Un lien si « href » est donné, un
     bouton sinon ; « attrs » porte un id ou un data-*. */
  function porte({ href, icone: nom, titre, sous, attrs, rond }) {
    const dedans =
      '<span class="' + (rond || "rond-bleu") + '">' + icone(nom) + "</span>" +
      "<span><strong>" + e(titre) + "</strong>" + (sous ? "<small>" + e(sous) + "</small>" : "") + "</span>" +
      icone("chevron", "ic-sm");
    return href
      ? '<a class="ligne-info" href="' + e(href) + '"' + (attrs || "") + ">" + dedans + "</a>"
      : '<button type="button" class="ligne-info"' + (attrs || "") + ">" + dedans + "</button>";
  }

  /* (3.79.0) « demain à 8 h » dans son propre élément : la phrase autour
     se traduit d'un bloc, et l'heure par ses motifs. */
  const quand = (q) => '<span class="quand">' + e(q) + "</span>";
  /** « Fermé · ouvre demain à 8 h », en HTML (une seule ligne de texte). */
  const motFermeture = (f) => !f ? "" :
    '<span class="mot-ferme">' + (f.qui === "produit" ? "<span>Indisponible pour le moment</span>"
      : f.quand ? "<span>Fermé · ouvre </span>" + quand(f.quand) : "<span>Fermé</span>") + "</span>";

  return {
    porte,
    $, $$, entete, icone, marque, motSymbole, boutonAjout, logo, toast, bandeauBoutique, vignetteBoutique, ligneRayon,
    majPanier, majCloche,
    ouvrirVisionneuse, fermerVisionneuse, photoVisionneuse,
    coeur, iconeCategorie, picto, vignetteCategorie, ligneSousRayon, prixHtml, badgesProduit,
    etoiles, noteHtml, noteCourte,
    pastilleVideo, imageProduit,
    carteProduit, grilleProduits, carteProduitMini, rangeeProduits, troisParRangee, rangeesPleines,
    titreSection, vide, recherchePilule, boutonRecherche, barreAction, retirerAction,
    boutonPartager, partager, quand, motFermeture,
  };
})();
