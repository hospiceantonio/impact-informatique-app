/* =========================================================
   BIZZOO — le compte du client

   Jusqu'ici l'application cliente ne connaissait personne : on
   commandait avec un numéro, et l'historique vivait dans le
   téléphone. Changez d'appareil, et tout disparaissait.

   Ce module tient l'identité du client, et rien d'autre. Trois
   choses méritent d'être sues avant de le lire :

   1. ON S'INSCRIT EN SE DÉCLARANT CLIENT. Le « data: { compte:
      "client" } » de l'inscription n'est pas décoratif : sans lui,
      la base fabrique pour ce compte une fiche d'équipe en
      attente, et l'acheteur se retrouve dans la liste des comptes
      de l'enseigne — où un clic distrait lui donnerait les droits
      d'un modérateur.

   2. LA FICHE CLIENT SE POSE APRÈS COUP, pas pendant
      l'inscription. Si la confirmation par e-mail est activée,
      l'inscription ne rend aucune session : il n'y a alors
      personne pour écrire la fiche. On la crée donc à la
      première connexion qui aboutit, et l'opération se rejoue
      sans dommage.

   3. LE NUMÉRO VÉRIFIÉ NE S'ÉCRIT PAS D'ICI. La base refuse
      « tel_verifie » à qui n'est pas la vérification par SMS. Ce
      module ne l'envoie jamais — et s'il le faisait, il serait
      refusé.

   4. ON ENTRE PAR SON NUMÉRO (3.58.0). Le SMS ouvert, un compte se
      crée et s'ouvre avec un numéro et un code ; l'e-mail ne sert
      plus qu'aux comptes d'avant, et une seule fois : le temps de
      confirmer leur numéro (voir « Le numéro d'abord »).
   ========================================================= */

const Compte = (() => {
  const CLE_SESSION = "bizzoo-session";

  let session = null;
  try { session = JSON.parse(localStorage.getItem(CLE_SESSION) || "null"); } catch (_) { /* vide */ }

  let fiche = null;     // la ligne « clients », une fois lue
  const ecouteurs = [];

  /* UN ANCIEN COMPTE E-MAIL QUI N'A PAS ENCORE CONFIRMÉ SON NUMÉRO. Son
     mot de passe est bon, mais il n'entre pas encore : la session que
     GoTrue vient de rendre attend ici, EN MÉMOIRE SEULEMENT, le temps de
     confirmer le numéro par SMS. Fermez l'application à ce moment-là, et
     vous n'êtes pas connecté — c'est voulu. */
  let attente = null;   // { reponse, email, tel }

  /* ---------- La règle de la maison ----------

     « Faut-il un compte pour commander ? » est une décision de
     l'enseigne, rangée en base, et qui peut changer sans qu'on
     republie l'application. On la lit donc, on ne la devine pas.

     Elle se garde dans le téléphone entre deux ouvertures, pour que
     l'écran de commande ne s'affiche pas d'abord d'une façon puis de
     l'autre sous les doigts du client.

     TANT QU'ON NE SAIT PAS, ON LAISSE PASSER. La base est le vrai
     verrou — elle refusera, et son refus s'affiche. Ce qui est ici ne
     sert qu'à prévenir le client AVANT qu'il ne remplisse un
     formulaire pour rien. */
  const CLE_REGLES = "bizzoo-regles";
  let regles = { compteObligatoire: false, connues: false };
  try {
    const gardees = JSON.parse(localStorage.getItem(CLE_REGLES) || "null");
    if (gardees) regles = { compteObligatoire: !!gardees.compteObligatoire, connues: true };
  } catch (_) { /* navigation privée : on redemandera */ }

  const compteExige = () => regles.compteObligatoire === true;
  const reglesConnues = () => regles.connues === true;

  /**
   * Aller lire la règle. Sans compte : la table se lit par tout le
   * monde, justement pour que l'application sache quoi dessiner avant
   * de connaître qui que ce soit.
   */
  const DELAI_REGLES = 4000;   // au-delà, on se contente de ce qu'on sait

  async function chargerRegles() {
    const c = Catalogue.configuration();
    if (!c) return compteExige();
    /* UN ÉCRAN NE S'ARRÊTE PAS SUR UNE LECTURE SECONDAIRE. L'écran de
       commande attend cette réponse avant de se dessiner : sur un réseau
       qui traîne, sans cette limite, le client resterait devant un
       chargement au moment précis où il sort son argent. Passé le délai,
       on garde la dernière règle connue — et la base, elle, tranchera. */
    const arret = new AbortController();
    const minuteur = setTimeout(() => arret.abort(), DELAI_REGLES);
    try {
      const reponse = await fetch(
        c.url + "/rest/v1/reglages?select=compte_obligatoire&id=eq.1",
        { headers: { "apikey": c.cle }, signal: arret.signal });
      if (!reponse.ok) throw new Error("indisponible");
      const ligne = (await reponse.json())[0];
      /* Table absente ou ligne vide : on garde ce qu'on savait. Une
         base d'avant cette règle répond « rien », et « rien » ne veut
         pas dire « fermé ». */
      if (!ligne) return compteExige();
      regles = { compteObligatoire: ligne.compte_obligatoire === true, connues: true };
      try { localStorage.setItem(CLE_REGLES, JSON.stringify({ compteObligatoire: regles.compteObligatoire })); }
      catch (_) { /* tant pis, on redemandera */ }
    } catch (_) {
      /* Hors connexion, ou délai dépassé : on garde ce qu'on savait. */
    } finally {
      clearTimeout(minuteur);
    }
    return compteExige();
  }

  function garder(s) {
    session = s;
    /* Une vraie session remplace toujours celle qui attendait : sinon le
       code du numéro partirait, plus tard, au nom d'un autre compte. */
    if (s) {
      attente = null;
      /* Se reconnecter tourne la page : la perte n'est plus à signaler. */
      noterPerte(false);
    }
    try {
      if (s) localStorage.setItem(CLE_SESSION, JSON.stringify(s));
      else localStorage.removeItem(CLE_SESSION);
    } catch (_) { /* navigation privée : la session vivra le temps de l'onglet */ }
    if (!s) { fiche = null; equipe = null; livreur = null; }
    prevenir();
  }

  /** Prévenir l'application qu'on vient d'entrer ou de sortir. */
  const surChangement = (f) => { ecouteurs.push(f); };
  const prevenir = () => ecouteurs.forEach((f) => { try { f(); } catch (_) { /* rien */ } });

  /* ---------- Un compte de l'équipe ----------

     Un vendeur ouvre parfois BIZZOO comme tout le monde. Il n'a pas de
     fiche client — la base refuse qu'un compte soit les deux à la fois —
     et l'écran « Mon compte » n'a donc pas grand-chose à lui dire. On lui
     propose plutôt de passer à son application à lui.

     COMMENT ON LE SAIT : la table « profils » ne se lit que pour SOI —
     la règle RLS dit « id = auth.uid() ». Un client ordinaire qui pose
     la même question reçoit zéro ligne. Il n'y a donc rien à cacher
     dans cette lecture, et rien à deviner non plus.

     Et cela n'ouvre AUCUNE porte : l'application vendeur redemande de
     s'identifier, et c'est la base qui décide de ce que ce compte peut
     faire. Le bouton ne fait qu'éviter d'aller chercher une icône sur
     l'écran d'accueil. */

  let equipe = null;    // null = pas encore demandé

  const estEquipe = () => equipe === true;

  /** Ce compte est-il dans l'équipe ? Une lecture, et on la retient. */
  async function chargerEquipe() {
    /* Sans session, on répond sans RETENIR : sinon ce « non » survivait à
       la connexion qui suit, et un compte de l'équipe passait pour un
       client jusqu'à la fermeture de l'application. */
    if (!session) return false;
    if (equipe !== null) return equipe;
    try {
      const lignes = await rest("GET", "profils?select=id&limit=1");
      equipe = Array.isArray(lignes) && lignes.length > 0;
    } catch (_) {
      /* Hors connexion, ou table fermée : on ne propose rien plutôt que
         de proposer à tort. */
      equipe = false;
    }
    return equipe;
  }

  /* ---------- Un livreur n'est ni acheteur ni revendeur (3.59.0) ----------

     Deux cas, et la base les reconnaît (« mon_compte_livreur ») :
       — le compte du livreur lui-même, ouvert dans l'application client ;
       — un « double » : un compte client ouvert avec le numéro d'un
         livreur, avant que la base ne le refuse. On lui dit d'entrer avec
         son compte livreur.
     Ni l'un ni l'autre ne voit « Devenir revendeur », « Mes commandes »
     ou « Retrouver mes commandes d'avant ». Une base d'avant ne connaît
     pas la fonction : on ne change rien. */
  let livreur = null;   // null = pas encore demandé
  async function chargerLivreur() {
    if (!session) return { livreur: false, double: false };
    if (livreur) return livreur;
    try {
      const r = await rest("POST", "rpc/mon_compte_livreur", {});
      livreur = { livreur: !!(r && r.livreur), double: !!(r && r.double) };
    } catch (_) {
      return { livreur: false, double: false };
    }
    return livreur;
  }
  const estLivreur = () => !!(livreur && (livreur.livreur || livreur.double));
  const estDoubleLivreur = () => !!(livreur && livreur.double);

  /** Les courses du livreur connecté : à livrer, et livrées ces deux derniers jours. */
  async function mesCourses() {
    const lignes = await rest("POST", "rpc/mes_livraisons", {});
    return Array.isArray(lignes) ? lignes : [];
  }

  /** Les demandes ouvertes que ce livreur peut prendre (3.59.0). */
  async function coursesProposees() {
    try {
      const lignes = await rest("POST", "rpc/courses_proposees", {});
      return Array.isArray(lignes) ? lignes.filter((l) => l && l.fiche) : [];
    } catch (_) {
      return [];
    }
  }

  /** « Commande reçue » sur une demande : le premier la prend. */
  async function prendreCourse(commande) {
    return rest("POST", "rpc/prendre_course", { commande });
  }

  /** « Commande reçue » sur une course confiée : le livreur l'accepte. La base envoie alors au
      client le nom et le numéro du livreur, et prévient la boutique. */
  async function accepterCourse(commande, boutique) {
    return rest("POST", "rpc/accepter_course", { commande, boutique });
  }

  /* ---------- Où se trouve le commerce ----------

     Une position n'est utile que si elle est VRAIE. On la relève donc
     par le téléphone plutôt que de la faire taper, et on accepte aussi
     un lien de carte collé — c'est ce que les gens ont sous la main.

     Rien n'est obligatoire : un revendeur qui refuse la localisation
     donne son adresse en toutes lettres, et c'est très bien. Au Bénin,
     c'est d'ailleurs l'adresse écrite qui permet de trouver. */

  /** Ce que le téléphone sait de sa position. Rejette au lieu de traîner. */
  function positionActuelle() {
    return new Promise((resoudre, rejeter) => {
      if (!navigator.geolocation) {
        rejeter(new Error("Ce téléphone ne sait pas donner sa position."));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (p) => resoudre({
          latitude: Number(p.coords.latitude.toFixed(6)),
          longitude: Number(p.coords.longitude.toFixed(6)),
          precision: Math.round(p.coords.accuracy || 0),
        }),
        (err) => rejeter(new Error(err && err.code === 1
          ? "Autorisation refusée : activez la localisation pour BIZZOO."
          : "Position introuvable : sortez à l'air libre puis réessayez.")),
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
  }

  /**
   * Les coordonnées cachées dans un lien de carte. Google Maps, OSM et
   * les autres les écrivent tous sous la forme « 6.3702,2.4289 »,
   * précédées d'un « @ », d'un « = » ou d'une barre oblique.
   */
  function positionDuLien(texte) {
    const t = String(texte || "");
    const trouve = t.match(/(-?\d{1,3}\.\d{3,})[,\s/@]+(-?\d{1,3}\.\d{3,})/);
    if (!trouve) return null;
    return { latitude: Number(trouve[1]), longitude: Number(trouve[2]) };
  }

  /* ---------- Dialogue avec l'authentification ---------- */

  async function appelAuth(chemin, corps, avecSession, methode) {
    const c = Catalogue.configuration();
    if (!c) throw new Error("L'application n'est pas reliée à la base.");
    /* La session qui attend son numéro passe AVANT celle du téléphone :
       c'est elle, et elle seule, qui demande et confirme ce numéro-là. */
    const porteur = !avecSession ? ""
      : (attente && attente.reponse.access_token) || (session && session.access_token) || "";
    let reponse;
    try {
      reponse = await fetch(c.url + "/auth/v1/" + chemin, {
        method: methode || "POST",
        headers: {
          "apikey": c.cle,
          "Content-Type": "application/json",
          ...(porteur ? { "Authorization": "Bearer " + porteur } : {}),
        },
        body: corps ? JSON.stringify(corps) : "{}",
      });
    } catch (_) {
      throw new Error("Impossible de joindre BIZZOO. Vérifiez votre connexion internet.");
    }
    if (reponse.status === 204) return {};
    const d = await reponse.json().catch(() => ({}));
    if (!reponse.ok) {
      /* Les messages de GoTrue sont en anglais et parlent de « credentials ».
         Le client, lui, veut savoir quoi corriger. */
      const code = d.error_code || d.error || "";
      const texte = d.msg || d.error_description || d.message || "";
      /* AVANT « identifiants invalides » : GoTrue range ce refus sous le
         même « invalid_grant ». Il ne le prononce qu'une fois le mot de
         passe vérifié — le compte existe, le mot de passe est juste, il
         ne manque que le code qui confirmera le numéro. */
      if (code === "phone_not_confirmed" || /phone not confirmed/i.test(texte)) {
        const e = new Error("Votre numéro n'est pas encore confirmé.");
        e.code = "phone_not_confirmed";
        throw e;
      }
      if (code === "invalid_credentials" || code === "invalid_grant"
          || /invalid login credentials/i.test(texte)) {
        throw new Error("E-mail ou mot de passe incorrect.");
      }
      if (code === "user_already_exists" || /already registered/i.test(texte)) {
        throw new Error("Un compte existe déjà avec cet e-mail. Connectez-vous.");
      }
      if (code === "same_password") {
        throw new Error("C'est votre mot de passe actuel. Choisissez-en un autre.");
      }
      /* (4.15.1) ASSEZ LONG, MAIS CONNU DES VOLEURS : « 123456789 », un
         prénom suivi de 2026. Le dire « trop court » laissait le client
         sans rien à corriger — 260 refus en un après-midi. */
      const raisons = (d.weak_password && d.weak_password.reasons) || [];
      if (raisons.includes("pwned") || /known to be weak|easy to guess/i.test(texte)) {
        throw new Error("Ce mot de passe est trop courant, on le devine facilement. " +
          "Choisissez-en un autre, par exemple trois mots et un chiffre.");
      }
      if (code === "weak_password" || /password/i.test(texte) && /least|court/i.test(texte)) {
        throw new Error("Mot de passe trop court : six caractères au minimum.");
      }
      /* (4.15.1) LE MÊME CODE DIT DEUX CHOSES. « … after 42 seconds » : ce
         numéro vient de demander un code, il patiente. Sinon, c'est NOTRE
         limite de SMS par heure qui est atteinte : le client n'y est pour
         rien, et une minute ne suffira pas. */
      if (code === "over_sms_send_rate_limit" && !/after \d+ second/i.test(texte)) {
        throw new Error("Beaucoup de personnes demandent un code en ce moment. " +
          "Ce n'est pas votre faute : réessayez un peu plus tard.");
      }
      if (code === "over_email_send_rate_limit"
          || code === "over_sms_send_rate_limit" || reponse.status === 429) {
        throw new Error("Trop de tentatives. Patientez une minute.");
      }
      /* (4.15.1) La livraison du SMS a échoué (crédit épuisé, passerelle en
         panne) : GoTrue n'en dit que « … returned from hook: 500 ». */
      if (/hook/i.test(texte) || /^hook_/.test(code)) {
        throw new Error("Le code par SMS n'a pas pu partir. Vérifiez votre numéro, " +
          "puis réessayez un peu plus tard.");
      }
      /* LE SMS N'EST PAS OUVERT chez Supabase : fournisseur « Phone »
         éteint. GoTrue le dit en anglais — « Unsupported phone
         provider » —, et c'est ce que lisait le client en ligne. Il doit
         plutôt savoir par où passer. Avant les refus suivants : ce n'est
         ni son code ni son numéro qui est en cause. */
      if (code === "phone_provider_disabled" || code === "sms_provider_disabled"
          || /unsupported phone provider|phone (logins|signups) (are )?disabled/i.test(texte)) {
        smsOuvert = false;
        throw new Error("Les codes par SMS ne sont pas encore ouverts chez BIZZOO. " +
          "Réessayez plus tard — pour entrer, utilisez votre e-mail et votre mot de passe.");
      }
      /* Les refus propres au SMS. Le premier est le plus important : un
         code expiré ou mal tapé ne doit pas se lire « identifiants
         invalides », sinon le client va chercher son mot de passe. */
      if (code === "otp_expired" || /token has expired|otp/i.test(texte)) {
        throw new Error("Code incorrect ou expiré. Demandez-en un nouveau.");
      }
      if (code === "sms_send_failed" || /sms/i.test(code)) {
        /* Le message vient de notre propre fonction de livraison : elle
           sait dire « crédit épuisé » ou « numéro refusé ». Le rendre tel
           quel vaut mieux que de le remplacer par une généralité. */
        throw new Error(texte || "L'envoi du SMS a échoué. Réessayez dans un instant.");
      }
      if (code === "phone_exists" || /phone.*already/i.test(texte)) {
        throw new Error("Ce numéro est déjà utilisé par un autre compte.");
      }
      /* Le numéro d'un livreur n'ouvre pas de compte client : la base le
         refuse, et GoTrue n'en rend qu'une « erreur de base ». */
      if (/database error saving new user|NUMERO_LIVREUR/i.test(texte)) {
        throw new Error("Ce numéro est celui d'un livreur BIZZOO : il n'ouvre pas de compte " +
          "client. Entrez avec votre compte livreur — son numéro et son mot de passe.");
      }
      if (code === "otp_disabled" || /signups not allowed/i.test(texte)) {
        throw new Error("Aucun compte BIZZOO avec ce numéro. Créez le vôtre.");
      }
      throw new Error(texte || "La connexion a échoué (" + reponse.status + ").");
    }
    return d;
  }

  function depuisReponse(d, email) {
    if (!d.access_token) return null;
    garder({
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expire_a: d.expires_at ? d.expires_at * 1000 : Date.now() + (d.expires_in || 3600) * 1000,
      email: (d.user && d.user.email) || email || "",
      /* Un compte créé par SMS n'a PAS d'adresse e-mail — et Supabase y
         met une chaîne VIDE, pas « null ». Sans le numéro gardé ici, la
         page « Mon compte » d'un tel client afficherait un identifiant
         vide, et l'on chercherait du côté des droits de lecture. */
      tel: (d.user && d.user.phone) || "",
    });
    return session;
  }

  /* ---------- La session qui tombait en silence (3.63.0) ----------

     LE SYMPTÔME. Le 21 octobre 2026, six commandes de test sont nées
     sans compte rattaché alors que leurs auteurs se croyaient
     connectés : plus d'étapes, plus de livreur, plus de « J'ai bien
     reçu » — et, côté boutique, « en attente de sa confirmation » pour
     toujours.

     LA CAUSE. Au rafraîchissement, GoTrue répondait « jeton
     introuvable » : la session avait été fermée AILLEURS — « Se
     déconnecter » sur un autre appareil fermait toutes les sessions du
     compte, voir « deconnecter » — et ce téléphone l'apprenait au
     premier rafraîchissement. L'ancien code effaçait alors la session
     sans un mot ; l'écran de commande, prérempli des coordonnées du
     téléphone, laissait partir la commande en visiteur.

     TROIS RÈGLES DÉSORMAIS :
       1. UN SEUL RAFRAÎCHISSEMENT À LA FOIS : les écrans qui s'ouvrent
          ensemble au démarrage ne tournent pas sept fois la même clé
          (le journal en montrait sept, à la même seconde) ;
       2. AVANT DE CONCLURE, ON RELIT CE QUE LE TÉLÉPHONE GARDE : un
          autre onglet de la même application a pu renouveler la session
          entre-temps — GoTrue remplace le jeton à chaque usage, et le
          second à s'en servir se le voit refuser ;
       3. PERDUE POUR DE BON, LA SESSION L'EST À VOIX HAUTE : un drapeau,
          gardé sur le téléphone, que l'écran de commande consulte avant
          de dessiner son formulaire ; et un événement que l'application
          transforme en message. */
  const CLE_PERDUE = "bizzoo-session-perdue";
  let rafraichissement = null;   // la promesse du rafraîchissement en cours
  let perdue = false;
  try { perdue = !!localStorage.getItem(CLE_PERDUE); } catch (_) { /* vide */ }

  function sessionGardee() {
    try { return JSON.parse(localStorage.getItem(CLE_SESSION) || "null"); } catch (_) { return null; }
  }

  function noterPerte(oui) {
    perdue = oui;
    try {
      if (oui) localStorage.setItem(CLE_PERDUE, String(Date.now()));
      else localStorage.removeItem(CLE_PERDUE);
    } catch (_) { /* navigation privée : le drapeau vivra le temps de l'onglet */ }
  }

  /** La session est tombée sans qu'on l'ait demandé, et personne ne s'est reconnecté depuis. */
  const sessionPerdue = () => perdue && !session;

  /** « Commander sans compte » : le client a lu le message et passe outre. */
  const oublierPerte = () => noterPerte(false);

  async function rafraichir() {
    /* Règle 2, avant l'appel : la session rangée fait foi si elle n'est
       plus celle qu'on a en main. */
    const rangee = sessionGardee();
    if (rangee && rangee.refresh_token && session &&
        rangee.refresh_token !== session.refresh_token) {
      session = rangee;
      if (session.expire_a - Date.now() > 60000) return session;
    }
    const courante = session;
    try {
      const d = await appelAuth("token?grant_type=refresh_token",
        { refresh_token: courante.refresh_token });
      garder({
        access_token: d.access_token,
        refresh_token: d.refresh_token || courante.refresh_token,
        expire_a: d.expires_at ? d.expires_at * 1000 : Date.now() + (d.expires_in || 3600) * 1000,
        email: courante.email,
        /* Le numéro survit au rafraîchissement : sans lui, un compte créé
           par SMS retombait, au bout d'une heure, sur l'identifiant vide
           que « depuisReponse » s'applique justement à éviter. */
        tel: courante.tel || "",
      });
      return session;
    } catch (err) {
      /* Hors ligne, on garde la session : elle vaut peut-être encore, et la
         perdre obligerait le client à se reconnecter pour rien. */
      if (/connexion internet/.test(err.message || "")) return session;
      /* Règle 2, après l'appel : refusée, mais renouvelée ailleurs pendant
         qu'on demandait ? On adopte ce qui est rangé. */
      const relue = sessionGardee();
      if (relue && relue.refresh_token && relue.refresh_token !== courante.refresh_token &&
          relue.expire_a - Date.now() > 60000) {
        session = relue;
        return session;
      }
      /* Règle 3 : perdue, et dite. */
      noterPerte(true);
      garder(null);
      document.dispatchEvent(new CustomEvent("compte:perdue"));
      return null;
    }
  }

  /** Une session valable, rafraîchie si besoin — ou null. */
  async function assurerSession() {
    if (!session) return null;
    if (session.expire_a - Date.now() > 60000) return session;
    /* Règle 1 : tout le monde attend le même rafraîchissement. */
    if (!rafraichissement) {
      rafraichissement = rafraichir().finally(() => { rafraichissement = null; });
    }
    return rafraichissement;
  }

  /** Le jeton à joindre à un appel, ou "" si personne n'est connecté. */
  async function jeton() {
    const s = await assurerSession();
    return s ? s.access_token : "";
  }

  const connecte = () => !!session;
  const courriel = () => (session ? session.email : "");

  /* ---------- Le numéro, dans les trois formes qu'il prend ----------

     Il en a trois, et les confondre coûte cher :

       « 0197121596 »     — ce que le client tape, et ce que BIZZOO range
                            dans « clients.tel » et « commandes.client_tel ».
       « +2290197121596 » — ce que GoTrue EXIGE en entrée. Sans le « + »,
                            il refuse.
       « 2290197121596 »  — ce que GoTrue RANGE, sans le « + ». Relire
                            « user.phone » et le renvoyer tel quel à la
                            vérification échoue, toujours.

     D'où la normalisation systématique à l'entrée : on ne fait jamais
     confiance à la forme qu'on vient de lire. */

  const INDICATIF = "229";

  function telInternational(brut, indicatif) {
    const ind = indicatif || INDICATIF;
    let chiffres = String(brut || "").replace(/\D/g, "");
    if (!chiffres) return "";
    if (chiffres.startsWith("00")) chiffres = chiffres.slice(2);
    if (!chiffres.startsWith(ind)) chiffres = ind + chiffres;
    return "+" + chiffres;
  }

  /** La partie nationale : la forme que BIZZOO range. */
  function telNational(brut, indicatif) {
    const ind = indicatif || INDICATIF;
    let chiffres = String(brut || "").replace(/\D/g, "");
    if (chiffres.startsWith("00")) chiffres = chiffres.slice(2);
    if (chiffres.startsWith(ind) && chiffres.length > ind.length) {
      chiffres = chiffres.slice(ind.length);
    }
    return chiffres;
  }

  /** « +229 01 97 12 15 96 » : un numéro se dicte par groupes de deux. */
  function telAffichage(brut, indicatif) {
    const national = telNational(brut, indicatif);
    if (!national) return "";
    return "+" + (indicatif || INDICATIF) + " " +
      (national.match(/.{1,2}/g) || []).join(" ");
  }

  /**
   * Ce qu'on écrit en haut de « Mon compte ».
   *
   * LE PIÈGE : sur un compte créé par SMS, Supabase met une chaîne VIDE
   * dans « email », pas « null ». Un « email || tel » fonctionne, mais un
   * « email ?? tel » — le réflexe — donnerait la chaîne vide, et l'écran
   * n'afficherait aucun identifiant. Le compte marcherait, les commandes
   * s'afficheraient, et l'on chercherait du côté des droits de lecture.
   */
  function identite() {
    if (!session) return "";
    const adresse = session.email || "";
    if (adresse) return adresse;
    return telAffichage(session.tel || (fiche && fiche.tel) || "");
  }

  /* ---------- Entrer, sortir ---------- */

  async function inscrire(email, motDePasse, nom, type, message, position) {
    /* « compte: client » part dans les métadonnées du compte. C'est ce que
       la base lit pour NE PAS fabriquer une fiche d'équipe en attente.
       « type » et « revendeur » les rejoignent : ils portent le choix du
       formulaire jusqu'à la première connexion, confirmation par e-mail
       comprise. Une demande, rien de plus — c'est BIZZOO qui valide. */
    const d = await appelAuth("signup", {
      email: String(email || "").trim(),
      password: motDePasse,
      data: {
        compte: "client",
        nom: String(nom || "").trim(),
        type: type === "revendeur" ? "revendeur" : "client",
        revendeur: type === "revendeur" ? String(message || "").trim().slice(0, 300) : "",
        /* La position voyage avec le reste de la demande : sans cela,
           elle serait perdue par la confirmation par e-mail, qui peut
           s'ouvrir sur un autre appareil — et un autre appareil, c'est
           un autre endroit. */
        revendeur_adresse: type === "revendeur"
          ? String((position && position.adresse) || "").trim().slice(0, 200) : "",
        revendeur_lat: type === "revendeur" && position && position.latitude != null
          ? Number(position.latitude) : null,
        revendeur_lng: type === "revendeur" && position && position.longitude != null
          ? Number(position.longitude) : null,
      },
    });

    /* Confirmation par e-mail activée : pas de session, rien à écrire
       encore. Le client confirmera, puis se connectera — et c'est là que
       sa fiche sera posée. */
    if (!depuisReponse(d, email)) return { confirmation: true };

    await assurerFiche(nom);
    return { confirmation: false, revendeur: estRevendeurEnAttente() };
  }

  /**
   * Entrer avec son e-mail et son mot de passe — la porte des comptes
   * ouverts avant le SMS.
   *
   * Rend { numero: false } quand le compte est entré, et { numero: true,
   * tel } quand il doit d'abord confirmer son numéro : la session attend
   * alors, et l'écran enchaîne sur le code.
   */
  async function connecter(email, motDePasse) {
    const adresse = String(email || "").trim();
    const d = await appelAuth("token?grant_type=password", {
      email: adresse, password: motDePasse,
    });
    const aConfirmer = await numeroAttendu(d);
    if (aConfirmer) {
      /* Le compte d'avant, s'il y en avait un, sort : on ne laisse pas
         l'un connecté pendant que l'autre confirme son numéro. */
      if (session) garder(null);
      attente = { reponse: d, email: (d.user && d.user.email) || adresse, tel: aConfirmer.tel };
      return { numero: true, tel: aConfirmer.tel };
    }
    attente = null;
    depuisReponse(d, adresse);
    await assurerFiche("");
    await chargerPrix();
    return { numero: false };
  }

  /* ---------- Le numéro d'abord ----------

     Le SMS ouvert, on n'entre plus chez BIZZOO sans un numéro confirmé.
     Les comptes créés par SMS en ont un par construction ; les comptes
     ouverts AVANT, avec un e-mail, le confirment une fois — à leur
     prochaine connexion —, puis entrent avec lui.

     TROIS EXCEPTIONS, qui ont chacune leur raison :
       — le SMS fermé ou incertain : on n'enferme pas dehors quelqu'un
         qu'on ne pourrait pas faire entrer autrement ;
       — un numéro déjà confirmé chez GoTrue : c'est fait ;
       — l'équipe : elle a sa propre porte, et son propre code, dans
         l'application vendeur.

     CE N'EST PAS UN VERROU DE LA BASE. La porte e-mail reste ouverte chez
     Supabase — l'application vendeur s'en sert pour créer les comptes de
     l'équipe. Ce qui est ici décide de ce que l'application propose. */

  /** Lire une table avec un jeton précis — celui qui attend, souvent. */
  async function lireAvec(jetonPrecis, chemin) {
    const c = Catalogue.configuration();
    if (!c || !jetonPrecis) return null;
    const r = await fetch(c.url + "/rest/v1/" + chemin, {
      headers: { "apikey": c.cle, "Authorization": "Bearer " + jetonPrecis },
    });
    return r.ok ? r.json() : null;
  }

  /** Ce compte doit-il confirmer son numéro avant d'entrer ? null, ou { tel }. */
  async function numeroAttendu(d) {
    if (!d || !d.access_token) return null;
    const u = d.user || {};
    if (u.phone_confirmed_at || u.phone) return null;
    if (await smsDisponible() !== true) return null;
    try {
      const equipe = await lireAvec(d.access_token, "profils?select=id&limit=1");
      if (Array.isArray(equipe) && equipe.length) return null;
    } catch (_) { /* on demandera le numéro : c'est le cas le plus sûr */ }
    let tel = "";
    try {
      const lignes = await lireAvec(d.access_token, "clients?select=tel&limit=1");
      tel = (lignes && lignes[0] && lignes[0].tel) || "";
    } catch (_) { /* le client le tapera */ }
    return { tel };
  }

  /** Renoncer à confirmer : la session qui attendait est oubliée. */
  const abandonnerAttente = () => { attente = null; };
  const numeroEnAttente = () => (attente ? attente.tel : null);

  /**
   * Le numéro de ce compte est-il confirmé chez GoTrue ? Le jeton le dit
   * sans aller rien demander : « phone » n'y figure qu'une fois le numéro
   * confirmé — à la création par SMS, ou au code d'un changement de
   * numéro.
   */
  function numeroConfirme() {
    const c = contenuDuJeton();
    return !!((c && c.phone) || (session && session.tel));
  }

  /**
   * Ce compte, DÉJÀ CONNECTÉ, doit-il encore confirmer son numéro ? C'est
   * le cas d'une session ouverte par e-mail avant le SMS, et gardée
   * depuis sur le téléphone : on le lui demande dans « Mon compte », et
   * avant de commander.
   */
  async function numeroAConfirmer() {
    if (!session || numeroConfirme()) return false;
    if (await smsDisponible() !== true) return false;
    return !(await chargerEquipe());
  }

  async function deconnecter() {
    /* La session qui attendait s'oublie AVANT : sinon c'est elle que la
       déconnexion viserait, et non celle du téléphone. */
    attente = null;
    /* (3.70.0) Ce téléphone cesse de sonner pour ce compte — AVANT de
       rendre la session, qui seule a le droit de l'oublier. */
    if (typeof Push !== "undefined" && session) await Push.oublier();
    /* (3.80.0) Ce navigateur aussi cesse de sonner pour ce compte. */
    if (typeof PushWeb !== "undefined") await PushWeb.oublier();
    /* CE TÉLÉPHONE SEULEMENT (3.63.0). Sans « scope=local », GoTrue ferme
       TOUTES les sessions du compte : se déconnecter sur un appareil
       déconnectait aussi les autres — qui ne l'apprenaient qu'au
       rafraîchissement suivant, en silence, et laissaient partir la
       commande en cours sans compte. Voir « La session qui tombait en
       silence », plus haut. */
    try { await appelAuth("logout?scope=local", {}, true); } catch (_) { /* déjà expirée */ }
    garder(null);
    /* Le catalogue redevient celui de tout le monde, séance tenante :
       les prix revendeur ne restent pas à l'écran une fois sorti. */
    if (typeof Catalogue !== "undefined") Catalogue.definirPrixCompte(null);
  }

  /** Renvoyer le courriel de réinitialisation. */
  async function motDePasseOublie(email) {
    await appelAuth("recover", { email: String(email || "").trim() });
  }

  /* ---------- Le retour d'un lien reçu par e-mail ----------

     « Mot de passe oublié » envoie un lien. Supabase le vérifie, puis
     ramène le client à l'adresse du site (sa « Site URL ») avec, après
     le « # », une session toute prête :

       #access_token=…&refresh_token=…&expires_in=3600&type=recovery

     ou, quand le lien a expiré ou a déjà servi :

       #error=access_denied&error_code=otp_expired&error_description=…

     SANS CETTE LECTURE, LE LIEN NE MENAIT À RIEN : le routeur prenait ces
     morceaux pour un écran inconnu et renvoyait à l'accueil. Le jeton
     était perdu, et le client ne pouvait jamais choisir son nouveau mot
     de passe.

     Rend l'écran où aller, ou null s'il n'y avait rien à lire. Le
     démarrage l'appelle AVANT le premier écran, et l'adresse est nettoyée
     sur-le-champ : un jeton laissé dans la barre d'adresse finit dans une
     capture d'écran, ou dans un lien qu'on partage. */
  function lireRetourEmail() {
    const brut = String(location.hash || "").replace(/^#\/?/, "");
    if (!/(^|&)(access_token|error_code|error)=/.test(brut)) return null;
    const p = new URLSearchParams(brut);
    let ecran;
    if (p.get("access_token")) {
      const c = contenuDe(p.get("access_token")) || {};
      depuisReponse({
        access_token: p.get("access_token"),
        refresh_token: p.get("refresh_token") || "",
        expires_in: Number(p.get("expires_in")) || 3600,
        expires_at: Number(p.get("expires_at")) || 0,
        user: { email: c.email || "", phone: c.phone || "" },
      }, c.email || "");
      ecran = p.get("type") === "recovery" ? "#/nouveau-mot-de-passe" : "#/compte";
    } else {
      /* Le lien n'a pas abouti. Le message anglais de Supabase ne sert à
         personne : l'écran dit en clair ce qui s'est passé, et quoi faire. */
      ecran = "#/mot-de-passe?lien=perime";
    }
    try {
      history.replaceState(history.state, "", location.pathname + location.search + ecran);
    } catch (_) {
      location.hash = ecran;
    }
    return ecran;
  }

  /** Le nouveau mot de passe, sur la session ouverte par le lien. */
  async function changerMotDePasse(nouveau) {
    const s = await assurerSession();
    if (!s) throw new Error("Ce lien n'est plus valable. Demandez-en un nouveau.");
    await appelAuth("user", { password: String(nouveau || "") }, true, "PUT");
  }

  /* ---------- Entrer, ou se vérifier, par SMS ----------

     NOUS N'ÉCRIVONS AUCUN CODE. Ni table, ni hachage, ni expiration, ni
     compteur de tentatives : Supabase Auth sait déjà tout cela, et le
     fait dans un schéma que cette application ne peut pas toucher. Notre
     part se limite à LIVRER le SMS, et c'est une fonction du serveur qui
     s'en charge — jamais celle-ci.

     Deux portes, un seul mécanisme :

       — sans compte, le numéro EST l'identifiant. Le premier code
         validé crée le compte ;
       — avec un compte e-mail, le numéro se CONFIRME. Le code validé
         pose « phone_confirmed_at », et la base en tire « tel_verifie ».

     Dans les deux cas, c'est GoTrue qui écrit la vérité. L'application
     ne fait que demander. */

  /* ---------- Le SMS est-il ouvert ? ----------

     Tant que la connexion par téléphone n'est pas branchée chez Supabase
     — fournisseur « Phone » éteint, passerelle pas encore reliée —,
     « Entrer avec mon numéro » et « Vérifier par SMS » menaient à un
     refus, en anglais. C'était le cas en ligne. On demande donc à
     Supabase ce qui est ouvert : une lecture publique, sans compte, qui
     ne dit rien de personne.

     Trois réponses : vrai, faux, ou null quand on ne sait pas (hors
     connexion, base injoignable). DANS LE DOUTE, ON MONTRE : cacher à
     tort un chemin qui marche coûte plus cher qu'un refus bien dit.
     Seule une vraie réponse se garde, et le temps d'une ouverture de
     l'application seulement : l'enseigne peut ouvrir le SMS demain. */
  let smsOuvert = null;
  let smsQuestion = null;
  function smsDisponible() {
    if (smsOuvert !== null) return Promise.resolve(smsOuvert);
    if (smsQuestion) return smsQuestion;
    const c = Catalogue.configuration();
    if (!c) return Promise.resolve(null);
    const coupure = typeof AbortController === "function" ? new AbortController() : null;
    const delai = coupure ? setTimeout(() => coupure.abort(), 5000) : null;
    const fin = (ouvert) => {
      if (delai) clearTimeout(delai);
      smsQuestion = null;
      if (typeof ouvert === "boolean") smsOuvert = ouvert;
      return typeof ouvert === "boolean" ? ouvert : null;
    };
    /* « no-store » : jamais une réponse d'hier. Le jour où l'enseigne
       ouvre le SMS, le lancement suivant doit le voir. */
    smsQuestion = fetch(c.url + "/auth/v1/settings", {
      headers: { "apikey": c.cle },
      cache: "no-store",
      ...(coupure ? { signal: coupure.signal } : {}),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => fin(d && d.external ? d.external.phone : null))
      .catch(() => fin(null));
    return smsQuestion;
  }

  /**
   * Retire de l'écran ce qui mène au SMS — tout élément marqué
   * « data-sms » —, quand Supabase dit qu'il est fermé. On RETIRE plutôt
   * que de griser : un bouton qui ne mène nulle part n'apprend rien.
   */
  async function masquerSiSmsFerme(racine) {
    const ouvert = await smsDisponible();
    const ici = racine || document;
    /* Et l'inverse : ce qui ne sert QUE sans SMS — le formulaire e-mail
       de la connexion, celui de l'inscription — attend, caché, marqué
       « data-sans-sms ». Il se montre quand le SMS est fermé, et
       disparaît sinon : dans le doute, c'est le SMS qu'on montre. */
    for (const el of ici.querySelectorAll("[data-sans-sms]")) {
      if (ouvert === false) el.hidden = false;
      else el.remove();
    }
    if (ouvert !== false) return;
    for (const el of ici.querySelectorAll("[data-sms]")) el.remove();
  }

  /** Porte 1 — demander un code pour entrer par son numéro. */
  async function demanderCodeConnexion(tel, nom) {
    const numero = telInternational(tel);
    if (numero.length < 9) throw new Error("Numéro incomplet.");
    await appelAuth("otp", {
      phone: numero,
      create_user: true,
      /* « compte: client » suit la même règle que l'inscription par
         e-mail : sans lui, la base fabriquerait pour ce compte une fiche
         d'équipe en attente, et l'acheteur se retrouverait dans la liste
         des comptes de l'enseigne. */
      data: { compte: "client", nom: String(nom || "").trim() },
    });
    return numero;
  }

  /**
   * Porte 1 — valider le code, et entrer.
   *
   * Rend { nouveau } : le compte vient-il de naître ? Le même code ouvre
   * un compte qui existe et en crée un qui n'existe pas — c'est ce qui
   * évite de dire à n'importe qui quels numéros ont un compte chez
   * BIZZOO. On le devine aux deux dates du SERVEUR, création et dernière
   * entrée, jamais à l'horloge du téléphone.
   */
  async function confirmerCodeConnexion(tel, code) {
    const numero = telInternational(tel);
    const d = await appelAuth("verify", {
      type: "sms", phone: numero, token: String(code || "").trim(),
    });
    if (!depuisReponse(d, "")) throw new Error("Code incorrect ou expiré.");
    oublierJetonDuMotDePasse();
    await assurerFiche("");
    await chargerPrix();
    const u = d.user || {};
    const ecart = Date.parse(u.last_sign_in_at || "") - Date.parse(u.created_at || "");
    /* « utilisateur » sert à la publicité : c'est l'écran, qui sait si une
       demande de revendeur accompagne l'inscription, qui la déclare. */
    return { nouveau: ecart >= 0 && ecart < 15 * 60000, utilisateur: d.user || null };
  }

  /* ---------- Le numéro, le mot de passe, puis le code ----------

     LA PORTE D'AUJOURD'HUI. On crée son compte avec son numéro et un
     mot de passe — pas d'e-mail exigé. Le code reçu par SMS CONFIRME LE
     NUMÉRO, UNE FOIS, à l'inscription ; ensuite on entre avec le numéro
     et le mot de passe seuls (3.59.0) : un SMS à chaque connexion coûtait
     cher, et lassait. Le code reste la porte de « Mot de passe oublié ».

     Le mot de passe se vérifie d'abord, auprès de GoTrue. La session
     qu'il ouvre N'EST PAS GARDÉE : elle attend le code, puis elle est
     fermée. C'est la session du code qui entre.

     CE QUE CELA NE FAIT PAS, et il faut le savoir : c'est l'application
     qui enchaîne les deux. La base ne sait pas distinguer une session
     « mot de passe + code » d'une session « code seul » — et le code seul
     reste, volontairement, la porte de « Mot de passe oublié ». */

  let jetonDuMotDePasse = "";

  /** Ferme, sur le serveur, la session ouverte par le seul mot de passe. */
  function oublierJetonDuMotDePasse() {
    const j = jetonDuMotDePasse;
    jetonDuMotDePasse = "";
    const c = Catalogue.configuration();
    if (!j || !c) return;
    /* « scope=local » : SANS LUI, GoTrue ferme TOUTES les sessions du
       compte — y compris celle que le code vient d'ouvrir. */
    fetch(c.url + "/auth/v1/logout?scope=local", {
      method: "POST",
      headers: { "apikey": c.cle, "Authorization": "Bearer " + j, "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => { /* elle expirera d'elle-même dans l'heure */ });
  }

  /**
   * Créer son compte : numéro et mot de passe. GoTrue envoie le code de
   * confirmation par SMS ; « confirmerCodeConnexion » l'accepte.
   * Rend le numéro au format international.
   */
  async function inscrireTelephone(tel, motDePasse, nom) {
    const numero = telInternational(tel);
    /* (4.16.0) LE NUMÉRO SE VÉRIFIE AVANT L'ENVOI : la passerelle refuse un
       numéro mal tapé, et sa raison ne revient pas jusqu'au client. */
    if (INDICATIF === "229" && !/^01\d{8}$/.test(telNational(tel))) {
      throw new Error("Vérifiez votre numéro : dix chiffres, en commençant par 01.");
    }
    if (telNational(tel).length < 8) throw new Error("Numéro incomplet.");
    if (String(motDePasse || "").length < 6) {
      throw new Error("Mot de passe trop court : six caractères au minimum.");
    }
    let d;
    try {
      d = await appelAuth("signup", {
        phone: numero,
        password: motDePasse,
        data: { compte: "client", nom: String(nom || "").trim() },
      });
    } catch (err) {
      if (/déjà/.test(err.message || "")) {
        throw new Error("Ce numéro a déjà un compte BIZZOO. Connectez-vous avec lui " +
          "— pas encore de mot de passe ? « Mot de passe oublié » vous en donne un.");
      }
      throw err;
    }
    const u = (d && (d.user || d)) || {};
    if (Array.isArray(u.identities) && u.identities.length === 0) {
      throw new Error("Ce numéro a déjà un compte BIZZOO. Connectez-vous avec lui.");
    }
    /* Supabase réglé pour confirmer d'office : une session revient tout
       de suite. On ne la garde pas — le code reste exigé. */
    if (d && d.access_token) {
      jetonDuMotDePasse = d.access_token;
      await appelAuth("otp", { phone: numero, create_user: false });
    }
    return numero;
  }

  /** Renvoyer le code d'une inscription qui n'a pas encore été confirmée. */
  async function renvoyerCodeInscription(tel) {
    await appelAuth("resend", { type: "sms", phone: telInternational(tel) });
  }

  /**
   * Entrer : numéro et mot de passe vérifiés, puis le code part. Rend
   * une fonction « renvoyer » adaptée au cas — le code d'un numéro pas
   * encore confirmé ne se redemande pas par la même porte.
   */
  async function connecterTelephone(tel, motDePasse) {
    const numero = telInternational(tel);
    if (telNational(tel).length < 8) throw new Error("Numéro incomplet.");
    if (!motDePasse) throw new Error("Votre mot de passe.");
    let confirme = true;
    try {
      const d = await appelAuth("token?grant_type=password", { phone: numero, password: motDePasse });
      /* NUMÉRO DÉJÀ CONFIRMÉ : on entre, sans code (3.59.0). La session du
         mot de passe est celle qu'on garde. */
      if (depuisReponse(d, "")) {
        await assurerFiche("");
        await chargerPrix();
        return { numero, entre: true, utilisateur: d.user || null };
      }
    } catch (err) {
      if (err.code === "phone_not_confirmed") confirme = false;
      else if (/incorrect/.test(err.message || "")) {
        throw new Error("Numéro ou mot de passe incorrect. Pas encore de mot de passe ? " +
          "Touchez « Mot de passe oublié ».");
      } else throw err;
    }
    const envoyer = confirme
      ? () => appelAuth("otp", { phone: numero, create_user: false })
      : () => renvoyerCodeInscription(numero);
    await envoyer();
    return { numero, renvoyer: envoyer };
  }

  /** Mot de passe oublié, ou jamais choisi : un code, sans mot de passe. */
  async function demanderCodeOubli(tel) {
    const numero = telInternational(tel);
    if (telNational(tel).length < 8) throw new Error("Numéro incomplet.");
    await appelAuth("otp", { phone: numero, create_user: false });
    return numero;
  }

  /**
   * Ajouter, ou changer, l'e-mail du compte : la seconde porte, pour le
   * jour où le téléphone n'est pas là. Rend { applique } : vrai quand
   * l'adresse est déjà celle du compte, faux quand Supabase attend
   * qu'on clique le lien envoyé.
   */
  async function ajouterEmail(adresse) {
    const email = String(adresse || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Cette adresse e-mail n'est pas valide.");
    const s = await assurerSession();
    if (!s) throw new Error("Reconnectez-vous d'abord.");
    let d;
    try {
      d = await appelAuth("user", { email }, true, "PUT");
    } catch (err) {
      if (/déjà/.test(err.message || "") || /email.*(exists|registered)/i.test(err.message || "")) {
        throw new Error("Cette adresse est déjà celle d'un autre compte.");
      }
      throw err;
    }
    const applique = !!(d && String(d.email || "").toLowerCase() === email);
    if (applique) garder({ ...session, email });
    return { applique };
  }

  /** Porte 2 — demander un code pour vérifier son numéro, déjà connecté. */
  async function demanderCodeNumero(tel) {
    const numero = telInternational(tel);
    if (numero.length < 9) throw new Error("Numéro incomplet.");
    /* « PUT /user » enregistre le numéro en attente et fait partir le
       code. Le numéro n'est PAS encore celui du compte : il ne le
       devient qu'au code validé. */
    await appelAuth("user", { phone: numero }, true, "PUT");
    return numero;
  }

  /**
   * Porte 2 — valider le code.
   *
   * Le drapeau « tel_verifie » n'est jamais envoyé d'ici : c'est un
   * déclencheur de la base qui le pose, en lisant ce que GoTrue vient
   * d'écrire. Le renvoi de la fiche dit donc la vérité — y compris
   * lorsqu'elle est décevante : si le numéro est déjà vérifié sur un
   * autre compte, la base refuse de le transférer, et « tel_verifie »
   * reste faux.
   */
  async function confirmerCodeNumero(tel, code) {
    const numero = telInternational(tel);
    const enAttente = !!attente;
    const email = enAttente ? attente.email : (session ? session.email : "");
    const d = await appelAuth("verify", {
      type: "phone_change", phone: numero, token: String(code || "").trim(),
    });
    /* La vérification rend une nouvelle session : on la garde, sinon le
       jeton en main ignorerait le numéro tout juste confirmé. Pour un
       ancien compte e-mail, c'est elle qui le fait enfin entrer. */
    if (d && d.access_token) depuisReponse(d, email);
    if (enAttente && !session) throw new Error("Code incorrect ou expiré.");
    const a_jour = await charger(true);
    if (enAttente) await chargerPrix();
    if (a_jour && !a_jour.tel_verifie) {
      throw new Error(
        "Ce numéro est déjà vérifié sur un autre compte BIZZOO. " +
        "Utilisez ce compte-là, ou un autre numéro.");
    }
    return a_jour;
  }

  /** Retrouver les commandes passées avec ce numéro, avant le compte. */
  async function rattacherMesCommandes() {
    const combien = await rest("POST", "rpc/rattacher_mes_commandes", {});
    return Number(combien) || 0;
  }

  /**
   * « Je l'ai bien reçu », pour une boutique de cette commande.
   *
   * LE CLIENT SEUL PEUT LE DIRE, et la base y veille : la boutique
   * déclare avoir remis, le client constate avoir reçu. Si l'un pouvait
   * signer pour l'autre, la déclaration de la boutique n'aurait plus de
   * contrepoids — et c'est justement elle qu'un litige vient interroger.
   *
   * La base refuse aussi de confirmer ce qui n'a pas été remis : son
   * message se montre tel quel.
   */
  async function confirmerReception(commande, boutique) {
    const combien = await rest("POST", "rpc/confirmer_reception",
      { commande, boutique });
    return Number(combien) || 0;
  }

  /* ---------- L'historique, celui qui suit le client ----------

     Jusqu'ici « Mes commandes » lisait le téléphone. Changez d'appareil,
     perdez-le, videz son stockage — et l'historique disparaissait. C'est
     précisément ce que le compte devait résoudre.

     Ce que la base rend ici, c'est ce que les RÈGLES de la base laissent
     lire : « commandes lecture client » ne montre qu'une commande dont
     « client_id » est le compte connecté. Il n'y a donc rien à filtrer
     de ce côté-ci, et rien à vérifier : demander les commandes d'un
     autre ne rend aucune ligne.

     Les commandes rentrent dans la forme que les écrans attendent déjà —
     celle que « creer_commande » rend au moment de commander. Un reçu
     lu depuis la base et un reçu gardé sur le téléphone s'affichent donc
     par le même code. */

  /* ---------- Où en est la commande ----------
     Les cinq étapes que la boutique fait avancer, dans l'ordre. L'ordre
     compte : c'est lui qui dit laquelle est « la moins avancée ». */
  const ETAPES = ["nouvelle", "vue", "preparee", "en_livraison", "remise"];

  /**
   * De deux étapes, la moins avancée.
   *
   * Une boutique peut avoir préparé un article et pas l'autre : ce que
   * le client doit lire, c'est où en est le PLUS EN RETARD. Lui annoncer
   * « remis » parce qu'un article sur trois l'est le ferait attendre
   * chez lui une livraison déjà faite — ou réclamer une qui ne l'est pas.
   *
   * Une ligne annulée ne compte pas : elle ne retiendra jamais rien.
   */
  function ETAT_LE_MOINS_AVANCE(a, b) {
    if (!a || a === "annulee") return b;
    if (!b || b === "annulee") return a;
    return ETAPES.indexOf(a) <= ETAPES.indexOf(b) ? a : b;
  }

  /* ---------- Le statut d'une commande, en un mot ----------

     La liste n'affichait que l'état du PAIEMENT. Une commande payée y
     restait « Payée » pour toujours — le colis pouvait être préparé,
     parti, remis : rien ne bougeait. Le client rouvrait le reçu pour
     savoir, ou appelait la boutique.

     LE STATUT EST CELUI DE LA BOUTIQUE LA MOINS AVANCÉE. Une commande
     qui traverse deux boutiques n'est pas « livrée » parce que l'une
     des deux a remis sa part ; elle l'est quand les deux l'ont fait.
     C'est la même règle qu'à l'intérieur d'une boutique, d'un cran au
     dessus.

     Et « Reçu confirmé » n'est pas une sixième étape de la boutique :
     c'est la parole du CLIENT, qui vient après. La base tient les deux
     séparées, l'écran aussi. */
  /* « niveau » et « court » servent la BARRE de la liste : le niveau
     dit jusqu'où elle se remplit, le mot court tient sous elle — à
     quatre étiquettes sur la largeur d'un téléphone, « Livraison en
     cours » déborderait. Le mot entier reste sur la pastille. */
  const STATUTS = {
    payee:        { mot: "Payé",               court: "Payé",     niveau: 1,
                    classe: "badge-commande" },
    preparee:     { mot: "Colis préparé",      court: "Préparé",  niveau: 2,
                    classe: "badge-approvisionnement" },
    en_livraison: { mot: "Livraison en cours", court: "En route", niveau: 3,
                    classe: "badge-livraison" },
    remise:       { mot: "Livré",              court: "Livré",    niveau: 4,
                    classe: "badge-ok" },
    /* La confirmation du client ne fait pas un cinquième palier : elle
       CLÔT le quatrième. La barre est pleine dans les deux cas ; c'est
       la pastille qui dit lequel des deux. */
    confirme:     { mot: "Reçu confirmé",      court: "Livré",    niveau: 4,
                    classe: "badge-ok", confirme: true },
    /* Payée par son ACOMPTE : le premier palier, mais le client doit
       encore le reste à la livraison. « Payé » lui laisserait croire
       qu'il ne doit plus rien. */
    acompte:      { mot: "Acompte payé",       court: "Acompte payé", niveau: 1,
                    classe: "badge-commande" },
  };

  /** Les quatre paliers de la barre, dans l'ordre. */
  const PALIERS = ["payee", "preparee", "en_livraison", "remise"]
    .map((c) => STATUTS[c]);

  /**
   * Où en est la commande, toutes boutiques confondues. Rend null tant
   * qu'elle n'est pas payée : il n'y a alors rien à suivre, et c'est
   * l'état du paiement qui doit s'afficher.
   */
  function statutLivraison(commande) {
    if (!commande || commande.etat !== "payee") return null;
    const groupes = (commande.boutiques || []).filter((g) => g && g.etat);
    if (!groupes.length) return null;

    /* Tout confirmé, et par TOUTES les boutiques : une commande à
       moitié confirmée n'est pas close. */
    if (groupes.every((g) => g.confirme)) return STATUTS.confirme;

    let moins = "";
    for (const g of groupes) moins = ETAT_LE_MOINS_AVANCE(moins, g.etat);
    /* « nouvelle » et « vue » sont des affaires de boutique : pour le
       client, la commande est payée et attend. Lui annoncer « vue par
       la boutique » ne lui dit rien de ce qu'il attend vraiment — et
       c'est pourquoi ces deux-là retombent sur « Payé ». */
    const statut = STATUTS[moins] || STATUTS.payee;
    return statut === STATUTS.payee && Number(commande.reste) > 0 ? STATUTS.acompte : statut;
  }

  /** Les quatre paliers, pour que l'écran dessine la barre. */
  const paliersLivraison = () => PALIERS;

  /** Le nom d'une boutique, tel que le catalogue le connaît. */
  function boutiqueDe(id) {
    if (typeof Catalogue === "undefined") return null;
    return (Catalogue.boutiques() || []).find((b) => b.id === id) || null;
  }

  /**
   * Une ligne de « commandes » remise dans la forme des écrans.
   *
   * Les lignes sont regroupées par boutique, comme au moment de
   * commander : une commande peut traverser plusieurs boutiques de
   * l'enseigne, et le client veut savoir qui prépare quoi.
   */
  function commandeDepuisBase(l) {
    /* Le reste à la livraison, boutique par boutique, tel que la base
       l'a partagé (« restes »). Absent sur une base d'avant l'acompte. */
    const restes = (l.restes && l.restes.boutiques) || {};
    const parBoutique = new Map();
    for (const x of (l.commande_lignes || [])) {
      const cle = x.boutique_id || "";
      if (!parBoutique.has(cle)) {
        const b = boutiqueDe(cle);
        parBoutique.set(cle, {
          id: cle,
          nom: (b && b.nom) || "Boutique",
          whatsapp: (b && b.whatsapp) || "",
          indicatif: (b && b.indicatif) || "229",
          montant: 0,
          a_encaisser: Math.max(0, Number(restes[cle]) || 0),
          lignes: [],
        });
      }
      const groupe = parBoutique.get(cle);
      const prix = Number(x.prix) || 0;
      const quantite = Number(x.quantite) || 1;
      groupe.montant += prix * quantite;
      groupe.lignes.push({
        /* L'identifiant sert au SAV : désigner « l'imprimante » plutôt
           que « toute la commande » change tout pour la boutique. */
        produitId: x.produit_id || "",
        nom: x.nom || "", code: x.code || "", reference: x.reference || "",
        prix, quantite,
        etat: x.etat || "nouvelle",
        confirmeLe: x.confirme_le || "",
      });
      /* OÙ EN EST CETTE BOUTIQUE : l'étape la MOINS avancée de ses
         lignes. Annoncer « remis » parce qu'un article sur trois l'est
         ferait attendre le client pour rien. */
      groupe.etat = ETAT_LE_MOINS_AVANCE(groupe.etat, x.etat || "nouvelle");
      /* Confirmé seulement si TOUT l'est : on ne clôt pas à moitié. */
      groupe.confirme = groupe.lignes.every((y) => y.confirmeLe);
      /* (4.1.0) L'heure de chacune de ses étapes, telle que la base l'a notée. */
      groupe.heures = (l.heures_etapes && l.heures_etapes[cle]) || null;
    }

    return {
      id: l.id,
      numero: l.numero || "",
      total: Number(l.total) || 0,
      devise: l.devise || "FCFA",
      etat: l.etat || "a_payer",
      remarque: l.remarque || "",
      /* L'acompte payé en ligne, et ce qui reste pour la livraison. Une
         commande d'avant l'acompte n'en porte pas : elle se payait en
         entier, et il ne lui reste rien. */
      acompte: l.acompte == null ? null : Number(l.acompte),
      taux_acompte: l.taux_acompte == null ? null : Number(l.taux_acompte),
      verse: l.verse == null ? null : Number(l.verse),
      reste: l.restes ? Math.max(0, Number(l.restes.reste) || 0) : 0,
      frais_livraison: Math.max(0, Number(l.frais_livraison) || 0),
      livraison: l.livraison && typeof l.livraison === "object" ? l.livraison : null,
      /* (4.13.0) Un colis à faire porter : où le prendre, à qui le livrer. */
      genre_commande: l.genre_commande === "colis" ? "colis" : "produits",
      colis_fiche: l.colis_fiche && typeof l.colis_fiche === "object" ? l.colis_fiche : null,
      client: {
        nom: l.client_nom || "", tel: l.client_tel || "",
        indicatif: l.client_indicatif || "229",
        adresse: l.client_adresse || "", note: l.note || "",
      },
      boutiques: [...parBoutique.values()].sort((a, b) => b.montant - a.montant),
      /* La date de la BASE, pas celle du téléphone : c'est la même pour
         tous les appareils du client, et c'est la seule qui ait un sens
         pour une commande qu'il n'a pas passée d'ici. */
      gardeeLe: Date.parse(l.cree_le || "") || 0,
      revendeur: !!l.revendeur,
      /* Ce qui vient de la base ne se réécrit pas sur le téléphone. */
      depuisLaBase: true,
    };
  }

  const CHAMPS_COMMANDE =
    "id,numero,total,devise,etat,remarque,note,cree_le,revendeur," +
    "client_nom,client_tel,client_indicatif,client_adresse," +
    "commande_lignes(boutique_id,produit_id,nom,code,reference,prix,quantite,etat,confirme_le)";
  /* L'acompte, ce qui a été versé, et le reste partagé entre les
     boutiques — « restes » est une fonction de la base que PostgREST lit
     comme une colonne. */
  const CHAMPS_ACOMPTE = ",acompte,taux_acompte,verse,restes";
  let avecAcompte = true;
  /* Les frais de livraison : une base d'avant n'a pas la colonne. */
  const CHAMPS_FRAIS = ",frais_livraison";
  let avecFrais = true;
  /* (3.64.0) Le véhicule et la distance : une base d'avant n'a pas la colonne. */
  const CHAMPS_KM = ",livraison";
  let avecKm = true;

  /**
   * Lire des commandes avec leur acompte. Une base d'avant l'acompte ne
   * connaît pas ces colonnes et refuse toute la lecture : on relit alors
   * sans elles, et l'on ne les redemande plus.
   */
  /* (4.1.0) L'heure de chaque étape (« heures_etapes », une fonction de la
     base lue comme une colonne). Une base d'avant ne la connaît pas : on
     relit sans elle, et l'on ne la redemande plus. */
  const CHAMPS_HEURES = ",heures_etapes";
  let avecHeures = true;

  /* (4.13.0) La livraison de colis : une base d'avant n'a pas ces colonnes. */
  const CHAMPS_COLIS = ",genre_commande,colis_fiche";
  let avecColis = true;

  async function lireCommandes(suite) {
    if (avecColis) {
      try {
        return await lireCommandesSansColis(CHAMPS_COLIS + suite);
      } catch (err) {
        if (!/genre_commande|colis_fiche/i.test(err.message || "")) throw err;
        avecColis = false;
      }
    }
    return lireCommandesSansColis(suite);
  }

  async function lireCommandesSansColis(suite) {
    if (avecHeures) {
      try {
        return await lireCommandesSansHeures(CHAMPS_HEURES + suite);
      } catch (err) {
        if (!/heures_etapes/i.test(err.message || "")) throw err;
        avecHeures = false;
      }
    }
    return lireCommandesSansHeures(suite);
  }

  async function lireCommandesSansHeures(suite) {
    if (avecAcompte && avecFrais && avecKm) {
      try {
        return await rest("GET", "commandes?select=" + CHAMPS_COMMANDE + CHAMPS_ACOMPTE +
          CHAMPS_FRAIS + CHAMPS_KM + suite);
      } catch (err) {
        if (!/livraison/i.test(err.message || "")) throw err;
        avecKm = false;
      }
    }
    if (avecAcompte && avecFrais) {
      try {
        return await rest("GET", "commandes?select=" + CHAMPS_COMMANDE + CHAMPS_ACOMPTE +
          CHAMPS_FRAIS + suite);
      } catch (err) {
        if (!/frais_livraison/i.test(err.message || "")) throw err;
        avecFrais = false;
      }
    }
    if (avecAcompte) {
      try {
        return await rest("GET", "commandes?select=" + CHAMPS_COMMANDE + CHAMPS_ACOMPTE + suite);
      } catch (err) {
        if (!/acompte|verse|restes|does not exist|could not find/i.test(err.message || "")) throw err;
        avecAcompte = false;
      }
    }
    return rest("GET", "commandes?select=" + CHAMPS_COMMANDE + suite);
  }

  /** Les commandes de ce compte, les plus récentes d'abord. */
  async function mesCommandes(combien) {
    if (!session) return [];
    const lignes = await lireCommandes("&order=cree_le.desc&limit=" + (Number(combien) || 50));
    return (lignes || []).map(commandeDepuisBase);
  }

  /**
   * Appeler une fonction de la base avec la session du compte.
   *
   * C'est par là que passe tout ce qui demande « qui appelle ? » :
   * déposer un avis, vérifier qu'on a acheté, retirer le sien. Le
   * jeton part avec, et c'est la BASE qui décide — jamais cet écran.
   */
  const rpc = (nom, parametres) =>
    rest("POST", "rpc/" + nom, parametres || {});

  /** Une commande précise — pour un reçu que ce téléphone n'a pas gardé. */
  async function commande(id) {
    if (!session || !id) return null;
    const lignes = await lireCommandes("&id=eq." + encodeURIComponent(id) + "&limit=1");
    return lignes && lignes.length ? commandeDepuisBase(lignes[0]) : null;
  }

  /* ---------- La fiche client ---------- */

  async function rest(methode, chemin, corps, entetesEnPlus) {
    const c = Catalogue.configuration();
    const t = await jeton();
    if (!c || !t) throw new Error("Vous n'êtes pas connecté.");
    let reponse;
    try {
      reponse = await fetch(c.url + "/rest/v1/" + chemin, {
        method: methode,
        headers: {
          "apikey": c.cle,
          "Authorization": "Bearer " + t,
          "Content-Type": "application/json",
          ...(entetesEnPlus || {}),
        },
        body: corps ? JSON.stringify(corps) : undefined,
      });
    } catch (_) {
      throw new Error("Impossible de joindre BIZZOO. Vérifiez votre connexion internet.");
    }
    const d = await reponse.json().catch(() => null);
    if (!reponse.ok) {
      throw new Error((d && (d.message || d.hint)) || "L'enregistrement a échoué.");
    }
    return d;
  }

  /**
   * Poser la fiche client si elle manque.
   *
   * Elle manque dans deux cas : la confirmation par e-mail retardait
   * l'écriture, ou le compte a été créé ailleurs. L'opération se rejoue
   * sans dommage — un conflit veut dire « déjà là », pas « raté ».
   */
  async function assurerFiche(nom) {
    const s = await assurerSession();
    if (!s) return null;
    try {
      const existe = await rest("GET", "clients?select=*&limit=1");
      if (existe && existe.length) { fiche = existe[0]; return fiche; }
    } catch (_) { /* on tentera l'écriture */ }

    const id = identifiant();
    if (!id) return null;
    /* Le choix fait au formulaire, retrouvé dans les métadonnées : c'est
       le seul endroit où il ait survécu à la confirmation par e-mail. */
    const demande = demandeDeLInscription();
    try {
      const cree = await rest("POST", "clients",
        {
          id,
          nom: String(nom || "").trim() || demande.nom,
          type_compte: demande.type,
          revendeur_message: demande.message,
          revendeur_adresse: demande.adresse,
          revendeur_latitude: demande.latitude,
          revendeur_longitude: demande.longitude,
        },
        { "Prefer": "return=representation,resolution=ignore-duplicates" });
      fiche = (cree && cree[0]) || null;
    } catch (_) {
      /* Déjà posée entre-temps, ou refusée : on relit plutôt que d'insister. */
      try {
        const relu = await rest("GET", "clients?select=*&limit=1");
        fiche = (relu && relu[0]) || null;
      } catch (__) { fiche = null; }
    }
    return fiche;
  }

  /** Le contenu d'un jeton : identifiant, adresse, métadonnées du compte. */
  function contenuDe(jeton) {
    try {
      let charge = String(jeton).split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      charge += "===".slice((charge.length + 3) % 4);
      const brut = atob(charge);
      const octets = Uint8Array.from(brut, (c) => c.charCodeAt(0));
      return JSON.parse(new TextDecoder().decode(octets));
    } catch (_) {
      return null;
    }
  }

  /** Le contenu du jeton de la session en cours. */
  function contenuDuJeton() {
    return session && session.access_token ? contenuDe(session.access_token) : null;
  }

  /** L'identifiant du compte, lu dans le jeton lui-même (champ « sub »). */
  function identifiant() {
    const c = contenuDuJeton();
    return (c && c.sub) || null;
  }

  /**
   * Ce que le compte a demandé à l'inscription, retrouvé dans ses
   * métadonnées.
   *
   * Pourquoi passer par là plutôt que d'écrire la fiche tout de suite ?
   * Parce qu'avec la confirmation par e-mail, l'inscription ne rend
   * aucune session : la fiche ne se pose qu'à la première connexion,
   * des heures plus tard. Le choix « revendeur » doit survivre à ce
   * trajet, et les métadonnées du compte le portent.
   *
   * Ces métadonnées viennent du téléphone, donc ne valent RIEN de plus
   * qu'une demande — la base ne leur accorde que « en_attente ».
   */
  function demandeDeLInscription() {
    const c = contenuDuJeton() || {};
    const m = c.user_metadata || c.raw_user_meta_data || {};
    return {
      type: m.type === "revendeur" ? "revendeur" : "client",
      nom: String(m.nom || "").trim(),
      message: String(m.revendeur || "").trim(),
      adresse: String(m.revendeur_adresse || "").trim(),
      /* La base écartera ce qui n'est pas une position : ici on se
         contente de ne pas inventer de zéro là où il n'y a rien. */
      latitude: typeof m.revendeur_lat === "number" ? m.revendeur_lat : null,
      longitude: typeof m.revendeur_lng === "number" ? m.revendeur_lng : null,
    };
  }

  const moi = () => fiche;

  /**
   * La fiche du compte. Avec « relire », on repasse par la base :
   * c'est ainsi qu'un revendeur apprend que BIZZOO l'a validé, sans
   * avoir à fermer et rouvrir l'application.
   */
  async function charger(relire) {
    if (!session) return null;
    if (fiche && !relire) return fiche;
    if (relire) fiche = null;
    return await assurerFiche("");
  }

  /**
   * Enregistrer ce que le client a le droit de changer.
   *
   * « tel_verifie » n'y figure pas, et ce n'est pas un oubli : la base le
   * refuserait, et c'est très bien ainsi — ce drapeau ouvrira l'accès aux
   * commandes passées avec ce numéro.
   */
  async function enregistrer({ nom, tel, adresse }) {
    const id = identifiant();
    if (!id) throw new Error("Vous n'êtes pas connecté.");
    const champs = {
      nom: String(nom || "").trim().slice(0, 120),
      tel: String(tel || "").replace(/\D/g, "").slice(0, 20),
      maj_le: new Date().toISOString(),
    };
    /* (3.77.0) L'écran du compte ne demande plus d'adresse : sans elle, on
       n'efface pas celle qui serait déjà enregistrée. */
    if (adresse !== undefined) champs.adresse = String(adresse || "").trim().slice(0, 300);
    /* Un numéro déjà vérifié ne se change pas : on ne le renvoie même pas,
       sinon la base refuserait tout l'enregistrement pour cette seule
       raison — et le client ne pourrait plus corriger son adresse. */
    if (fiche && fiche.tel_verifie) delete champs.tel;

    const maj = await rest("PATCH", "clients?id=eq." + encodeURIComponent(id), champs,
      { "Prefer": "return=representation" });
    fiche = (maj && maj[0]) || fiche;
    return fiche;
  }

  /**
   * Le nom seul — celui qu'on demande à un compte qui vient de naître
   * par SMS. « enregistrer » renverrait aussi l'adresse, vide à ce
   * moment-là, et effacerait celle qu'il aurait déjà donnée.
   */
  async function enregistrerNom(nom) {
    const id = identifiant();
    if (!id) throw new Error("Vous n'êtes pas connecté.");
    const maj = await rest("PATCH", "clients?id=eq." + encodeURIComponent(id),
      { nom: String(nom || "").trim().slice(0, 120), maj_le: new Date().toISOString() },
      { "Prefer": "return=representation" });
    fiche = (maj && maj[0]) || fiche;
    return fiche;
  }

  /* ---------- Client ordinaire, ou revendeur ----------

     Un revendeur achète pour revendre : validé par BIZZOO, il paie le
     PRIX BIZZOO — celui que la boutique a annoncé à la création du
     produit.

     Ce module ne fait que DEMANDER. « revendeur_etat » n'est jamais
     envoyé d'ici, et la base le refuserait : il n'y a pas deux façons
     d'obtenir le statut, il y a la décision de BIZZOO. */

  const ETATS = { aucune: "", en_attente: "en_attente", validee: "validee", refusee: "refusee" };

  const etatRevendeur = () =>
    (fiche && ETATS[fiche.revendeur_etat] !== undefined ? fiche.revendeur_etat : "aucune");
  const estRevendeur = () => etatRevendeur() === "validee";
  const estRevendeurEnAttente = () => etatRevendeur() === "en_attente";
  const motifRevendeur = () => (fiche && fiche.revendeur_motif) || "";

  /** Où le compte a dit tenir son commerce. Vide tant qu'il n'a rien dit. */
  const positionRevendeur = () => ({
    adresse: (fiche && fiche.revendeur_adresse) || "",
    latitude: fiche && fiche.revendeur_latitude != null
      ? Number(fiche.revendeur_latitude) : null,
    longitude: fiche && fiche.revendeur_longitude != null
      ? Number(fiche.revendeur_longitude) : null,
  });

  /** Demander à devenir revendeur. Renvoie la fiche mise à jour. */
  async function demanderRevendeur(message, position) {
    const id = identifiant();
    if (!id) throw new Error("Vous n'êtes pas connecté.");
    const maj = await rest("PATCH", "clients?id=eq." + encodeURIComponent(id),
      {
        type_compte: "revendeur",
        revendeur_message: String(message || "").trim().slice(0, 300),
        /* Les trois champs partent ENSEMBLE, même vides : une demande
           refaite sans position doit effacer l'ancienne, sinon on
           déciderait sur une adresse qui n'est plus la bonne. */
        revendeur_adresse: String((position && position.adresse) || "").trim().slice(0, 200),
        revendeur_latitude: position && position.latitude != null
          ? Number(position.latitude) : null,
        revendeur_longitude: position && position.longitude != null
          ? Number(position.longitude) : null,
        maj_le: new Date().toISOString(),
      },
      { "Prefer": "return=representation" });
    fiche = (maj && maj[0]) || fiche;
    await chargerPrix();
    return fiche;
  }

  /**
   * Corriger où se trouve son commerce, SANS toucher au reste.
   *
   * C'est ce qui la distingue de « demanderRevendeur » : celle-ci
   * écrit aussi « type_compte », et changer « type_compte » remet la
   * décision de BIZZOO à zéro. Un revendeur validé qui vient
   * simplement préciser son adresse ne doit pas y perdre son statut.
   */
  async function enregistrerPosition(position) {
    const id = identifiant();
    if (!id) throw new Error("Vous n'êtes pas connecté.");
    const maj = await rest("PATCH", "clients?id=eq." + encodeURIComponent(id),
      {
        /* Les trois ensemble, même vides : retirer une position doit
           pouvoir se faire, sinon une adresse fausse resterait. */
        revendeur_adresse: String((position && position.adresse) || "").trim().slice(0, 200),
        revendeur_latitude: position && position.latitude != null
          ? Number(position.latitude) : null,
        revendeur_longitude: position && position.longitude != null
          ? Number(position.longitude) : null,
        maj_le: new Date().toISOString(),
      },
      { "Prefer": "return=representation" });
    fiche = (maj && maj[0]) || fiche;
    return fiche;
  }

  /** Y renoncer, et redevenir un client ordinaire. */
  async function annulerRevendeur() {
    const id = identifiant();
    if (!id) throw new Error("Vous n'êtes pas connecté.");
    const maj = await rest("PATCH", "clients?id=eq." + encodeURIComponent(id),
      { type_compte: "client", maj_le: new Date().toISOString() },
      { "Prefer": "return=representation" });
    fiche = (maj && maj[0]) || fiche;
    await chargerPrix();
    return fiche;
  }

  /**
   * Aller chercher les prix de ce compte-ci et les poser sur le
   * catalogue.
   *
   * La base répond zéro ligne à qui n'est pas revendeur validé : c'est
   * le même appel pour tout le monde, et l'application n'a donc pas à
   * savoir d'avance qui elle sert. Hors connexion, on ne touche à
   * rien — le catalogue local reste consultable.
   */
  async function chargerPrix() {
    if (typeof Catalogue === "undefined") return false;
    if (!session) return Catalogue.definirPrixCompte(null);
    try {
      let prix = await rest("POST", "rpc/mes_prix", {});
      /* (4.18.0) La base ne rend que 1 000 lignes à la fois : au-delà, on
         les redemande par pages, dans un ordre fixe. */
      if (Array.isArray(prix) && prix.length >= 1000) {
        const tout = [];
        for (let tour = 0; tour < 50; tour++) {
          const page = await rest("POST", "rpc/mes_prix?order=produit_id.asc&limit=1000&offset=" + tout.length, {});
          if (!Array.isArray(page) || !page.length) break;
          tout.push(...page);
          if (page.length < 1000) break;
        }
        prix = tout;
      }
      return Catalogue.definirPrixCompte(Array.isArray(prix) ? prix : null);
    } catch (_) {
      /* Base injoignable ou fonction pas encore installée : on garde ce
         qui est affiché. Mieux vaut un prix public qu'un écran vide. */
      return false;
    }
  }

  return {
    connecte, courriel, identite, identifiant, moi, charger,
    inscrire, connecter, deconnecter, motDePasseOublie,
    lireRetourEmail, changerMotDePasse,
    abandonnerAttente, numeroEnAttente, numeroConfirme, numeroAConfirmer,
    enregistrer, enregistrerNom, assurerSession, jeton, surChangement,
    sessionPerdue, oublierPerte,
    etatRevendeur, estRevendeur, estRevendeurEnAttente, motifRevendeur,
    demanderRevendeur, annulerRevendeur, enregistrerPosition, chargerPrix,
    telInternational, telNational, telAffichage,
    demanderCodeConnexion, confirmerCodeConnexion,
    inscrireTelephone, renvoyerCodeInscription, connecterTelephone, demanderCodeOubli,
    ajouterEmail,
    demanderCodeNumero, confirmerCodeNumero, rattacherMesCommandes,
    smsDisponible, masquerSiSmsFerme,
    confirmerReception,
    mesCommandes, commande, statutLivraison, paliersLivraison, rpc, rest,
    chargerRegles, compteExige, reglesConnues,
    positionActuelle, positionDuLien, positionRevendeur,
    chargerEquipe, estEquipe, chargerLivreur, estLivreur, estDoubleLivreur, mesCourses, coursesProposees, prendreCourse, accepterCourse,
  };
})();
